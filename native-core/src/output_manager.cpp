#include "output_manager.h"
#include <algorithm>
#include <cmath>
#include <cstdio>

#ifdef _WIN32
#ifndef WIN32_LEAN_AND_MEAN
#define WIN32_LEAN_AND_MEAN
#endif
#define GLFW_EXPOSE_NATIVE_WIN32
#include <GLFW/glfw3native.h>
#include <dwmapi.h>
#endif

namespace svp {

static constexpr const char* kScreenBlitVert = R"GLSL(
#version 330 core
layout(location = 0) in vec2 aPos;
layout(location = 1) in vec2 aUv;
out vec2 vLocalUv;
void main() {
  gl_Position = vec4(aPos, 0.0, 1.0);
  vLocalUv = aUv;
}
)GLSL";

static constexpr const char* kScreenBlitFrag = R"GLSL(
#version 330 core
in vec2 vLocalUv;
out vec4 FragColor;

uniform sampler2D uTex;
uniform vec4 uUvRect;       // x0, y0, w, h in stage UV (Y-up OpenGL)
uniform float uRotRad;
uniform float uBrightness;
uniform float uContrast;
uniform float uSaturation;
uniform float uGamma;
uniform float uTempKelvin;
uniform vec3 uRgbGain;
uniform vec4 uFeather;      // top, bottom, left, right (0..0.45)

vec3 kelvinGain(float k) {
  float t = clamp((k - 6500.0) / 3500.0, -1.0, 1.0);
  if (t < 0.0) {
    float w = -t;
    return vec3(1.0 + 0.18 * w, 1.0 - 0.04 * w, 1.0 - 0.28 * w);
  }
  return vec3(1.0 - 0.22 * t, 1.0 - 0.04 * t, 1.0 + 0.22 * t);
}

void main() {
  vec2 uv = vLocalUv;
  if (abs(uRotRad) > 0.001) {
    vec2 p = uv - 0.5;
    float c = cos(uRotRad);
    float s = sin(uRotRad);
    uv = vec2(p.x * c - p.y * s, p.x * s + p.y * c) + 0.5;
    if (uv.x < 0.0 || uv.x > 1.0 || uv.y < 0.0 || uv.y > 1.0) {
      FragColor = vec4(0.0, 0.0, 0.0, 1.0);
      return;
    }
  }

  vec2 sampleUv = uUvRect.xy + uv * uUvRect.zw;
  vec3 c = texture(uTex, sampleUv).rgb;

  c *= uBrightness;
  c = (c - 0.5) * uContrast + 0.5;
  float luma = dot(c, vec3(0.2126, 0.7152, 0.0722));
  c = mix(vec3(luma), c, uSaturation);
  c *= kelvinGain(uTempKelvin);
  c *= uRgbGain;
  c = clamp(c, 0.0, 1.0);
  c = pow(c, vec3(2.2 / max(0.2, uGamma)));

  // Screen 4-edge feather
  float f = 1.0;
  if (uFeather.x > 0.001) f *= smoothstep(0.0, uFeather.x, 1.0 - vLocalUv.y);
  if (uFeather.y > 0.001) f *= smoothstep(0.0, uFeather.y, vLocalUv.y);
  if (uFeather.z > 0.001) f *= smoothstep(0.0, uFeather.z, vLocalUv.x);
  if (uFeather.w > 0.001) f *= smoothstep(0.0, uFeather.w, 1.0 - vLocalUv.x);

  FragColor = vec4(c * f, 1.0);
}
)GLSL";

static GLuint makeScreenBlitProgram() {
  auto compile = [](GLenum type, const char* src) -> GLuint {
    GLuint s = gl::glCreateShader(type);
    gl::glShaderSource(s, 1, &src, nullptr);
    gl::glCompileShader(s);
    GLint ok = 0;
    gl::glGetShaderiv(s, GL_COMPILE_STATUS, &ok);
    if (!ok) {
      gl::glDeleteShader(s);
      return 0;
    }
    return s;
  };
  GLuint vs = compile(GL_VERTEX_SHADER, kScreenBlitVert);
  GLuint fs = compile(GL_FRAGMENT_SHADER, kScreenBlitFrag);
  if (!vs || !fs) return 0;
  GLuint p = gl::glCreateProgram();
  gl::glAttachShader(p, vs);
  gl::glAttachShader(p, fs);
  gl::glLinkProgram(p);
  gl::glDeleteShader(vs);
  gl::glDeleteShader(fs);
  return p;
}

OutputManager::~OutputManager() {
  closeAll(nullptr);
}

std::vector<DisplayInfo> OutputManager::enumerateDisplays() const {
  std::vector<DisplayInfo> list;
  int count = 0;
  GLFWmonitor** monitors = glfwGetMonitors(&count);
  GLFWmonitor* primary = glfwGetPrimaryMonitor();
  for (int i = 0; i < count; ++i) {
    GLFWmonitor* m = monitors[i];
    const GLFWvidmode* mode = glfwGetVideoMode(m);
    if (!mode) continue;
    int mx = 0, my = 0;
    glfwGetMonitorPos(m, &mx, &my);
    DisplayInfo info;
    info.index = i;
    const char* rawName = glfwGetMonitorName(m);
    info.name = rawName ? rawName : ("Display " + std::to_string(i + 1));
    info.x = mx;
    info.y = my;
    info.width = mode->width;
    info.height = mode->height;
    info.refreshRate = mode->refreshRate;
    info.primary = (m == primary);
    list.push_back(info);
  }
  return list;
}

bool OutputManager::isMonitorActive(int monitorIndex) const {
  for (const auto& s : slots_) {
    if (s.monitorIndex == monitorIndex) return true;
  }
  return false;
}

bool OutputManager::openOutputOnMonitor(GLFWwindow* mainWindow, int monitorIndex, const std::string& screenId) {
#ifdef __APPLE__
  constexpr size_t kMaxOutputs = 2;
#else
  constexpr size_t kMaxOutputs = 4;
#endif
  if (!mainWindow || slots_.size() >= kMaxOutputs || isMonitorActive(monitorIndex)) return false;

  int count = 0;
  GLFWmonitor** monitors = glfwGetMonitors(&count);
  if (monitorIndex < 0 || monitorIndex >= count) return false;
  GLFWmonitor* mon = monitors[monitorIndex];
  const GLFWvidmode* mode = glfwGetVideoMode(mon);
  if (!mode) return false;

  int mx = 0, my = 0;
  glfwGetMonitorPos(mon, &mx, &my);

  glfwWindowHint(GLFW_CONTEXT_VERSION_MAJOR, 3);
  glfwWindowHint(GLFW_CONTEXT_VERSION_MINOR, 3);
  glfwWindowHint(GLFW_OPENGL_PROFILE, GLFW_OPENGL_CORE_PROFILE);
#ifdef __APPLE__
  glfwWindowHint(GLFW_OPENGL_FORWARD_COMPAT, GL_TRUE);
#endif
  glfwWindowHint(GLFW_DECORATED, GLFW_FALSE);
  glfwWindowHint(GLFW_RESIZABLE, GLFW_FALSE);
  glfwWindowHint(GLFW_FLOATING, GLFW_TRUE);
  glfwWindowHint(GLFW_AUTO_ICONIFY, GLFW_FALSE);
  glfwWindowHint(GLFW_FOCUS_ON_SHOW, GLFW_FALSE);
  glfwWindowHint(GLFW_VISIBLE, GLFW_FALSE);

  GLFWwindow* win = glfwCreateWindow(mode->width, mode->height, "SVP Native Output", nullptr, mainWindow);
  glfwDefaultWindowHints();
  if (!win) return false;

  glfwSetWindowPos(win, mx, my);
  glfwSetWindowSize(win, mode->width, mode->height);
#ifdef _WIN32
  if (HWND hwnd = glfwGetWin32Window(win)) {
    LONG_PTR ex = GetWindowLongPtrW(hwnd, GWL_EXSTYLE);
    ex = (ex | WS_EX_TOOLWINDOW | WS_EX_NOACTIVATE) & ~WS_EX_APPWINDOW;
    SetWindowLongPtrW(hwnd, GWL_EXSTYLE, ex);
    SetWindowPos(hwnd, HWND_TOPMOST, mx, my, mode->width, mode->height,
                 SWP_NOACTIVATE | SWP_FRAMECHANGED);
  }
#endif
  glfwShowWindow(win);

  OutputSlot slot;
  slot.monitorIndex = monitorIndex;
  slot.screenId = screenId;
  const char* rawName = glfwGetMonitorName(mon);
  slot.label = rawName ? rawName : ("Display " + std::to_string(monitorIndex + 1));
  slot.window = win;

  glfwMakeContextCurrent(win);
  // Enable VSync on first output window to eliminate horizontal tearing & strobe desync!
  glfwSwapInterval(slots_.empty() ? 1 : 0);

  slot.program = makeScreenBlitProgram();
  const float verts[] = {
    -1.0f,  1.0f, 0.0f, 1.0f,
     1.0f,  1.0f, 1.0f, 1.0f,
     1.0f, -1.0f, 1.0f, 0.0f,
    -1.0f,  1.0f, 0.0f, 1.0f,
     1.0f, -1.0f, 1.0f, 0.0f,
    -1.0f, -1.0f, 0.0f, 0.0f,
  };
  gl::glGenVertexArrays(1, &slot.vao);
  gl::glGenBuffers(1, &slot.vbo);
  gl::glBindVertexArray(slot.vao);
  gl::glBindBuffer(GL_ARRAY_BUFFER, slot.vbo);
  gl::glBufferData(GL_ARRAY_BUFFER, sizeof(verts), verts, GL_STATIC_DRAW);
  gl::glEnableVertexAttribArray(0);
  gl::glVertexAttribPointer(0, 2, GL_FLOAT, GL_FALSE, 4 * sizeof(float), reinterpret_cast<void*>(0));
  gl::glEnableVertexAttribArray(1);
  gl::glVertexAttribPointer(1, 2, GL_FLOAT, GL_FALSE, 4 * sizeof(float), reinterpret_cast<void*>(2 * sizeof(float)));
  gl::glBindVertexArray(0);

  glfwMakeContextCurrent(mainWindow);
  slots_.push_back(slot);
  return true;
}

void OutputManager::closeOutputOnMonitor(GLFWwindow* mainWindow, int monitorIndex) {
  for (auto it = slots_.begin(); it != slots_.end(); ++it) {
    if (it->monitorIndex == monitorIndex) {
      if (it->window) {
        glfwMakeContextCurrent(it->window);
        if (it->program) gl::glDeleteProgram(it->program);
        if (it->vao) gl::glDeleteVertexArrays(1, &it->vao);
        if (it->vbo) gl::glDeleteBuffers(1, &it->vbo);
        glfwDestroyWindow(it->window);
      }
      slots_.erase(it);
      if (mainWindow) glfwMakeContextCurrent(mainWindow);
      return;
    }
  }
}

void OutputManager::closeAll(GLFWwindow* mainWindow) {
  for (auto& s : slots_) {
    if (s.window) {
      glfwMakeContextCurrent(s.window);
      if (s.program) gl::glDeleteProgram(s.program);
      if (s.vao) gl::glDeleteVertexArrays(1, &s.vao);
      if (s.vbo) gl::glDeleteBuffers(1, &s.vbo);
      glfwDestroyWindow(s.window);
      s.window = nullptr;
    }
  }
  slots_.clear();
  if (mainWindow) glfwMakeContextCurrent(mainWindow);
}

void OutputManager::syncWithScreens(GLFWwindow* mainWindow, const std::vector<ScreenConfig>& screens, bool enabled) {
  if (!enabled) {
    closeAll(mainWindow);
    return;
  }
  auto displays = enumerateDisplays();
  if (displays.empty()) return;

  // If user configured screens with explicit monitor assignments, open those; otherwise default to first secondary display
  bool anyAssigned = false;
  for (const auto& sc : screens) {
    if (sc.monitorIndex >= 0 && sc.monitorIndex < static_cast<int>(displays.size())) {
      anyAssigned = true;
      if (!isMonitorActive(sc.monitorIndex)) {
        openOutputOnMonitor(mainWindow, sc.monitorIndex, sc.id);
      } else {
        for (auto& s : slots_) {
          if (s.monitorIndex == sc.monitorIndex) s.screenId = sc.id;
        }
      }
    }
  }
  if (!anyAssigned && slots_.empty()) {
    int targetIdx = (displays.size() > 1) ? 1 : 0;
    std::string sid = screens.empty() ? "" : screens[0].id;
    openOutputOnMonitor(mainWindow, targetIdx, sid);
  }
}

void OutputManager::presentAll(
  GLFWwindow* mainWindow,
  GLuint texId,
  int stageW,
  int stageH,
  const std::vector<ScreenConfig>& screens,
  bool blackout,
  int stageOriginX,
  int stageOriginY
) {
  if (slots_.empty()) return;
  // Flush hidden master GL context command queue before sampling shared stage texture on output window(s).
  // VSync pacing is driven natively by glfwSwapInterval(1) (WDDM DirectFlip / CVDisplayLink) — NO DwmFlush double-block!
  glFlush();

  for (auto it = slots_.begin(); it != slots_.end(); ) {
    if (!it->window || glfwWindowShouldClose(it->window)) {
      if (it->window) {
        glfwMakeContextCurrent(it->window);
        if (it->program) gl::glDeleteProgram(it->program);
        if (it->vao) gl::glDeleteVertexArrays(1, &it->vao);
        if (it->vbo) gl::glDeleteBuffers(1, &it->vbo);
        glfwDestroyWindow(it->window);
      }
      it = slots_.erase(it);
      continue;
    }

    const ScreenConfig* sc = nullptr;
    for (const auto& s : screens) {
      if (!it->screenId.empty() && s.id == it->screenId) { sc = &s; break; }
      if (s.monitorIndex == it->monitorIndex) { sc = &s; }
    }

    glfwMakeContextCurrent(it->window);
    int fbW = 1, fbH = 1;
    glfwGetFramebufferSize(it->window, &fbW, &fbH);
    glViewport(0, 0, fbW, fbH);
    glDisable(GL_SCISSOR_TEST);
    glDisable(GL_DEPTH_TEST);
    glDisable(GL_BLEND);

    if (blackout || texId == 0) {
      glClearColor(0.0f, 0.0f, 0.0f, 1.0f);
      glClear(GL_COLOR_BUFFER_BIT);
    } else {
      // Compute normalized UV crop for this ScreenConfig (always fills physical LED display!)
      float u0 = 0.0f, v0 = 0.0f, uw = 1.0f, vh = 1.0f;
      if (sc && stageW > 0 && stageH > 0) {
        u0 = (sc->x - static_cast<float>(stageOriginX)) / static_cast<float>(stageW);
        uw = sc->w / static_cast<float>(stageW);
        // Stage Y is top-down, OpenGL texture V is bottom-up
        float topFrac = (sc->y - static_cast<float>(stageOriginY)) / static_cast<float>(stageH);
        vh = sc->h / static_cast<float>(stageH);
        v0 = 1.0f - (topFrac + vh);
      }

      gl::glUseProgram(it->program);
      gl::glActiveTexture(GL_TEXTURE0);
      glBindTexture(GL_TEXTURE_2D, texId);
      gl::glUniform1i(gl::glGetUniformLocation(it->program, "uTex"), 0);
      gl::glUniform4f(gl::glGetUniformLocation(it->program, "uUvRect"), u0, v0, uw, vh);
      gl::glUniform1f(gl::glGetUniformLocation(it->program, "uRotRad"), sc ? (sc->rotation * 3.1415926535f / 180.0f) : 0.0f);
      gl::glUniform1f(gl::glGetUniformLocation(it->program, "uBrightness"), sc ? (sc->color.brightness / 100.0f) : 1.0f);
      gl::glUniform1f(gl::glGetUniformLocation(it->program, "uContrast"), sc ? (sc->color.contrast / 100.0f) : 1.0f);
      gl::glUniform1f(gl::glGetUniformLocation(it->program, "uSaturation"), sc ? (sc->color.saturation / 100.0f) : 1.0f);
      gl::glUniform1f(gl::glGetUniformLocation(it->program, "uGamma"), sc ? sc->color.gamma : 2.2f);
      gl::glUniform1f(gl::glGetUniformLocation(it->program, "uTempKelvin"), sc ? sc->color.tempKelvin : 6500.0f);
      gl::glUniform3f(gl::glGetUniformLocation(it->program, "uRgbGain"),
        sc ? sc->color.rgb[0] / 255.0f : 1.0f,
        sc ? sc->color.rgb[1] / 255.0f : 1.0f,
        sc ? sc->color.rgb[2] / 255.0f : 1.0f);
      gl::glUniform4f(gl::glGetUniformLocation(it->program, "uFeather"),
        sc ? sc->feather.top / 100.0f : 0.0f,
        sc ? sc->feather.bottom / 100.0f : 0.0f,
        sc ? sc->feather.left / 100.0f : 0.0f,
        sc ? sc->feather.right / 100.0f : 0.0f);

      gl::glBindVertexArray(it->vao);
      glDrawArrays(GL_TRIANGLES, 0, 6);
      gl::glBindVertexArray(0);
      glBindTexture(GL_TEXTURE_2D, 0);
      gl::glUseProgram(0);
    }

    glfwSwapBuffers(it->window);
#ifdef __APPLE__
    glFlush();
#endif
    ++it;
  }

  if (mainWindow) glfwMakeContextCurrent(mainWindow);
}

} // namespace svp

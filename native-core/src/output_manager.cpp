#include "output_manager.h"
#include <cstdio>

namespace svp {

static constexpr const char* kBlitVert = R"GLSL(
#version 330 core
layout(location = 0) in vec2 aPos;
layout(location = 1) in vec2 aUv;
out vec2 vUv;
void main() {
  gl_Position = vec4(aPos, 0.0, 1.0);
  vUv = aUv;
}
)GLSL";

static constexpr const char* kBlitFrag = R"GLSL(
#version 330 core
in vec2 vUv;
out vec4 FragColor;
uniform sampler2D uTex;
void main() {
  FragColor = vec4(texture(uTex, vUv).rgb, 1.0);
}
)GLSL";

static GLuint makeBlitProgram() {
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
  GLuint vs = compile(GL_VERTEX_SHADER, kBlitVert);
  GLuint fs = compile(GL_FRAGMENT_SHADER, kBlitFrag);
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

bool OutputManager::openOutputOnMonitor(GLFWwindow* mainWindow, int monitorIndex) {
  if (!mainWindow || slots_.size() >= 4 || isMonitorActive(monitorIndex)) return false;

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
  glfwWindowHint(GLFW_DECORATED, GLFW_FALSE);
  glfwWindowHint(GLFW_RESIZABLE, GLFW_FALSE);
  glfwWindowHint(GLFW_FLOATING, GLFW_TRUE);
  glfwWindowHint(GLFW_AUTO_ICONIFY, GLFW_FALSE);
  glfwWindowHint(GLFW_FOCUS_ON_SHOW, GLFW_FALSE);
  glfwWindowHint(GLFW_VISIBLE, GLFW_FALSE);

  // Share OpenGL context with mainWindow so output window directly reads stageTex & holdTex from VRAM!
  GLFWwindow* win = glfwCreateWindow(mode->width, mode->height, "SVP Native Output", nullptr, mainWindow);
  // Restore defaults for future windows
  glfwDefaultWindowHints();

  if (!win) return false;

  glfwSetWindowPos(win, mx, my);
  glfwSetWindowSize(win, mode->width, mode->height);
  glfwShowWindow(win);

  OutputSlot slot;
  slot.monitorIndex = monitorIndex;
  const char* rawName = glfwGetMonitorName(mon);
  slot.label = rawName ? rawName : ("Display " + std::to_string(monitorIndex + 1));
  slot.window = win;

  // Initialize VAO/VBO/Program inside this output window's own context
  glfwMakeContextCurrent(win);
  glfwSwapInterval(0); // Critical: avoid 60/N FPS throttling across multiple monitors!

  slot.program = makeBlitProgram();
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

void OutputManager::presentAll(GLFWwindow* mainWindow, GLuint texId, bool blackout) {
  if (slots_.empty()) return;

  // Ensure GPU commands in mainWindow finished writing into shared texture before secondary contexts sample it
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
      gl::glUseProgram(it->program);
      gl::glActiveTexture(GL_TEXTURE0);
      glBindTexture(GL_TEXTURE_2D, texId);
      gl::glUniform1i(gl::glGetUniformLocation(it->program, "uTex"), 0);
      gl::glBindVertexArray(it->vao);
      glDrawArrays(GL_TRIANGLES, 0, 6);
      gl::glBindVertexArray(0);
      gl::glUseProgram(0);
    }

    glfwSwapBuffers(it->window);
    ++it;
  }

  if (mainWindow) glfwMakeContextCurrent(mainWindow);
}

} // namespace svp

#include "test_patterns.h"
#include <algorithm>
#include <cstdio>

namespace svp {

static constexpr const char* kPatVert = R"GLSL(
#version 330 core
layout(location = 0) in vec2 aPos;
layout(location = 1) in vec2 aUv;
out vec2 vUv;
void main() {
  gl_Position = vec4(aPos, 0.0, 1.0);
  vUv = aUv;
}
)GLSL";

static constexpr const char* kPatFrag = R"GLSL(
#version 330 core
in vec2 vUv;
out vec4 FragColor;

uniform int uKind;
uniform vec2 uSize;
uniform float uTime;
uniform vec3 uColorA;
uniform float uThickness;
uniform float uSafeMargin;
uniform int uGridSize;
uniform float uStrobeHz;
uniform int uRadarMode;   // 0=H, 1=V, 2=H+V, 3=Smooth Sector
uniform float uRadarSpeed;
uniform int uBreatheCount;
uniform float uBreatheSpeed;
uniform vec3 uBreathe0;
uniform vec3 uBreathe1;
uniform vec3 uBreathe2;
uniform vec3 uBreathe3;
uniform vec3 uBreathe4;
uniform vec3 uBreathe5;
uniform vec3 uBreathe6;

vec3 getBreatheColor(int idx) {
  if (idx == 0) return uBreathe0;
  if (idx == 1) return uBreathe1;
  if (idx == 2) return uBreathe2;
  if (idx == 3) return uBreathe3;
  if (idx == 4) return uBreathe4;
  if (idx == 5) return uBreathe5;
  return uBreathe6;
}

void main() {
  vec2 px = vUv * uSize;
  vec3 col = vec3(0.0);

  if (uKind == 1) {
    // 1. Solid custom color
    col = uColorA;
  } else if (uKind == 2) {
    // 2. 16-step precision Grayscale
    float stepIdx = floor(vUv.x * 16.0);
    float g = clamp(stepIdx / 15.0, 0.0, 1.0);
    col = vec3(g);
  } else if (uKind == 3) {
    // 3. SMPTE Color Bars
    int bar = int(floor(vUv.x * 7.0));
    if (bar == 0) col = vec3(0.75, 0.75, 0.75);
    else if (bar == 1) col = vec3(0.75, 0.75, 0.00);
    else if (bar == 2) col = vec3(0.00, 0.75, 0.75);
    else if (bar == 3) col = vec3(0.00, 0.75, 0.00);
    else if (bar == 4) col = vec3(0.75, 0.00, 0.75);
    else if (bar == 5) col = vec3(0.75, 0.00, 0.00);
    else col = vec3(0.00, 0.00, 0.75);
  } else if (uKind == 4) {
    // 4. Crosshair + Safe Frame (adjustable thickness & margin, NO text)
    col = vec3(0.05, 0.055, 0.065);
    float halfT = max(0.5, uThickness * 0.5);
    vec2 center = uSize * 0.5;
    if (abs(px.x - center.x) <= halfT || abs(px.y - center.y) <= halfT) {
      col = uColorA;
    }
    vec2 mPx = uSize * (uSafeMargin * 0.01);
    bool inOuterX = (px.x >= mPx.x - halfT && px.x <= uSize.x - mPx.x + halfT);
    bool inOuterY = (px.y >= mPx.y - halfT && px.y <= uSize.y - mPx.y + halfT);
    bool onBorderX = (abs(px.x - mPx.x) <= halfT || abs(px.x - (uSize.x - mPx.x)) <= halfT) && inOuterY;
    bool onBorderY = (abs(px.y - mPx.y) <= halfT || abs(px.y - (uSize.y - mPx.y)) <= halfT) && inOuterX;
    if (onBorderX || onBorderY) {
      col = vec3(0.20, 0.85, 0.45);
    }
  } else if (uKind == 5) {
    // 5. LED Cabinet Alignment Grid (adjustable px pitch, NO text)
    float gs = max(16.0, float(uGridSize));
    vec2 cell = floor(px / gs);
    float checker = mod(cell.x + cell.y, 2.0);
    col = mix(vec3(0.08, 0.10, 0.14), vec3(0.14, 0.17, 0.23), checker);
    vec2 local = mod(px, gs);
    float t = max(1.0, uThickness);
    if (local.x < t || local.y < t || local.x > gs - t || local.y > gs - t) {
      col = uColorA;
    }
  } else if (uKind == 6) {
    // 6. Sync Strobe Test
    float phase = fract(uTime * max(0.1, uStrobeHz));
    col = (phase < 0.25) ? uColorA : vec3(0.0);
  } else if (uKind == 7) {
    // 7. Smooth Radar Scan (H / V / H+V / Smooth Sector — NO rings, NO hard lines!)
    float p = fract(uTime * max(0.05, uRadarSpeed));
    float intensity = 0.0;
    if (uRadarMode == 0 || uRadarMode == 2) {
      float d = fract(p - vUv.x);
      float trail = exp(-d * 6.5) * smoothstep(0.0, 0.025, d);
      intensity = max(intensity, trail);
    }
    if (uRadarMode == 1 || uRadarMode == 2) {
      float d = fract(p - (1.0 - vUv.y));
      float trail = exp(-d * 6.5) * smoothstep(0.0, 0.025, d);
      intensity = max(intensity, trail);
    }
    if (uRadarMode == 3) {
      vec2 centered = (vUv - 0.5) * vec2(uSize.x / max(1.0, uSize.y), 1.0);
      float ang = atan(centered.y, centered.x); // -pi..pi
      float normAng = fract(ang / 6.28318530718);
      float d = fract(p - normAng);
      // Silky smooth sector sweep with soft leading & trailing edge, zero rings or hard lines
      intensity = exp(-d * 5.0) * smoothstep(0.0, 0.04, d);
    }
    col = uColorA * clamp(intensity, 0.0, 1.0);
  } else if (uKind == 8) {
    // 8. Full-Screen Uniform Smooth Breathing Gradient (3..7 colors, NO radial circle)
    int cnt = clamp(uBreatheCount, 3, 7);
    float pos = uTime * max(0.05, uBreatheSpeed);
    int i0 = int(floor(pos)) % cnt;
    int i1 = (i0 + 1) % cnt;
    float f = smoothstep(0.0, 1.0, fract(pos));
    vec3 baseCol = mix(getBreatheColor(i0), getBreatheColor(i1), f);
    // Gentle sinusoidal breathing luminance across entire screen uniformly
    float breath = 0.65 + 0.35 * (0.5 + 0.5 * sin(uTime * max(0.05, uBreatheSpeed) * 6.28318530718));
    col = baseCol * breath;
  }

  FragColor = vec4(col, 1.0);
}
)GLSL";

static GLuint compilePatShader(GLenum type, const char* src) {
  GLuint s = gl::glCreateShader(type);
  gl::glShaderSource(s, 1, &src, nullptr);
  gl::glCompileShader(s);
  GLint ok = 0;
  gl::glGetShaderiv(s, GL_COMPILE_STATUS, &ok);
  if (!ok) {
    char log[1024];
    gl::glGetShaderInfoLog(s, sizeof(log), nullptr, log);
    std::fprintf(stderr, "[SVP Pattern Shader Error] %s\n", log);
    gl::glDeleteShader(s);
    return 0;
  }
  return s;
}

PatternRenderer::~PatternRenderer() {
  destroy();
}

bool PatternRenderer::init() {
  GLuint vs = compilePatShader(GL_VERTEX_SHADER, kPatVert);
  GLuint fs = compilePatShader(GL_FRAGMENT_SHADER, kPatFrag);
  if (!vs || !fs) return false;
  program_ = gl::glCreateProgram();
  gl::glAttachShader(program_, vs);
  gl::glAttachShader(program_, fs);
  gl::glLinkProgram(program_);
  gl::glDeleteShader(vs);
  gl::glDeleteShader(fs);

  const float verts[] = {
    -1.0f,  1.0f, 0.0f, 1.0f,
     1.0f,  1.0f, 1.0f, 1.0f,
     1.0f, -1.0f, 1.0f, 0.0f,
    -1.0f,  1.0f, 0.0f, 1.0f,
     1.0f, -1.0f, 1.0f, 0.0f,
    -1.0f, -1.0f, 0.0f, 0.0f,
  };
  gl::glGenVertexArrays(1, &vao_);
  gl::glGenBuffers(1, &vbo_);
  gl::glBindVertexArray(vao_);
  gl::glBindBuffer(GL_ARRAY_BUFFER, vbo_);
  gl::glBufferData(GL_ARRAY_BUFFER, sizeof(verts), verts, GL_STATIC_DRAW);
  gl::glEnableVertexAttribArray(0);
  gl::glVertexAttribPointer(0, 2, GL_FLOAT, GL_FALSE, 4 * sizeof(float), reinterpret_cast<void*>(0));
  gl::glEnableVertexAttribArray(1);
  gl::glVertexAttribPointer(1, 2, GL_FLOAT, GL_FALSE, 4 * sizeof(float), reinterpret_cast<void*>(2 * sizeof(float)));
  gl::glBindVertexArray(0);
  return true;
}

void PatternRenderer::destroy() {
  if (program_) { gl::glDeleteProgram(program_); program_ = 0; }
  if (vao_) { gl::glDeleteVertexArrays(1, &vao_); vao_ = 0; }
  if (vbo_) { gl::glDeleteBuffers(1, &vbo_); vbo_ = 0; }
  if (fbo_) { gl::glDeleteFramebuffers(1, &fbo_); fbo_ = 0; }
  if (tex_) { glDeleteTextures(1, &tex_); tex_ = 0; }
}

void PatternRenderer::ensureFbo(int w, int h) {
  w = std::clamp(w, 64, 4096);
  h = std::clamp(h, 64, 4096);
  if (fbo_ && tex_ && fboW_ == w && fboH_ == h) return;
  if (!fbo_) gl::glGenFramebuffers(1, &fbo_);
  if (!tex_) glGenTextures(1, &tex_);
  glBindTexture(GL_TEXTURE_2D, tex_);
  glTexImage2D(GL_TEXTURE_2D, 0, GL_RGBA8, w, h, 0, GL_RGBA, GL_UNSIGNED_BYTE, nullptr);
  glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_MIN_FILTER, GL_LINEAR);
  glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_MAG_FILTER, GL_LINEAR);
  glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_WRAP_S, GL_CLAMP_TO_EDGE);
  glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_WRAP_T, GL_CLAMP_TO_EDGE);
  glBindTexture(GL_TEXTURE_2D, 0);

  gl::glBindFramebuffer(GL_FRAMEBUFFER, fbo_);
  gl::glFramebufferTexture2D(GL_FRAMEBUFFER, GL_COLOR_ATTACHMENT0, GL_TEXTURE_2D, tex_, 0);
  gl::glBindFramebuffer(GL_FRAMEBUFFER, 0);
  fboW_ = w;
  fboH_ = h;
}

GLuint PatternRenderer::renderPattern(PatternKind kind, const PatternParams& p, int w, int h, float timeSec) {
  if (!program_ || kind == PatternKind::None) return 0;
  ensureFbo(w, h);

  gl::glBindFramebuffer(GL_FRAMEBUFFER, fbo_);
  glViewport(0, 0, fboW_, fboH_);
  glDisable(GL_BLEND);
  glDisable(GL_SCISSOR_TEST);
  glDisable(GL_DEPTH_TEST);

  gl::glUseProgram(program_);
  gl::glUniform1i(gl::glGetUniformLocation(program_, "uKind"), static_cast<int>(kind));
  gl::glUniform2f(gl::glGetUniformLocation(program_, "uSize"), static_cast<float>(fboW_), static_cast<float>(fboH_));
  gl::glUniform1f(gl::glGetUniformLocation(program_, "uTime"), timeSec);
  gl::glUniform3f(gl::glGetUniformLocation(program_, "uColorA"), p.colorA[0], p.colorA[1], p.colorA[2]);
  gl::glUniform1f(gl::glGetUniformLocation(program_, "uThickness"), p.lineThickness);
  gl::glUniform1f(gl::glGetUniformLocation(program_, "uSafeMargin"), p.safeFrameMargin);
  gl::glUniform1i(gl::glGetUniformLocation(program_, "uGridSize"), p.gridSize);
  gl::glUniform1f(gl::glGetUniformLocation(program_, "uStrobeHz"), p.strobeHz);
  gl::glUniform1i(gl::glGetUniformLocation(program_, "uRadarMode"), p.radarMode);
  gl::glUniform1f(gl::glGetUniformLocation(program_, "uRadarSpeed"), p.radarSpeed);
  gl::glUniform1i(gl::glGetUniformLocation(program_, "uBreatheCount"), p.breatheCount);
  gl::glUniform1f(gl::glGetUniformLocation(program_, "uBreatheSpeed"), p.breatheSpeed);

  const char* uNames[7] = { "uBreathe0", "uBreathe1", "uBreathe2", "uBreathe3", "uBreathe4", "uBreathe5", "uBreathe6" };
  for (int i = 0; i < 7; ++i) {
    gl::glUniform3f(gl::glGetUniformLocation(program_, uNames[i]),
      p.breatheColors[i][0], p.breatheColors[i][1], p.breatheColors[i][2]);
  }

  gl::glBindVertexArray(vao_);
  glDrawArrays(GL_TRIANGLES, 0, 6);
  gl::glBindVertexArray(0);
  gl::glUseProgram(0);
  gl::glBindFramebuffer(GL_FRAMEBUFFER, 0);
  return tex_;
}

} // namespace svp

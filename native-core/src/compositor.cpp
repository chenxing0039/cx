#include "compositor.h"
#include <algorithm>
#include <cmath>
#include <cstdio>

namespace svp {

static constexpr const char* kLayerVertSrc = R"GLSL(
#version 330 core
layout(location = 0) in vec2 aPos;   // -0.5..+0.5
layout(location = 1) in vec2 aUv;    // 0..1

uniform vec2 uStageSize;
uniform vec2 uLayerCenter;
uniform vec2 uLayerSize;
uniform float uRotationRad;

out vec2 vUv;

void main() {
  vec2 local = aPos * uLayerSize;
  float c = cos(uRotationRad);
  float s = sin(uRotationRad);
  vec2 rotated = vec2(local.x * c - local.y * s, local.x * s + local.y * c);
  vec2 stagePos = uLayerCenter + rotated;
  vec2 ndc;
  ndc.x = (stagePos.x / uStageSize.x) * 2.0 - 1.0;
  ndc.y = 1.0 - (stagePos.y / uStageSize.y) * 2.0;
  gl_Position = vec4(ndc, 0.0, 1.0);
  vUv = aUv;
}
)GLSL";

static constexpr const char* kLayerFragSrc = R"GLSL(
#version 330 core
in vec2 vUv;
out vec4 FragColor;

uniform sampler2D uTex;
uniform vec2 uSrcSize;
uniform vec2 uDstSize;
uniform int uScaleMode;      // 0=Fit, 1=Fill, 2=Stretch

uniform float uOpacity;
uniform float uMasterBright;
uniform float uBrightness;
uniform float uContrast;
uniform float uSaturation;
uniform float uGamma;
uniform float uTempKelvin;
uniform vec3 uRgbGain;
uniform float uHueRad;

uniform vec4 uCrop;          // top, bottom, left, right (0..0.48)
uniform vec4 uFeather;       // top, bottom, left, right (0..1.0)
uniform int uFeatherAlpha;   // 0=black edge feather (default), 1=transparent alpha edge feather
uniform vec2 uFlip;          // x=horizontal mirror, y=vertical mirror

uniform int uKeyEnabled;
uniform int uKeyMode;        // 0=Chroma, 1=Luma
uniform vec3 uKeyColor;
uniform float uKeyTol;
uniform float uKeySoft;

vec3 rgb2hueRotate(vec3 c, float angle) {
  const vec3 k = vec3(0.57735, 0.57735, 0.57735);
  float cosA = cos(angle);
  return c * cosA + cross(k, c) * sin(angle) + k * dot(k, c) * (1.0 - cosA);
}

vec3 kelvinGain(float k) {
  float t = clamp((k - 6500.0) / 3500.0, -1.0, 1.0);
  if (t < 0.0) {
    float w = -t;
    return vec3(1.0 + 0.18 * w, 1.0 - 0.04 * w, 1.0 - 0.28 * w);
  } else {
    return vec3(1.0 - 0.22 * t, 1.0 - 0.04 * t, 1.0 + 0.22 * t);
  }
}

void main() {
  float dTop = 1.0 - vUv.y;
  float dBot = vUv.y;
  float dLeft = vUv.x;
  float dRight = 1.0 - vUv.x;

  if (dTop < uCrop.x || dBot < uCrop.y || dLeft < uCrop.z || dRight < uCrop.w) {
    discard;
  }

  vec2 uv = vUv;
  float srcAspect = max(0.001, uSrcSize.x / max(1.0, uSrcSize.y));
  float dstAspect = max(0.001, uDstSize.x / max(1.0, uDstSize.y));

  if (uScaleMode == 0) {
    if (srcAspect > dstAspect) {
      float scale = srcAspect / dstAspect;
      uv.y = (uv.y - 0.5) * scale + 0.5;
    } else {
      float scale = dstAspect / srcAspect;
      uv.x = (uv.x - 0.5) * scale + 0.5;
    }
    if (uv.x < 0.0 || uv.x > 1.0 || uv.y < 0.0 || uv.y > 1.0) discard;
  } else if (uScaleMode == 1) {
    if (srcAspect > dstAspect) {
      float scale = dstAspect / srcAspect;
      uv.x = (uv.x - 0.5) * scale + 0.5;
    } else {
      float scale = srcAspect / dstAspect;
      uv.y = (uv.y - 0.5) * scale + 0.5;
    }
  }

  if (uFlip.x > 0.5) uv.x = 1.0 - uv.x;
  if (uFlip.y > 0.5) uv.y = 1.0 - uv.y;

  vec4 col = texture(uTex, uv);

  vec3 c = col.rgb;
  c *= uBrightness;
  c = (c - 0.5) * uContrast + 0.5;
  float luma = dot(c, vec3(0.2126, 0.7152, 0.0722));
  c = mix(vec3(luma), c, uSaturation);
  if (abs(uHueRad) > 0.001) c = rgb2hueRotate(c, uHueRad);
  c *= kelvinGain(uTempKelvin);
  c *= uRgbGain;
  c = clamp(c, 0.0, 1.0);
  float gExp = 2.2 / max(0.2, uGamma);
  c = pow(c, vec3(gExp));

  float alpha = col.a;

  if (uKeyEnabled != 0) {
    float soft = max(0.002, uKeySoft);
    if (uKeyMode == 0) {
      float dist = distance(col.rgb, uKeyColor);
      alpha *= smoothstep(uKeyTol, uKeyTol + soft, dist);
    } else {
      float l = dot(col.rgb, vec3(0.2126, 0.7152, 0.0722));
      alpha *= smoothstep(uKeyTol, uKeyTol + soft, l);
    }
  }

  // 5th-order Smootherstep feather from the cropped edge inward across the remaining visible span (0..100%)
  float remH = max(0.001, 1.0 - uCrop.x - uCrop.y);
  float remW = max(0.001, 1.0 - uCrop.z - uCrop.w);
  float fFactor = 1.0;
  if (uFeather.x > 0.001) {
    float t = clamp((dTop - uCrop.x) / max(0.0001, uFeather.x * remH), 0.0, 1.0);
    fFactor *= t * t * t * (t * (t * 6.0 - 15.0) + 10.0);
  }
  if (uFeather.y > 0.001) {
    float t = clamp((dBot - uCrop.y) / max(0.0001, uFeather.y * remH), 0.0, 1.0);
    fFactor *= t * t * t * (t * (t * 6.0 - 15.0) + 10.0);
  }
  if (uFeather.z > 0.001) {
    float t = clamp((dLeft - uCrop.z) / max(0.0001, uFeather.z * remW), 0.0, 1.0);
    fFactor *= t * t * t * (t * (t * 6.0 - 15.0) + 10.0);
  }
  if (uFeather.w > 0.001) {
    float t = clamp((dRight - uCrop.w) / max(0.0001, uFeather.w * remW), 0.0, 1.0);
    fFactor *= t * t * t * (t * (t * 6.0 - 15.0) + 10.0);
  }

  if (uFeatherAlpha != 0) {
    alpha *= fFactor * uOpacity;
  } else {
    c *= fFactor;
    alpha *= uOpacity;
  }
  c *= uMasterBright;

  FragColor = vec4(c, clamp(alpha, 0.0, 1.0));
}
)GLSL";

static constexpr const char* kFadeVertSrc = R"GLSL(
#version 330 core
layout(location = 0) in vec2 aPos;
layout(location = 1) in vec2 aUv;
out vec2 vUv;
void main() {
  gl_Position = vec4(aPos, 0.0, 1.0);
  vUv = aUv;
}
)GLSL";

static constexpr const char* kFadeFragSrc = R"GLSL(
#version 330 core
in vec2 vUv;
out vec4 FragColor;
uniform sampler2D uFromTex;
uniform sampler2D uToTex;
uniform float uMix;
void main() {
  vec4 a = texture(uFromTex, vUv);
  vec4 b = texture(uToTex, vUv);
  FragColor = mix(a, b, clamp(uMix, 0.0, 1.0));
}
)GLSL";

static GLuint compileShader(GLenum type, const char* src) {
  GLuint s = gl::glCreateShader(type);
  gl::glShaderSource(s, 1, &src, nullptr);
  gl::glCompileShader(s);
  GLint ok = 0;
  gl::glGetShaderiv(s, GL_COMPILE_STATUS, &ok);
  if (!ok) {
    char log[1024];
    gl::glGetShaderInfoLog(s, sizeof(log), nullptr, log);
    std::fprintf(stderr, "[SVP Shader Error] %s\n", log);
    gl::glDeleteShader(s);
    return 0;
  }
  return s;
}

static GLuint linkProgram(const char* vsrc, const char* fsrc) {
  GLuint vs = compileShader(GL_VERTEX_SHADER, vsrc);
  GLuint fs = compileShader(GL_FRAGMENT_SHADER, fsrc);
  if (!vs || !fs) return 0;
  GLuint p = gl::glCreateProgram();
  gl::glAttachShader(p, vs);
  gl::glAttachShader(p, fs);
  gl::glLinkProgram(p);
  gl::glDeleteShader(vs);
  gl::glDeleteShader(fs);
  GLint ok = 0;
  gl::glGetProgramiv(p, GL_LINK_STATUS, &ok);
  if (!ok) {
    gl::glDeleteProgram(p);
    return 0;
  }
  return p;
}

StageCompositor::~StageCompositor() {
  destroy();
}

static void computeSafeFboSize(int logW, int logH, int& outW, int& outH) {
  GLint maxTex = 4096;
  glGetIntegerv(GL_MAX_TEXTURE_SIZE, &maxTex);
  int capW = std::min(static_cast<int>(maxTex), 7680);
  int capH = std::min(static_cast<int>(maxTex), 4320);
  double sx = (logW > capW) ? (static_cast<double>(capW) / logW) : 1.0;
  double sy = (logH > capH) ? (static_cast<double>(capH) / logH) : 1.0;
  double s = std::min(sx, sy);
  outW = std::clamp(static_cast<int>(std::round(logW * s)), 320, capW);
  outH = std::clamp(static_cast<int>(std::round(logH * s)), 240, capH);
}

bool StageCompositor::init(int stageW, int stageH) {
  logicalW_ = std::clamp(stageW, 320, 15360);
  logicalH_ = std::clamp(stageH, 240, 8640);
  if (!createShaders()) return false;
  createQuad();
  int fw = 1920, fh = 1080;
  computeSafeFboSize(logicalW_, logicalH_, fw, fh);
  ensureFbos(fw, fh);
  return true;
}

void StageCompositor::destroy() {
  if (program_) { gl::glDeleteProgram(program_); program_ = 0; }
  if (fadeProgram_) { gl::glDeleteProgram(fadeProgram_); fadeProgram_ = 0; }
  if (vao_) { gl::glDeleteVertexArrays(1, &vao_); vao_ = 0; }
  if (vbo_) { gl::glDeleteBuffers(1, &vbo_); vbo_ = 0; }
  if (fsVao_) { gl::glDeleteVertexArrays(1, &fsVao_); fsVao_ = 0; }
  if (fsVbo_) { gl::glDeleteBuffers(1, &fsVbo_); fsVbo_ = 0; }
  auto delTarget = [](GLuint& fbo, GLuint& tex) {
    if (fbo) { gl::glDeleteFramebuffers(1, &fbo); fbo = 0; }
    if (tex) { glDeleteTextures(1, &tex); tex = 0; }
  };
  delTarget(stageFbo_, stageTex_);
  delTarget(holdFbo_, holdTex_);
  delTarget(fadeFromFbo_, fadeFromTex_);
  delTarget(presentFbo_, presentTex_);
}

void StageCompositor::resize(int stageW, int stageH, int originX, int originY) {
  originX_ = originX;
  originY_ = originY;
  logicalW_ = std::clamp(stageW, 320, 15360);
  logicalH_ = std::clamp(stageH, 240, 8640);
  int fw = 1920, fh = 1080;
  computeSafeFboSize(logicalW_, logicalH_, fw, fh);
  if (fw == stageW_ && fh == stageH_) return;
  ensureFbos(fw, fh);
}

bool StageCompositor::createShaders() {
  program_ = linkProgram(kLayerVertSrc, kLayerFragSrc);
  fadeProgram_ = linkProgram(kFadeVertSrc, kFadeFragSrc);
  return program_ != 0 && fadeProgram_ != 0;
}

void StageCompositor::createQuad() {
  const float verts[] = {
    -0.5f, -0.5f, 0.0f, 1.0f,
     0.5f, -0.5f, 1.0f, 1.0f,
     0.5f,  0.5f, 1.0f, 0.0f,
    -0.5f, -0.5f, 0.0f, 1.0f,
     0.5f,  0.5f, 1.0f, 0.0f,
    -0.5f,  0.5f, 0.0f, 0.0f,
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

  const float fsVerts[] = {
    -1.0f,  1.0f, 0.0f, 1.0f,
     1.0f,  1.0f, 1.0f, 1.0f,
     1.0f, -1.0f, 1.0f, 0.0f,
    -1.0f,  1.0f, 0.0f, 1.0f,
     1.0f, -1.0f, 1.0f, 0.0f,
    -1.0f, -1.0f, 0.0f, 0.0f,
  };
  gl::glGenVertexArrays(1, &fsVao_);
  gl::glGenBuffers(1, &fsVbo_);
  gl::glBindVertexArray(fsVao_);
  gl::glBindBuffer(GL_ARRAY_BUFFER, fsVbo_);
  gl::glBufferData(GL_ARRAY_BUFFER, sizeof(fsVerts), fsVerts, GL_STATIC_DRAW);
  gl::glEnableVertexAttribArray(0);
  gl::glVertexAttribPointer(0, 2, GL_FLOAT, GL_FALSE, 4 * sizeof(float), reinterpret_cast<void*>(0));
  gl::glEnableVertexAttribArray(1);
  gl::glVertexAttribPointer(1, 2, GL_FLOAT, GL_FALSE, 4 * sizeof(float), reinterpret_cast<void*>(2 * sizeof(float)));
  gl::glBindVertexArray(0);
}

void StageCompositor::ensureFbos(int w, int h) {
  stageW_ = w;
  stageH_ = h;
  auto initTarget = [&](GLuint& fbo, GLuint& tex) {
    if (!fbo) gl::glGenFramebuffers(1, &fbo);
    if (!tex) glGenTextures(1, &tex);
    glBindTexture(GL_TEXTURE_2D, tex);
    glTexImage2D(GL_TEXTURE_2D, 0, GL_RGBA8, w, h, 0, GL_RGBA, GL_UNSIGNED_BYTE, nullptr);
    glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_MIN_FILTER, GL_LINEAR);
    glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_MAG_FILTER, GL_LINEAR);
    glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_WRAP_S, GL_CLAMP_TO_EDGE);
    glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_WRAP_T, GL_CLAMP_TO_EDGE);
    glBindTexture(GL_TEXTURE_2D, 0);

    gl::glBindFramebuffer(GL_FRAMEBUFFER, fbo);
    gl::glFramebufferTexture2D(GL_FRAMEBUFFER, GL_COLOR_ATTACHMENT0, GL_TEXTURE_2D, tex, 0);
    glClearColor(0.0f, 0.0f, 0.0f, 1.0f);
    glClear(GL_COLOR_BUFFER_BIT);
    gl::glBindFramebuffer(GL_FRAMEBUFFER, 0);
  };
  initTarget(stageFbo_, stageTex_);
  initTarget(holdFbo_, holdTex_);
  initTarget(fadeFromFbo_, fadeFromTex_);
  initTarget(presentFbo_, presentTex_);
}

void StageCompositor::beginCrossfade(float durationSec, float nowSec) {
  if (durationSec <= 0.02f || !stageFbo_ || !fadeFromFbo_) {
    fadeActive_ = false;
    fadeArmed_ = false;
    return;
  }
  GLuint srcFbo = fadeActive_ ? presentFbo_ : stageFbo_;
  gl::glBindFramebuffer(GL_READ_FRAMEBUFFER, srcFbo);
  gl::glBindFramebuffer(GL_DRAW_FRAMEBUFFER, fadeFromFbo_);
  gl::glBlitFramebuffer(0, 0, stageW_, stageH_, 0, 0, stageW_, stageH_, GL_COLOR_BUFFER_BIT, GL_NEAREST);
  gl::glBindFramebuffer(GL_FRAMEBUFFER, 0);
  fadeActive_ = true;
  fadeArmed_ = true;
  fadeArmSec_ = nowSec;
  fadeStartSec_ = nowSec;
  fadeDurationSec_ = durationSec;
}

void StageCompositor::renderStage(
  const std::vector<RenderLayerSlot>& slots,
  PatternRenderer& patternRenderer,
  float masterBrightness,
  float timeSec,
  float nowSec
) {
  if (!program_ || !stageFbo_) return;

  gl::glBindFramebuffer(GL_FRAMEBUFFER, stageFbo_);
  glViewport(0, 0, stageW_, stageH_);
  glDisable(GL_SCISSOR_TEST);
  glDisable(GL_DEPTH_TEST);
  glClearColor(0.0f, 0.0f, 0.0f, 1.0f);
  glClear(GL_COLOR_BUFFER_BIT);

  glEnable(GL_BLEND);

  bool hasExpectedVideoSlot = false;
  bool drewAnyVideoSlot = false;

  for (int idx = static_cast<int>(slots.size()) - 1; idx >= 0; --idx) {
    const auto& slot = slots[idx];
    if (!slot.player || slot.player->params.isAudioOnly || !slot.player->params.visible) continue;
    const auto& p = slot.player->params;
    if (p.opacity <= 0.01f) continue;

    GLuint texId = 0;
    int srcW = stageW_, srcH = stageH_;

    if (slot.media && slot.media->kind == MediaKind::Pattern && slot.media->pattern != PatternKind::None) {
      hasExpectedVideoSlot = true;
      // Canonical 16:9 test pattern source so Fit / Fill / Stretch work identically on 1:2 vertical side wings
      constexpr int pw = 1920;
      constexpr int ph = 1080;
      texId = patternRenderer.renderPattern(slot.media->pattern, slot.media->patternParams, pw, ph, timeSec);
      srcW = pw;
      srcH = ph;
      // PatternRenderer switched FBO; re-bind stageFbo_
      gl::glBindFramebuffer(GL_FRAMEBUFFER, stageFbo_);
      glViewport(0, 0, stageW_, stageH_);
      glEnable(GL_BLEND);
    } else if (slot.player->hasMedia()) {
      hasExpectedVideoSlot = true;
      if (slot.player->hasValidFrame() && slot.player->textureId() != 0) {
        texId = slot.player->textureId();
        srcW = slot.player->texWidth();
        srcH = slot.player->texHeight();
      } else {
        continue;
      }
    } else {
      continue;
    }

    drewAnyVideoSlot = true;
    const CellConfig* c = slot.cell;
    ScaleMode sm = (c && c->scaleMode >= 0) ? static_cast<ScaleMode>(c->scaleMode) : p.scaleMode;
    BlendMode bm = (c && c->blendMode >= 0) ? static_cast<BlendMode>(c->blendMode) : p.blendMode;

    // Combine Layer & Cell color / crop / feather / keying
    float bright = (p.brightness / 100.0f) * (c ? (c->color.brightness / 100.0f) : 1.0f);
    float contr  = (p.contrast / 100.0f)   * (c ? (c->color.contrast / 100.0f) : 1.0f);
    float satur  = (p.saturation / 100.0f) * (c ? (c->color.saturation / 100.0f) : 1.0f);
    float gamma  = (c && std::abs(c->color.gamma - 2.2f) > 0.01f) ? c->color.gamma : p.gamma;
    float tempK  = (c && std::abs(c->color.tempKelvin - 6500.0f) > 10.0f) ? c->color.tempKelvin : p.tempKelvin;
    float hueDeg = p.hue + (c ? c->color.hue : 0.0f);
    float rGain  = (p.rgb[0] / 255.0f) * (c ? (c->color.rgb[0] / 255.0f) : 1.0f);
    float gGain  = (p.rgb[1] / 255.0f) * (c ? (c->color.rgb[1] / 255.0f) : 1.0f);
    float bGain  = (p.rgb[2] / 255.0f) * (c ? (c->color.rgb[2] / 255.0f) : 1.0f);

    float cropT = std::clamp((p.cropTop + (c ? c->crop.top : 0.0f)) / 100.0f, 0.0f, 1.0f);
    float cropB = std::clamp((p.cropBottom + (c ? c->crop.bottom : 0.0f)) / 100.0f, 0.0f, 1.0f);
    float cropL = std::clamp((p.cropLeft + (c ? c->crop.left : 0.0f)) / 100.0f, 0.0f, 1.0f);
    float cropR = std::clamp((p.cropRight + (c ? c->crop.right : 0.0f)) / 100.0f, 0.0f, 1.0f);

    float featT = std::clamp((p.featherTop + (c ? c->feather.top : 0.0f)) / 100.0f, 0.0f, 1.0f);
    float featB = std::clamp((p.featherBottom + (c ? c->feather.bottom : 0.0f)) / 100.0f, 0.0f, 1.0f);
    float featL = std::clamp((p.featherLeft + (c ? c->feather.left : 0.0f)) / 100.0f, 0.0f, 1.0f);
    float featR = std::clamp((p.featherRight + (c ? c->feather.right : 0.0f)) / 100.0f, 0.0f, 1.0f);
    bool featAlpha = p.featherAlpha || (c && c->featherAlpha);

    bool keyOn = p.keyEnabled || (c && c->keying.enabled);
    int keyMode = (c && c->keying.enabled) ? c->keying.mode : p.keyMode;
    const float* keyCol = (c && c->keying.enabled) ? c->keying.color : p.keyColor;
    float keyTol = (c && c->keying.enabled) ? c->keying.tolerance : p.keyTolerance;
    float keySoft = (c && c->keying.enabled) ? c->keying.softness : p.keySoftness;

    gl::glBlendEquation(GL_FUNC_ADD);
    switch (bm) {
      case BlendMode::Add:      glBlendFunc(GL_SRC_ALPHA, GL_ONE); break;
      case BlendMode::Multiply: glBlendFunc(GL_DST_COLOR, GL_ONE_MINUS_SRC_ALPHA); break;
      case BlendMode::Screen:   glBlendFunc(GL_SRC_ALPHA, GL_ONE_MINUS_SRC_COLOR); break;
      default:                  glBlendFunc(GL_SRC_ALPHA, GL_ONE_MINUS_SRC_ALPHA); break;
    }

    gl::glUseProgram(program_);
    gl::glBindVertexArray(vao_);
    gl::glActiveTexture(GL_TEXTURE0);
    glBindTexture(GL_TEXTURE_2D, texId);
    gl::glUniform1i(gl::glGetUniformLocation(program_, "uTex"), 0);
    gl::glUniform2f(gl::glGetUniformLocation(program_, "uStageSize"), static_cast<float>(logicalW_), static_cast<float>(logicalH_));
    gl::glUniform1f(gl::glGetUniformLocation(program_, "uMasterBright"), std::clamp(masterBrightness / 100.0f, 0.0f, 1.0f));
    gl::glUniform2f(gl::glGetUniformLocation(program_, "uLayerCenter"), (p.x - static_cast<float>(originX_)) + p.w * 0.5f, (p.y - static_cast<float>(originY_)) + p.h * 0.5f);
    gl::glUniform2f(gl::glGetUniformLocation(program_, "uLayerSize"), p.w, p.h);
    gl::glUniform1f(gl::glGetUniformLocation(program_, "uRotationRad"), p.rotation * 3.1415926535f / 180.0f);
    gl::glUniform2f(gl::glGetUniformLocation(program_, "uSrcSize"), static_cast<float>(srcW), static_cast<float>(srcH));
    gl::glUniform2f(gl::glGetUniformLocation(program_, "uDstSize"), std::max(1.0f, p.w), std::max(1.0f, p.h));
    gl::glUniform1i(gl::glGetUniformLocation(program_, "uScaleMode"), static_cast<int>(sm));

    gl::glUniform1f(gl::glGetUniformLocation(program_, "uOpacity"), std::clamp(p.opacity / 100.0f, 0.0f, 1.0f));
    gl::glUniform1f(gl::glGetUniformLocation(program_, "uBrightness"), bright);
    gl::glUniform1f(gl::glGetUniformLocation(program_, "uContrast"), contr);
    gl::glUniform1f(gl::glGetUniformLocation(program_, "uSaturation"), satur);
    gl::glUniform1f(gl::glGetUniformLocation(program_, "uGamma"), gamma);
    gl::glUniform1f(gl::glGetUniformLocation(program_, "uTempKelvin"), tempK);
    gl::glUniform3f(gl::glGetUniformLocation(program_, "uRgbGain"), rGain, gGain, bGain);
    gl::glUniform1f(gl::glGetUniformLocation(program_, "uHueRad"), hueDeg * 3.1415926535f / 180.0f);

    gl::glUniform4f(gl::glGetUniformLocation(program_, "uCrop"), cropT, cropB, cropL, cropR);
    gl::glUniform4f(gl::glGetUniformLocation(program_, "uFeather"), featT, featB, featL, featR);
    gl::glUniform1i(gl::glGetUniformLocation(program_, "uFeatherAlpha"), featAlpha ? 1 : 0);
    gl::glUniform2f(gl::glGetUniformLocation(program_, "uFlip"), (c && c->flipH) ? 1.0f : 0.0f, (c && c->flipV) ? 1.0f : 0.0f);

    gl::glUniform1i(gl::glGetUniformLocation(program_, "uKeyEnabled"), keyOn ? 1 : 0);
    gl::glUniform1i(gl::glGetUniformLocation(program_, "uKeyMode"), keyMode);
    gl::glUniform3f(gl::glGetUniformLocation(program_, "uKeyColor"), keyCol[0], keyCol[1], keyCol[2]);
    gl::glUniform1f(gl::glGetUniformLocation(program_, "uKeyTol"), keyTol);
    gl::glUniform1f(gl::glGetUniformLocation(program_, "uKeySoft"), keySoft);

    glDrawArrays(GL_TRIANGLES, 0, 6);
  }

  gl::glBindVertexArray(0);
  gl::glUseProgram(0);
  gl::glBindFramebuffer(GL_FRAMEBUFFER, 0);

  // Smooth GPU Crossfade pass — holds fadeFromTex until incoming video's first frame is ready, then fades full duration!
  if (fadeActive_) {
    float fadeClock = (nowSec >= 0.0f) ? nowSec : timeSec;
    if (fadeArmed_) {
      if (!hasExpectedVideoSlot || drewAnyVideoSlot || (fadeClock - fadeArmSec_) >= 0.45f) {
        fadeArmed_ = false;
        fadeStartSec_ = fadeClock;
      }
    }
    float p = fadeArmed_ ? 0.0f : (fadeClock - fadeStartSec_) / std::max(0.01f, fadeDurationSec_);
    if (!fadeArmed_ && (p >= 1.0f || p < 0.0f)) {
      fadeActive_ = false;
    } else {
      gl::glBindFramebuffer(GL_FRAMEBUFFER, presentFbo_);
      glViewport(0, 0, stageW_, stageH_);
      glDisable(GL_BLEND);
      gl::glUseProgram(fadeProgram_);
      gl::glActiveTexture(GL_TEXTURE0);
      glBindTexture(GL_TEXTURE_2D, fadeFromTex_);
      gl::glUniform1i(gl::glGetUniformLocation(fadeProgram_, "uFromTex"), 0);
      gl::glActiveTexture(GL_TEXTURE0 + 1);
      glBindTexture(GL_TEXTURE_2D, stageTex_);
      gl::glUniform1i(gl::glGetUniformLocation(fadeProgram_, "uToTex"), 1);
      gl::glUniform1f(gl::glGetUniformLocation(fadeProgram_, "uMix"), std::clamp(p, 0.0f, 1.0f));
      gl::glBindVertexArray(fsVao_);
      glDrawArrays(GL_TRIANGLES, 0, 6);
      gl::glBindVertexArray(0);
      gl::glUseProgram(0);
      gl::glActiveTexture(GL_TEXTURE0);
      gl::glBindFramebuffer(GL_FRAMEBUFFER, 0);
    }
  }
}

void StageCompositor::captureHoldFrame() {
  if (!stageFbo_ || !holdFbo_) return;
  GLuint srcFbo = fadeActive_ ? presentFbo_ : stageFbo_;
  gl::glBindFramebuffer(GL_READ_FRAMEBUFFER, srcFbo);
  gl::glBindFramebuffer(GL_DRAW_FRAMEBUFFER, holdFbo_);
  gl::glBlitFramebuffer(0, 0, stageW_, stageH_, 0, 0, stageW_, stageH_, GL_COLOR_BUFFER_BIT, GL_NEAREST);
  gl::glBindFramebuffer(GL_FRAMEBUFFER, 0);
}

} // namespace svp

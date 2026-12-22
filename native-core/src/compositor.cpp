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
  // Convert top-left stage pixels to NDC (-1..+1, Y up)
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
uniform float uBrightness;   // 1.0 = 100%
uniform float uContrast;     // 1.0 = 100%
uniform float uSaturation;   // 1.0 = 100%
uniform float uGamma;        // 2.2 standard
uniform float uTempKelvin;   // 2000..10000
uniform vec3 uRgbGain;       // 0..1
uniform float uHueRad;

uniform vec4 uCrop;          // top, bottom, left, right (0..0.45)
uniform vec4 uFeather;       // top, bottom, left, right (0..0.45)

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
    // Warm (<6500K)
    float w = -t;
    return vec3(1.0 + 0.18 * w, 1.0 - 0.04 * w, 1.0 - 0.28 * w);
  } else {
    // Cool (>6500K)
    return vec3(1.0 - 0.22 * t, 1.0 - 0.04 * t, 1.0 + 0.22 * t);
  }
}

void main() {
  // vUv: (0,0) bottom-left, (1,1) top-right
  // Crop check (top = 1 - vUv.y, bottom = vUv.y, left = vUv.x, right = 1 - vUv.x)
  float dTop = 1.0 - vUv.y;
  float dBot = vUv.y;
  float dLeft = vUv.x;
  float dRight = 1.0 - vUv.x;

  if (dTop < uCrop.x || dBot < uCrop.y || dLeft < uCrop.z || dRight < uCrop.w) {
    discard;
  }

  // Aspect ratio scaling
  vec2 uv = vUv;
  float srcAspect = max(0.001, uSrcSize.x / max(1.0, uSrcSize.y));
  float dstAspect = max(0.001, uDstSize.x / max(1.0, uDstSize.y));

  if (uScaleMode == 0) {
    // Fit (letterbox/pillarbox with transparent bars)
    if (srcAspect > dstAspect) {
      float scale = srcAspect / dstAspect;
      uv.y = (uv.y - 0.5) * scale + 0.5;
    } else {
      float scale = dstAspect / srcAspect;
      uv.x = (uv.x - 0.5) * scale + 0.5;
    }
    if (uv.x < 0.0 || uv.x > 1.0 || uv.y < 0.0 || uv.y > 1.0) discard;
  } else if (uScaleMode == 1) {
    // Fill (aspect crop)
    if (srcAspect > dstAspect) {
      float scale = dstAspect / srcAspect;
      uv.x = (uv.x - 0.5) * scale + 0.5;
    } else {
      float scale = srcAspect / dstAspect;
      uv.y = (uv.y - 0.5) * scale + 0.5;
    }
  }

  vec4 col = texture(uTex, uv);

  // Color grading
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

  // Real GPU Keying (Chroma / Luma)
  if (uKeyEnabled != 0) {
    float soft = max(0.002, uKeySoft);
    if (uKeyMode == 0) {
      float dist = distance(col.rgb, uKeyColor);
      float mask = smoothstep(uKeyTol, uKeyTol + soft, dist);
      alpha *= mask;
    } else {
      float l = dot(col.rgb, vec3(0.2126, 0.7152, 0.0722));
      float mask = smoothstep(uKeyTol, uKeyTol + soft, l);
      alpha *= mask;
    }
  }

  // 4-edge smooth feather inside crop region
  float fAlpha = 1.0;
  if (uFeather.x > 0.001) fAlpha *= smoothstep(uCrop.x, uCrop.x + uFeather.x, dTop);
  if (uFeather.y > 0.001) fAlpha *= smoothstep(uCrop.y, uCrop.y + uFeather.y, dBot);
  if (uFeather.z > 0.001) fAlpha *= smoothstep(uCrop.z, uCrop.z + uFeather.z, dLeft);
  if (uFeather.w > 0.001) fAlpha *= smoothstep(uCrop.w, uCrop.w + uFeather.w, dRight);

  alpha *= fAlpha * uOpacity;
  c *= uMasterBright;

  FragColor = vec4(c, clamp(alpha, 0.0, 1.0));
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

StageCompositor::~StageCompositor() {
  destroy();
}

bool StageCompositor::init(int stageW, int stageH) {
  stageW_ = std::clamp(stageW, 320, 4096);
  stageH_ = std::clamp(stageH, 240, 4096);
  if (!createShaders()) return false;
  createQuad();
  ensureFbos(stageW_, stageH_);
  return true;
}

void StageCompositor::destroy() {
  if (program_) { gl::glDeleteProgram(program_); program_ = 0; }
  if (vao_) { gl::glDeleteVertexArrays(1, &vao_); vao_ = 0; }
  if (vbo_) { gl::glDeleteBuffers(1, &vbo_); vbo_ = 0; }
  if (stageFbo_) { gl::glDeleteFramebuffers(1, &stageFbo_); stageFbo_ = 0; }
  if (stageTex_) { glDeleteTextures(1, &stageTex_); stageTex_ = 0; }
  if (holdFbo_) { gl::glDeleteFramebuffers(1, &holdFbo_); holdFbo_ = 0; }
  if (holdTex_) { glDeleteTextures(1, &holdTex_); holdTex_ = 0; }
}

void StageCompositor::resize(int stageW, int stageH) {
  stageW = std::clamp(stageW, 320, 4096);
  stageH = std::clamp(stageH, 240, 4096);
  if (stageW == stageW_ && stageH == stageH_) return;
  ensureFbos(stageW, stageH);
}

bool StageCompositor::createShaders() {
  GLuint vs = compileShader(GL_VERTEX_SHADER, kLayerVertSrc);
  GLuint fs = compileShader(GL_FRAGMENT_SHADER, kLayerFragSrc);
  if (!vs || !fs) return false;
  program_ = gl::glCreateProgram();
  gl::glAttachShader(program_, vs);
  gl::glAttachShader(program_, fs);
  gl::glLinkProgram(program_);
  gl::glDeleteShader(vs);
  gl::glDeleteShader(fs);
  GLint ok = 0;
  gl::glGetProgramiv(program_, GL_LINK_STATUS, &ok);
  if (!ok) {
    char log[1024];
    gl::glGetProgramInfoLog(program_, sizeof(log), nullptr, log);
    std::fprintf(stderr, "[SVP Link Error] %s\n", log);
    gl::glDeleteProgram(program_);
    program_ = 0;
    return false;
  }
  return true;
}

void StageCompositor::createQuad() {
  // Center-origin quad (-0.5..+0.5) with Y-down stage pos and Y-up OpenGL UV
  const float verts[] = {
    // pos.x, pos.y (Y-down in stage space), uv.x, uv.y (Y-up in OpenGL tex)
    -0.5f, -0.5f, 0.0f, 1.0f, // top-left
     0.5f, -0.5f, 1.0f, 1.0f, // top-right
     0.5f,  0.5f, 1.0f, 0.0f, // bottom-right
    -0.5f, -0.5f, 0.0f, 1.0f, // top-left
     0.5f,  0.5f, 1.0f, 0.0f, // bottom-right
    -0.5f,  0.5f, 0.0f, 0.0f, // bottom-left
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
}

void StageCompositor::renderStage(
  const std::vector<std::unique_ptr<LayerPlayer>>& layers,
  float masterBrightness
) {
  if (!program_ || !stageFbo_) return;

  gl::glBindFramebuffer(GL_FRAMEBUFFER, stageFbo_);
  glViewport(0, 0, stageW_, stageH_);
  glDisable(GL_SCISSOR_TEST);
  glDisable(GL_DEPTH_TEST);
  glClearColor(0.0f, 0.0f, 0.0f, 1.0f);
  glClear(GL_COLOR_BUFFER_BIT);

  glEnable(GL_BLEND);
  gl::glUseProgram(program_);
  gl::glBindVertexArray(vao_);
  gl::glActiveTexture(GL_TEXTURE0);
  gl::glUniform1i(gl::glGetUniformLocation(program_, "uTex"), 0);
  gl::glUniform2f(gl::glGetUniformLocation(program_, "uStageSize"), static_cast<float>(stageW_), static_cast<float>(stageH_));
  gl::glUniform1f(gl::glGetUniformLocation(program_, "uMasterBright"), std::clamp(masterBrightness / 100.0f, 0.0f, 1.0f));

  // Render bottom-to-top so Layer 1 (index 0) is ALWAYS on top!
  for (int idx = static_cast<int>(layers.size()) - 1; idx >= 0; --idx) {
    const auto& layer = layers[idx];
    if (!layer || !layer->params.visible || !layer->hasMedia() || !layer->hasValidFrame() || layer->textureId() == 0) {
      continue;
    }
    const auto& p = layer->params;
    if (p.opacity <= 0.01f) continue;

    // Set GPU blend mode
    gl::glBlendEquation(GL_FUNC_ADD);
    switch (p.blendMode) {
      case BlendMode::Add:
        glBlendFunc(GL_SRC_ALPHA, GL_ONE);
        break;
      case BlendMode::Multiply:
        glBlendFunc(GL_DST_COLOR, GL_ONE_MINUS_SRC_ALPHA);
        break;
      case BlendMode::Screen:
        glBlendFunc(GL_SRC_ALPHA, GL_ONE_MINUS_SRC_COLOR);
        break;
      case BlendMode::Normal:
      default:
        glBlendFunc(GL_SRC_ALPHA, GL_ONE_MINUS_SRC_ALPHA);
        break;
    }

    glBindTexture(GL_TEXTURE_2D, layer->textureId());
    gl::glUniform2f(gl::glGetUniformLocation(program_, "uLayerCenter"), p.x + p.w * 0.5f, p.y + p.h * 0.5f);
    gl::glUniform2f(gl::glGetUniformLocation(program_, "uLayerSize"), p.w, p.h);
    gl::glUniform1f(gl::glGetUniformLocation(program_, "uRotationRad"), p.rotation * 3.1415926535f / 180.0f);
    gl::glUniform2f(gl::glGetUniformLocation(program_, "uSrcSize"), static_cast<float>(layer->texWidth()), static_cast<float>(layer->texHeight()));
    gl::glUniform2f(gl::glGetUniformLocation(program_, "uDstSize"), std::max(1.0f, p.w), std::max(1.0f, p.h));
    gl::glUniform1i(gl::glGetUniformLocation(program_, "uScaleMode"), static_cast<int>(p.scaleMode));

    gl::glUniform1f(gl::glGetUniformLocation(program_, "uOpacity"), std::clamp(p.opacity / 100.0f, 0.0f, 1.0f));
    gl::glUniform1f(gl::glGetUniformLocation(program_, "uBrightness"), p.brightness / 100.0f);
    gl::glUniform1f(gl::glGetUniformLocation(program_, "uContrast"), p.contrast / 100.0f);
    gl::glUniform1f(gl::glGetUniformLocation(program_, "uSaturation"), p.saturation / 100.0f);
    gl::glUniform1f(gl::glGetUniformLocation(program_, "uGamma"), p.gamma);
    gl::glUniform1f(gl::glGetUniformLocation(program_, "uTempKelvin"), p.tempKelvin);
    gl::glUniform3f(gl::glGetUniformLocation(program_, "uRgbGain"), p.rgb[0] / 255.0f, p.rgb[1] / 255.0f, p.rgb[2] / 255.0f);
    gl::glUniform1f(gl::glGetUniformLocation(program_, "uHueRad"), p.hue * 3.1415926535f / 180.0f);

    gl::glUniform4f(gl::glGetUniformLocation(program_, "uCrop"), p.cropTop / 100.0f, p.cropBottom / 100.0f, p.cropLeft / 100.0f, p.cropRight / 100.0f);
    gl::glUniform4f(gl::glGetUniformLocation(program_, "uFeather"), p.featherTop / 100.0f, p.featherBottom / 100.0f, p.featherLeft / 100.0f, p.featherRight / 100.0f);

    gl::glUniform1i(gl::glGetUniformLocation(program_, "uKeyEnabled"), p.keyEnabled ? 1 : 0);
    gl::glUniform1i(gl::glGetUniformLocation(program_, "uKeyMode"), p.keyMode);
    gl::glUniform3f(gl::glGetUniformLocation(program_, "uKeyColor"), p.keyColor[0], p.keyColor[1], p.keyColor[2]);
    gl::glUniform1f(gl::glGetUniformLocation(program_, "uKeyTol"), p.keyTolerance);
    gl::glUniform1f(gl::glGetUniformLocation(program_, "uKeySoft"), p.keySoftness);

    glDrawArrays(GL_TRIANGLES, 0, 6);
  }

  gl::glBindVertexArray(0);
  gl::glUseProgram(0);
  gl::glBindFramebuffer(GL_FRAMEBUFFER, 0);
}

void StageCompositor::captureHoldFrame() {
  if (!stageFbo_ || !holdFbo_) return;
  gl::glBindFramebuffer(GL_READ_FRAMEBUFFER, stageFbo_);
  gl::glBindFramebuffer(GL_DRAW_FRAMEBUFFER, holdFbo_);
  gl::glBlitFramebuffer(0, 0, stageW_, stageH_, 0, 0, stageW_, stageH_, GL_COLOR_BUFFER_BIT, GL_NEAREST);
  gl::glBindFramebuffer(GL_FRAMEBUFFER, 0);
}

} // namespace svp

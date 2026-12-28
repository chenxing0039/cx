#include "layer_player.h"
#include <GLFW/glfw3.h>
#include <algorithm>
#include <cmath>
#include <cstdio>

namespace svp {

static void* getGlProcAddress(void* /*ctx*/, const char* name) {
  return reinterpret_cast<void*>(glfwGetProcAddress(name));
}

LayerPlayer::LayerPlayer(const std::string& name, const std::string& id) {
  params.name = name;
  params.id = id.empty() ? name : id;
}

LayerPlayer::~LayerPlayer() {
  destroy();
}

void LayerPlayer::onMpvRenderUpdate(void* ctx) {
  auto* self = static_cast<LayerPlayer*>(ctx);
  if (self) self->needsRender_.store(true, std::memory_order_release);
}

bool LayerPlayer::init() {
  if (!mpv::isLoaded()) return false;
  const auto& a = mpv::api();

  mpv_ = a.create();
  if (!mpv_) return false;

  // Battle-tested multi-layer live stage options: fast GPU profile, native HAP/DXV3/H.264/HEVC, zero transcode, alpha support
  a.set_option_string(mpv_, "profile", "fast");
  a.set_option_string(mpv_, "vo", "libmpv");
  a.set_option_string(mpv_, "hwdec", "auto");
  a.set_option_string(mpv_, "opengl-pbo", "yes");
  a.set_option_string(mpv_, "vd-lavc-dr", "yes");
  a.set_option_string(mpv_, "vd-lavc-fast", "yes");
  a.set_option_string(mpv_, "vd-lavc-threads", "4");
  a.set_option_string(mpv_, "video-timing-offset", "0");
  a.set_option_string(mpv_, "framedrop", "vo");
  a.set_option_string(mpv_, "scale", "bilinear");
  a.set_option_string(mpv_, "cscale", "bilinear");
  a.set_option_string(mpv_, "dither", "no");
  a.set_option_string(mpv_, "correct-downscaling", "no");
  a.set_option_string(mpv_, "linear-downscaling", "no");
  a.set_option_string(mpv_, "sigmoid-upscaling", "no");
  a.set_option_string(mpv_, "hdr-compute-peak", "no");
  a.set_option_string(mpv_, "cache", "yes");
  a.set_option_string(mpv_, "demuxer-max-bytes", "64MiB");
  a.set_option_string(mpv_, "alpha", "yes");
  a.set_option_string(mpv_, "background", "none");
  a.set_option_string(mpv_, "keep-open", "yes");
  a.set_option_string(mpv_, "loop-file", "no");
  a.set_option_string(mpv_, "hr-seek", "yes");
  a.set_option_string(mpv_, "hr-seek-framedrop", "no");
  a.set_option_string(mpv_, "audio-display", "no");
  a.set_option_string(mpv_, "osc", "no");
  a.set_option_string(mpv_, "osd-level", "0");
  a.set_option_string(mpv_, "input-default-bindings", "no");
  a.set_option_string(mpv_, "input-vo-keyboard", "no");
  a.set_option_string(mpv_, "pause", "yes");
  a.set_option_string(mpv_, "mute", "yes");

  if (a.initialize(mpv_) < 0) {
    a.terminate_destroy(mpv_);
    mpv_ = nullptr;
    return false;
  }

  // Zero-lock async property observation (eliminates per-frame mpv_get_property mutex stalls!)
  if (a.observe_property) {
    a.observe_property(mpv_, 1, "time-pos", MPV_FORMAT_DOUBLE);
    a.observe_property(mpv_, 2, "duration", MPV_FORMAT_DOUBLE);
    a.observe_property(mpv_, 3, "eof-reached", MPV_FORMAT_FLAG);
    a.observe_property(mpv_, 4, "dwidth", MPV_FORMAT_INT64);
    a.observe_property(mpv_, 5, "dheight", MPV_FORMAT_INT64);
    a.observe_property(mpv_, 6, "pause", MPV_FORMAT_FLAG);
  }

  mpv_opengl_init_params glInit{};
  glInit.get_proc_address = getGlProcAddress;
  glInit.get_proc_address_ctx = nullptr;

  int adv = 0;
  mpv_render_param rparams[] = {
    { MPV_RENDER_PARAM_API_TYPE, const_cast<char*>("opengl") },
    { MPV_RENDER_PARAM_OPENGL_INIT_PARAMS, &glInit },
    { MPV_RENDER_PARAM_ADVANCED_CONTROL, &adv },
    { MPV_RENDER_PARAM_INVALID, nullptr }
  };

  if (a.render_context_create(&renderCtx_, mpv_, rparams) < 0) {
    a.terminate_destroy(mpv_);
    mpv_ = nullptr;
    return false;
  }

  a.render_context_set_update_callback(renderCtx_, onMpvRenderUpdate, this);
  return true;
}

void LayerPlayer::destroy() {
  if (renderCtx_) {
    mpv::api().render_context_set_update_callback(renderCtx_, nullptr, nullptr);
    mpv::api().render_context_free(renderCtx_);
    renderCtx_ = nullptr;
  }
  if (mpv_) {
    mpv::api().terminate_destroy(mpv_);
    mpv_ = nullptr;
  }
  if (fbo_) {
    gl::glDeleteFramebuffers(1, &fbo_);
    fbo_ = 0;
  }
  if (tex_) {
    glDeleteTextures(1, &tex_);
    tex_ = 0;
  }
  fboW_ = 0;
  fboH_ = 0;
  hasMedia_ = false;
  hasFrame_ = false;
}

void LayerPlayer::ensureFboSize(int w, int h) {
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

bool LayerPlayer::loadFile(const std::string& utf8Path, bool autoPlay) {
  if (!mpv_ || utf8Path.empty()) return false;
  const auto& a = mpv::api();

  filePath_ = utf8Path;
  auto slash = utf8Path.find_last_of("/\\");
  fileName_ = (slash == std::string::npos) ? utf8Path : utf8Path.substr(slash + 1);
  codecName_.clear();
  hwdecCurrent_.clear();
  obsVideoW_ = 0;
  obsVideoH_ = 0;
  timePos_ = 0.0;
  duration_ = 0.0;
  driftSpeedFactor_ = 1.0;
  hasMedia_ = true;
  hasFrame_ = false;
  eofReached_ = false;
  eofReported = false;
  desiredPaused_ = !autoPlay;
  paused_ = !autoPlay;

  int pauseFlag = autoPlay ? 0 : 1;
  a.set_property(mpv_, "pause", MPV_FORMAT_FLAG, &pauseFlag);

  const char* cmd[] = { "loadfile", utf8Path.c_str(), "replace", nullptr };
  a.command_async(mpv_, 0, cmd);
  // Re-assert pause property after queueing loadfile so transitioning from keep-open EOF never stays paused!
  a.set_property(mpv_, "pause", MPV_FORMAT_FLAG, &pauseFlag);
  needsRender_.store(true, std::memory_order_release);
  return true;
}

void LayerPlayer::unload() {
  if (!mpv_) return;
  const char* cmd[] = { "stop", nullptr };
  mpv::api().command_async(mpv_, 0, cmd);
  hasMedia_ = false;
  hasFrame_ = false;
  eofReached_ = false;
  eofReported = false;
  obsVideoW_ = 0;
  obsVideoH_ = 0;
  driftSpeedFactor_ = 1.0;
  filePath_.clear();
  fileName_.clear();
  codecName_.clear();
  hwdecCurrent_.clear();
  timePos_ = 0.0;
  duration_ = 0.0;
  paused_ = true;
  desiredPaused_ = true;
}

void LayerPlayer::setPaused(bool paused) {
  if (!mpv_ || !hasMedia_) return;
  // Never unpause an EOF-holding (keep-open=yes) layer unless it is seeked/reloaded first — prevents end-of-clip twitching!
  if (!paused && eofReached_) return;
  desiredPaused_ = paused;
  paused_ = paused;
  int flag = paused ? 1 : 0;
  mpv::api().set_property(mpv_, "pause", MPV_FORMAT_FLAG, &flag);
}

void LayerPlayer::stopAndReset() {
  if (!mpv_ || !hasMedia_) return;
  seekAbsolute(0.0);
  setPaused(true);
}

void LayerPlayer::seekAbsolute(double seconds, bool fast) {
  if (!mpv_ || !hasMedia_) return;
  if (seconds < 0.0) seconds = 0.0;
  if (duration_ > 0.0 && seconds > duration_) seconds = duration_;
  eofReached_ = false;
  eofReported = false;
  char buf[64];
  std::snprintf(buf, sizeof(buf), "%.3f", seconds);
  const char* flags = fast ? "absolute+keyframes" : "absolute";
  const char* cmd[] = { "seek", buf, flags, nullptr };
  mpv::api().command_async(mpv_, 0, cmd);
  timePos_ = seconds;
  needsRender_.store(true, std::memory_order_release);
}

void LayerPlayer::setAudioDevice(const std::string& deviceName) {
  if (!mpv_) return;
  const char* dev = deviceName.empty() ? "auto" : deviceName.c_str();
  mpv::api().set_property_string(mpv_, "audio-device", dev);
}

std::string LayerPlayer::queryAudioDeviceListJson() const {
  if (!mpv_) return "[]";
  char* raw = mpv::api().get_property_string(mpv_, "audio-device-list");
  if (!raw) return "[]";
  std::string out(raw);
  mpv::api().free_mem(raw);
  return out;
}

void LayerPlayer::syncAudioAndSpeed(float masterVolume, bool extraMute, float cellVol, float cellSpeed, bool cellLoop) {
  if (!mpv_) return;
  const auto& a = mpv::api();

  // Only update mpv properties when values actually change — ZERO per-frame property spam!
  bool shouldMute = params.muted || extraMute || (!params.isAudioOnly && !params.visible) || masterVolume <= 0.01f || params.volume <= 0.01f || cellVol <= 0.01f;
  if (shouldMute != lastAppliedMuted_) {
    int flag = shouldMute ? 1 : 0;
    a.set_property(mpv_, "mute", MPV_FORMAT_FLAG, &flag);
    lastAppliedMuted_ = shouldMute;
  }

  double effVol = std::clamp(
    static_cast<double>(params.volume) * (static_cast<double>(cellVol) / 100.0) * (static_cast<double>(masterVolume) / 100.0),
    0.0, 100.0
  );
  if (std::abs(effVol - lastAppliedVol_) > 0.25) {
    a.set_property(mpv_, "volume", MPV_FORMAT_DOUBLE, &effVol);
    lastAppliedVol_ = effVol;
  }

  double spd = std::clamp(static_cast<double>(params.speed) * static_cast<double>(cellSpeed) * driftSpeedFactor_, 0.1, 4.0);
  if (std::abs(spd - lastAppliedSpeed_) > 0.004) {
    a.set_property(mpv_, "speed", MPV_FORMAT_DOUBLE, &spd);
    lastAppliedSpeed_ = spd;
  }

  bool effLoop = params.loop && cellLoop;
  if (effLoop != lastAppliedLoop_) {
    a.set_property_string(mpv_, "loop-file", effLoop ? "inf" : "no");
    lastAppliedLoop_ = effLoop;
  }
}

void LayerPlayer::updateAndRenderToFbo() {
  if (!mpv_ || !renderCtx_) return;
  const auto& a = mpv::api();

  // Drain mpv event queue non-blockingly (handles async property changes with ZERO cross-thread lock!)
  while (true) {
    mpv_event* ev = a.wait_event(mpv_, 0.0);
    if (!ev || ev->event_id == MPV_EVENT_NONE) break;
    if (ev->event_id == MPV_EVENT_PROPERTY_CHANGE && ev->data) {
      const auto* prop = static_cast<const mpv_event_property*>(ev->data);
      if (prop->data) {
        if (ev->reply_userdata == 1 && prop->format == MPV_FORMAT_DOUBLE) {
          timePos_ = *static_cast<const double*>(prop->data);
        } else if (ev->reply_userdata == 2 && prop->format == MPV_FORMAT_DOUBLE) {
          double d = *static_cast<const double*>(prop->data);
          if (d > 0.0) duration_ = d;
        } else if (ev->reply_userdata == 3 && prop->format == MPV_FORMAT_FLAG) {
          eofReached_ = (*static_cast<const int*>(prop->data) != 0);
          if (eofReached_) driftSpeedFactor_ = 1.0;
        } else if (ev->reply_userdata == 4 && prop->format == MPV_FORMAT_INT64) {
          obsVideoW_ = static_cast<int>(*static_cast<const int64_t*>(prop->data));
        } else if (ev->reply_userdata == 5 && prop->format == MPV_FORMAT_INT64) {
          obsVideoH_ = static_cast<int>(*static_cast<const int64_t*>(prop->data));
        } else if (ev->reply_userdata == 6 && prop->format == MPV_FORMAT_FLAG) {
          paused_ = (*static_cast<const int*>(prop->data) != 0);
        }
      }
    } else if (ev->event_id == MPV_EVENT_FILE_LOADED) {
      if (!desiredPaused_) {
        int zero = 0;
        a.set_property(mpv_, "pause", MPV_FORMAT_FLAG, &zero);
        paused_ = false;
        eofReached_ = false;
      }
      if (char* c = a.get_property_string(mpv_, "video-codec")) {
        codecName_ = c;
        a.free_mem(c);
      }
      if (char* hw = a.get_property_string(mpv_, "hwdec-current")) {
        hwdecCurrent_ = hw;
        a.free_mem(hw);
      }
      needsRender_.store(true, std::memory_order_release);
    } else if (ev->event_id == MPV_EVENT_PLAYBACK_RESTART) {
      needsRender_.store(true, std::memory_order_release);
    }
  }

  // Audio-only layers need zero GPU FBO allocation or OpenGL render pass
  if (!hasMedia_ || params.isAudioOnly) return;

  bool dirty = needsRender_.exchange(false, std::memory_order_acq_rel);
  uint64_t flags = a.render_context_update(renderCtx_);
  if ((flags & MPV_RENDER_UPDATE_FRAME) || dirty) {
    if (obsVideoW_ > 0 && obsVideoH_ > 0) {
      ensureFboSize(obsVideoW_, obsVideoH_);
    } else if (fbo_ == 0) {
      ensureFboSize(1920, 1080);
    }

    mpv_opengl_fbo mFbo{};
    mFbo.fbo = static_cast<int>(fbo_);
    mFbo.w = fboW_;
    mFbo.h = fboH_;
    mFbo.internal_format = GL_RGBA8;

    int flipY = 1; // Flip Y for OpenGL bottom-up FBO texture so 0 deg is upright & non-mirrored
    int blockTarget = 0; // Never block UI/output render loop
    mpv_render_param paramsArr[] = {
      { MPV_RENDER_PARAM_OPENGL_FBO, &mFbo },
      { MPV_RENDER_PARAM_FLIP_Y, &flipY },
      { MPV_RENDER_PARAM_BLOCK_FOR_TARGET_TIME, &blockTarget },
      { MPV_RENDER_PARAM_INVALID, nullptr }
    };

    a.render_context_render(renderCtx_, paramsArr);
    hasFrame_ = true;

    // Reset FBO binding cleanly after mpv touches GL state
    gl::glBindFramebuffer(GL_FRAMEBUFFER, 0);
  }
}

void LayerPlayer::reportSwap() {
  if (!mpv_ || !renderCtx_ || !hasMedia_ || params.isAudioOnly || !hasFrame_) return;
  mpv::api().render_context_report_swap(renderCtx_);
}

} // namespace svp

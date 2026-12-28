#pragma once

#include "gl_loader.h"
#include "mpv_bridge.h"

#include <atomic>
#include <string>

namespace svp {

enum class ScaleMode : int {
  Fit = 0,     // 自适应
  Fill = 1,    // 等比裁切
  Stretch = 2, // 拉伸填满
};

enum class BlendMode : int {
  Normal = 0,
  Add = 1,
  Multiply = 2,
  Screen = 3,
};

struct LayerParams {
  std::string id = "layer_1";
  std::string name = "Layer 1";
  bool isAudioOnly = false;
  bool visible = true;
  bool locked = false;
  bool muted = false;
  bool showLabel = true;
  bool showCoords = true;
  float volume = 100.0f;    // 0..100
  float opacity = 100.0f;   // 0..100
  float speed = 1.0f;       // 0.25..4.0
  bool loop = true;

  // Stage geometry (stage space, default 1920x1080)
  float x = 0.0f;
  float y = 0.0f;
  float w = 1920.0f;
  float h = 1080.0f;
  float rotation = 0.0f;    // -180..180 deg
  ScaleMode scaleMode = ScaleMode::Fit;
  BlendMode blendMode = BlendMode::Normal;

  // Color
  float brightness = 100.0f; // 0..200
  float contrast = 100.0f;   // 0..200
  float saturation = 100.0f; // 0..200
  float gamma = 2.2f;        // 0.4..3.0 (standard 2.2)
  float tempKelvin = 6500.0f;// 2000..10000K
  float rgb[3] = { 255.0f, 255.0f, 255.0f };
  float hue = 0.0f;          // -180..180

  // Crop & Feather (%)
  float cropTop = 0.0f, cropBottom = 0.0f, cropLeft = 0.0f, cropRight = 0.0f;
  float featherTop = 0.0f, featherBottom = 0.0f, featherLeft = 0.0f, featherRight = 0.0f;
  bool featherAlpha = false;

  // GPU Keying
  bool keyEnabled = false;
  int keyMode = 0;           // 0 = Chroma, 1 = Luma
  float keyColor[3] = { 0.0f, 1.0f, 0.0f };
  float keyTolerance = 0.25f;
  float keySoftness = 0.10f;
};

class LayerPlayer {
public:
  explicit LayerPlayer(const std::string& name, const std::string& id = "");
  ~LayerPlayer();

  LayerPlayer(const LayerPlayer&) = delete;
  LayerPlayer& operator=(const LayerPlayer&) = delete;

  bool init();
  void destroy();

  bool loadFile(const std::string& utf8Path, bool autoPlay);
  void unload();

  void setPaused(bool paused);
  void stopAndReset();
  void seekAbsolute(double seconds, bool fast = false);
  void setAudioDevice(const std::string& deviceName);
  std::string queryAudioDeviceListJson() const;

  void syncAudioAndSpeed(float masterVolume, bool extraMute = false, float cellVol = 100.0f, float cellSpeed = 1.0f, bool cellLoop = true);
  void setDriftSpeedFactor(double factor) { driftSpeedFactor_ = factor; }
  void updateAndRenderToFbo();
  void reportSwap();

  GLuint textureId() const { return tex_; }
  int texWidth() const { return fboW_; }
  int texHeight() const { return fboH_; }
  bool hasMedia() const { return hasMedia_; }
  bool hasValidFrame() const { return hasFrame_; }

  double currentTime() const { return timePos_; }
  double duration() const { return duration_; }
  bool isPaused() const { return paused_; }
  bool isEofReached() const { return eofReached_; }
  const std::string& filePath() const { return filePath_; }
  const std::string& fileName() const { return fileName_; }
  const std::string& codecName() const { return codecName_; }
  const std::string& hwdecCurrent() const { return hwdecCurrent_; }

  // Currently loaded media & cue ID (supports per-layer independent single-cell playback)
  std::string activeMediaId;
  std::string activeCueId;
  bool eofReported = false;

  LayerParams params;

private:
  void ensureFboSize(int w, int h);
  static void onMpvRenderUpdate(void* ctx);

  mpv_handle* mpv_ = nullptr;
  mpv_render_context* renderCtx_ = nullptr;
  std::atomic<bool> needsRender_{ false };

  GLuint fbo_ = 0;
  GLuint tex_ = 0;
  int fboW_ = 0;
  int fboH_ = 0;
  int obsVideoW_ = 0;
  int obsVideoH_ = 0;

  bool hasMedia_ = false;
  bool hasFrame_ = false;
  bool paused_ = true;
  bool desiredPaused_ = true;
  bool eofReached_ = false;
  double timePos_ = 0.0;
  double duration_ = 0.0;
  double driftSpeedFactor_ = 1.0;

  // Cached last-applied audio/speed values so we NEVER spam mpv properties every frame
  bool lastAppliedMuted_ = true;
  double lastAppliedVol_ = -1.0;
  double lastAppliedSpeed_ = -1.0;
  bool lastAppliedLoop_ = false;

  std::string filePath_;
  std::string fileName_;
  std::string codecName_;
  std::string hwdecCurrent_;
};

} // namespace svp

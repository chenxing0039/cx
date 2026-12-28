#pragma once

#include <atomic>
#include <cstdint>
#include <mutex>
#include <string>
#include <thread>
#include <vector>

namespace svp {

// Lightweight 127.0.0.1 HTTP MJPEG Preview Streamer (Stage Preview + Silent Preview ONLY)
// Physical extended outputs NEVER touch this — they render 100% native 4K OpenGL VRAM textures!
class PreviewHttpServer {
public:
  PreviewHttpServer() = default;
  ~PreviewHttpServer() { stop(); }

  bool start();
  void stop();
  int port() const { return port_; }

  bool hasStageClients() const { return stageClients_.load() > 0; }
  bool hasPreviewClients() const { return previewClients_.load() > 0; }

  // Feed raw RGB24 pixels (top-down) from GPU preview FBO; JPEG encoding runs on a background thread
  void submitStageRgb(const uint8_t* rgb, int w, int h);
  void submitPreviewRgb(const uint8_t* rgb, int w, int h);
  void setStageJpegQuality(int q) { stageJpegQuality_.store(q < 40 ? 40 : (q > 98 ? 98 : q)); }

private:
  void acceptLoop();
  void clientThread(uintptr_t clientSock);
  void encodeLoop();

  std::atomic<bool> running_{ false };
  std::atomic<int> stageJpegQuality_{ 82 };
  int port_ = 0;
  uintptr_t listenSock_ = ~uintptr_t(0);
  std::thread acceptThread_;
  std::thread encodeThread_;

  std::atomic<int> stageClients_{ 0 };
  std::atomic<int> previewClients_{ 0 };

  // Raw frame staging (main GL thread -> encoder thread)
  std::mutex rawMtx_;
  std::vector<uint8_t> rawStage_;
  int rawStageW_ = 0, rawStageH_ = 0;
  bool rawStageDirty_ = false;

  std::vector<uint8_t> rawPvw_;
  int rawPvwW_ = 0, rawPvwH_ = 0;
  bool rawPvwDirty_ = false;

  // Encoded JPEG buffers (encoder thread -> HTTP client threads)
  std::mutex jpgMtx_;
  std::vector<uint8_t> jpgStage_;
  uint64_t jpgStageSeq_ = 0;
  std::vector<uint8_t> jpgPvw_;
  uint64_t jpgPvwSeq_ = 0;
};

} // namespace svp

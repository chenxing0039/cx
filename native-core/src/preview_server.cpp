#define STB_IMAGE_WRITE_IMPLEMENTATION
#include "stb_image_write.h"

#include "preview_server.h"
#include <chrono>
#include <cstdio>
#include <cstring>

#ifdef _WIN32
#ifndef WIN32_LEAN_AND_MEAN
#define WIN32_LEAN_AND_MEAN
#endif
#include <winsock2.h>
#include <ws2tcpip.h>
using SvpSock = SOCKET;
static constexpr SvpSock kInvalidSock = INVALID_SOCKET;
static inline void closeSvpSock(SvpSock s) { closesocket(s); }
static constexpr int kSendFlags = 0;
#else
#include <csignal>
#include <netinet/in.h>
#include <sys/socket.h>
#include <unistd.h>
using SvpSock = int;
static constexpr SvpSock kInvalidSock = -1;
static inline void closeSvpSock(SvpSock s) { ::close(s); }
#ifdef MSG_NOSIGNAL
static constexpr int kSendFlags = MSG_NOSIGNAL;
#else
static constexpr int kSendFlags = 0;
#endif
#endif

namespace svp {

static void jpgWriteCallback(void* context, void* data, int size) {
  auto* out = static_cast<std::vector<uint8_t>*>(context);
  auto* bytes = static_cast<const uint8_t*>(data);
  out->insert(out->end(), bytes, bytes + size);
}

bool PreviewHttpServer::start() {
#ifdef _WIN32
  WSADATA wsa{};
  WSAStartup(MAKEWORD(2, 2), &wsa);
#else
  std::signal(SIGPIPE, SIG_IGN);
#endif

  SvpSock s = ::socket(AF_INET, SOCK_STREAM, IPPROTO_TCP);
  if (s == kInvalidSock) return false;

  sockaddr_in addr{};
  addr.sin_family = AF_INET;
  addr.sin_addr.s_addr = htonl(INADDR_LOOPBACK);
  addr.sin_port = htons(0); // Ephemeral free port

  if (::bind(s, reinterpret_cast<sockaddr*>(&addr), sizeof(addr)) != 0) {
    closeSvpSock(s);
    return false;
  }

  sockaddr_in bound{};
#ifdef _WIN32
  int boundLen = sizeof(bound);
#else
  socklen_t boundLen = sizeof(bound);
#endif
  ::getsockname(s, reinterpret_cast<sockaddr*>(&bound), &boundLen);
  port_ = ntohs(bound.sin_port);

  if (::listen(s, 8) != 0) {
    closeSvpSock(s);
    return false;
  }

  listenSock_ = static_cast<uintptr_t>(s);
  running_.store(true);
  acceptThread_ = std::thread(&PreviewHttpServer::acceptLoop, this);
  encodeThread_ = std::thread(&PreviewHttpServer::encodeLoop, this);
  return true;
}

void PreviewHttpServer::stop() {
  running_.store(false);
  if (listenSock_ != ~uintptr_t(0)) {
    SvpSock s = static_cast<SvpSock>(listenSock_);
#ifndef _WIN32
    ::shutdown(s, SHUT_RDWR);
#endif
    closeSvpSock(s);
    listenSock_ = ~uintptr_t(0);
  }
  if (acceptThread_.joinable()) acceptThread_.join();
  if (encodeThread_.joinable()) encodeThread_.join();
}

void PreviewHttpServer::submitStageRgb(const uint8_t* rgb, int w, int h) {
  if (!rgb || w <= 0 || h <= 0) return;
  std::lock_guard<std::mutex> lk(rawMtx_);
  size_t sz = static_cast<size_t>(w) * static_cast<size_t>(h) * 3;
  rawStage_.assign(rgb, rgb + sz);
  rawStageW_ = w;
  rawStageH_ = h;
  rawStageDirty_ = true;
}

void PreviewHttpServer::submitPreviewRgb(const uint8_t* rgb, int w, int h) {
  if (!rgb || w <= 0 || h <= 0) return;
  std::lock_guard<std::mutex> lk(rawMtx_);
  size_t sz = static_cast<size_t>(w) * static_cast<size_t>(h) * 3;
  rawPvw_.assign(rgb, rgb + sz);
  rawPvwW_ = w;
  rawPvwH_ = h;
  rawPvwDirty_ = true;
}

void PreviewHttpServer::encodeLoop() {
  std::vector<uint8_t> workRgb;
  std::vector<uint8_t> workJpg;
  workJpg.reserve(128 * 1024);

  while (running_.load()) {
    bool didWork = false;

    // 1. Encode Stage Preview JPEG if dirty
    int sw = 0, sh = 0;
    {
      std::lock_guard<std::mutex> lk(rawMtx_);
      if (rawStageDirty_) {
        workRgb.swap(rawStage_);
        sw = rawStageW_;
        sh = rawStageH_;
        rawStageDirty_ = false;
      }
    }
    if (sw > 0 && sh > 0 && !workRgb.empty()) {
      workJpg.clear();
      stbi_flip_vertically_on_write(1); // OpenGL glReadPixels is bottom-up -> flip to top-down JPEG!
      stbi_write_jpg_to_func(jpgWriteCallback, &workJpg, sw, sh, 3, workRgb.data(), stageJpegQuality_.load());
      {
        std::lock_guard<std::mutex> lk(jpgMtx_);
        jpgStage_.swap(workJpg);
        ++jpgStageSeq_;
      }
      didWork = true;
    }

    // 2. Encode Silent Preview JPEG if dirty
    int pw = 0, ph = 0;
    {
      std::lock_guard<std::mutex> lk(rawMtx_);
      if (rawPvwDirty_) {
        workRgb.swap(rawPvw_);
        pw = rawPvwW_;
        ph = rawPvwH_;
        rawPvwDirty_ = false;
      }
    }
    if (pw > 0 && ph > 0 && !workRgb.empty()) {
      workJpg.clear();
      stbi_flip_vertically_on_write(1);
      stbi_write_jpg_to_func(jpgWriteCallback, &workJpg, pw, ph, 3, workRgb.data(), 90);
      {
        std::lock_guard<std::mutex> lk(jpgMtx_);
        jpgPvw_.swap(workJpg);
        ++jpgPvwSeq_;
      }
      didWork = true;
    }

    if (!didWork) {
      std::this_thread::sleep_for(std::chrono::milliseconds(8));
    }
  }
}

void PreviewHttpServer::acceptLoop() {
  while (running_.load()) {
    SvpSock c = ::accept(static_cast<SvpSock>(listenSock_), nullptr, nullptr);
    if (c == kInvalidSock) {
      if (!running_.load()) break;
      std::this_thread::sleep_for(std::chrono::milliseconds(10));
      continue;
    }
#ifdef SO_NOSIGPIPE
    int one = 1;
    ::setsockopt(c, SOL_SOCKET, SO_NOSIGPIPE, &one, sizeof(one));
#endif
    std::thread(&PreviewHttpServer::clientThread, this, static_cast<uintptr_t>(c)).detach();
  }
}

void PreviewHttpServer::clientThread(uintptr_t clientSock) {
  SvpSock c = static_cast<SvpSock>(clientSock);
  char reqBuf[1024] = { 0 };
  int n = static_cast<int>(::recv(c, reqBuf, sizeof(reqBuf) - 1, 0));
  if (n <= 0) {
    closeSvpSock(c);
    return;
  }

  bool isPreview = (std::strstr(reqBuf, "/preview.mjpeg") != nullptr);
  if (isPreview) ++previewClients_;
  else ++stageClients_;

  const char* hdr =
    "HTTP/1.1 200 OK\r\n"
    "Content-Type: multipart/x-mixed-replace; boundary=svpframe\r\n"
    "Cache-Control: no-cache, no-store, must-revalidate\r\n"
    "Access-Control-Allow-Origin: *\r\n"
    "Connection: close\r\n\r\n";
  ::send(c, hdr, static_cast<int>(std::strlen(hdr)), kSendFlags);

  uint64_t lastSeq = 0;
  std::vector<uint8_t> frameCopy;

  while (running_.load()) {
    uint64_t seq = 0;
    {
      std::lock_guard<std::mutex> lk(jpgMtx_);
      seq = isPreview ? jpgPvwSeq_ : jpgStageSeq_;
      if (seq != lastSeq) {
        frameCopy = isPreview ? jpgPvw_ : jpgStage_;
      }
    }
    if (seq != lastSeq && !frameCopy.empty()) {
      lastSeq = seq;
      char partHdr[128];
      int phLen = std::snprintf(partHdr, sizeof(partHdr),
        "--svpframe\r\nContent-Type: image/jpeg\r\nContent-Length: %zu\r\n\r\n",
        frameCopy.size());
      if (::send(c, partHdr, phLen, kSendFlags) <= 0) break;
      int sent = 0;
      int total = static_cast<int>(frameCopy.size());
      while (sent < total) {
        int r = static_cast<int>(::send(c, reinterpret_cast<const char*>(frameCopy.data() + sent), total - sent, kSendFlags));
        if (r <= 0) { sent = -1; break; }
        sent += r;
      }
      if (sent < 0) break;
      if (::send(c, "\r\n", 2, kSendFlags) <= 0) break;
    } else {
      std::this_thread::sleep_for(std::chrono::milliseconds(10));
    }
  }

  if (isPreview) --previewClients_;
  else --stageClients_;
  closeSvpSock(c);
}

} // namespace svp

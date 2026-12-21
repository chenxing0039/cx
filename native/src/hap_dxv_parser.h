#pragma once

#include <cstdint>
#include <cstring>
#include <fstream>
#include <string>
#include <vector>
#include <algorithm>

namespace svp {

struct MediaProbeResult {
  std::string codec = "UNKNOWN";
  std::string fourcc = "";
  bool hasAlpha = false;
  std::string pipeline = "GPU Hardware Decode";
  uint64_t fileSizeBytes = 0;
  int width = 1920;
  int height = 1080;
  double fps = 60.0;
  double durationSec = 60.0;
};

inline uint32_t readBE32(const uint8_t* p) {
  return (uint32_t(p[0]) << 24) | (uint32_t(p[1]) << 16) | (uint32_t(p[2]) << 8) | uint32_t(p[3]);
}

inline uint16_t readBE16(const uint8_t* p) {
  return (uint16_t(p[0]) << 8) | uint16_t(p[1]);
}

// Fast binary ISO-BMFF / QuickTime MOV FourCC & HAP/DXV3/H.264/HEVC detector
inline MediaProbeResult probeQuickTimeOrMp4(const std::string& filePath) {
  MediaProbeResult res;
  std::ifstream f(filePath, std::ios::binary | std::ios::ate);
  if (!f.is_open()) return res;

  res.fileSizeBytes = static_cast<uint64_t>(f.tellg());
  if (res.fileSizeBytes < 16) return res;

  // Scan first 512KB and last 512KB (covers fast-start MP4 and trailing-moov MOV/HAP files)
  const size_t chunkMax = 512 * 1024;
  std::vector<uint8_t> buf;

  auto scanBuffer = [&](const std::vector<uint8_t>& data) -> bool {
    const size_t n = data.size();
    struct Sig { const char* tag; const char* codec; bool alpha; bool isGpuTex; };
    static const Sig sigs[] = {
      { "HapM", "HAP Q Alpha", true,  true },
      { "Hap5", "HAP Alpha",   true,  true },
      { "HapY", "HAP Q",       false, true },
      { "Hap1", "HAP",         false, true },
      { "Hap7", "HAP R",       true,  true },
      { "DXDI", "DXV3",        true,  true },
      { "DXV3", "DXV3",        true,  true },
      { "ap4h", "ProRes 4444", true,  false },
      { "ap4x", "ProRes 4444", true,  false },
      { "hvc1", "HEVC",        false, false },
      { "hev1", "HEVC",        false, false },
      { "avc1", "H.264",       false, false },
      { "vp09", "VP9",         true,  false }
    };

    for (const auto& s : sigs) {
      const uint8_t* ptr = reinterpret_cast<const uint8_t*>(s.tag);
      auto it = std::search(data.begin(), data.end(), ptr, ptr + 4);
      if (it != data.end()) {
        size_t pos = static_cast<size_t>(std::distance(data.begin(), it));
        res.fourcc = s.tag;
        res.codec = s.codec;
        res.hasAlpha = s.alpha;
#if defined(_WIN32)
        res.pipeline = s.isGpuTex ? "C++ Native -> GPU Compressed Texture (D3D11 BCn)" : "C++ Native -> D3D11VA / NVDEC Hardware Decode";
#elif defined(__APPLE__)
        res.pipeline = s.isGpuTex ? "C++ Native -> GPU Compressed Texture (Metal BCn)" : "C++ Native -> VideoToolbox / Metal Hardware Decode";
#else
        res.pipeline = s.isGpuTex ? "C++ Native -> GPU Compressed Texture (OpenGL/Vulkan BCn)" : "C++ Native -> VAAPI / GPU Hardware Decode";
#endif
        // In QuickTime stsd video sample entry, width/height sit at offset +28/+30 after fourcc
        if (pos + 32 < n) {
          uint16_t w = readBE16(&data[pos + 28]);
          uint16_t h = readBE16(&data[pos + 30]);
          if (w >= 160 && w <= 16384 && h >= 120 && h <= 8640) {
            res.width = w;
            res.height = h;
          }
        }
        return true;
      }
    }
    return false;
  };

  size_t headSize = static_cast<size_t>(std::min<uint64_t>(res.fileSizeBytes, chunkMax));
  buf.resize(headSize);
  f.seekg(0, std::ios::beg);
  f.read(reinterpret_cast<char*>(buf.data()), headSize);
  if (scanBuffer(buf)) return res;

  if (res.fileSizeBytes > chunkMax) {
    size_t tailSize = static_cast<size_t>(std::min<uint64_t>(res.fileSizeBytes, chunkMax));
    buf.resize(tailSize);
    f.seekg(static_cast<std::streamoff>(res.fileSizeBytes - tailSize), std::ios::beg);
    f.read(reinterpret_cast<char*>(buf.data()), tailSize);
    scanBuffer(buf);
  }
  return res;
}

} // namespace svp

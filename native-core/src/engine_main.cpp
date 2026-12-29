#include "gl_loader.h"
#include "mpv_bridge.h"
#include "types.h"
#include "layer_player.h"
#include "test_patterns.h"
#include "compositor.h"
#include "output_manager.h"
#include "hardware_io.h"
#include "preview_server.h"

#include <GLFW/glfw3.h>
#include <nlohmann/json.hpp>

#include <algorithm>
#include <atomic>
#include <chrono>
#include <clocale>
#include <cstdio>
#include <cstring>
#include <iostream>
#include <map>
#include <memory>
#include <mutex>
#include <queue>
#include <string>
#include <thread>
#include <vector>

#ifdef _WIN32
#ifndef WIN32_LEAN_AND_MEAN
#define WIN32_LEAN_AND_MEAN
#endif
#include <windows.h>
#include <mmsystem.h>
#endif

using json = nlohmann::json;
using namespace svp;

namespace {

std::mutex g_stdoutMtx;
void emitJson(const json& j) {
  std::lock_guard<std::mutex> lk(g_stdoutMtx);
  std::string line = j.dump();
  std::fwrite(line.data(), 1, line.size(), stdout);
  std::fputc('\n', stdout);
  std::fflush(stdout);
}

ScaleMode parseScaleMode(const std::string& s) {
  if (s == "fill" || s == "cover") return ScaleMode::Fill;
  if (s == "stretch") return ScaleMode::Stretch;
  return ScaleMode::Fit;
}

BlendMode parseBlendMode(const std::string& s) {
  if (s == "lighter" || s == "add") return BlendMode::Add;
  if (s == "multiply") return BlendMode::Multiply;
  if (s == "screen") return BlendMode::Screen;
  return BlendMode::Normal;
}

PatternKind parsePatternKind(const std::string& s) {
  if (s == "solid" || s == "white") return PatternKind::Solid;
  if (s == "gray" || s == "grayscale") return PatternKind::Grayscale;
  if (s == "bars" || s == "colorbars") return PatternKind::ColorBars;
  if (s == "cross" || s == "crosshair") return PatternKind::Crosshair;
  if (s == "grid" || s == "screenid") return PatternKind::ScreenId;
  if (s == "strobe") return PatternKind::Strobe;
  if (s == "radar") return PatternKind::Radar;
  if (s == "breathe") return PatternKind::Breathe;
  return PatternKind::None;
}

void parseHexColor(const std::string& hex, float out[3]) {
  if (hex.size() == 7 && hex[0] == '#') {
    unsigned int r = 255, g = 255, b = 255;
    if (std::sscanf(hex.c_str() + 1, "%02x%02x%02x", &r, &g, &b) == 3) {
      out[0] = r / 255.0f;
      out[1] = g / 255.0f;
      out[2] = b / 255.0f;
    }
  }
}

void parseColorGrade(const json& j, ColorGrade& c) {
  if (!j.is_object()) return;
  c.brightness = j.value("brightness", 100.0f);
  c.contrast   = j.value("contrast", 100.0f);
  c.saturation = j.value("saturation", 100.0f);
  c.gamma      = j.value("gamma", 2.2f);
  c.tempKelvin = j.value("temp", j.value("tempKelvin", 6500.0f));
  c.hue        = j.value("hue", 0.0f);
  c.rgb[0]     = j.value("r", 255.0f);
  c.rgb[1]     = j.value("g", 255.0f);
  c.rgb[2]     = j.value("b", 255.0f);
}

void parseEdge4(const json& j, Edge4& e) {
  if (!j.is_object()) return;
  e.top    = j.value("top", 0.0f);
  e.bottom = j.value("bottom", 0.0f);
  e.left   = j.value("left", 0.0f);
  e.right  = j.value("right", 0.0f);
}

void parseKeying(const json& j, KeyingParams& k) {
  if (!j.is_object()) return;
  k.enabled = j.value("enabled", false);
  std::string m = j.value("mode", "chroma");
  k.mode = (m == "luma") ? 1 : 0;
  if (j.contains("color") && j["color"].is_string()) parseHexColor(j["color"], k.color);
  k.tolerance = j.value("tolerance", 25.0f) / 100.0f;
  k.softness  = j.value("softness", 10.0f) / 100.0f;
}

struct ReadbackFbo {
  GLuint fbo = 0;
  GLuint tex = 0;
  GLuint pbo[2] = { 0, 0 };
  int pboIdx = 0;
  bool pboPrimed = false;
  int w = 0, h = 0;
  std::vector<uint8_t> rgb;

  void ensure(int nw, int nh) {
    if (fbo && w == nw && h == nh) return;
    if (!fbo) gl::glGenFramebuffers(1, &fbo);
    if (!tex) glGenTextures(1, &tex);
    glBindTexture(GL_TEXTURE_2D, tex);
    glTexImage2D(GL_TEXTURE_2D, 0, GL_RGB8, nw, nh, 0, GL_RGB, GL_UNSIGNED_BYTE, nullptr);
    glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_MIN_FILTER, GL_LINEAR);
    glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_MAG_FILTER, GL_LINEAR);
    glBindTexture(GL_TEXTURE_2D, 0);
    gl::glBindFramebuffer(GL_FRAMEBUFFER, fbo);
    gl::glFramebufferTexture2D(GL_FRAMEBUFFER, GL_COLOR_ATTACHMENT0, GL_TEXTURE_2D, tex, 0);
    gl::glBindFramebuffer(GL_FRAMEBUFFER, 0);
    w = nw; h = nh;
    size_t bytes = static_cast<size_t>(w) * static_cast<size_t>(h) * 3;
    rgb.resize(bytes);
    if (gl::glMapBuffer && gl::glUnmapBuffer) {
      if (!pbo[0]) gl::glGenBuffers(2, pbo);
      for (int i = 0; i < 2; ++i) {
        gl::glBindBuffer(GL_PIXEL_PACK_BUFFER, pbo[i]);
        gl::glBufferData(GL_PIXEL_PACK_BUFFER, static_cast<GLsizeiptr>(bytes), nullptr, GL_STREAM_READ);
      }
      gl::glBindBuffer(GL_PIXEL_PACK_BUFFER, 0);
      pboIdx = 0;
      pboPrimed = false;
    }
  }

  // Zero-stall async DMA readback: kicks off read into pbo[writeIdx], maps previous frame from pbo[readIdx]
  bool readAsync() {
    if (!gl::glMapBuffer || !gl::glUnmapBuffer || !pbo[0]) {
      glPixelStorei(GL_PACK_ALIGNMENT, 1);
      glReadPixels(0, 0, w, h, GL_RGB, GL_UNSIGNED_BYTE, rgb.data());
      return true;
    }
    int writeIdx = pboIdx;
    int readIdx = 1 - pboIdx;
    pboIdx = readIdx;

    glPixelStorei(GL_PACK_ALIGNMENT, 1);
    gl::glBindBuffer(GL_PIXEL_PACK_BUFFER, pbo[writeIdx]);
    glReadPixels(0, 0, w, h, GL_RGB, GL_UNSIGNED_BYTE, nullptr);

    bool gotFrame = false;
    if (pboPrimed) {
      gl::glBindBuffer(GL_PIXEL_PACK_BUFFER, pbo[readIdx]);
      if (void* ptr = gl::glMapBuffer(GL_PIXEL_PACK_BUFFER, GL_READ_ONLY)) {
        std::memcpy(rgb.data(), ptr, rgb.size());
        gl::glUnmapBuffer(GL_PIXEL_PACK_BUFFER);
        gotFrame = true;
      }
    }
    pboPrimed = true;
    gl::glBindBuffer(GL_PIXEL_PACK_BUFFER, 0);
    return gotFrame;
  }

  void destroy() {
    if (pbo[0]) { gl::glDeleteBuffers(2, pbo); pbo[0] = pbo[1] = 0; }
    if (fbo) { gl::glDeleteFramebuffers(1, &fbo); fbo = 0; }
    if (tex) { glDeleteTextures(1, &tex); tex = 0; }
    pboPrimed = false;
  }
};

} // namespace

int main() {
  std::setlocale(LC_NUMERIC, "C");
#ifdef _WIN32
  timeBeginPeriod(1);
#endif

  if (!glfwInit()) {
    emitJson({{"type", "error"}, {"message", "GLFW init failed"}});
    return 1;
  }

  std::string mpvErr;
  if (!mpv::loadLibrary(mpvErr)) {
    emitJson({{"type", "error"}, {"message", mpvErr}});
    glfwTerminate();
    return 1;
  }

  // Hidden 1x1 OpenGL 3.3 master context owning all shared VRAM textures & libmpv decoders
  glfwWindowHint(GLFW_CONTEXT_VERSION_MAJOR, 3);
  glfwWindowHint(GLFW_CONTEXT_VERSION_MINOR, 3);
  glfwWindowHint(GLFW_OPENGL_PROFILE, GLFW_OPENGL_CORE_PROFILE);
#ifdef __APPLE__
  glfwWindowHint(GLFW_OPENGL_FORWARD_COMPAT, GL_TRUE);
#endif
  glfwWindowHint(GLFW_VISIBLE, GLFW_FALSE);

  GLFWwindow* hiddenWin = glfwCreateWindow(64, 64, "SVP Native Engine Host", nullptr, nullptr);
  glfwDefaultWindowHints();
  if (!hiddenWin) {
    emitJson({{"type", "error"}, {"message", "OpenGL 3.3 hidden context failed"}});
    mpv::unloadLibrary();
    glfwTerminate();
    return 1;
  }

  glfwMakeContextCurrent(hiddenWin);
  glfwSwapInterval(0);

  if (!gl::loadFunctions()) {
    emitJson({{"type", "error"}, {"message", "OpenGL 3.3 functions load failed"}});
    glfwDestroyWindow(hiddenWin);
    mpv::unloadLibrary();
    glfwTerminate();
    return 1;
  }

  StageCompositor compositor;
  PatternRenderer patternRenderer;
  OutputManager outputs;
  PreviewHttpServer previewServer;
  MidiInput midi;
  BackupSync backup;
  LtcGenerator ltc;
  AudioPeakMeter peakMeter;

  compositor.init(1920, 1080);
  patternRenderer.init();
  previewServer.start();

  // Dedicated silent preview player
  auto previewPlayer = std::make_unique<LayerPlayer>("Preview", "pvw_silent");
  previewPlayer->params.muted = true;
  previewPlayer->init();

  // Query audio devices via previewPlayer
  json audioDevsJson = json::array();
  try {
    auto parsed = json::parse(previewPlayer->queryAudioDeviceListJson());
    if (parsed.is_array()) audioDevsJson = parsed;
  } catch (...) {}

  json displaysJson = json::array();
  for (const auto& d : outputs.enumerateDisplays()) {
    displaysJson.push_back({
      {"index", d.index}, {"name", d.name}, {"x", d.x}, {"y", d.y},
      {"width", d.width}, {"height", d.height}, {"refreshRate", d.refreshRate}, {"primary", d.primary}
    });
  }

  json midiDevsJson = json::array();
  for (const auto& m : midi.enumerateDevices()) midiDevsJson.push_back(m);

  emitJson({
    {"type", "ready"},
    {"previewPort", previewServer.port()},
    {"displays", displaysJson},
    {"audioDevices", audioDevsJson},
    {"midiDevices", midiDevsJson}
  });

  // Stdin JSON-RPC reader thread
  std::mutex cmdMtx;
  std::queue<json> cmdQueue;
  std::atomic<bool> quitFlag{ false };

  std::thread stdinThread([&]() {
    std::string line;
    while (std::getline(std::cin, line)) {
      if (line.empty()) continue;
      try {
        json j = json::parse(line);
        std::lock_guard<std::mutex> lk(cmdMtx);
        cmdQueue.push(std::move(j));
      } catch (...) {}
    }
    quitFlag.store(true);
  });

  // Runtime engine state
  std::vector<ScreenConfig> screens;
  std::vector<std::unique_ptr<LayerPlayer>> layers;
  std::map<std::string, MediaItem> mediaMap;
  std::map<std::string, CellConfig> cellMap;
  std::string activeCueId;
  std::string activeCueEndAction = "hold";
  std::string soloLayerId; // When non-empty, only this layer plays (single-cell double-click solo)
  bool playbackSync = true;
  std::string playState = "stopped"; // "playing" | "paused" | "stopped"
  bool outputsEnabled = false;
  bool hold = false;
  bool blackout = false;
  float masterBrightness = 100.0f;
  float masterVolume = 100.0f;
  std::string audioDevice = "auto";

  bool previewActive = false;
  std::string previewMediaId;
  std::string previewQuality = "half"; // "full" | "half" | "quarter"

  ReadbackFbo stageReadback;
  ReadbackFbo pvwReadback;
  GLuint stageSrcFbo = 0;
  gl::glGenFramebuffers(1, &stageSrcFbo);
  GLuint pvwSrcFbo = 0;
  gl::glGenFramebuffers(1, &pvwSrcFbo);

  auto findOrCreateLayer = [&](const std::string& id, const std::string& name) -> LayerPlayer* {
    for (auto& lp : layers) {
      if (lp && lp->params.id == id) return lp.get();
    }
    auto lp = std::make_unique<LayerPlayer>(name, id);
    if (lp->init()) {
      lp->setAudioDevice(audioDevice);
      LayerPlayer* ptr = lp.get();
      layers.push_back(std::move(lp));
      return ptr;
    }
    return nullptr;
  };

  auto applyCueToLayers = [&](const std::string& cueId, float fadeSec, bool autoPlay, bool forceReload) {
    if (fadeSec > 0.02f) {
      compositor.beginCrossfade(fadeSec, static_cast<float>(glfwGetTime()));
    }
    activeCueId = cueId;
    bool anyMedia = false;

    for (auto& lp : layers) {
      if (!lp) continue;
      if (!soloLayerId.empty() && lp->params.id != soloLayerId) {
        lp->unload();
        lp->activeMediaId.clear();
        lp->activeCueId.clear();
        continue;
      }
      std::string ck = lp->params.id + "_" + cueId;
      auto cit = cellMap.find(ck);
      if (cit == cellMap.end() || cit->second.mediaId.empty()) {
        lp->unload();
        lp->activeMediaId.clear();
        lp->activeCueId.clear();
        continue;
      }
      const auto& cell = cit->second;
      auto mit = mediaMap.find(cell.mediaId);
      if (mit == mediaMap.end()) {
        lp->unload();
        lp->activeMediaId.clear();
        lp->activeCueId.clear();
        continue;
      }
      const auto& m = mit->second;
      anyMedia = true;
      lp->activeCueId = cueId;
      if (m.kind == MediaKind::Pattern) {
        lp->unload();
        lp->activeMediaId = m.id;
      } else if (!m.path.empty()) {
        if (forceReload || lp->activeMediaId != m.id || !lp->hasMedia()) {
          lp->activeMediaId = m.id;
          lp->eofReported = false;
          lp->loadFile(m.path, autoPlay);
          if (cell.trimIn > 0.05) lp->seekAbsolute(cell.trimIn);
        } else {
          lp->setPaused(!autoPlay);
        }
      }
    }

    if (!anyMedia) playState = "stopped";
    else playState = autoPlay ? "playing" : "paused";
  };

  double lastTime = glfwGetTime();
  double lastTelemetry = lastTime;
  double lastPreviewSubmit = lastTime;
  double fpsSmooth = 60.0;

  while (!quitFlag.load()) {
    glfwPollEvents();
    glfwMakeContextCurrent(hiddenWin);

    double now = glfwGetTime();
    double dt = std::clamp(now - lastTime, 0.0001, 0.1);
    lastTime = now;
    fpsSmooth = fpsSmooth * 0.9 + (1.0 / dt) * 0.1;

    // 1. Process incoming JSON-RPC commands (coalesce rapid seek commands so 4+ layers never stall on scrubber drag!)
    struct PendingSeek { double t = 0.0; bool fast = false; };
    std::unordered_map<std::string, PendingSeek> pendingSeeks;
    while (true) {
      json cmd;
      {
        std::lock_guard<std::mutex> lk(cmdMtx);
        if (cmdQueue.empty()) break;
        cmd = std::move(cmdQueue.front());
        cmdQueue.pop();
      }

      std::string op = cmd.value("cmd", "");
      if (op == "quit") {
        quitFlag.store(true);
        break;
      } else if (op == "sync_scene") {
        int sw = cmd.value("stageW", 1920);
        int sh = cmd.value("stageH", 1080);
        int ox = cmd.value("stageOriginX", 0);
        int oy = cmd.value("stageOriginY", 0);
        compositor.resize(sw, sh, ox, oy);
        masterBrightness = cmd.value("masterBrightness", 100.0f);
        masterVolume = cmd.value("masterVolume", 100.0f);

        // Screens
        if (cmd.contains("screens") && cmd["screens"].is_array()) {
          screens.clear();
          for (const auto& js : cmd["screens"]) {
            ScreenConfig s;
            s.id = js.value("id", "scr_1");
            s.name = js.value("name", "Screen 1");
            s.monitorIndex = js.value("monitorIndex", -1);
            s.x = js.value("x", 0.0f); s.y = js.value("y", 0.0f);
            s.w = js.value("w", 1920.0f); s.h = js.value("h", 1080.0f);
            s.rotation = js.value("rotation", 0.0f);
            if (js.contains("color")) parseColorGrade(js["color"], s.color);
            if (js.contains("feather")) parseEdge4(js["feather"], s.feather);
            screens.push_back(s);
          }
          if (outputsEnabled) outputs.syncWithScreens(hiddenWin, screens, true);
        }

        // Media catalog
        if (cmd.contains("media") && cmd["media"].is_array()) {
          mediaMap.clear();
          for (const auto& jm : cmd["media"]) {
            MediaItem m;
            m.id = jm.value("id", "");
            m.name = jm.value("name", "");
            m.path = jm.value("path", "");
            std::string tp = jm.value("type", "video");
            std::string pat = jm.value("pattern", "");
            if (!pat.empty()) {
              m.kind = MediaKind::Pattern;
              m.pattern = parsePatternKind(pat);
              if (jm.contains("colorA") && jm["colorA"].is_string()) parseHexColor(jm["colorA"], m.patternParams.colorA);
              if (jm.contains("patternParams") && jm["patternParams"].is_object()) {
                const auto& pp = jm["patternParams"];
                m.patternParams.lineThickness = pp.value("lineThickness", 2.0f);
                m.patternParams.safeFrameMargin = pp.value("safeFrameMargin", 10.0f);
                m.patternParams.gridSize = pp.value("gridSize", 128);
                m.patternParams.strobeHz = pp.value("strobeHz", 2.0f);
                m.patternParams.radarMode = pp.value("radarMode", 0);
                m.patternParams.radarSpeed = pp.value("radarSpeed", 0.5f);
                m.patternParams.breatheCount = pp.value("breatheCount", 4);
                m.patternParams.breatheSpeed = pp.value("breatheSpeed", 0.35f);
                if (pp.contains("colorA") && pp["colorA"].is_string()) parseHexColor(pp["colorA"], m.patternParams.colorA);
                if (pp.contains("breatheColors") && pp["breatheColors"].is_array()) {
                  int ci = 0;
                  for (const auto& hc : pp["breatheColors"]) {
                    if (ci < 7 && hc.is_string()) parseHexColor(hc, m.patternParams.breatheColors[ci]);
                    ++ci;
                  }
                }
              }
            } else if (tp == "image") m.kind = MediaKind::Image;
            else if (tp == "audio") m.kind = MediaKind::Audio;
            else m.kind = MediaKind::Video;
            if (!m.id.empty()) mediaMap[m.id] = m;
          }
        }

        // Cells
        if (cmd.contains("cells") && cmd["cells"].is_object()) {
          cellMap.clear();
          for (auto it = cmd["cells"].begin(); it != cmd["cells"].end(); ++it) {
            const auto& jc = it.value();
            CellConfig c;
            c.mediaId = jc.value("mediaId", "");
            c.muted = jc.value("muted", false);
            c.volume = jc.value("volume", 100.0f);
            c.speed = jc.value("speed", 1.0f);
            c.trimIn = jc.value("trimIn", 0.0);
            c.trimOut = jc.value("trimOut", 0.0);
            if (jc.contains("scaleMode") && jc["scaleMode"].is_string()) {
              std::string sm = jc["scaleMode"];
              c.scaleMode = (sm == "inherit") ? -1 : static_cast<int>(parseScaleMode(sm));
            }
            if (jc.contains("blendMode") && jc["blendMode"].is_string()) {
              std::string bm = jc["blendMode"];
              c.blendMode = (bm == "inherit") ? -1 : static_cast<int>(parseBlendMode(bm));
            }
            std::string pm = jc.value("playMode", "loop");
            c.playMode = (pm == "loop") ? PlayEndAction::Loop : PlayEndAction::HoldLast;
            if (jc.contains("color")) parseColorGrade(jc["color"], c.color);
            if (jc.contains("crop")) parseEdge4(jc["crop"], c.crop);
            if (jc.contains("feather")) parseEdge4(jc["feather"], c.feather);
            c.featherAlpha = jc.value("featherAlpha", false);
            c.flipH = jc.value("flipH", false);
            c.flipV = jc.value("flipV", false);
            if (jc.contains("keying")) parseKeying(jc["keying"], c.keying);
            cellMap[it.key()] = c;
          }
        }

        // Layers (preserve exact order from UI!)
        if (cmd.contains("layers") && cmd["layers"].is_array()) {
          std::vector<std::unique_ptr<LayerPlayer>> ordered;
          for (const auto& jl : cmd["layers"]) {
            std::string id = jl.value("id", "");
            std::string name = jl.value("name", "Layer");
            if (id.empty()) continue;

            std::unique_ptr<LayerPlayer> found;
            for (auto& existing : layers) {
              if (existing && existing->params.id == id) { found = std::move(existing); break; }
            }
            if (!found) {
              found = std::make_unique<LayerPlayer>(name, id);
              if (found->init()) found->setAudioDevice(audioDevice);
            }
            auto& p = found->params;
            p.name = name;
            p.isAudioOnly = (jl.value("kind", "video") == "audio");
            p.visible = jl.value("visible", true);
            p.muted = jl.value("muted", false);
            p.volume = jl.value("volume", 100.0f);
            p.opacity = jl.value("opacity", 100.0f);
            p.x = jl.value("x", 0.0f); p.y = jl.value("y", 0.0f);
            p.w = jl.value("w", 1920.0f); p.h = jl.value("h", 1080.0f);
            p.rotation = jl.value("rotation", 0.0f);
            p.scaleMode = parseScaleMode(jl.value("scaleMode", "fit"));
            p.blendMode = parseBlendMode(jl.value("blendMode", "source-over"));
            if (jl.contains("color")) {
              ColorGrade cg; parseColorGrade(jl["color"], cg);
              p.brightness = cg.brightness; p.contrast = cg.contrast; p.saturation = cg.saturation;
              p.gamma = cg.gamma; p.tempKelvin = cg.tempKelvin; p.hue = cg.hue;
              p.rgb[0] = cg.rgb[0]; p.rgb[1] = cg.rgb[1]; p.rgb[2] = cg.rgb[2];
            }
            if (jl.contains("feather")) {
              Edge4 ef; parseEdge4(jl["feather"], ef);
              p.featherTop = ef.top; p.featherBottom = ef.bottom; p.featherLeft = ef.left; p.featherRight = ef.right;
            }
            p.featherAlpha = jl.value("featherAlpha", false);
            if (jl.contains("keying")) {
              KeyingParams kp; parseKeying(jl["keying"], kp);
              p.keyEnabled = kp.enabled; p.keyMode = kp.mode;
              p.keyColor[0] = kp.color[0]; p.keyColor[1] = kp.color[1]; p.keyColor[2] = kp.color[2];
              p.keyTolerance = kp.tolerance; p.keySoftness = kp.softness;
            }
            ordered.push_back(std::move(found));
          }
          layers = std::move(ordered);
        }

        if (cmd.contains("playbackSync") && cmd["playbackSync"].is_boolean()) {
          playbackSync = cmd["playbackSync"].get<bool>();
        }
        if (cmd.contains("activeCueEndAction") && cmd["activeCueEndAction"].is_string()) {
          activeCueEndAction = cmd["activeCueEndAction"];
        }
        // Hot-replace active cell media per layer without disturbing other layers playing independent cells!
        if (playState != "stopped") {
          for (auto& lp : layers) {
            if (!lp || lp->activeCueId.empty()) continue;
            std::string ck = lp->params.id + "_" + lp->activeCueId;
            auto cit = cellMap.find(ck);
            if (cit == cellMap.end() || cit->second.mediaId.empty()) {
              lp->unload();
              lp->activeMediaId.clear();
              lp->activeCueId.clear();
              continue;
            }
            const auto& cell = cit->second;
            auto mit = mediaMap.find(cell.mediaId);
            if (mit == mediaMap.end()) {
              lp->unload();
              lp->activeMediaId.clear();
              lp->activeCueId.clear();
              continue;
            }
            const auto& m = mit->second;
            if (m.kind == MediaKind::Pattern) {
              if (lp->activeMediaId != m.id) {
                lp->unload();
                lp->activeMediaId = m.id;
              }
            } else if (!m.path.empty() && (lp->activeMediaId != m.id || !lp->hasMedia())) {
              lp->activeMediaId = m.id;
              lp->eofReported = false;
              lp->loadFile(m.path, playState == "playing");
              if (cell.trimIn > 0.05) lp->seekAbsolute(cell.trimIn);
            }
          }
        }
      } else if (op == "trigger_cue") {
        std::string cid = cmd.value("cueId", "");
        float fadeSec = cmd.value("fadeSec", 0.5f);
        bool autoPlay = cmd.value("autoPlay", true);
        soloLayerId = cmd.value("soloLayerId", "");
        applyCueToLayers(cid, fadeSec, autoPlay, true);
      } else if (op == "trigger_cell") {
        // Independent single-cell playback: ONLY stops/replaces the target layer; all other layers stay untouched!
        std::string lid = cmd.value("layerId", "");
        std::string cid = cmd.value("cueId", "");
        bool autoPlay = cmd.value("autoPlay", true);
        soloLayerId.clear();
        for (auto& lp : layers) {
          if (!lp || lp->params.id != lid) continue;
          std::string ck = lp->params.id + "_" + cid;
          auto cit = cellMap.find(ck);
          if (cit == cellMap.end() || cit->second.mediaId.empty()) {
            lp->unload();
            lp->activeMediaId.clear();
            lp->activeCueId.clear();
            break;
          }
          const auto& cell = cit->second;
          auto mit = mediaMap.find(cell.mediaId);
          if (mit == mediaMap.end()) {
            lp->unload();
            lp->activeMediaId.clear();
            lp->activeCueId.clear();
            break;
          }
          const auto& m = mit->second;
          lp->activeCueId = cid;
          lp->eofReported = false;
          lp->setDriftSpeedFactor(1.0);
          if (m.kind == MediaKind::Pattern) {
            lp->unload();
            lp->activeMediaId = m.id;
          } else if (!m.path.empty()) {
            lp->activeMediaId = m.id;
            lp->loadFile(m.path, autoPlay);
            if (cell.trimIn > 0.05) lp->seekAbsolute(cell.trimIn);
          }
          playState = autoPlay ? "playing" : "paused";
          break;
        }
      } else if (op == "play") {
        if (playState == "stopped" && !activeCueId.empty()) {
          applyCueToLayers(activeCueId, 0.0f, true, false);
        } else {
          playState = "playing";
          for (auto& lp : layers) if (lp && lp->hasMedia()) lp->setPaused(false);
        }
      } else if (op == "pause") {
        playState = "paused";
        for (auto& lp : layers) if (lp && lp->hasMedia()) lp->setPaused(true);
      } else if (op == "stop") {
        playState = "stopped";
        soloLayerId.clear();
        for (auto& lp : layers) {
          if (lp) {
            lp->unload();
            lp->activeMediaId.clear();
            lp->activeCueId.clear();
          }
        }
      } else if (op == "reset") {
        bool wasPlaying = (playState == "playing");
        for (auto& lp : layers) {
          if (lp && lp->hasMedia()) {
            double startT = 0.0;
            const std::string& lcid = !lp->activeCueId.empty() ? lp->activeCueId : activeCueId;
            if (!lcid.empty()) {
              auto cit = cellMap.find(lp->params.id + "_" + lcid);
              if (cit != cellMap.end() && cit->second.trimIn > 0.05) startT = cit->second.trimIn;
            }
            lp->seekAbsolute(startT, false);
            lp->setPaused(!wasPlaying);
          }
        }
      } else if (op == "seek") {
        std::string lid = cmd.value("layerId", "*");
        double t = cmd.value("time", 0.0);
        bool fast = cmd.value("fast", false);
        pendingSeeks[lid] = { t, fast };
      } else if (op == "hold") {
        bool nh = cmd.value("value", false);
        if (nh && !hold) compositor.captureHoldFrame();
        hold = nh;
      } else if (op == "blackout") {
        blackout = cmd.value("value", false);
      } else if (op == "outputs") {
        outputsEnabled = cmd.value("enabled", false);
        outputs.syncWithScreens(hiddenWin, screens, outputsEnabled);
      } else if (op == "preview") {
        previewActive = cmd.value("active", false);
        previewMediaId = cmd.value("mediaId", "");
        if (!previewActive) {
          previewPlayer->unload();
        } else {
          auto mit = mediaMap.find(previewMediaId);
          if (mit != mediaMap.end() && mit->second.kind != MediaKind::Pattern && !mit->second.path.empty()) {
            previewPlayer->params.muted = true;
            previewPlayer->loadFile(mit->second.path, true);
          } else {
            previewPlayer->unload();
          }
        }
      } else if (op == "set_audio_device") {
        audioDevice = cmd.value("device", "auto");
        for (auto& lp : layers) if (lp) lp->setAudioDevice(audioDevice);
      } else if (op == "set_midi_device") {
        int idx = cmd.value("index", -1);
        if (idx < 0) midi.close();
        else midi.open(idx);
      } else if (op == "ltc") {
        if (cmd.value("action", "") == "start") {
          ltc.start(cmd.value("fps", 25), cmd.value("h", 1), cmd.value("m", 0), cmd.value("s", 0), cmd.value("audio", false));
        } else {
          ltc.stop();
        }
      } else if (op == "backup") {
        backup.configure(static_cast<BackupRole>(cmd.value("role", 0)), cmd.value("ip", "192.168.10.22"), cmd.value("port", 9420));
      } else if (op == "backup_send") {
        backup.sendCommand({ cmd.value("action", ""), cmd.value("pageIndex", 0), cmd.value("cueIndex", 0), cmd.value("flag", 0) });
      } else if (op == "preview_quality") {
        std::string q = cmd.value("quality", "half");
        if (q == "full" || q == "half" || q == "quarter") {
          previewQuality = q;
          int jpgQ = (q == "full") ? 95 : (q == "quarter" ? 68 : 82);
          previewServer.setStageJpegQuality(jpgQ);
        }
      }
    }

    if (quitFlag.load()) break;

    // Apply coalesced seeks once per frame (prevents decoder queue freeze when scrubbing 4+ layers)
    if (!pendingSeeks.empty()) {
      auto allIt = pendingSeeks.find("*");
      for (auto& lp : layers) {
        if (!lp || !lp->hasMedia()) continue;
        auto it = pendingSeeks.find(lp->params.id);
        if (it != pendingSeeks.end()) {
          lp->seekAbsolute(it->second.t, it->second.fast);
        } else if (allIt != pendingSeeks.end()) {
          lp->seekAbsolute(allIt->second.t, allIt->second.fast);
        }
      }
    }

    // 2. Tick LTC, MIDI, Backup UDP
    if (ltc.isRunning()) ltc.tick(dt);
    int note = -1;
    while (midi.popNote(note)) {
      emitJson({{"type", "midi_note"}, {"note", note}});
    }
    SyncCommand scmd;
    while (backup.pollCommand(scmd)) {
      emitJson({{"type", "backup_cmd"}, {"action", scmd.action}, {"pageIndex", scmd.pageIndex}, {"cueIndex", scmd.cueIndex}, {"flag", scmd.flag}});
    }

    // 3. Update every independent LayerPlayer & composite Stage on GPU
    std::vector<RenderLayerSlot> renderSlots;
    renderSlots.reserve(layers.size());
    for (auto& lp : layers) {
      if (!lp) continue;
      const CellConfig* cell = nullptr;
      const MediaItem* media = nullptr;
      if (!lp->activeCueId.empty()) {
        auto cit = cellMap.find(lp->params.id + "_" + lp->activeCueId);
        if (cit != cellMap.end() && !cit->second.mediaId.empty()) {
          cell = &cit->second;
          auto mit = mediaMap.find(cell->mediaId);
          if (mit != mediaMap.end()) media = &mit->second;
        }
      }
      bool isLoop = cell ? (cell->playMode == PlayEndAction::Loop) : false;
      lp->syncAudioAndSpeed(
        masterVolume,
        cell ? cell->muted : false,
        cell ? cell->volume : 100.0f,
        cell ? cell->speed : 1.0f,
        isLoop
      );
      lp->updateAndRenderToFbo();

      // Enforce cell Trim In / Trim Out & detect real EOF cleanly for non-looping cells
      if (playState == "playing" && lp->hasMedia() && cell) {
        double trimIn = std::max(0.0, cell->trimIn);
        double trimOut = cell->trimOut;
        bool hasCustomOut = (trimOut > 0.1 && (lp->duration() <= 0.0 || trimOut < lp->duration() - 0.15));
        if (isLoop) {
          if (hasCustomOut && lp->currentTime() >= trimOut) {
            lp->seekAbsolute(trimIn, false);
          } else if (trimIn > 0.1 && lp->currentTime() < trimIn - 0.2) {
            lp->seekAbsolute(trimIn, false);
          }
        } else if (!lp->eofReported) {
          bool hitTrimOut = hasCustomOut && lp->currentTime() >= trimOut;
          if (hitTrimOut) {
            lp->setPaused(true);
          }
          if (lp->isEofReached() || hitTrimOut) {
            lp->eofReported = true;
            lp->setDriftSpeedFactor(1.0);
            emitJson({
              {"type", "cell_eof"},
              {"layerId", lp->params.id},
              {"cueId", lp->activeCueId}
            });
          }
        }
      }

      if (!lp->activeCueId.empty() && (soloLayerId.empty() || lp->params.id == soloLayerId)) {
        renderSlots.push_back({ lp.get(), cell, media });
      }
    }

    // Multi-layer drift-correction sync ONLY for actively playing, non-EOF layers sharing the same Cue!
    // Never touches finished/holding layers and never forces independently triggered single-cell layers!
    static double lastSyncCheck = 0.0;
    if (playbackSync && playState == "playing" && !hold && (now - lastSyncCheck) >= 0.25) {
      lastSyncCheck = now;
      double refTime = -1.0;
      float refSpeed = 1.0f;
      std::string refId;
      std::string refCueId;
      for (const auto& s : renderSlots) {
        if (s.player && s.player->hasMedia() && !s.player->isPaused() && !s.player->isEofReached() && !s.player->eofReported && s.player->duration() > 1.0) {
          if (!s.player->params.isAudioOnly && !s.player->hasValidFrame()) continue;
          refTime = s.player->currentTime();
          refSpeed = s.cell ? s.cell->speed : 1.0f;
          refId = s.player->params.id;
          refCueId = s.player->activeCueId;
          break;
        }
      }
      if (refTime >= 0.2) {
        for (auto& lp : layers) {
          if (!lp) continue;
          if (lp->params.id == refId || lp->activeCueId != refCueId) {
            lp->setDriftSpeedFactor(1.0);
            continue;
          }
          if (!soloLayerId.empty() && lp->params.id != soloLayerId) {
            lp->setDriftSpeedFactor(1.0);
            continue;
          }
          if (!lp->hasMedia() || lp->isPaused() || lp->isEofReached() || lp->eofReported || lp->duration() <= 1.0) {
            lp->setDriftSpeedFactor(1.0);
            continue;
          }
          if (!lp->params.isAudioOnly && !lp->hasValidFrame()) {
            lp->setDriftSpeedFactor(1.0);
            continue;
          }
          const CellConfig* c = nullptr;
          auto cit = cellMap.find(lp->params.id + "_" + lp->activeCueId);
          if (cit != cellMap.end()) c = &cit->second;
          float sp = c ? c->speed : 1.0f;
          if (std::abs(sp - refSpeed) > 0.01f) {
            lp->setDriftSpeedFactor(1.0);
            continue;
          }
          bool lpIsLoop = c ? (c->playMode == PlayEndAction::Loop) : false;
          double target = refTime;
          if (lpIsLoop) {
            target = std::fmod(refTime, lp->duration());
          } else if (refTime >= lp->duration() - 0.25) {
            // Non-looping follower is near/at its natural end while reference layer is longer: let it finish & hold cleanly!
            lp->setDriftSpeedFactor(1.0);
            continue;
          }
          if (target >= lp->duration() - 0.25 || lp->currentTime() >= lp->duration() - 0.25) {
            lp->setDriftSpeedFactor(1.0);
            continue;
          }
          double signedDrift = target - lp->currentTime();
          double absDrift = std::abs(signedDrift);
          if (absDrift > 0.65 && absDrift < (lp->duration() - 0.40)) {
            lp->setDriftSpeedFactor(1.0);
            lp->seekAbsolute(target);
          } else if (absDrift > 0.045 && absDrift <= 0.65) {
            double nudge = std::clamp(signedDrift * 0.22, -0.045, 0.045);
            lp->setDriftSpeedFactor(1.0 + nudge);
          } else {
            lp->setDriftSpeedFactor(1.0);
          }
        }
      }
    } else if (!playbackSync || playState != "playing" || hold) {
      for (auto& lp : layers) {
        if (lp) lp->setDriftSpeedFactor(1.0);
      }
    }

    if (previewActive && previewPlayer->hasMedia()) {
      previewPlayer->syncAudioAndSpeed(0.0f, true);
      previewPlayer->updateAndRenderToFbo();
    }

    static double patternTimeSec = 0.0;
    if (playState == "playing" && !hold) patternTimeSec += dt;
    else if (playState == "stopped") patternTimeSec = 0.0;

    static const std::vector<RenderLayerSlot> kEmptySlots;
    compositor.renderStage(
      playState == "stopped" ? kEmptySlots : renderSlots,
      patternRenderer,
      masterBrightness,
      static_cast<float>(patternTimeSec),
      static_cast<float>(now)
    );

    // 4. Kick off adaptive preview DMA via ZERO-STALL async PBO readback while hiddenWin is current
    // Physical extended outputs NEVER use this — they always render 100% native full-resolution VRAM textures!
    double previewInterval = (previewQuality == "full") ? 0.033 : (previewQuality == "quarter" ? 0.067 : 0.042);
    if (now - lastPreviewSubmit >= previewInterval) {
      lastPreviewSubmit = now;
      if (previewServer.hasStageClients()) {
        int maxW = (previewQuality == "full") ? 2560 : (previewQuality == "quarter" ? 640 : 1280);
        int maxH = (previewQuality == "full") ? 1440 : (previewQuality == "quarter" ? 360 : 720);
        double logW = static_cast<double>(std::max(1, compositor.logicalWidth()));
        double logH = static_cast<double>(std::max(1, compositor.logicalHeight()));
        double scPrev = std::min(1.0, std::min(static_cast<double>(maxW) / logW, static_cast<double>(maxH) / logH));
        int pw = std::max(64, static_cast<int>(std::round(logW * scPrev)));
        int ph = std::max(64, static_cast<int>(std::round(logH * scPrev)));
        stageReadback.ensure(pw, ph);
        gl::glBindFramebuffer(GL_READ_FRAMEBUFFER, stageSrcFbo);
        gl::glFramebufferTexture2D(GL_READ_FRAMEBUFFER, GL_COLOR_ATTACHMENT0, GL_TEXTURE_2D, compositor.liveTexture(), 0);
        gl::glBindFramebuffer(GL_DRAW_FRAMEBUFFER, stageReadback.fbo);
        gl::glBlitFramebuffer(0, 0, compositor.width(), compositor.height(), 0, 0, pw, ph, GL_COLOR_BUFFER_BIT, GL_LINEAR);
        gl::glBindFramebuffer(GL_READ_FRAMEBUFFER, stageReadback.fbo);
        bool ready = stageReadback.readAsync();
        gl::glBindFramebuffer(GL_FRAMEBUFFER, 0);
        if (ready) previewServer.submitStageRgb(stageReadback.rgb.data(), pw, ph);
      }
      if (previewActive && previewServer.hasPreviewClients()) {
        GLuint pTex = 0;
        int srcW = 640, srcH = 360;
        auto mit = mediaMap.find(previewMediaId);
        if (mit != mediaMap.end() && mit->second.kind == MediaKind::Pattern && mit->second.pattern != PatternKind::None) {
          pTex = patternRenderer.renderPattern(mit->second.pattern, mit->second.patternParams, 480, 270, static_cast<float>(now));
          srcW = 480; srcH = 270;
        } else if (previewPlayer->hasValidFrame() && previewPlayer->textureId() != 0) {
          pTex = previewPlayer->textureId();
          srcW = previewPlayer->texWidth();
          srcH = previewPlayer->texHeight();
        }
        if (pTex != 0) {
          pvwReadback.ensure(480, 270);
          gl::glBindFramebuffer(GL_READ_FRAMEBUFFER, pvwSrcFbo);
          gl::glFramebufferTexture2D(GL_READ_FRAMEBUFFER, GL_COLOR_ATTACHMENT0, GL_TEXTURE_2D, pTex, 0);
          gl::glBindFramebuffer(GL_DRAW_FRAMEBUFFER, pvwReadback.fbo);
          gl::glBlitFramebuffer(0, 0, srcW, srcH, 0, 0, 480, 270, GL_COLOR_BUFFER_BIT, GL_LINEAR);
          gl::glBindFramebuffer(GL_READ_FRAMEBUFFER, pvwReadback.fbo);
          bool ready = pvwReadback.readAsync();
          gl::glBindFramebuffer(GL_FRAMEBUFFER, 0);
          if (ready) previewServer.submitPreviewRgb(pvwReadback.rgb.data(), 480, 270);
        }
      }
    }

    // 5. Present uncompressed shared VRAM texture to ALL physical extended outputs (hardware VSync paced!)
    GLuint outTex = hold ? compositor.holdTexture() : compositor.liveTexture();
    outputs.presentAll(hiddenWin, outTex, compositor.logicalWidth(), compositor.logicalHeight(), screens, blackout || playState == "stopped", compositor.logicalOriginX(), compositor.logicalOriginY());

    // Pace cleanly to 60Hz deadline ONLY when no physical output is active (SwapBuffers VSync paces active outputs!)
    if (outputs.activeCount() == 0) {
      double elapsedFrame = glfwGetTime() - now;
      double remainSec = (1.0 / 60.0) - elapsedFrame;
      if (remainSec > 0.001) {
        std::this_thread::sleep_for(std::chrono::microseconds(static_cast<int>(remainSec * 1000000.0)));
      }
    }

    // Report exact VSync flip heartbeat to every active libmpv render context (critical for smooth 24/25/30/60fps cadence!)
    for (auto& lp : layers) {
      if (lp) lp->reportSwap();
    }
    if (previewActive && previewPlayer->hasMedia()) {
      previewPlayer->reportSwap();
    }

    // 6. Emit lightweight telemetry + real WASAPI VU meter to Electron UI every 50ms
    if (now - lastTelemetry >= 0.05) {
      lastTelemetry = now;
      float vuL = -60.0f, vuR = -60.0f;
      bool vuSig = (playState == "playing") && peakMeter.readDb(vuL, vuR);
      json jLayers = json::object();
      for (const auto& lp : layers) {
        if (!lp) continue;
        jLayers[lp->params.id] = {
          {"t", lp->currentTime()},
          {"d", lp->duration()},
          {"hasMedia", lp->hasMedia()},
          {"cueId", lp->activeCueId},
          {"codec", lp->codecName()},
          {"hw", lp->hwdecCurrent()}
        };
      }
      emitJson({
        {"type", "telemetry"},
        {"fps", fpsSmooth},
        {"playState", playState},
        {"stageW", compositor.logicalWidth()},
        {"stageH", compositor.logicalHeight()},
        {"stageOriginX", compositor.logicalOriginX()},
        {"stageOriginY", compositor.logicalOriginY()},
        {"outputsActive", outputs.activeCount()},
        {"ltc", ltc.formatTimecode()},
        {"ltcRunning", ltc.isRunning()},
        {"vuL", vuL},
        {"vuR", vuR},
        {"vuSignal", vuSig},
        {"backupSent", backup.sentCount()},
        {"backupRecv", backup.recvCount()},
        {"layers", jLayers}
      });
    }
  }

  // Clean shutdown
  if (stageSrcFbo) gl::glDeleteFramebuffers(1, &stageSrcFbo);
  if (pvwSrcFbo) gl::glDeleteFramebuffers(1, &pvwSrcFbo);
  stageReadback.destroy();
  pvwReadback.destroy();
  previewServer.stop();
  ltc.stop();
  midi.close();
  backup.shutdown();
  outputs.closeAll(hiddenWin);
  previewPlayer.reset();
  layers.clear();
  patternRenderer.destroy();
  compositor.destroy();
  glfwDestroyWindow(hiddenWin);
  mpv::unloadLibrary();
  glfwTerminate();
#ifdef _WIN32
  timeEndPeriod(1);
#endif
  if (stdinThread.joinable()) stdinThread.detach();
  return 0;
}

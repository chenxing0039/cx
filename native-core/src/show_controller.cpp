#include "app_state.h"
#include "i18n.h"
#include "win_dialogs.h"
#include <nlohmann/json.hpp>
#include <algorithm>
#include <cstdio>
#include <filesystem>

using json = nlohmann::json;

namespace svp {

static MediaKind guessKindFromExt(const std::string& path) {
  std::string ext = std::filesystem::u8path(path).extension().string();
  std::transform(ext.begin(), ext.end(), ext.begin(), [](unsigned char c) { return static_cast<char>(std::tolower(c)); });
  if (ext == ".png" || ext == ".jpg" || ext == ".jpeg" || ext == ".webp" || ext == ".bmp") return MediaKind::Image;
  if (ext == ".wav" || ext == ".mp3" || ext == ".flac" || ext == ".aac" || ext == ".ogg") return MediaKind::Audio;
  return MediaKind::Video;
}

void ShowApp::initNewProject() {
  outputs.closeAll(mainWin);
  outputsEnabled = false;
  hold = false;
  blackout = false;
  playState = PlayState::Stopped;
  projectName = "Untitled Show";
  projectPath.clear();
  dirty = false;

  screens.clear(); // Default: 0 screens on new project per user spec (user clicks "+ 添加屏幕")
  layers.clear();
  for (int i = 1; i <= 3; ++i) {
    auto lp = std::make_unique<LayerPlayer>("Layer " + std::to_string(i), "layer_" + std::to_string(i));
    lp->params.w = static_cast<float>(compositor.width());
    lp->params.h = static_cast<float>(compositor.height());
    if (lp->init()) {
      lp->setAudioDevice(audioDevice);
      layers.push_back(std::move(lp));
    }
  }

  populateBuiltinMedia(folders, media);
  activeFolderId = "folder_builtin";

  pages.clear();
  pages.push_back(createDefaultPage(1));
  activePageIdx = 0;
  activeCueIdx = 0;
  selectedScreenIdx = -1;
  selectedLayerIdx = 0;
  selectedCueIdx = 0;
  selectedCellKey.clear();
  selectedMediaId.clear();
  selectTarget = SelectTarget::Layer;

  previewActive = false;
  previewMediaId.clear();
  if (previewPlayer) previewPlayer->unload();

  refreshAudioDevices();
}

void ShowApp::refreshAudioDevices() {
  audioDevices.clear();
  audioDevices.emplace_back("auto", "系统默认输出设备 (Auto)");
  if (layers.empty()) return;
  try {
    std::string raw = layers[0]->queryAudioDeviceListJson();
    auto arr = json::parse(raw);
    if (arr.is_array()) {
      for (const auto& item : arr) {
        std::string name = item.value("name", "");
        std::string desc = item.value("description", name);
        if (!name.empty() && name != "auto") {
          audioDevices.emplace_back(name, desc);
        }
      }
    }
  } catch (...) {}
}

void ShowApp::applyAudioDeviceToAll() {
  for (auto& l : layers) {
    if (l) l->setAudioDevice(audioDevice);
  }
}

void ShowApp::triggerCue(int cueIdx, bool autoPlay, bool fromSync) {
  auto& pg = curPage();
  if (cueIdx < 0 || cueIdx >= static_cast<int>(pg.cues.size())) return;

  const auto& targetCue = pg.cues[cueIdx];
  // Smooth GPU Crossfade (default 0.5s) from outgoing frame to incoming Cue!
  if (targetCue.fadeIn > 0.02f) {
    compositor.beginCrossfade(targetCue.fadeIn, nowSec);
  }

  activeCueIdx = cueIdx;
  selectedCueIdx = cueIdx;

  bool anyCellHasMedia = false;
  for (auto& lp : layers) {
    if (!lp) continue;
    std::string ck = cellKey(lp->params.id, targetCue.id);
    auto it = pg.cells.find(ck);
    if (it == pg.cells.end() || it->second.mediaId.empty()) {
      // Empty cell on this layer -> strictly stop & unload so NO stray audio/video ever leaks!
      lp->unload();
      lp->activeMediaId.clear();
      continue;
    }
    const auto& cell = it->second;
    const MediaItem* m = findMedia(cell.mediaId);
    if (!m) {
      lp->unload();
      lp->activeMediaId.clear();
      continue;
    }
    anyCellHasMedia = true;
    lp->activeMediaId = m->id;
    if (m->kind == MediaKind::Pattern) {
      lp->unload();
    } else if (!m->path.empty()) {
      lp->loadFile(m->path, autoPlay);
      if (cell.trimIn > 0.05) lp->seekAbsolute(cell.trimIn);
    }
  }

  // Strict playback rule: switching to an empty Cue stops all playback!
  if (!anyCellHasMedia) {
    playState = PlayState::Stopped;
  } else {
    playState = autoPlay ? PlayState::Playing : PlayState::Paused;
  }

  if (!fromSync) {
    backup.sendCommand({ "go", activePageIdx, activeCueIdx, autoPlay ? 1 : 0 });
  }
}

void ShowApp::setPlayState(PlayState st, bool fromSync) {
  playState = st;
  if (st == PlayState::Stopped) {
    for (auto& lp : layers) {
      if (lp && lp->hasMedia()) lp->stopAndReset();
    }
  } else if (st == PlayState::Paused) {
    for (auto& lp : layers) {
      if (lp && lp->hasMedia()) lp->setPaused(true);
    }
  } else if (st == PlayState::Playing) {
    auto& pg = curPage();
    bool anyLoaded = false;
    for (auto& lp : layers) {
      if (lp && (!lp->activeMediaId.empty() || lp->hasMedia())) anyLoaded = true;
    }
    if (!anyLoaded && activeCueIdx >= 0 && activeCueIdx < static_cast<int>(pg.cues.size())) {
      triggerCue(activeCueIdx, true, fromSync);
      return;
    }
    for (auto& lp : layers) {
      if (lp && lp->hasMedia()) lp->setPaused(false);
    }
  }
  if (!fromSync) {
    const char* act = (st == PlayState::Playing) ? "play" : (st == PlayState::Paused ? "pause" : "stop");
    backup.sendCommand({ act, activePageIdx, activeCueIdx, 0 });
  }
}

void ShowApp::resetCurrentCue() {
  bool wasPlaying = (playState == PlayState::Playing);
  for (auto& lp : layers) {
    if (lp && lp->hasMedia()) {
      lp->seekAbsolute(0.0);
      lp->setPaused(!wasPlaying);
    }
  }
}

void ShowApp::toggleHold(bool fromSync) {
  if (!hold) {
    compositor.captureHoldFrame();
    hold = true;
  } else {
    hold = false;
  }
  if (!fromSync) {
    backup.sendCommand({ "hold", activePageIdx, activeCueIdx, hold ? 1 : 0 });
  }
}

void ShowApp::toggleBlackout(bool fromSync) {
  blackout = !blackout;
  if (!fromSync) {
    backup.sendCommand({ "blackout", activePageIdx, activeCueIdx, blackout ? 1 : 0 });
  }
}

void ShowApp::importMediaFiles(const std::vector<std::string>& paths, const std::string& targetFolderId) {
  if (paths.empty()) return;
  std::string fid = targetFolderId;
  if (fid.empty() || fid == "folder_builtin") {
    // Auto-create a user folder if importing while built-in folder is selected
    bool foundUser = false;
    for (const auto& f : folders) {
      if (!f.builtin) { fid = f.id; foundUser = true; break; }
    }
    if (!foundUser) {
      MediaFolder nf;
      nf.id = genId("folder");
      nf.name = "媒体素材";
      nf.builtin = false;
      folders.push_back(nf);
      fid = nf.id;
    }
  }
  activeFolderId = fid;

  for (const auto& p : paths) {
    if (p.empty()) continue;
    MediaItem m;
    m.id = genId("media");
    m.folderId = fid;
    m.path = p;
    auto u8name = std::filesystem::u8path(p).filename().u8string();
    m.name = std::string(reinterpret_cast<const char*>(u8name.data()), u8name.size());
    m.kind = guessKindFromExt(p);
    std::string ext = std::filesystem::u8path(p).extension().string();
    std::transform(ext.begin(), ext.end(), ext.begin(), [](unsigned char c) { return static_cast<char>(std::toupper(c)); });
    if (!ext.empty() && ext[0] == '.') ext.erase(ext.begin());
    m.codec = ext.empty() ? "MEDIA" : ext;
    m.builtin = false;
    media.push_back(m);
  }
  dirty = true;
}

void ShowApp::importMediaFolder(const std::string& dirPath) {
  if (dirPath.empty()) return;
  auto files = scanMediaDirectory(dirPath);
  MediaFolder nf;
  nf.id = genId("folder");
  auto u8name = std::filesystem::u8path(dirPath).filename().u8string();
  nf.name = std::string(reinterpret_cast<const char*>(u8name.data()), u8name.size());
  if (nf.name.empty()) nf.name = "导入文件夹";
  nf.builtin = false;
  folders.push_back(nf);
  importMediaFiles(files, nf.id);
}

void ShowApp::triggerSilentPreviewCell(const std::string& mediaId, const std::string& label) {
  const MediaItem* m = findMedia(mediaId);
  if (!m) return;
  showPreviewPanel = true;
  previewActive = true;
  previewMediaId = mediaId;
  previewLabel = label;
  if (previewPlayer) {
    previewPlayer->params.muted = true; // ALWAYS 100% SILENT!
    if (m->kind == MediaKind::Pattern) {
      previewPlayer->unload();
    } else if (!m->path.empty()) {
      previewPlayer->loadFile(m->path, true);
    }
  }
}

void ShowApp::triggerSilentPreviewCue(int cueIdx) {
  auto& pg = curPage();
  if (cueIdx < 0 || cueIdx >= static_cast<int>(pg.cues.size())) return;
  const auto& cue = pg.cues[cueIdx];
  // Find first non-empty video/pattern cell in this Cue for silent preview
  for (const auto& lp : layers) {
    if (!lp || lp->params.isAudioOnly) continue;
    auto it = pg.cells.find(cellKey(lp->params.id, cue.id));
    if (it != pg.cells.end() && !it->second.mediaId.empty()) {
      triggerSilentPreviewCell(it->second.mediaId, cue.title + (cue.name.empty() ? "" : (" · " + cue.name)));
      return;
    }
  }
}

ProjectSnapshot ShowApp::makeSnapshot() const {
  ProjectSnapshot s;
  s.projectName = projectName;
  s.stageWidth = compositor.width();
  s.stageHeight = compositor.height();
  s.theme = theme;
  s.lang = lang;
  s.autosaveMin = autosaveMin;
  s.hotkeyRequireAlt = hotkeyRequireAlt;
  s.audioDevice = audioDevice;
  s.screens = screens;
  for (const auto& lp : layers) {
    if (lp) s.layerParams.push_back(lp->params);
  }
  s.folders = folders;
  s.media = media;
  s.pages = pages;
  s.activePageIdx = activePageIdx;
  s.activeCueIdx = activeCueIdx;
  return s;
}

void ShowApp::applySnapshot(const ProjectSnapshot& snap) {
  outputs.closeAll(mainWin);
  outputsEnabled = false;
  hold = false;
  blackout = false;
  playState = PlayState::Stopped;

  projectName = snap.projectName;
  compositor.resize(snap.stageWidth, snap.stageHeight);
  theme = snap.theme;
  palette = applyTheme(theme);
  lang = snap.lang;
  I18n::setLang(lang);
  autosaveMin = snap.autosaveMin;
  hotkeyRequireAlt = snap.hotkeyRequireAlt;
  audioDevice = snap.audioDevice;

  screens = snap.screens;
  layers.clear();
  for (const auto& lpCfg : snap.layerParams) {
    auto lp = std::make_unique<LayerPlayer>(lpCfg.name, lpCfg.id);
    lp->params = lpCfg;
    if (lp->init()) {
      lp->setAudioDevice(audioDevice);
      layers.push_back(std::move(lp));
    }
  }
  if (layers.empty()) {
    for (int i = 1; i <= 3; ++i) {
      auto lp = std::make_unique<LayerPlayer>("Layer " + std::to_string(i), "layer_" + std::to_string(i));
      if (lp->init()) layers.push_back(std::move(lp));
    }
  }

  folders = snap.folders;
  media = snap.media;
  pages = snap.pages;
  if (pages.empty()) pages.push_back(createDefaultPage(1));
  activePageIdx = std::clamp(snap.activePageIdx, 0, static_cast<int>(pages.size()) - 1);
  activeCueIdx = std::clamp(snap.activeCueIdx, 0, static_cast<int>(curPage().cues.size()) - 1);
  selectedLayerIdx = 0;
  selectedScreenIdx = screens.empty() ? -1 : 0;
  dirty = false;
}

} // namespace svp

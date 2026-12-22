#pragma once

#include "types.h"
#include "theme.h"
#include "layer_player.h"
#include "compositor.h"
#include "output_manager.h"
#include "test_patterns.h"
#include "hardware_io.h"
#include "project_io.h"

#include <GLFW/glfw3.h>
#include <algorithm>
#include <memory>
#include <string>
#include <vector>

namespace svp {

enum class SelectTarget : int {
  None = 0,
  Screen = 1,
  Layer = 2,
  Cue = 3,
  Cell = 4,
  Media = 5,
};

enum class PlayState : int {
  Stopped = 0,
  Playing = 1,
  Paused = 2,
};

struct ShowApp {
  GLFWwindow* mainWin = nullptr;
  StageCompositor compositor;
  PatternRenderer patternRenderer;
  OutputManager outputs;
  MidiInput midi;
  BackupSync backup;
  LtcGenerator ltc;

  // Dedicated SILENT Preview player (only active when user clicks eye icon on a Cue or Cell!)
  std::unique_ptr<LayerPlayer> previewPlayer;
  bool previewActive = false;
  std::string previewLabel;
  std::string previewMediaId; // For pattern or single file preview

  // Project data
  std::string projectName = "Untitled Show";
  std::string projectPath;
  bool dirty = false;

  std::vector<ScreenConfig> screens;
  std::vector<std::unique_ptr<LayerPlayer>> layers;
  std::vector<MediaFolder> folders;
  std::vector<MediaItem> media;
  std::vector<RunShowPage> pages;
  int activePageIdx = 0;
  int activeCueIdx = 0;

  // Playback state
  PlayState playState = PlayState::Stopped;
  bool outputsEnabled = false;
  bool hold = false;
  bool blackout = false;
  bool showLock = false;
  bool syncSeek = true;
  float masterBrightness = 100.0f;
  float masterVolume = 100.0f;

  // Selection state
  SelectTarget selectTarget = SelectTarget::Layer;
  int selectedScreenIdx = -1;
  int selectedLayerIdx = 0;
  int selectedCueIdx = 0;
  std::string selectedCellKey;
  std::string selectedMediaId;
  std::string activeFolderId = "folder_builtin";

  // Stage interaction
  int stageMode = 1; // 0 = Screen mode, 1 = Layer mode
  bool layerAspectLock = false;
  float stageZoom = 1.0f;
  float stagePanX = 0.0f;
  float stagePanY = 0.0f;
  bool draggingStageObj = false;
  int dragHandle = 0; // 0=move, 1=TL, 2=TR, 3=BR, 4=BL

  // Countdown timer in top bar (movable horizontal offset)
  float countdownOffsetX = 0.0f;
  double countdownSec = 300.0;
  bool countdownRunning = false;

  // View toggles (user can toggle right panels & preview panel from View menu)
  bool showRightPanel = true;
  bool showTabInspector = true;
  bool showTabCueList = true;
  bool showTabStatus = true;
  bool showPreviewPanel = false;
  int rightTab = 0; // 0=Inspector, 1=CueList Pro, 2=Playback Status

  // Preferences (100% REAL!)
  ThemeId theme = ThemeId::StudioDark;
  ThemePalette palette{};
  LangId lang = LangId::ZhCN;
  int autosaveMin = 5;
  double lastAutosaveSec = 0.0;
  bool hotkeyRequireAlt = true;
  std::string audioDevice = "auto";
  std::vector<std::pair<std::string, std::string>> audioDevices; // (name, desc)

  // Clipboard (Ctrl+C / Ctrl+V for Cell or Cue)
  bool hasCopiedCell = false;
  CellConfig copiedCell;
  bool hasCopiedCue = false;
  CueConfig copiedCue;
  std::map<std::string, CellConfig> copiedCueCells; // layerId -> CellConfig

  // Modals & Popups
  bool openPrefsModal = false;
  bool openTcModal = false;
  bool openBackupModal = false;
  bool openQuitConfirm = false;
  bool forceQuit = false;
  bool openRenameFolderModal = false;
  std::string renameFolderId;
  char renameBuf[128] = { 0 };
  char searchMediaBuf[128] = { 0 };
  char searchCueBuf[128] = { 0 };
  char backupIpBuf[64] = "192.168.10.22";
  int backupPort = 9420;
  int ltcFps = 25;
  int ltcStartH = 1, ltcStartM = 0, ltcStartS = 0;
  bool ltcAudioOut = false;

  // Runtime clock
  float nowSec = 0.0f;
  std::string lastTriggeredTc;
  uint64_t nextId = 100;

  // Helpers
  std::string genId(const std::string& prefix) { return prefix + "_" + std::to_string(++nextId); }
  RunShowPage& curPage() { return pages[std::clamp(activePageIdx, 0, static_cast<int>(pages.size()) - 1)]; }
  const MediaItem* findMedia(const std::string& id) const {
    for (const auto& m : media) if (m.id == id) return &m;
    return nullptr;
  }
  MediaItem* findMediaMut(const std::string& id) {
    for (auto& m : media) if (m.id == id) return &m;
    return nullptr;
  }
  std::string cellKey(const std::string& layerId, const std::string& cueId) const {
    return layerId + "_" + cueId;
  }
  bool isMediaUsed(const std::string& mediaId) const {
    for (const auto& pg : pages) {
      for (const auto& [k, cl] : pg.cells) {
        if (cl.mediaId == mediaId) return true;
      }
    }
    return false;
  }

  // Core show operations (implemented in ui_panels.cpp)
  void initNewProject();
  void refreshAudioDevices();
  void applyAudioDeviceToAll();
  void triggerCue(int cueIdx, bool autoPlay, bool fromSync = false);
  void setPlayState(PlayState st, bool fromSync = false);
  void resetCurrentCue();
  void toggleHold(bool fromSync = false);
  void toggleBlackout(bool fromSync = false);
  void importMediaFiles(const std::vector<std::string>& paths, const std::string& targetFolderId);
  void importMediaFolder(const std::string& dirPath);
  void triggerSilentPreviewCell(const std::string& mediaId, const std::string& label);
  void triggerSilentPreviewCue(int cueIdx);
  ProjectSnapshot makeSnapshot() const;
  void applySnapshot(const ProjectSnapshot& snap);
  void renderConsoleUI();
};

} // namespace svp

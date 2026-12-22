#pragma once

#include "types.h"
#include "layer_player.h"
#include <memory>
#include <string>
#include <vector>

namespace svp {

struct ProjectSnapshot {
  std::string projectName = "Untitled Show";
  int stageWidth = 1920;
  int stageHeight = 1080;
  ThemeId theme = ThemeId::StudioDark;
  LangId lang = LangId::ZhCN;
  int autosaveMin = 5;
  bool hotkeyRequireAlt = true;
  std::string audioDevice = "auto";

  std::vector<ScreenConfig> screens;
  std::vector<LayerParams> layerParams;
  std::vector<MediaFolder> folders;
  std::vector<MediaItem> media;
  std::vector<RunShowPage> pages;
  int activePageIdx = 0;
  int activeCueIdx = 0;
};

// Create default built-in test pattern catalog (NO text overlays, all real GPU shaders)
void populateBuiltinMedia(std::vector<MediaFolder>& folders, std::vector<MediaItem>& media);
RunShowPage createDefaultPage(int pageNumber);

bool saveProjectToFile(const std::string& utf8Path, const ProjectSnapshot& snap, std::string& outErr);
bool loadProjectFromFile(const std::string& utf8Path, ProjectSnapshot& outSnap, std::string& outErr);

} // namespace svp

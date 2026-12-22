#include "app_state.h"
#include "i18n.h"
#include "win_dialogs.h"

#include <imgui.h>
#include <algorithm>
#include <cmath>
#include <cstdio>
#include <cstring>

namespace svp {

namespace {

std::string fmtMS(double sec) {
  if (sec < 0.0) sec = 0.0;
  int total = static_cast<int>(sec);
  int m = total / 60;
  int s = total % 60;
  char buf[32];
  std::snprintf(buf, sizeof(buf), "%02d:%02d", m, s);
  return buf;
}

std::string fmtHMS(double sec) {
  if (sec < 0.0) sec = 0.0;
  int total = static_cast<int>(sec);
  int h = total / 3600;
  int m = (total % 3600) / 60;
  int s = total % 60;
  char buf[32];
  std::snprintf(buf, sizeof(buf), "%02d:%02d:%02d", h, m, s);
  return buf;
}

bool drawColorGradeControls(const char* idPrefix, ColorGrade& c) {
  bool changed = false;
  ImGui::PushID(idPrefix);
  changed |= ImGui::SliderFloat("亮度", &c.brightness, 0.0f, 200.0f, "%.0f%%");
  changed |= ImGui::SliderFloat("对比度", &c.contrast, 0.0f, 200.0f, "%.0f%%");
  changed |= ImGui::SliderFloat("饱和度", &c.saturation, 0.0f, 200.0f, "%.0f%%");
  changed |= ImGui::SliderFloat("伽马", &c.gamma, 0.4f, 3.0f, "%.2f");
  changed |= ImGui::SliderFloat("色温", &c.tempKelvin, 2000.0f, 10000.0f, "%.0f K");
  changed |= ImGui::SliderFloat("色相", &c.hue, -180.0f, 180.0f, "%.0f°");
  changed |= ImGui::SliderFloat("R", &c.rgb[0], 0.0f, 255.0f, "%.0f");
  changed |= ImGui::SliderFloat("G", &c.rgb[1], 0.0f, 255.0f, "%.0f");
  changed |= ImGui::SliderFloat("B", &c.rgb[2], 0.0f, 255.0f, "%.0f");
  if (ImGui::Button("一键恢复", ImVec2(-1, 24))) {
    c = ColorGrade{};
    changed = true;
  }
  ImGui::PopID();
  return changed;
}

bool drawEdge4Controls(const char* idPrefix, Edge4& e, const char* labelPrefix) {
  bool changed = false;
  ImGui::PushID(idPrefix);
  std::string t = std::string(labelPrefix) + "-上";
  std::string b = std::string(labelPrefix) + "-下";
  std::string l = std::string(labelPrefix) + "-左";
  std::string r = std::string(labelPrefix) + "-右";
  changed |= ImGui::SliderFloat(t.c_str(), &e.top, 0.0f, 45.0f, "%.1f%%");
  changed |= ImGui::SliderFloat(b.c_str(), &e.bottom, 0.0f, 45.0f, "%.1f%%");
  changed |= ImGui::SliderFloat(l.c_str(), &e.left, 0.0f, 45.0f, "%.1f%%");
  changed |= ImGui::SliderFloat(r.c_str(), &e.right, 0.0f, 45.0f, "%.1f%%");
  if (ImGui::Button("一键恢复", ImVec2(-1, 22))) {
    e = Edge4{};
    changed = true;
  }
  ImGui::PopID();
  return changed;
}

void drawKeyingControls(const char* idPrefix, KeyingParams& k) {
  ImGui::PushID(idPrefix);
  ImGui::Checkbox("启用抠像", &k.enabled);
  const char* modes[] = { "色键抠像", "亮度抠像" };
  ImGui::Combo("抠像模式", &k.mode, modes, 2);
  if (k.mode == 0) ImGui::ColorEdit3("目标色", k.color);
  ImGui::SliderFloat("容差", &k.tolerance, 0.0f, 1.0f, "%.2f");
  ImGui::SliderFloat("柔和", &k.softness, 0.0f, 0.5f, "%.2f");
  ImGui::PopID();
}

} // namespace

void ShowApp::renderConsoleUI() {
  ImGuiIO& io = ImGui::GetIO();
  int winW = 1, winH = 1;
  glfwGetWindowSize(mainWin, &winW, &winH);

  // ==================== GLOBAL SHORTCUTS ====================
  if (!io.WantTextInput && !openPrefsModal && !openTcModal && !openBackupModal && !openQuitConfirm && !openRenameFolderModal) {
    // Space: Play / Pause
    if (ImGui::IsKeyPressed(ImGuiKey_Space, false)) {
      if (playState == PlayState::Playing) setPlayState(PlayState::Paused);
      else setPlayState(PlayState::Playing);
    }
    // F: Fit selected Layer to active Screen / Stage
    if (ImGui::IsKeyPressed(ImGuiKey_F, false) && selectedLayerIdx >= 0 && selectedLayerIdx < static_cast<int>(layers.size())) {
      auto& lp = layers[selectedLayerIdx]->params;
      if (!lp.locked && !lp.isAudioOnly) {
        if (selectedScreenIdx >= 0 && selectedScreenIdx < static_cast<int>(screens.size())) {
          const auto& sc = screens[selectedScreenIdx];
          lp.x = sc.x; lp.y = sc.y; lp.w = sc.w; lp.h = sc.h;
        } else {
          lp.x = 0; lp.y = 0;
          lp.w = static_cast<float>(compositor.width());
          lp.h = static_cast<float>(compositor.height());
        }
        lp.rotation = 0.0f;
        dirty = true;
      }
    }
    // Up / Down: navigate Cues
    auto& pg = curPage();
    if (!pg.cues.empty()) {
      if (ImGui::IsKeyPressed(ImGuiKey_UpArrow, false)) {
        selectedCueIdx = std::max(0, selectedCueIdx - 1);
      }
      if (ImGui::IsKeyPressed(ImGuiKey_DownArrow, false)) {
        selectedCueIdx = std::min(static_cast<int>(pg.cues.size()) - 1, selectedCueIdx + 1);
      }
      if (ImGui::IsKeyPressed(ImGuiKey_Enter, false) && selectedCueIdx != activeCueIdx) {
        triggerCue(selectedCueIdx, true);
      }
    }
    // Delete key: delete selected user media item
    if (ImGui::IsKeyPressed(ImGuiKey_Delete, false) && selectTarget == SelectTarget::Media && !selectedMediaId.empty()) {
      auto it = std::find_if(media.begin(), media.end(), [&](const MediaItem& m) { return m.id == selectedMediaId && !m.builtin; });
      if (it != media.end()) {
        media.erase(it);
        selectedMediaId.clear();
        dirty = true;
      }
    }
    // Ctrl+C / Ctrl+V for Cell or Cue
    if (io.KeyCtrl && ImGui::IsKeyPressed(ImGuiKey_C, false)) {
      if (selectTarget == SelectTarget::Cell && !selectedCellKey.empty()) {
        auto it = pg.cells.find(selectedCellKey);
        if (it != pg.cells.end()) { copiedCell = it->second; hasCopiedCell = true; }
      } else if (selectedCueIdx >= 0 && selectedCueIdx < static_cast<int>(pg.cues.size())) {
        copiedCue = pg.cues[selectedCueIdx];
        copiedCueCells.clear();
        for (const auto& lp : layers) {
          auto it = pg.cells.find(cellKey(lp->params.id, copiedCue.id));
          if (it != pg.cells.end()) copiedCueCells[lp->params.id] = it->second;
        }
        hasCopiedCue = true;
      }
    }
    if (io.KeyCtrl && ImGui::IsKeyPressed(ImGuiKey_V, false)) {
      if (selectTarget == SelectTarget::Cell && hasCopiedCell && !selectedCellKey.empty()) {
        pg.cells[selectedCellKey] = copiedCell;
        dirty = true;
      } else if (hasCopiedCue && selectedCueIdx >= 0 && selectedCueIdx < static_cast<int>(pg.cues.size())) {
        const std::string targetCueId = pg.cues[selectedCueIdx].id;
        pg.cues[selectedCueIdx].name = copiedCue.name;
        pg.cues[selectedCueIdx].fadeIn = copiedCue.fadeIn;
        pg.cues[selectedCueIdx].fadeOut = copiedCue.fadeOut;
        pg.cues[selectedCueIdx].endAction = copiedCue.endAction;
        for (const auto& [lid, cell] : copiedCueCells) {
          pg.cells[cellKey(lid, targetCueId)] = cell;
        }
        dirty = true;
      }
    }
    // Cue Hotkeys (0-9, A-Z) with optional Alt safety guard
    if (!showLock && (!hotkeyRequireAlt || io.KeyAlt)) {
      for (int ci = 0; ci < static_cast<int>(pg.cues.size()); ++ci) {
        char hk = pg.cues[ci].hotkey;
        if (!hk) continue;
        ImGuiKey k = ImGuiKey_None;
        if (hk >= '0' && hk <= '9') k = static_cast<ImGuiKey>(ImGuiKey_0 + (hk - '0'));
        else if (hk >= 'A' && hk <= 'Z') k = static_cast<ImGuiKey>(ImGuiKey_A + (hk - 'A'));
        if (k != ImGuiKey_None && ImGui::IsKeyPressed(k, false)) {
          triggerCue(ci, true);
          break;
        }
      }
    }
  }

  ImGui::SetNextWindowPos(ImVec2(0, 0));
  ImGui::SetNextWindowSize(ImVec2(static_cast<float>(winW), static_cast<float>(winH)));
  ImGuiWindowFlags rootFlags = ImGuiWindowFlags_NoTitleBar | ImGuiWindowFlags_NoResize | ImGuiWindowFlags_NoMove | ImGuiWindowFlags_NoCollapse | ImGuiWindowFlags_NoBringToFrontOnFocus | ImGuiWindowFlags_MenuBar;
  ImGui::Begin("##SVP3Root", nullptr, rootFlags);

  // ==================== 1. ENLARGED TOP MENU BAR + MOVABLE COUNTDOWN + MASTER ====================
  ImGui::PushStyleVar(ImGuiStyleVar_FramePadding, ImVec2(10, 9));
  if (ImGui::BeginMenuBar()) {
    ImGui::TextColored(palette.accent, "SVP");
    ImGui::SameLine(0, 6);
    ImGui::Text("Stage Visual Player");
    ImGui::SameLine(0, 14);

    if (ImGui::BeginMenu(TR("menu.file"))) {
      if (ImGui::MenuItem(TR("file.new"))) initNewProject();
      if (ImGui::MenuItem(TR("file.open"))) {
        std::string p = openProjectDialog();
        if (!p.empty()) {
          ProjectSnapshot snap;
          std::string err;
          if (loadProjectFromFile(p, snap, err)) {
            applySnapshot(snap);
            projectPath = p;
          }
        }
      }
      if (ImGui::MenuItem(TR("file.save"))) {
        std::string p = projectPath.empty() ? saveProjectDialog(projectName + ".svp") : projectPath;
        if (!p.empty()) {
          std::string err;
          if (saveProjectToFile(p, makeSnapshot(), err)) { projectPath = p; dirty = false; }
        }
      }
      if (ImGui::MenuItem(TR("file.saveas"))) {
        std::string p = saveProjectDialog(projectName + ".svp");
        if (!p.empty()) {
          std::string err;
          if (saveProjectToFile(p, makeSnapshot(), err)) { projectPath = p; dirty = false; }
        }
      }
      ImGui::Separator();
      if (ImGui::MenuItem(TR("file.import"))) {
        importMediaFiles(openMediaFilesDialog(), activeFolderId);
      }
      if (ImGui::MenuItem(TR("file.importdir"))) {
        importMediaFolder(openFolderDialog());
      }
      ImGui::Separator();
      if (ImGui::MenuItem(TR("file.close_save"))) {
        std::string p = projectPath.empty() ? saveProjectDialog(projectName + ".svp") : projectPath;
        if (!p.empty()) {
          std::string err;
          saveProjectToFile(p, makeSnapshot(), err);
        }
        forceQuit = true;
        glfwSetWindowShouldClose(mainWin, GLFW_TRUE);
      }
      ImGui::EndMenu();
    }

    if (ImGui::BeginMenu(TR("menu.edit"))) {
      if (ImGui::MenuItem(TR("edit.copy"))) {
        auto& pg = curPage();
        if (selectTarget == SelectTarget::Cell && !selectedCellKey.empty()) {
          auto it = pg.cells.find(selectedCellKey);
          if (it != pg.cells.end()) { copiedCell = it->second; hasCopiedCell = true; }
        }
      }
      if (ImGui::MenuItem(TR("edit.paste"), nullptr, false, hasCopiedCell)) {
        if (selectTarget == SelectTarget::Cell && !selectedCellKey.empty()) {
          curPage().cells[selectedCellKey] = copiedCell;
          dirty = true;
        }
      }
      ImGui::EndMenu();
    }

    if (ImGui::BeginMenu(TR("menu.stage"))) {
      if (ImGui::MenuItem(TR("btn.add_screen"), nullptr, false, screens.size() < 4)) {
        ScreenConfig sc;
        sc.id = genId("scr");
        sc.name = "Screen " + std::to_string(screens.size() + 1);
        sc.x = screens.empty() ? 0.0f : screens.back().x + screens.back().w;
        sc.y = 0.0f;
        sc.w = 1920.0f;
        sc.h = 1080.0f;
        screens.push_back(sc);
        selectedScreenIdx = static_cast<int>(screens.size()) - 1;
        selectTarget = SelectTarget::Screen;
        stageMode = 0;
        dirty = true;
      }
      if (ImGui::MenuItem(TR("btn.add_layer"), nullptr, false, layers.size() < 16)) {
        int vidCount = 0;
        for (const auto& l : layers) if (!l->params.isAudioOnly) ++vidCount;
        auto lp = std::make_unique<LayerPlayer>("Layer " + std::to_string(vidCount + 1), genId("layer"));
        lp->params.w = static_cast<float>(compositor.width());
        lp->params.h = static_cast<float>(compositor.height());
        if (lp->init()) {
          lp->setAudioDevice(audioDevice);
          // Insert before first Audio layer so Audio always stays at bottom!
          auto insertPos = std::find_if(layers.begin(), layers.end(), [](const auto& x) { return x->params.isAudioOnly; });
          layers.insert(insertPos, std::move(lp));
          dirty = true;
        }
      }
      if (ImGui::MenuItem(TR("btn.add_audio"), nullptr, false, layers.size() < 16)) {
        int audCount = 0;
        for (const auto& l : layers) if (l->params.isAudioOnly) ++audCount;
        auto lp = std::make_unique<LayerPlayer>("Audio " + std::to_string(audCount + 1), genId("audio"));
        lp->params.isAudioOnly = true;
        if (lp->init()) {
          lp->setAudioDevice(audioDevice);
          layers.push_back(std::move(lp));
          dirty = true;
        }
      }
      ImGui::EndMenu();
    }

    if (ImGui::BeginMenu(TR("menu.output"))) {
      if (ImGui::MenuItem(TR("out.enable"), nullptr, outputsEnabled)) {
        outputsEnabled = true;
        outputs.syncWithScreens(mainWin, screens, true);
      }
      if (ImGui::MenuItem(TR("out.disable"), nullptr, !outputsEnabled)) {
        outputsEnabled = false;
        outputs.syncWithScreens(mainWin, screens, false);
      }
      ImGui::Separator();
      auto displays = outputs.enumerateDisplays();
      for (const auto& d : displays) {
        bool act = outputs.isMonitorActive(d.index);
        char lbl[128];
        std::snprintf(lbl, sizeof(lbl), "#%d %s (%dx%d @%dHz)", d.index + 1, d.primary ? "主屏" : "扩展屏", d.width, d.height, d.refreshRate);
        if (ImGui::MenuItem(lbl, nullptr, act)) {
          if (act) outputs.closeOutputOnMonitor(mainWin, d.index);
          else { outputs.openOutputOnMonitor(mainWin, d.index); outputsEnabled = true; }
        }
      }
      ImGui::EndMenu();
    }

    if (ImGui::BeginMenu(TR("menu.timecode"))) {
      if (ImGui::MenuItem("时间码与 LTC 发生器...")) openTcModal = true;
      ImGui::EndMenu();
    }

    if (ImGui::BeginMenu(TR("menu.backup"))) {
      if (ImGui::MenuItem("主备联机设置 (UDP)...")) openBackupModal = true;
      ImGui::EndMenu();
    }

    if (ImGui::BeginMenu(TR("menu.view"))) {
      ImGui::MenuItem(TR("panel.inspector"), nullptr, &showTabInspector);
      ImGui::MenuItem(TR("panel.cuelist"), nullptr, &showTabCueList);
      ImGui::MenuItem(TR("panel.status"), nullptr, &showTabStatus);
      ImGui::Separator();
      ImGui::MenuItem(TR("panel.preview"), nullptr, &showPreviewPanel);
      ImGui::EndMenu();
    }

    if (ImGui::BeginMenu(TR("menu.help"))) {
      if (ImGui::MenuItem(TR("help.prefs"))) {
        refreshAudioDevices();
        openPrefsModal = true;
      }
      ImGui::EndMenu();
    }

    // Movable Countdown widget in the free space between menus and Show Lock
    float rightZoneW = 470.0f;
    float freeStart = ImGui::GetCursorPosX() + 10.0f;
    float freeEnd = std::max(freeStart + 140.0f, static_cast<float>(winW) - rightZoneW);
    float cdX = std::clamp(freeStart + countdownOffsetX, freeStart, std::max(freeStart, freeEnd - 170.0f));
    ImGui::SetCursorPosX(cdX);

    ImGui::PushStyleColor(ImGuiCol_Button, ImVec4(0.14f, 0.16f, 0.21f, 1.0f));
    std::string cdText = "TC " + fmtHMS(countdownSec) + (countdownRunning ? " ●" : "");
    if (ImGui::Button(cdText.c_str(), ImVec2(126, 0))) {
      countdownRunning = !countdownRunning;
    }
    if (ImGui::IsItemActive() && ImGui::IsMouseDragging(ImGuiMouseButton_Left, 4.0f)) {
      countdownOffsetX = std::clamp(countdownOffsetX + io.MouseDelta.x, 0.0f, std::max(0.0f, freeEnd - freeStart - 170.0f));
    }
    if (ImGui::BeginPopupContextItem("cd_ctx")) {
      int mins = static_cast<int>(countdownSec / 60.0);
      if (ImGui::SliderInt("倒计时(分)", &mins, 1, 180)) countdownSec = mins * 60.0;
      if (ImGui::Button("重置为 5:00")) { countdownSec = 300.0; countdownRunning = false; }
      ImGui::EndPopup();
    }
    ImGui::PopStyleColor();

    // Right-aligned Show Lock, HOLD, BLACKOUT, Output Toggle
    ImGui::SetCursorPosX(std::max(ImGui::GetCursorPosX() + 8.0f, static_cast<float>(winW) - rightZoneW));

    if (showLock) ImGui::PushStyleColor(ImGuiCol_Button, palette.warn);
    if (ImGui::Button(showLock ? "演出锁:开" : "演出锁", ImVec2(78, 0))) showLock = !showLock;
    if (showLock) ImGui::PopStyleColor();

    ImGui::SameLine();
    if (hold) ImGui::PushStyleColor(ImGuiCol_Button, palette.warn);
    if (ImGui::Button("HOLD", ImVec2(64, 0))) toggleHold();
    if (hold) ImGui::PopStyleColor();

    ImGui::SameLine();
    if (blackout) ImGui::PushStyleColor(ImGuiCol_Button, palette.danger);
    if (ImGui::Button("BLACKOUT", ImVec2(88, 0))) toggleBlackout();
    if (blackout) ImGui::PopStyleColor();

    ImGui::SameLine();
    ImGui::SetNextItemWidth(76);
    ImGui::SliderFloat("##mbTop", &masterBrightness, 0.0f, 100.0f, "亮%.0f%%");

    ImGui::SameLine();
    if (outputs.activeCount() > 0) ImGui::PushStyleColor(ImGuiCol_Button, palette.ok);
    if (ImGui::Button(outputs.activeCount() > 0 ? "输出中" : TR("out.enable"), ImVec2(84, 0))) {
      outputsEnabled = (outputs.activeCount() == 0);
      outputs.syncWithScreens(mainWin, screens, outputsEnabled);
    }
    if (outputs.activeCount() > 0) ImGui::PopStyleColor();

    ImGui::EndMenuBar();
  }
  ImGui::PopStyleVar();

  // ==================== MAIN 3-COLUMN WORKSPACE ====================
  bool anyRightTab = showTabInspector || showTabCueList || showTabStatus;
  float totalH = ImGui::GetContentRegionAvail().y;
  float leftW = 265.0f;
  float rightW = anyRightTab ? 335.0f : 0.0f;
  float centerW = std::max(360.0f, ImGui::GetContentRegionAvail().x - leftW - rightW - (anyRightTab ? 14.0f : 7.0f));

  // ==================== LEFT COLUMN: MEDIA LIBRARY ====================
  ImGui::BeginChild("##MediaLibrary", ImVec2(leftW, totalH), true);
  {
    ImGui::TextColored(palette.accent, "%s", TR("panel.media"));
    ImGui::SetNextItemWidth(-1);
    ImGui::InputTextWithHint("##mSearch", "搜索素材...", searchMediaBuf, sizeof(searchMediaBuf));

    if (ImGui::Button("+ 新建文件夹", ImVec2(115, 24))) {
      MediaFolder nf;
      nf.id = genId("folder");
      nf.name = "新建文件夹 " + std::to_string(folders.size());
      nf.builtin = false;
      folders.push_back(nf);
      activeFolderId = nf.id;
      dirty = true;
    }
    ImGui::SameLine();
    if (ImGui::Button("导入文件", ImVec2(-1, 24))) {
      importMediaFiles(openMediaFilesDialog(), activeFolderId);
    }

    ImGui::Separator();

    // Folder strip
    for (int fi = 0; fi < static_cast<int>(folders.size()); ++fi) {
      auto& f = folders[fi];
      bool isAct = (f.id == activeFolderId);
      ImGui::PushID(f.id.c_str());
      if (ImGui::Selectable(f.name.c_str(), isAct)) {
        activeFolderId = f.id;
      }
      if (ImGui::BeginPopupContextItem("folder_ctx")) {
        if (!f.builtin && ImGui::MenuItem("导入文件到此文件夹...")) {
          importMediaFiles(openMediaFilesDialog(), f.id);
        }
        if (!f.builtin && ImGui::MenuItem("重命名文件夹...")) {
          openRenameFolderModal = true;
          renameFolderId = f.id;
          std::strncpy(renameBuf, f.name.c_str(), sizeof(renameBuf) - 1);
        }
        if (!f.builtin && ImGui::MenuItem("删除文件夹")) {
          std::string delId = f.id;
          media.erase(std::remove_if(media.begin(), media.end(), [&](const MediaItem& m) { return m.folderId == delId; }), media.end());
          folders.erase(folders.begin() + fi);
          activeFolderId = "folder_builtin";
          dirty = true;
          ImGui::EndPopup();
          ImGui::PopID();
          break;
        }
        ImGui::EndPopup();
      }
      ImGui::PopID();
    }

    ImGui::Separator();

    // Media item list inside active folder
    ImGui::BeginChild("##MediaList", ImVec2(-1, 0), false);
    std::string q(searchMediaBuf);
    std::transform(q.begin(), q.end(), q.begin(), [](unsigned char c) { return static_cast<char>(std::tolower(c)); });

    for (int mi = 0; mi < static_cast<int>(media.size()); ++mi) {
      auto& m = media[mi];
      if (m.folderId != activeFolderId) continue;
      if (!q.empty()) {
        std::string low = m.name;
        std::transform(low.begin(), low.end(), low.begin(), [](unsigned char c) { return static_cast<char>(std::tolower(c)); });
        if (low.find(q) == std::string::npos) continue;
      }

      ImGui::PushID(m.id.c_str());
      bool isSel = (selectTarget == SelectTarget::Media && selectedMediaId == m.id);
      bool used = isMediaUsed(m.id);

      ImGui::PushStyleColor(ImGuiCol_Header, palette.cardSelected);
      std::string rowLbl = (used ? "● " : "  ") + m.name + "  [" + m.codec + "]";
      if (ImGui::Selectable(rowLbl.c_str(), isSel, ImGuiSelectableFlags_AllowDoubleClick, ImVec2(0, 26))) {
        selectedMediaId = m.id;
        selectTarget = SelectTarget::Media;
        if (ImGui::IsMouseDoubleClicked(0)) {
          // Double-click assigns to active Cue on selected Layer
          auto& pg = curPage();
          if (selectedLayerIdx >= 0 && selectedLayerIdx < static_cast<int>(layers.size()) &&
              activeCueIdx >= 0 && activeCueIdx < static_cast<int>(pg.cues.size())) {
            std::string ck = cellKey(layers[selectedLayerIdx]->params.id, pg.cues[activeCueIdx].id);
            pg.cells[ck].mediaId = m.id;
            dirty = true;
            if (playState == PlayState::Playing) triggerCue(activeCueIdx, true);
          }
        }
      }
      ImGui::PopStyleColor();

      // Drag source to drop into any Run Show cell!
      if (ImGui::BeginDragDropSource(ImGuiDragDropFlags_SourceAllowNullID)) {
        ImGui::SetDragDropPayload("SVP_MEDIA", m.id.c_str(), m.id.size() + 1);
        ImGui::Text("拖入单元格: %s", m.name.c_str());
        ImGui::EndDragDropSource();
      }

      // Context menu for media item
      if (ImGui::BeginPopupContextItem("media_ctx")) {
        if (!m.builtin && !m.path.empty() && ImGui::MenuItem("在资源管理器中定位文件")) {
          revealInExplorer(m.path);
        }
        if (!m.builtin && ImGui::MenuItem("替换源文件...")) {
          std::string np = openMediaFileDialog();
          if (!np.empty()) {
            m.path = np;
            dirty = true;
          }
        }
        if (!m.builtin && mi > 0 && media[mi - 1].folderId == m.folderId && ImGui::MenuItem("上移")) {
          std::swap(media[mi], media[mi - 1]);
          dirty = true;
        }
        if (!m.builtin && mi + 1 < static_cast<int>(media.size()) && media[mi + 1].folderId == m.folderId && ImGui::MenuItem("下移")) {
          std::swap(media[mi], media[mi + 1]);
          dirty = true;
        }
        ImGui::Separator();
        if (ImGui::MenuItem("清理全部未使用素材")) {
          media.erase(std::remove_if(media.begin(), media.end(), [&](const MediaItem& x) {
            return !x.builtin && !isMediaUsed(x.id);
          }), media.end());
          dirty = true;
          ImGui::EndPopup();
          ImGui::PopID();
          break;
        }
        if (!m.builtin && ImGui::MenuItem("删除素材 (Delete)")) {
          media.erase(media.begin() + mi);
          selectedMediaId.clear();
          dirty = true;
          ImGui::EndPopup();
          ImGui::PopID();
          break;
        }
        ImGui::EndPopup();
      }
      ImGui::PopID();
    }
    ImGui::EndChild();
  }
  ImGui::EndChild();

  ImGui::SameLine();

  // ==================== CENTER COLUMN: STAGE PREVIEW + RUN SHOW MATRIX ====================
  ImGui::BeginChild("##CenterCol", ImVec2(centerW, totalH), false);
  {
    float stagePaneH = totalH * 0.50f;
    float runShowH = totalH - stagePaneH - 6.0f;

    // --- CENTER TOP: STAGE PREVIEW (+ OPTIONAL SILENT PREVIEW) ---
    float previewSplitW = showPreviewPanel ? std::min(280.0f, centerW * 0.34f) : 0.0f;
    float stageBoxW = centerW - previewSplitW - (showPreviewPanel ? 6.0f : 0.0f);

    ImGui::BeginChild("##StagePane", ImVec2(stageBoxW, stagePaneH), true, ImGuiWindowFlags_NoScrollbar);
    {
      // Enlarged Stage Preview Top Toolbar with generous spacing between Screen & Layer
      ImGui::TextColored(palette.accent, "%s", TR("panel.stage"));
      ImGui::SameLine(0, 14);

      if (stageMode == 0) ImGui::PushStyleColor(ImGuiCol_Button, palette.accent);
      if (ImGui::Button(TR("btn.screen"), ImVec2(76, 26))) stageMode = 0;
      if (stageMode == 0) ImGui::PopStyleColor();

      ImGui::SameLine(0, 12);
      if (stageMode == 1) ImGui::PushStyleColor(ImGuiCol_Button, palette.accent);
      if (ImGui::Button(TR("btn.layer"), ImVec2(76, 26))) stageMode = 1;
      if (stageMode == 1) ImGui::PopStyleColor();

      ImGui::SameLine(0, 14);
      if (ImGui::Button(TR("btn.add_screen"), ImVec2(96, 26)) && screens.size() < 4) {
        ScreenConfig sc;
        sc.id = genId("scr");
        sc.name = "Screen " + std::to_string(screens.size() + 1);
        sc.x = screens.empty() ? 0.0f : screens.back().x + screens.back().w;
        sc.y = 0.0f;
        sc.w = 1920.0f;
        sc.h = 1080.0f;
        screens.push_back(sc);
        selectedScreenIdx = static_cast<int>(screens.size()) - 1;
        selectTarget = SelectTarget::Screen;
        stageMode = 0;
        dirty = true;
      }

      ImGui::SameLine(0, 12);
      ImGui::Checkbox("等比", &layerAspectLock);
      ImGui::SameLine(0, 10);
      if (ImGui::Button("复位视图", ImVec2(72, 26))) {
        stageZoom = 1.0f; stagePanX = 0.0f; stagePanY = 0.0f;
      }

      // Interactive Pure-Solid Stage Canvas (NO background grid!)
      ImVec2 canvasPos = ImGui::GetCursorScreenPos();
      ImVec2 canvasSize = ImGui::GetContentRegionAvail();
      canvasSize.x = std::max(100.0f, canvasSize.x);
      canvasSize.y = std::max(80.0f, canvasSize.y);

      ImDrawList* dl = ImGui::GetWindowDrawList();
      dl->AddRectFilled(canvasPos, ImVec2(canvasPos.x + canvasSize.x, canvasPos.y + canvasSize.y), ImGui::ColorConvertFloat4ToU32(palette.bgCanvas));

      // Compute stage-to-screen transform
      float sw = static_cast<float>(compositor.width());
      float sh = static_cast<float>(compositor.height());
      float baseScale = std::min((canvasSize.x - 24.0f) / sw, (canvasSize.y - 24.0f) / sh);
      float scale = baseScale * stageZoom;
      float originX = canvasPos.x + (canvasSize.x - sw * scale) * 0.5f + stagePanX;
      float originY = canvasPos.y + (canvasSize.y - sh * scale) * 0.5f + stagePanY;

      auto toScreen = [&](float sx, float sy) { return ImVec2(originX + sx * scale, originY + sy * scale); };
      auto toStage = [&](ImVec2 p) { return ImVec2((p.x - originX) / scale, (p.y - originY) / scale); };

      dl->PushClipRect(canvasPos, ImVec2(canvasPos.x + canvasSize.x, canvasPos.y + canvasSize.y), true);

      // Draw Live GPU Composite Texture (UV 0,1 -> 1,0 for upright OpenGL)
      ImVec2 st0 = toScreen(0, 0);
      ImVec2 st1 = toScreen(sw, sh);
      dl->AddImage((ImTextureID)(uintptr_t)compositor.liveTexture(), st0, st1, ImVec2(0, 1), ImVec2(1, 0));
      dl->AddRect(st0, st1, IM_COL32(75, 90, 115, 220), 0.0f, 0, 1.5f);

      // Subtle Origin Crosshair at Stage Center
      ImVec2 cMid = toScreen(sw * 0.5f, sh * 0.5f);
      dl->AddLine(ImVec2(st0.x, cMid.y), ImVec2(st1.x, cMid.y), IM_COL32(90, 140, 210, 75), 1.0f);
      dl->AddLine(ImVec2(cMid.x, st0.y), ImVec2(cMid.x, st1.y), IM_COL32(90, 140, 210, 75), 1.0f);

      // Draw Screens & optional 128x128 LED Grid
      for (int si = 0; si < static_cast<int>(screens.size()); ++si) {
        const auto& sc = screens[si];
        ImVec2 p0 = toScreen(sc.x, sc.y);
        ImVec2 p1 = toScreen(sc.x + sc.w, sc.y + sc.h);
        bool isSel = (stageMode == 0 && si == selectedScreenIdx);
        ImU32 col = isSel ? IM_COL32(56, 189, 248, 255) : IM_COL32(56, 189, 248, 150);
        dl->AddRect(p0, p1, col, 0.0f, 0, isSel ? 2.5f : 1.5f);

        if (sc.showGrid && sc.gridSize >= 16) {
          for (float gx = sc.gridSize; gx < sc.w; gx += sc.gridSize) {
            ImVec2 a = toScreen(sc.x + gx, sc.y);
            ImVec2 b = toScreen(sc.x + gx, sc.y + sc.h);
            dl->AddLine(a, b, IM_COL32(56, 189, 248, 70), 1.0f);
          }
          for (float gy = sc.gridSize; gy < sc.h; gy += sc.gridSize) {
            ImVec2 a = toScreen(sc.x, sc.y + gy);
            ImVec2 b = toScreen(sc.x + sc.w, sc.y + gy);
            dl->AddLine(a, b, IM_COL32(56, 189, 248, 70), 1.0f);
          }
        }
        if (sc.showLabel) {
          char lbl[96];
          if (sc.showCoords) std::snprintf(lbl, sizeof(lbl), "%s (%.0fx%.0f @ %.0f,%.0f)", sc.name.c_str(), sc.w, sc.h, sc.x, sc.y);
          else std::snprintf(lbl, sizeof(lbl), "%s", sc.name.c_str());
          dl->AddText(ImVec2(p0.x + 6, p0.y + 4), IM_COL32(125, 211, 252, 240), lbl);
        }
        if (isSel) {
          dl->AddRectFilled(ImVec2(p1.x - 6, p1.y - 6), ImVec2(p1.x + 6, p1.y + 6), IM_COL32(56, 189, 248, 255));
        }
      }

      // Draw Layer Outlines (bottom-to-top)
      if (stageMode == 1) {
        for (int li = static_cast<int>(layers.size()) - 1; li >= 0; --li) {
          const auto& lp = layers[li]->params;
          if (lp.isAudioOnly || !lp.visible) continue;
          ImVec2 p0 = toScreen(lp.x, lp.y);
          ImVec2 p1 = toScreen(lp.x + lp.w, lp.y + lp.h);
          bool isSel = (li == selectedLayerIdx);
          ImU32 col = isSel ? IM_COL32(250, 204, 21, 255) : IM_COL32(180, 195, 220, 110);
          dl->AddRect(p0, p1, col, 0.0f, 0, isSel ? 2.2f : 1.0f);
          if (lp.showLabel) {
            char lbl[96];
            if (lp.showCoords) std::snprintf(lbl, sizeof(lbl), "%s (%.0fx%.0f @ %.0f,%.0f)", lp.name.c_str(), lp.w, lp.h, lp.x, lp.y);
            else std::snprintf(lbl, sizeof(lbl), "%s", lp.name.c_str());
            dl->AddText(ImVec2(p0.x + 6, p0.y + 20), isSel ? IM_COL32(253, 224, 71, 255) : IM_COL32(200, 210, 230, 190), lbl);
          }
          if (isSel && !lp.locked) {
            dl->AddRectFilled(ImVec2(p1.x - 6, p1.y - 6), ImVec2(p1.x + 6, p1.y + 6), IM_COL32(250, 204, 21, 255));
          }
        }
      }

      // Invisible interactive canvas button for mouse zoom, pan, Z-order hit-testing, and Smart Snap!
      ImGui::InvisibleButton("##StageCanvasBtn", canvasSize, ImGuiButtonFlags_MouseButtonLeft | ImGuiButtonFlags_MouseButtonMiddle | ImGuiButtonFlags_MouseButtonRight);
      bool hovered = ImGui::IsItemHovered();
      if (hovered && std::abs(io.MouseWheel) > 0.01f) {
        stageZoom = std::clamp(stageZoom * (io.MouseWheel > 0 ? 1.12f : 0.89f), 0.25f, 6.0f);
      }
      if (ImGui::IsItemActive() && ImGui::IsMouseDragging(ImGuiMouseButton_Middle)) {
        stagePanX += io.MouseDelta.x;
        stagePanY += io.MouseDelta.y;
      }

      // Z-order accurate click selection & drag/resize with Smart Snap (Screen edges, Layer edges, Center, LED Grid)
      if (hovered && ImGui::IsMouseClicked(ImGuiMouseButton_Left)) {
        ImVec2 mp = toStage(io.MousePos);
        draggingStageObj = false;
        dragHandle = 0;

        if (stageMode == 0) {
          for (int si = static_cast<int>(screens.size()) - 1; si >= 0; --si) {
            auto& sc = screens[si];
            ImVec2 br = toScreen(sc.x + sc.w, sc.y + sc.h);
            if (std::abs(io.MousePos.x - br.x) <= 10 && std::abs(io.MousePos.y - br.y) <= 10) {
              selectedScreenIdx = si; selectTarget = SelectTarget::Screen; draggingStageObj = true; dragHandle = 3; break;
            }
            if (mp.x >= sc.x && mp.x <= sc.x + sc.w && mp.y >= sc.y && mp.y <= sc.y + sc.h) {
              selectedScreenIdx = si; selectTarget = SelectTarget::Screen; draggingStageObj = true; dragHandle = 0; break;
            }
          }
        } else {
          // Layer 1 (index 0) is TOPMOST — iterate 0 -> N-1 so upper layer ALWAYS wins click!
          for (int li = 0; li < static_cast<int>(layers.size()); ++li) {
            auto& lp = layers[li]->params;
            if (lp.isAudioOnly || !lp.visible) continue;
            ImVec2 br = toScreen(lp.x + lp.w, lp.y + lp.h);
            if (!lp.locked && std::abs(io.MousePos.x - br.x) <= 10 && std::abs(io.MousePos.y - br.y) <= 10) {
              selectedLayerIdx = li; selectTarget = SelectTarget::Layer; draggingStageObj = true; dragHandle = 3; break;
            }
            if (mp.x >= lp.x && mp.x <= lp.x + lp.w && mp.y >= lp.y && mp.y <= lp.y + lp.h) {
              selectedLayerIdx = li; selectTarget = SelectTarget::Layer; draggingStageObj = !lp.locked; dragHandle = 0; break;
            }
          }
        }
      }

      if (draggingStageObj && ImGui::IsMouseDragging(ImGuiMouseButton_Left)) {
        float dx = io.MouseDelta.x / scale;
        float dy = io.MouseDelta.y / scale;
        const float snapThresh = 16.0f / std::max(0.25f, stageZoom);

        if (stageMode == 0 && selectedScreenIdx >= 0 && selectedScreenIdx < static_cast<int>(screens.size())) {
          auto& sc = screens[selectedScreenIdx];
          if (dragHandle == 0) {
            sc.x += dx; sc.y += dy;
            // Screen-to-screen & origin snap
            if (std::abs(sc.x) < snapThresh) sc.x = 0;
            if (std::abs(sc.y) < snapThresh) sc.y = 0;
            for (int oi = 0; oi < static_cast<int>(screens.size()); ++oi) {
              if (oi == selectedScreenIdx) continue;
              const auto& o = screens[oi];
              if (std::abs(sc.x - (o.x + o.w)) < snapThresh) sc.x = o.x + o.w;
              if (std::abs((sc.x + sc.w) - o.x) < snapThresh) sc.x = o.x - sc.w;
              if (std::abs(sc.y - o.y) < snapThresh) sc.y = o.y;
            }
          } else {
            sc.w = std::max(64.0f, sc.w + dx);
            sc.h = std::max(64.0f, sc.h + dy);
          }
          dirty = true;
        } else if (stageMode == 1 && selectedLayerIdx >= 0 && selectedLayerIdx < static_cast<int>(layers.size())) {
          auto& lp = layers[selectedLayerIdx]->params;
          if (dragHandle == 0) {
            lp.x += dx; lp.y += dy;
            // Snap to Stage edges & H/V Center (with visual guide lines!)
            if (std::abs(lp.x) < snapThresh) lp.x = 0;
            if (std::abs(lp.y) < snapThresh) lp.y = 0;
            if (std::abs((lp.x + lp.w * 0.5f) - sw * 0.5f) < snapThresh) {
              lp.x = (sw - lp.w) * 0.5f;
              dl->AddLine(toScreen(sw * 0.5f, 0), toScreen(sw * 0.5f, sh), IM_COL32(34, 211, 238, 220), 1.5f);
            }
            if (std::abs((lp.y + lp.h * 0.5f) - sh * 0.5f) < snapThresh) {
              lp.y = (sh - lp.h) * 0.5f;
              dl->AddLine(toScreen(0, sh * 0.5f), toScreen(sw, sh * 0.5f), IM_COL32(34, 211, 238, 220), 1.5f);
            }
            // Snap to other Layers
            for (int oi = 0; oi < static_cast<int>(layers.size()); ++oi) {
              if (oi == selectedLayerIdx || layers[oi]->params.isAudioOnly) continue;
              const auto& o = layers[oi]->params;
              if (std::abs(lp.x - (o.x + o.w)) < snapThresh) lp.x = o.x + o.w;
              if (std::abs((lp.x + lp.w) - o.x) < snapThresh) lp.x = o.x - lp.w;
              if (std::abs(lp.y - (o.y + o.h)) < snapThresh) lp.y = o.y + o.h;
              if (std::abs((lp.y + lp.h) - o.y) < snapThresh) lp.y = o.y - lp.h;
            }
            // Snap to active Screen's 128x128 LED Grid if enabled!
            for (const auto& sc : screens) {
              if (!sc.showGrid || sc.gridSize < 16) continue;
              float gx = sc.x + std::round((lp.x - sc.x) / sc.gridSize) * sc.gridSize;
              float gy = sc.y + std::round((lp.y - sc.y) / sc.gridSize) * sc.gridSize;
              if (std::abs(lp.x - gx) < snapThresh * 0.6f) lp.x = gx;
              if (std::abs(lp.y - gy) < snapThresh * 0.6f) lp.y = gy;
            }
          } else {
            float aspect = lp.w / std::max(1.0f, lp.h);
            lp.w = std::max(64.0f, lp.w + dx);
            lp.h = layerAspectLock ? std::max(64.0f, lp.w / aspect) : std::max(64.0f, lp.h + dy);
          }
          dirty = true;
        }
      }
      if (ImGui::IsMouseReleased(ImGuiMouseButton_Left)) draggingStageObj = false;

      // Stage Right-Click Context Menu: toggle Screen & Layer labels / coords / LED grid
      if (ImGui::BeginPopupContextItem("stage_ctx")) {
        if (!screens.empty()) {
          int si = std::clamp(selectedScreenIdx, 0, static_cast<int>(screens.size()) - 1);
          ImGui::MenuItem("显示屏幕标签", nullptr, &screens[si].showLabel);
          ImGui::MenuItem("显示屏幕坐标", nullptr, &screens[si].showCoords);
          ImGui::MenuItem("显示 LED 像素网格", nullptr, &screens[si].showGrid);
          ImGui::Separator();
        }
        if (selectedLayerIdx >= 0 && selectedLayerIdx < static_cast<int>(layers.size())) {
          ImGui::MenuItem("显示 Layer 标签", nullptr, &layers[selectedLayerIdx]->params.showLabel);
          ImGui::MenuItem("显示 Layer 坐标", nullptr, &layers[selectedLayerIdx]->params.showCoords);
        }
        ImGui::EndPopup();
      }

      dl->PopClipRect();
    }
    ImGui::EndChild();

    // Optional SILENT Preview Panel (only shows content when user clicks Eye icon!)
    if (showPreviewPanel) {
      ImGui::SameLine();
      ImGui::BeginChild("##SilentPreview", ImVec2(previewSplitW, stagePaneH), true);
      ImGui::TextColored(palette.accent, "%s", TR("panel.preview"));
      if (previewActive) {
        ImGui::TextWrapped("%s", previewLabel.c_str());
        GLuint pTex = 0;
        const MediaItem* pm = findMedia(previewMediaId);
        if (pm && pm->kind == MediaKind::Pattern && pm->pattern != PatternKind::None) {
          pTex = patternRenderer.renderPattern(pm->pattern, pm->patternParams, 640, 360, nowSec);
        } else if (previewPlayer && previewPlayer->hasValidFrame()) {
          pTex = previewPlayer->textureId();
        }
        ImVec2 av = ImGui::GetContentRegionAvail();
        float pw = av.x;
        float ph = std::min(av.y - 32.0f, pw * 9.0f / 16.0f);
        if (pTex) {
          ImGui::Image((ImTextureID)(uintptr_t)pTex, ImVec2(pw, std::max(40.0f, ph)), ImVec2(0, 1), ImVec2(1, 0));
        }
        if (ImGui::Button("关闭预监画面", ImVec2(-1, 24))) {
          previewActive = false;
          if (previewPlayer) previewPlayer->unload();
        }
      } else {
        ImGui::TextDisabled("点击任意 Cue 或单元格上的 [预] 图标进行静音预监");
      }
      ImGui::EndChild();
    }

    // --- CENTER BOTTOM: MULTI-PAGE RUN SHOW MATRIX ---
    ImGui::BeginChild("##RunShowPane", ImVec2(centerW, runShowH), true);
    {
      // Multi-page tabs (+ Page & delete extra page)
      if (ImGui::BeginTabBar("##RunShowPages")) {
        for (int pi = 0; pi < static_cast<int>(pages.size()); ++pi) {
          bool open = true;
          bool* pOpen = (pages.size() > 1) ? &open : nullptr;
          if (ImGui::BeginTabItem(pages[pi].name.c_str(), pOpen)) {
            activePageIdx = pi;
            ImGui::EndTabItem();
          }
          if (!open && pages.size() > 1) {
            pages.erase(pages.begin() + pi);
            activePageIdx = std::clamp(activePageIdx, 0, static_cast<int>(pages.size()) - 1);
            dirty = true;
            break;
          }
        }
        if (ImGui::TabItemButton(TR("btn.add_page"), ImGuiTabItemFlags_Trailing | ImGuiTabItemFlags_NoTooltip)) {
          pages.push_back(createDefaultPage(static_cast<int>(pages.size()) + 1));
          activePageIdx = static_cast<int>(pages.size()) - 1;
          activeCueIdx = 0;
          dirty = true;
        }
        ImGui::EndTabBar();
      }

      auto& pg = curPage();
      float matrixH = std::max(100.0f, ImGui::GetContentRegionAvail().y - 38.0f);
      ImGui::BeginChild("##MatrixScroll", ImVec2(-1, matrixH), false, ImGuiWindowFlags_HorizontalScrollbar);

      const int numCols = static_cast<int>(pg.cues.size()) + 1;
      if (ImGui::BeginTable("##RunShowTable", numCols, ImGuiTableFlags_Borders | ImGuiTableFlags_RowBg | ImGuiTableFlags_ScrollX | ImGuiTableFlags_ScrollY)) {
        ImGui::TableSetupScrollFreeze(1, 1);
        ImGui::TableSetupColumn("图层", ImGuiTableColumnFlags_WidthFixed, 148.0f);
        for (int ci = 0; ci < static_cast<int>(pg.cues.size()); ++ci) {
          ImGui::TableSetupColumn(pg.cues[ci].id.c_str(), ImGuiTableColumnFlags_WidthFixed, 142.0f);
        }

        // Custom Cue Header Row (with Eye preview button + Right-Click Insert Before/After/Delete)
        ImGui::TableNextRow(ImGuiTableRowFlags_Headers, 44.0f);
        ImGui::TableSetColumnIndex(0);
        ImGui::TextDisabled("Layer / Cue");

        for (int ci = 0; ci < static_cast<int>(pg.cues.size()); ++ci) {
          auto& cue = pg.cues[ci];
          ImGui::TableSetColumnIndex(ci + 1);
          ImGui::PushID(cue.id.c_str());
          bool isActCue = (ci == activeCueIdx);
          if (isActCue) ImGui::TableSetBgColor(ImGuiTableBgTarget_CellBg, ImGui::ColorConvertFloat4ToU32(ImVec4(0.14f, 0.34f, 0.56f, 0.75f)));

          if (ImGui::Button(cue.title.c_str(), ImVec2(96, 22))) {
            selectedCueIdx = ci;
            selectTarget = SelectTarget::Cue;
            triggerCue(ci, true);
          }
          ImGui::SameLine(0, 4);
          if (ImGui::SmallButton("预")) {
            triggerSilentPreviewCue(ci);
          }
          if (!cue.name.empty()) {
            ImGui::TextColored(palette.textMuted, "%s", cue.name.c_str());
          }
          if (ImGui::BeginPopupContextItem("cue_ctx")) {
            if (ImGui::MenuItem("前方插入 Cue")) {
              CueConfig nc;
              nc.id = genId("cue");
              char buf[32]; std::snprintf(buf, sizeof(buf), "Cue %02d", static_cast<int>(pg.cues.size()) + 1);
              nc.title = buf;
              pg.cues.insert(pg.cues.begin() + ci, nc);
              dirty = true;
            }
            if (ImGui::MenuItem("后方插入 Cue")) {
              CueConfig nc;
              nc.id = genId("cue");
              char buf[32]; std::snprintf(buf, sizeof(buf), "Cue %02d", static_cast<int>(pg.cues.size()) + 1);
              nc.title = buf;
              pg.cues.insert(pg.cues.begin() + ci + 1, nc);
              dirty = true;
            }
            if (pg.cues.size() > 1 && ImGui::MenuItem("删除 Cue")) {
              pg.cues.erase(pg.cues.begin() + ci);
              activeCueIdx = std::clamp(activeCueIdx, 0, static_cast<int>(pg.cues.size()) - 1);
              dirty = true;
              ImGui::EndPopup();
              ImGui::PopID();
              break;
            }
            ImGui::EndPopup();
          }
          ImGui::PopID();
        }

        // Layer Rows (Video layers first, Audio layers pinned at bottom)
        for (int li = 0; li < static_cast<int>(layers.size()); ++li) {
          auto& lp = layers[li];
          ImGui::TableNextRow(ImGuiTableRowFlags_None, 52.0f);
          ImGui::TableSetColumnIndex(0);
          ImGui::PushID(lp->params.id.c_str());

          bool isSelL = (selectTarget == SelectTarget::Layer && selectedLayerIdx == li);
          if (ImGui::Selectable(lp->params.name.c_str(), isSelL, 0, ImVec2(138, 20))) {
            selectedLayerIdx = li;
            selectTarget = SelectTarget::Layer;
          }
          // Drag to reorder layers
          if (ImGui::BeginDragDropSource()) {
            ImGui::SetDragDropPayload("SVP_LAYER_IDX", &li, sizeof(int));
            ImGui::Text("移动 %s", lp->params.name.c_str());
            ImGui::EndDragDropSource();
          }
          if (ImGui::BeginDragDropTarget()) {
            if (const ImGuiPayload* pl = ImGui::AcceptDragDropPayload("SVP_LAYER_IDX")) {
              int srcIdx = *static_cast<const int*>(pl->Data);
              if (srcIdx != li && srcIdx >= 0 && srcIdx < static_cast<int>(layers.size()) &&
                  layers[srcIdx]->params.isAudioOnly == lp->params.isAudioOnly) {
                std::swap(layers[srcIdx], layers[li]);
                selectedLayerIdx = li;
                dirty = true;
              }
            }
            ImGui::EndDragDropTarget();
          }

          // Compact Icon Controls (Lock, Visible, Mute — NO verbose Chinese labels!)
          if (lp->params.locked) ImGui::PushStyleColor(ImGuiCol_Button, palette.warn);
          if (ImGui::SmallButton(lp->params.locked ? "锁" : "开")) lp->params.locked = !lp->params.locked;
          if (lp->params.locked) ImGui::PopStyleColor();
          ImGui::SameLine(0, 4);
          if (!lp->params.isAudioOnly) {
            if (!lp->params.visible) ImGui::PushStyleColor(ImGuiCol_Button, palette.danger);
            if (ImGui::SmallButton(lp->params.visible ? "显" : "隐")) lp->params.visible = !lp->params.visible;
            if (!lp->params.visible) ImGui::PopStyleColor();
            ImGui::SameLine(0, 4);
          }
          if (lp->params.muted) ImGui::PushStyleColor(ImGuiCol_Button, palette.danger);
          if (ImGui::SmallButton(lp->params.muted ? "静" : "音")) lp->params.muted = !lp->params.muted;
          if (lp->params.muted) ImGui::PopStyleColor();

          ImGui::PopID();

          // Cue Cells for this Layer
          for (int ci = 0; ci < static_cast<int>(pg.cues.size()); ++ci) {
            const auto& cue = pg.cues[ci];
            std::string ck = cellKey(lp->params.id, cue.id);
            ImGui::TableSetColumnIndex(ci + 1);
            ImGui::PushID(ck.c_str());

            auto cellIt = pg.cells.find(ck);
            bool hasCell = (cellIt != pg.cells.end() && !cellIt->second.mediaId.empty());
            const MediaItem* m = hasCell ? findMedia(cellIt->second.mediaId) : nullptr;
            bool isSelCell = (selectTarget == SelectTarget::Cell && selectedCellKey == ck);
            bool isPlayingThis = (ci == activeCueIdx && hasCell && playState == PlayState::Playing);

            if (isSelCell) ImGui::TableSetBgColor(ImGuiTableBgTarget_CellBg, ImGui::ColorConvertFloat4ToU32(palette.cardSelected));

            if (hasCell && m) {
              std::string cellText = m->name;
              if (ImGui::Selectable(cellText.c_str(), isSelCell, 0, ImVec2(106, 22))) {
                selectedCellKey = ck;
                selectedLayerIdx = li;
                selectedCueIdx = ci;
                selectTarget = SelectTarget::Cell;
              }
              ImGui::SameLine(0, 2);
              if (ImGui::SmallButton("预")) {
                triggerSilentPreviewCell(m->id, lp->params.name + " · " + m->name);
              }

              // Progress Bar inside active Cell (Yellow <=10s, Red <=5s!)
              if (ci == activeCueIdx && lp->hasMedia() && lp->duration() > 0.1) {
                float frac = static_cast<float>(std::clamp(lp->currentTime() / lp->duration(), 0.0, 1.0));
                double rem = lp->duration() - lp->currentTime();
                ImVec4 barCol = palette.accent;
                if (rem <= 5.0) barCol = palette.danger;
                else if (rem <= 10.0) barCol = palette.warn;
                ImGui::PushStyleColor(ImGuiCol_PlotHistogram, barCol);
                char pTxt[32];
                std::snprintf(pTxt, sizeof(pTxt), "%s / %s", fmtMS(lp->currentTime()).c_str(), fmtMS(lp->duration()).c_str());
                ImGui::ProgressBar(frac, ImVec2(-1, 16), pTxt);
                ImGui::PopStyleColor();
              }

              // Drag cell to another cell (BLOCKED while playing per user spec!)
              if (!isPlayingThis && ImGui::BeginDragDropSource()) {
                ImGui::SetDragDropPayload("SVP_CELL_MOVE", ck.c_str(), ck.size() + 1);
                ImGui::Text("移动: %s", m->name.c_str());
                ImGui::EndDragDropSource();
              }

              // Right-click Cell: Locate in Media Library / Clear Cell (blocked if playing)
              if (ImGui::BeginPopupContextItem("cell_ctx")) {
                if (ImGui::MenuItem("在媒体库中定位")) {
                  activeFolderId = m->folderId;
                  selectedMediaId = m->id;
                  selectTarget = SelectTarget::Media;
                }
                if (ImGui::MenuItem("清空单元格", nullptr, false, !isPlayingThis)) {
                  pg.cells.erase(ck);
                  dirty = true;
                }
                ImGui::EndPopup();
              }
            } else {
              if (ImGui::Selectable("##empty", isSelCell, 0, ImVec2(-1, 42))) {
                selectedCellKey = ck;
                selectedLayerIdx = li;
                selectedCueIdx = ci;
                selectTarget = SelectTarget::Cell;
              }
            }

            // Drop Target: accepts Media from Library (even while playing!) OR Cell Move
            if (ImGui::BeginDragDropTarget()) {
              if (const ImGuiPayload* pl = ImGui::AcceptDragDropPayload("SVP_MEDIA")) {
                std::string mid(static_cast<const char*>(pl->Data));
                pg.cells[ck].mediaId = mid;
                dirty = true;
                if (ci == activeCueIdx && playState == PlayState::Playing) {
                  triggerCue(activeCueIdx, true);
                }
              }
              if (const ImGuiPayload* pl = ImGui::AcceptDragDropPayload("SVP_CELL_MOVE")) {
                if (playState != PlayState::Playing) {
                  std::string srcKey(static_cast<const char*>(pl->Data));
                  if (srcKey != ck && pg.cells.count(srcKey)) {
                    pg.cells[ck] = pg.cells[srcKey];
                    pg.cells.erase(srcKey);
                    dirty = true;
                  }
                }
              }
              ImGui::EndDragDropTarget();
            }

            ImGui::PopID();
          }
        }
        ImGui::EndTable();
      }
      ImGui::EndChild();

      // Highlighted Transport & Matrix Add/Remove Bar
      ImGui::Separator();
      if (playState == PlayState::Playing) ImGui::PushStyleColor(ImGuiCol_Button, palette.ok);
      if (ImGui::Button(playState == PlayState::Playing ? TR("btn.pause") : TR("btn.play"), ImVec2(76, 28))) {
        if (playState == PlayState::Playing) setPlayState(PlayState::Paused);
        else setPlayState(PlayState::Playing);
      }
      if (playState == PlayState::Playing) ImGui::PopStyleColor();

      ImGui::SameLine();
      ImGui::PushStyleColor(ImGuiCol_Button, ImVec4(0.65f, 0.18f, 0.18f, 1.0f));
      if (ImGui::Button(TR("btn.stop"), ImVec2(66, 28))) setPlayState(PlayState::Stopped);
      ImGui::PopStyleColor();

      ImGui::SameLine();
      ImGui::PushStyleColor(ImGuiCol_Button, ImVec4(0.18f, 0.44f, 0.72f, 1.0f));
      if (ImGui::Button(TR("btn.reset"), ImVec2(66, 28))) resetCurrentCue();
      ImGui::PopStyleColor();

      ImGui::SameLine(0, 14);
      if (ImGui::Button(TR("btn.add_layer"), ImVec2(74, 28)) && layers.size() < 16) {
        int vc = 0; for (const auto& l : layers) if (!l->params.isAudioOnly) ++vc;
        auto lp = std::make_unique<LayerPlayer>("Layer " + std::to_string(vc + 1), genId("layer"));
        lp->params.w = static_cast<float>(compositor.width());
        lp->params.h = static_cast<float>(compositor.height());
        if (lp->init()) {
          lp->setAudioDevice(audioDevice);
          auto pos = std::find_if(layers.begin(), layers.end(), [](const auto& x) { return x->params.isAudioOnly; });
          layers.insert(pos, std::move(lp));
          dirty = true;
        }
      }
      ImGui::SameLine(0, 2);
      if (ImGui::Button("-##delL", ImVec2(26, 28)) && layers.size() > 1 && selectedLayerIdx >= 0 && selectedLayerIdx < static_cast<int>(layers.size())) {
        layers.erase(layers.begin() + selectedLayerIdx);
        selectedLayerIdx = std::clamp(selectedLayerIdx, 0, static_cast<int>(layers.size()) - 1);
        dirty = true;
      }

      ImGui::SameLine(0, 8);
      if (ImGui::Button(TR("btn.add_cue"), ImVec2(62, 28))) {
        CueConfig nc;
        nc.id = genId("cue");
        char buf[32]; std::snprintf(buf, sizeof(buf), "Cue %02d", static_cast<int>(pg.cues.size()) + 1);
        nc.title = buf;
        pg.cues.push_back(nc);
        dirty = true;
      }
      ImGui::SameLine(0, 2);
      if (ImGui::Button("-##delC", ImVec2(26, 28)) && pg.cues.size() > 1 && selectedCueIdx >= 0 && selectedCueIdx < static_cast<int>(pg.cues.size())) {
        pg.cues.erase(pg.cues.begin() + selectedCueIdx);
        activeCueIdx = std::clamp(activeCueIdx, 0, static_cast<int>(pg.cues.size()) - 1);
        selectedCueIdx = activeCueIdx;
        dirty = true;
      }
    }
    ImGui::EndChild();
  }
  ImGui::EndChild();

  // ==================== RIGHT COLUMN: INSPECTOR / CUELIST PRO / PLAYBACK STATUS ====================
  if (anyRightTab) {
    ImGui::SameLine();
    ImGui::BeginChild("##RightPanel", ImVec2(rightW, totalH), true);
    if (ImGui::BeginTabBar("##RightTabs")) {

      // --- TAB 1: CONTEXT-SENSITIVE GPU INSPECTOR ---
      if (showTabInspector && ImGui::BeginTabItem(TR("panel.inspector"))) {
        ImGui::BeginChild("##InspScroll", ImVec2(-1, 0), false);

        if (selectTarget == SelectTarget::Screen && selectedScreenIdx >= 0 && selectedScreenIdx < static_cast<int>(screens.size())) {
          auto& sc = screens[selectedScreenIdx];
          ImGui::TextColored(palette.accent, "屏幕属性 — %s", sc.name.c_str());
          ImGui::Separator();

          // Physical Display Assignment
          auto displays = outputs.enumerateDisplays();
          std::string curDisp = (sc.monitorIndex >= 0 && sc.monitorIndex < static_cast<int>(displays.size()))
            ? ("#" + std::to_string(sc.monitorIndex + 1) + " " + displays[sc.monitorIndex].name)
            : "未指派物理输出";
          if (ImGui::BeginCombo("物理显卡输出", curDisp.c_str())) {
            if (ImGui::Selectable("未指派", sc.monitorIndex == -1)) sc.monitorIndex = -1;
            for (const auto& d : displays) {
              char lbl[128];
              std::snprintf(lbl, sizeof(lbl), "#%d %s (%dx%d)", d.index + 1, d.name.c_str(), d.width, d.height);
              if (ImGui::Selectable(lbl, sc.monitorIndex == d.index)) {
                sc.monitorIndex = d.index;
                if (outputsEnabled) outputs.syncWithScreens(mainWin, screens, true);
              }
            }
            ImGui::EndCombo();
          }

          // LED Pitch Calculator (Meters -> Exact LED Pixels!)
          if (ImGui::CollapsingHeader("LED 规格与尺寸", ImGuiTreeNodeFlags_DefaultOpen)) {
            if (ImGui::BeginCombo("LED 点间距规格", kLedPitches[sc.ledPitchIdx].label)) {
              for (int i = 0; i < static_cast<int>(sizeof(kLedPitches) / sizeof(kLedPitches[0])); ++i) {
                if (ImGui::Selectable(kLedPitches[i].label, sc.ledPitchIdx == i)) {
                  sc.ledPitchIdx = i;
                  if (kLedPitches[i].pitchMm > 0.0f) {
                    sc.w = std::round((sc.ledWidthMeters * 1000.0f) / kLedPitches[i].pitchMm);
                    sc.h = std::round((sc.ledHeightMeters * 1000.0f) / kLedPitches[i].pitchMm);
                  }
                }
              }
              ImGui::EndCombo();
            }
            if (kLedPitches[sc.ledPitchIdx].pitchMm > 0.0f) {
              bool mChg = false;
              mChg |= ImGui::InputFloat("屏宽 (米)", &sc.ledWidthMeters, 0.5f, 1.0f, "%.2f m");
              mChg |= ImGui::InputFloat("屏高 (米)", &sc.ledHeightMeters, 0.5f, 1.0f, "%.2f m");
              if (mChg) {
                sc.ledWidthMeters = std::max(0.5f, sc.ledWidthMeters);
                sc.ledHeightMeters = std::max(0.5f, sc.ledHeightMeters);
                sc.w = std::round((sc.ledWidthMeters * 1000.0f) / kLedPitches[sc.ledPitchIdx].pitchMm);
                sc.h = std::round((sc.ledHeightMeters * 1000.0f) / kLedPitches[sc.ledPitchIdx].pitchMm);
              }
            }
            ImGui::DragFloat("X", &sc.x, 2.0f, -3840, 7680, "%.0f px");
            ImGui::DragFloat("Y", &sc.y, 2.0f, -2160, 4320, "%.0f px");
            ImGui::DragFloat("宽 W", &sc.w, 2.0f, 64, 7680, "%.0f px");
            ImGui::DragFloat("高 H", &sc.h, 2.0f, 64, 4320, "%.0f px");
            ImGui::SliderFloat("旋转", &sc.rotation, -180.0f, 180.0f, "%.1f°");
            ImGui::Checkbox("显示 LED 网格", &sc.showGrid);
            if (sc.showGrid) ImGui::InputInt("网格像素", &sc.gridSize, 16, 64);
          }
          if (ImGui::CollapsingHeader("颜色调整")) drawColorGradeControls("scr_col", sc.color);
          if (ImGui::CollapsingHeader("羽化")) drawEdge4Controls("scr_feat", sc.feather, "羽化");
          if (ImGui::Button("删除此屏幕", ImVec2(-1, 26))) {
            screens.erase(screens.begin() + selectedScreenIdx);
            selectedScreenIdx = screens.empty() ? -1 : 0;
            selectTarget = SelectTarget::Layer;
          }
        } else if (selectTarget == SelectTarget::Cue && selectedCueIdx >= 0 && selectedCueIdx < static_cast<int>(curPage().cues.size())) {
          auto& pg = curPage();
          auto& cue = pg.cues[selectedCueIdx];
          ImGui::TextColored(palette.accent, "Cue 属性 — %s", cue.title.c_str());
          ImGui::Separator();

          char nameBuf[128] = { 0 };
          std::strncpy(nameBuf, cue.name.c_str(), sizeof(nameBuf) - 1);
          if (ImGui::InputText("节目名称", nameBuf, sizeof(nameBuf))) { cue.name = nameBuf; dirty = true; }

          char noteBuf[128] = { 0 };
          std::strncpy(noteBuf, cue.note.c_str(), sizeof(noteBuf) - 1);
          if (ImGui::InputText("备注", noteBuf, sizeof(noteBuf))) { cue.note = noteBuf; dirty = true; }

          ImGui::SliderFloat("淡入 (秒)", &cue.fadeIn, 0.0f, 5.0f, "%.2f s");
          ImGui::SliderFloat("淡出 (秒)", &cue.fadeOut, 0.0f, 5.0f, "%.2f s");

          const char* endActs[] = { "结尾保持", "循环播放", "结束黑场", "跳转指定 Cue" };
          int ea = static_cast<int>(cue.endAction);
          if (ImGui::Combo("播放结束动作", &ea, endActs, 4)) cue.endAction = static_cast<PlayEndAction>(ea);
          if (cue.endAction == PlayEndAction::JumpCue) {
            if (ImGui::BeginCombo("目标 Cue", cue.jumpTargetCueId.empty() ? "选择 Cue..." : cue.jumpTargetCueId.c_str())) {
              for (const auto& c2 : pg.cues) {
                std::string lbl = c2.title + (c2.name.empty() ? "" : (" - " + c2.name));
                if (ImGui::Selectable(lbl.c_str(), cue.jumpTargetCueId == c2.id)) cue.jumpTargetCueId = c2.id;
              }
              ImGui::EndCombo();
            }
          }

          ImGui::Separator();
          ImGui::Checkbox("Timecode 时间码触发", &cue.tcEnabled);
          char tcBuf[32] = { 0 };
          std::strncpy(tcBuf, cue.tc.c_str(), sizeof(tcBuf) - 1);
          if (ImGui::InputText("触发时码", tcBuf, sizeof(tcBuf))) cue.tc = tcBuf;
          if (ImGui::Button("取当前时码", ImVec2(-1, 24))) { cue.tc = ltc.formatTimecode(); cue.tcEnabled = true; }

          char hkBuf[4] = { cue.hotkey, 0, 0, 0 };
          if (ImGui::InputText("快捷键 (0-9/A-Z)", hkBuf, 2, ImGuiInputTextFlags_CharsUppercase)) {
            char ch = hkBuf[0];
            cue.hotkey = ((ch >= '0' && ch <= '9') || (ch >= 'A' && ch <= 'Z')) ? ch : 0;
          }
          ImGui::InputInt("MIDI 音符号 (-1关)", &cue.midiNote);
          cue.midiNote = std::clamp(cue.midiNote, -1, 127);
        } else if (selectTarget == SelectTarget::Cell && !selectedCellKey.empty() && curPage().cells.count(selectedCellKey)) {
          auto& pg = curPage();
          auto& cl = pg.cells[selectedCellKey];
          const MediaItem* m = findMedia(cl.mediaId);
          ImGui::TextColored(palette.accent, "单元格属性 — %s", m ? m->name.c_str() : "空");
          ImGui::Separator();

          if (ImGui::CollapsingHeader("播放与裁切", ImGuiTreeNodeFlags_DefaultOpen)) {
            ImGui::Checkbox("静音", &cl.muted);
            ImGui::SliderFloat("音量", &cl.volume, 0.0f, 100.0f, "%.0f%%");
            ImGui::SliderFloat("倍速", &cl.speed, 0.25f, 4.0f, "%.2fx");
            float tin = static_cast<float>(cl.trimIn), tout = static_cast<float>(cl.trimOut);
            if (ImGui::DragFloat("入点 (秒)", &tin, 0.1f, 0.0f, 3600.0f, "%.1f s")) cl.trimIn = std::max(0.0, static_cast<double>(tin));
            if (ImGui::DragFloat("出点 (0=全长)", &tout, 0.1f, 0.0f, 3600.0f, "%.1f s")) cl.trimOut = std::max(0.0, static_cast<double>(tout));
            const char* smItems[] = { "跟随图层", "自适应", "等比裁切", "拉伸填满" };
            int sm = cl.scaleMode + 1;
            if (ImGui::Combo("缩放模式", &sm, smItems, 4)) cl.scaleMode = sm - 1;
            const char* bmItems[] = { "跟随图层", "正常", "叠加", "正片叠底", "滤色" };
            int bm = cl.blendMode + 1;
            if (ImGui::Combo("叠加模式", &bm, bmItems, 5)) cl.blendMode = bm - 1;
          }
          if (ImGui::CollapsingHeader("颜色调整")) drawColorGradeControls("cell_col", cl.color);
          if (ImGui::CollapsingHeader("裁剪")) drawEdge4Controls("cell_crop", cl.crop, "裁剪");
          if (ImGui::CollapsingHeader("羽化")) drawEdge4Controls("cell_feat", cl.feather, "羽化");
          if (ImGui::CollapsingHeader("抠像")) drawKeyingControls("cell_key", cl.keying);
        } else if (selectTarget == SelectTarget::Media && !selectedMediaId.empty()) {
          MediaItem* m = findMediaMut(selectedMediaId);
          if (m && m->kind == MediaKind::Pattern) {
            ImGui::TextColored(palette.accent, "测试素材参数 — %s", m->name.c_str());
            ImGui::Separator();
            auto& pp = m->patternParams;
            if (m->pattern == PatternKind::Solid || m->pattern == PatternKind::Crosshair ||
                m->pattern == PatternKind::ScreenId || m->pattern == PatternKind::Strobe || m->pattern == PatternKind::Radar) {
              ImGui::ColorEdit3("自定义颜色", pp.colorA);
            }
            if (m->pattern == PatternKind::Crosshair) {
              ImGui::SliderFloat("线条粗细", &pp.lineThickness, 1.0f, 12.0f, "%.1f px");
              ImGui::SliderFloat("安全框边距", &pp.safeFrameMargin, 2.0f, 30.0f, "%.1f%%");
            }
            if (m->pattern == PatternKind::ScreenId) {
              ImGui::InputInt("网格像素", &pp.gridSize, 16, 64);
              ImGui::SliderFloat("网格线宽", &pp.lineThickness, 1.0f, 8.0f, "%.1f px");
            }
            if (m->pattern == PatternKind::Strobe) {
              ImGui::SliderFloat("频闪频率", &pp.strobeHz, 0.5f, 30.0f, "%.1f Hz");
            }
            if (m->pattern == PatternKind::Radar) {
              const char* rModes[] = { "横向平滑扫描", "纵向平滑扫描", "横纵同时扫描", "平滑扇形扫描" };
              ImGui::Combo("扫描模式", &pp.radarMode, rModes, 4);
              ImGui::SliderFloat("扫描速度", &pp.radarSpeed, 0.05f, 3.0f, "%.2f");
            }
            if (m->pattern == PatternKind::Breathe) {
              ImGui::SliderInt("颜色数量 (3~7)", &pp.breatheCount, 3, 7);
              ImGui::SliderFloat("呼吸速度", &pp.breatheSpeed, 0.05f, 2.0f, "%.2f");
              for (int k = 0; k < pp.breatheCount; ++k) {
                char clbl[32]; std::snprintf(clbl, sizeof(clbl), "预设色 %d", k + 1);
                ImGui::ColorEdit3(clbl, pp.breatheColors[k]);
              }
            }
          } else if (m) {
            ImGui::TextColored(palette.accent, "素材信息 — %s", m->name.c_str());
            ImGui::TextWrapped("路径: %s", m->path.c_str());
            ImGui::Text("格式: %s", m->codec.c_str());
          }
        } else if (selectedLayerIdx >= 0 && selectedLayerIdx < static_cast<int>(layers.size())) {
          auto& lp = layers[selectedLayerIdx]->params;
          ImGui::TextColored(palette.accent, "图层属性 — %s", lp.name.c_str());
          ImGui::Separator();

          char lNameBuf[64] = { 0 };
          std::strncpy(lNameBuf, lp.name.c_str(), sizeof(lNameBuf) - 1);
          if (ImGui::InputText("图层名称", lNameBuf, sizeof(lNameBuf))) { lp.name = lNameBuf; dirty = true; }

          if (ImGui::CollapsingHeader("基础与几何", ImGuiTreeNodeFlags_DefaultOpen)) {
            ImGui::Checkbox("显示", &lp.visible); ImGui::SameLine();
            ImGui::Checkbox("锁定", &lp.locked); ImGui::SameLine();
            ImGui::Checkbox("静音", &lp.muted);
            ImGui::SliderFloat("音量", &lp.volume, 0.0f, 100.0f, "%.0f%%");
            if (!lp.isAudioOnly) {
              ImGui::SliderFloat("不透明度", &lp.opacity, 0.0f, 100.0f, "%.0f%%");
              ImGui::DragFloat("X", &lp.x, 2.0f, -3840, 7680, "%.0f px");
              ImGui::DragFloat("Y", &lp.y, 2.0f, -2160, 4320, "%.0f px");
              ImGui::DragFloat("宽 W", &lp.w, 2.0f, 64, 7680, "%.0f px");
              ImGui::DragFloat("高 H", &lp.h, 2.0f, 64, 4320, "%.0f px");
              ImGui::SliderFloat("旋转", &lp.rotation, -180.0f, 180.0f, "%.1f°");
              const char* smItems[] = { "自适应", "等比裁切", "拉伸填满" };
              int sm = static_cast<int>(lp.scaleMode);
              if (ImGui::Combo("缩放模式", &sm, smItems, 3)) lp.scaleMode = static_cast<ScaleMode>(sm);
              const char* bmItems[] = { "正常", "叠加", "正片叠底", "滤色" };
              int bm = static_cast<int>(lp.blendMode);
              if (ImGui::Combo("叠加模式", &bm, bmItems, 4)) lp.blendMode = static_cast<BlendMode>(bm);
            }
          }
          if (!lp.isAudioOnly) {
            if (ImGui::CollapsingHeader("颜色调整")) {
              ColorGrade cg{ lp.brightness, lp.contrast, lp.saturation, lp.gamma, lp.tempKelvin, {lp.rgb[0], lp.rgb[1], lp.rgb[2]}, lp.hue };
              if (drawColorGradeControls("l_col", cg)) {
                lp.brightness = cg.brightness; lp.contrast = cg.contrast; lp.saturation = cg.saturation;
                lp.gamma = cg.gamma; lp.tempKelvin = cg.tempKelvin; lp.hue = cg.hue;
                lp.rgb[0] = cg.rgb[0]; lp.rgb[1] = cg.rgb[1]; lp.rgb[2] = cg.rgb[2];
              }
            }
            if (ImGui::CollapsingHeader("羽化")) {
              Edge4 ef{ lp.featherTop, lp.featherBottom, lp.featherLeft, lp.featherRight };
              if (drawEdge4Controls("l_feat", ef, "羽化")) {
                lp.featherTop = ef.top; lp.featherBottom = ef.bottom; lp.featherLeft = ef.left; lp.featherRight = ef.right;
              }
            }
            if (ImGui::CollapsingHeader("抠像")) {
              KeyingParams kp{ lp.keyEnabled, lp.keyMode, {lp.keyColor[0], lp.keyColor[1], lp.keyColor[2]}, lp.keyTolerance, lp.keySoftness };
              drawKeyingControls("l_key", kp);
              lp.keyEnabled = kp.enabled; lp.keyMode = kp.mode;
              lp.keyColor[0] = kp.color[0]; lp.keyColor[1] = kp.color[1]; lp.keyColor[2] = kp.color[2];
              lp.keyTolerance = kp.tolerance; lp.keySoftness = kp.softness;
            }
          }
        }
        ImGui::EndChild();
        ImGui::EndTabItem();
      }

      // --- TAB 2: CUELIST PRO (GO AT FRONT + ON AIR / NEXT CARDS + KEYBOARD NAV) ---
      if (showTabCueList && ImGui::BeginTabItem(TR("panel.cuelist"))) {
        auto& pg = curPage();
        // ON AIR + NEXT Banner
        if (activeCueIdx >= 0 && activeCueIdx < static_cast<int>(pg.cues.size())) {
          const auto& ac = pg.cues[activeCueIdx];
          ImGui::PushStyleColor(ImGuiCol_ChildBg, ImVec4(0.11f, 0.25f, 0.16f, 1.0f));
          ImGui::BeginChild("##OnAirCard", ImVec2(-1, 52), true);
          ImGui::TextColored(palette.ok, "ON AIR · %s", ac.title.c_str());
          ImGui::Text("%s  |  淡入 %.1fs", ac.name.empty() ? "-" : ac.name.c_str(), ac.fadeIn);
          ImGui::EndChild();
          ImGui::PopStyleColor();
        }
        if (activeCueIdx + 1 < static_cast<int>(pg.cues.size())) {
          const auto& nc = pg.cues[activeCueIdx + 1];
          ImGui::TextColored(palette.textMuted, "NEXT: %s %s", nc.title.c_str(), nc.name.c_str());
        }

        ImGui::SetNextItemWidth(-1);
        ImGui::InputTextWithHint("##cueSearch", "搜索 Cue...", searchCueBuf, sizeof(searchCueBuf));

        ImGui::BeginChild("##CueListTable", ImVec2(-1, 0), false);
        for (int ci = 0; ci < static_cast<int>(pg.cues.size()); ++ci) {
          const auto& c = pg.cues[ci];
          ImGui::PushID(c.id.c_str());
          bool isAct = (ci == activeCueIdx);
          if (isAct) ImGui::PushStyleColor(ImGuiCol_Button, palette.ok);
          if (ImGui::Button("GO", ImVec2(38, 24))) {
            triggerCue(ci, true);
          }
          if (isAct) ImGui::PopStyleColor();
          ImGui::SameLine();
          std::string lbl = c.title + (c.name.empty() ? "" : (" · " + c.name));
          if (c.tcEnabled) lbl += " [" + c.tc + "]";
          if (ImGui::Selectable(lbl.c_str(), ci == selectedCueIdx, 0, ImVec2(0, 24))) {
            selectedCueIdx = ci;
            selectTarget = SelectTarget::Cue;
          }
          ImGui::PopID();
        }
        ImGui::EndChild();
        ImGui::EndTabItem();
      }

      // --- TAB 3: PLAYBACK STATUS (NON-EMPTY LAYERS ONLY + INSTANT NATIVE SEEK) ---
      if (showTabStatus && ImGui::BeginTabItem(TR("panel.status"))) {
        ImGui::Checkbox("同步拖动全部活跃图层", &syncSeek);
        double maxDur = 0.0, curPos = 0.0;
        for (const auto& l : layers) {
          if (l->hasMedia() && l->duration() > maxDur) { maxDur = l->duration(); curPos = l->currentTime(); }
        }
        ImGui::Text("总进度: %s / %s", fmtMS(curPos).c_str(), fmtMS(maxDur).c_str());
        float mp = static_cast<float>(curPos);
        float md = static_cast<float>(std::max(1.0, maxDur));
        ImGui::SetNextItemWidth(-1);
        if (ImGui::SliderFloat("##stMaster", &mp, 0.0f, md, "%.1f s")) {
          for (auto& l : layers) if (l->hasMedia()) l->seekAbsolute(static_cast<double>(mp));
        }

        ImGui::Separator();
        for (int li = 0; li < static_cast<int>(layers.size()); ++li) {
          auto& l = layers[li];
          if (!l->hasMedia()) continue; // ONLY show layers that have media loaded!
          ImGui::PushID(2000 + li);
          ImGui::Text("%s · %s [%s / %s]", l->params.name.c_str(), l->fileName().c_str(), fmtMS(l->currentTime()).c_str(), fmtMS(l->duration()).c_str());
          float lpF = static_cast<float>(l->currentTime());
          float ldF = static_cast<float>(std::max(1.0, l->duration()));
          ImGui::SetNextItemWidth(-1);
          if (ImGui::SliderFloat("##stLayer", &lpF, 0.0f, ldF, "%.1f s")) {
            if (syncSeek) {
              for (auto& x : layers) if (x->hasMedia()) x->seekAbsolute(static_cast<double>(lpF));
            } else {
              l->seekAbsolute(static_cast<double>(lpF));
            }
          }
          ImGui::PopID();
        }
        ImGui::EndTabItem();
      }

      ImGui::EndTabBar();
    }
    ImGui::EndChild();
  }

  ImGui::End();

  // ==================== MODALS (100% REAL FUNCTIONALITY) ====================
  if (openPrefsModal) { ImGui::OpenPopup(TR("prefs.title")); openPrefsModal = false; }
  if (ImGui::BeginPopupModal(TR("prefs.title"), nullptr, ImGuiWindowFlags_AlwaysAutoResize)) {
    // 1. REAL 3 Themes
    const char* themes[] = { "演播暗夜 (Studio Dark)", "钛金灰蓝 (Titanium Slate)", "剧场暖钨 (Theater Amber)" };
    int tIdx = static_cast<int>(theme);
    if (ImGui::Combo(TR("prefs.theme"), &tIdx, themes, 3)) {
      theme = static_cast<ThemeId>(tIdx);
      palette = applyTheme(theme);
    }

    // 2. REAL 5 Languages
    const char* langs[] = { "简体中文", "繁體中文", "English", "한국어", "日本語" };
    int lIdx = static_cast<int>(lang);
    if (ImGui::Combo(TR("prefs.lang"), &lIdx, langs, 5)) {
      lang = static_cast<LangId>(lIdx);
      I18n::setLang(lang);
    }

    // 3. REAL WASAPI Audio Device Routing (libmpv audio-device)
    std::string curAudLabel = audioDevice;
    for (const auto& [k, v] : audioDevices) if (k == audioDevice) curAudLabel = v;
    if (ImGui::BeginCombo(TR("prefs.audio"), curAudLabel.c_str())) {
      for (const auto& [k, v] : audioDevices) {
        if (ImGui::Selectable(v.c_str(), k == audioDevice)) {
          audioDevice = k;
          applyAudioDeviceToAll();
        }
      }
      ImGui::EndCombo();
    }

    // 4. REAL WinMM MIDI Input Device
    auto midiDevs = midi.enumerateDevices();
    std::string curMidi = (midi.isOpen() && midi.openDeviceIndex() >= 0 && midi.openDeviceIndex() < static_cast<int>(midiDevs.size()))
      ? midiDevs[midi.openDeviceIndex()] : "未连接 MIDI 设备";
    if (ImGui::BeginCombo(TR("prefs.midi"), curMidi.c_str())) {
      if (ImGui::Selectable("断开 MIDI", !midi.isOpen())) midi.close();
      for (int i = 0; i < static_cast<int>(midiDevs.size()); ++i) {
        if (ImGui::Selectable(midiDevs[i].c_str(), midi.isOpen() && midi.openDeviceIndex() == i)) {
          midi.open(i);
        }
      }
      ImGui::EndCombo();
    }
    if (midi.isOpen() && midi.lastNote() >= 0) {
      ImGui::TextColored(palette.ok, "最近收到 MIDI 音符: %d", midi.lastNote());
    }

    // 5. Autosave & Hotkey Guard
    ImGui::InputInt(TR("prefs.autosave"), &autosaveMin, 1, 5);
    autosaveMin = std::clamp(autosaveMin, 0, 60);
    ImGui::Checkbox("Cue 快捷键需按住 Alt (防误触)", &hotkeyRequireAlt);

    ImGui::Separator();
    if (ImGui::Button("关闭", ImVec2(120, 28))) ImGui::CloseCurrentPopup();
    ImGui::EndPopup();
  }

  if (openTcModal) { ImGui::OpenPopup("时间码与 LTC 发生器"); openTcModal = false; }
  if (ImGui::BeginPopupModal("时间码与 LTC 发生器", nullptr, ImGuiWindowFlags_AlwaysAutoResize)) {
    ImGui::TextColored(palette.accent, "当前 SMPTE 时码: %s  (%d fps)", ltc.formatTimecode().c_str(), ltc.fps());
    const char* fpsItems[] = { "24 fps", "25 fps", "30 fps" };
    int fpsIdx = (ltcFps == 24) ? 0 : (ltcFps == 30 ? 2 : 1);
    if (ImGui::Combo("帧率", &fpsIdx, fpsItems, 3)) ltcFps = (fpsIdx == 0 ? 24 : (fpsIdx == 2 ? 30 : 25));
    ImGui::InputInt("起始小时", &ltcStartH); ltcStartH = std::clamp(ltcStartH, 0, 23);
    ImGui::InputInt("起始分钟", &ltcStartM); ltcStartM = std::clamp(ltcStartM, 0, 59);
    ImGui::InputInt("起始秒数", &ltcStartS); ltcStartS = std::clamp(ltcStartS, 0, 59);
    ImGui::Checkbox("输出 48kHz SMPTE LTC 音频信号到声卡", &ltcAudioOut);
    if (!ltc.isRunning()) {
      if (ImGui::Button("启动 LTC 发生器", ImVec2(160, 28))) ltc.start(ltcFps, ltcStartH, ltcStartM, ltcStartS, ltcAudioOut);
    } else {
      if (ImGui::Button("停止 LTC 发生器", ImVec2(160, 28))) ltc.stop();
    }
    ImGui::SameLine();
    if (ImGui::Button("关闭", ImVec2(100, 28))) ImGui::CloseCurrentPopup();
    ImGui::EndPopup();
  }

  if (openBackupModal) { ImGui::OpenPopup("主备联机 (UDP)"); openBackupModal = false; }
  if (ImGui::BeginPopupModal("主备联机 (UDP)", nullptr, ImGuiWindowFlags_AlwaysAutoResize)) {
    const char* roles[] = { "关闭", "主机 (Master - 发送同步指令)", "备机 (Backup - 监听并跟随)" };
    int r = static_cast<int>(backup.role());
    bool roleChg = ImGui::Combo("本机角色", &r, roles, 3);
    ImGui::InputText("备机 IP 地址", backupIpBuf, sizeof(backupIpBuf));
    ImGui::InputInt("UDP 端口", &backupPort);
    backupPort = std::clamp(backupPort, 1024, 65535);
    if (roleChg || ImGui::Button("应用联机配置", ImVec2(140, 28))) {
      backup.configure(static_cast<BackupRole>(r), backupIpBuf, backupPort);
    }
    ImGui::Text("状态: %s | 已发: %d | 已收: %d", backup.isReady() ? "已就绪" : "未启用", backup.sentCount(), backup.recvCount());
    if (ImGui::Button("关闭", ImVec2(100, 28))) ImGui::CloseCurrentPopup();
    ImGui::EndPopup();
  }

  if (openRenameFolderModal) { ImGui::OpenPopup("重命名文件夹"); openRenameFolderModal = false; }
  if (ImGui::BeginPopupModal("重命名文件夹", nullptr, ImGuiWindowFlags_AlwaysAutoResize)) {
    ImGui::InputText("新名称", renameBuf, sizeof(renameBuf));
    if (ImGui::Button("确定", ImVec2(90, 26))) {
      for (auto& f : folders) if (f.id == renameFolderId && renameBuf[0]) f.name = renameBuf;
      dirty = true;
      ImGui::CloseCurrentPopup();
    }
    ImGui::SameLine();
    if (ImGui::Button("取消", ImVec2(90, 26))) ImGui::CloseCurrentPopup();
    ImGui::EndPopup();
  }

  // 3-Button Close Confirmation Popup (保存并退出 / 直接退出 / 取消)
  if (openQuitConfirm) { ImGui::OpenPopup("确认退出 Stage Visual Player"); openQuitConfirm = false; }
  if (ImGui::BeginPopupModal("确认退出 Stage Visual Player", nullptr, ImGuiWindowFlags_AlwaysAutoResize)) {
    ImGui::Text("退出前是否保存当前工程？");
    ImGui::Spacing();
    if (ImGui::Button("保存并退出", ImVec2(110, 30))) {
      std::string p = projectPath.empty() ? saveProjectDialog(projectName + ".svp") : projectPath;
      if (!p.empty()) {
        std::string err;
        saveProjectToFile(p, makeSnapshot(), err);
      }
      forceQuit = true;
      glfwSetWindowShouldClose(mainWin, GLFW_TRUE);
      ImGui::CloseCurrentPopup();
    }
    ImGui::SameLine();
    if (ImGui::Button("直接退出", ImVec2(100, 30))) {
      forceQuit = true;
      glfwSetWindowShouldClose(mainWin, GLFW_TRUE);
      ImGui::CloseCurrentPopup();
    }
    ImGui::SameLine();
    if (ImGui::Button("取消", ImVec2(80, 30))) {
      glfwSetWindowShouldClose(mainWin, GLFW_FALSE);
      ImGui::CloseCurrentPopup();
    }
    ImGui::EndPopup();
  }
}

} // namespace svp

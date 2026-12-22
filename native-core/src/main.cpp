#include "app_state.h"
#include "gl_loader.h"
#include "mpv_bridge.h"
#include "i18n.h"
#include "theme.h"

#include <GLFW/glfw3.h>
#include <imgui.h>
#include <imgui_impl_glfw.h>
#include <imgui_impl_opengl3.h>

#include <algorithm>
#include <clocale>
#include <cstdio>
#include <filesystem>
#include <memory>
#include <string>
#include <vector>

#ifdef _WIN32
#include <windows.h>
#endif

using namespace svp;

namespace {

ShowApp* g_app = nullptr;

void onFileDrop(GLFWwindow* /*win*/, int count, const char** paths) {
  if (!g_app || count <= 0) return;
  std::vector<std::string> files;
  for (int i = 0; i < count; ++i) {
    if (!paths[i]) continue;
    std::string p(paths[i]);
    try {
      auto fsPath = std::filesystem::u8path(p);
      if (std::filesystem::is_directory(fsPath)) {
        g_app->importMediaFolder(p);
      } else if (std::filesystem::is_regular_file(fsPath)) {
        files.push_back(p);
      }
    } catch (...) {}
  }
  if (!files.empty()) {
    g_app->importMediaFiles(files, g_app->activeFolderId);
  }
}

void onWindowClose(GLFWwindow* win) {
  if (!g_app) return;
  if (!g_app->forceQuit) {
    glfwSetWindowShouldClose(win, GLFW_FALSE);
    g_app->openQuitConfirm = true;
  }
}

void loadChineseFont(ImGuiIO& io) {
  const char* candidates[] = {
    "C:/Windows/Fonts/msyh.ttc",
    "C:/Windows/Fonts/msyh.ttf",
    "C:/Windows/Fonts/simhei.ttf",
    "/usr/share/fonts/opentype/noto/NotoSansCJK-Regular.ttc",
    "/System/Library/Fonts/PingFang.ttc"
  };
  for (const char* path : candidates) {
    if (std::filesystem::exists(path)) {
      io.Fonts->AddFontFromFileTTF(path, 16.5f, nullptr, io.Fonts->GetGlyphRangesChineseFull());
      return;
    }
  }
  io.Fonts->AddFontDefault();
}

void showFatalError(const std::string& msg) {
  std::fprintf(stderr, "[SVP Fatal] %s\n", msg.c_str());
#ifdef _WIN32
  int wlen = MultiByteToWideChar(CP_UTF8, 0, msg.c_str(), -1, nullptr, 0);
  std::wstring wmsg(wlen, L'\0');
  MultiByteToWideChar(CP_UTF8, 0, msg.c_str(), -1, wmsg.data(), wlen);
  MessageBoxW(nullptr, wmsg.c_str(), L"Stage Visual Player 启动失败", MB_OK | MB_ICONERROR);
#endif
}

} // namespace

int main() {
  std::setlocale(LC_NUMERIC, "C");

  if (!glfwInit()) {
    showFatalError("GLFW 初始化失败");
    return 1;
  }

  std::string mpvErr;
  if (!mpv::loadLibrary(mpvErr)) {
    showFatalError(mpvErr);
    glfwTerminate();
    return 1;
  }

  glfwWindowHint(GLFW_CONTEXT_VERSION_MAJOR, 3);
  glfwWindowHint(GLFW_CONTEXT_VERSION_MINOR, 3);
  glfwWindowHint(GLFW_OPENGL_PROFILE, GLFW_OPENGL_CORE_PROFILE);
  glfwWindowHint(GLFW_MAXIMIZED, GLFW_TRUE);

  GLFWwindow* mainWin = glfwCreateWindow(1560, 940, "Stage Visual Player 3.0", nullptr, nullptr);
  if (!mainWin) {
    showFatalError("创建 OpenGL 3.3 主窗口失败，请确认显卡驱动支持 OpenGL 3.3+");
    mpv::unloadLibrary();
    glfwTerminate();
    return 1;
  }

  glfwMakeContextCurrent(mainWin);
  glfwSwapInterval(1);

  if (!gl::loadFunctions()) {
    showFatalError("加载 OpenGL 3.3 Core 函数失败");
    glfwDestroyWindow(mainWin);
    mpv::unloadLibrary();
    glfwTerminate();
    return 1;
  }

  ShowApp app;
  app.mainWin = mainWin;
  g_app = &app;

  if (!app.compositor.init(1920, 1080) || !app.patternRenderer.init()) {
    showFatalError("初始化 GPU GLSL 渲染合成器失败");
    glfwDestroyWindow(mainWin);
    mpv::unloadLibrary();
    glfwTerminate();
    return 1;
  }

  app.previewPlayer = std::make_unique<LayerPlayer>("Preview", "pvw_silent");
  app.previewPlayer->params.muted = true;
  app.previewPlayer->init();

  glfwSetDropCallback(mainWin, onFileDrop);
  glfwSetWindowCloseCallback(mainWin, onWindowClose);

  // Initialize Dear ImGui
  IMGUI_CHECKVERSION();
  ImGui::CreateContext();
  ImGuiIO& io = ImGui::GetIO();
  io.ConfigFlags |= ImGuiConfigFlags_NavEnableKeyboard;
  loadChineseFont(io);
  app.palette = applyTheme(app.theme);
  I18n::setLang(app.lang);

  ImGui_ImplGlfw_InitForOpenGL(mainWin, true);
  ImGui_ImplOpenGL3_Init("#version 330");

  app.initNewProject();

  double lastTime = glfwGetTime();
  app.lastAutosaveSec = lastTime;

  while (!glfwWindowShouldClose(mainWin)) {
    glfwPollEvents();
    glfwMakeContextCurrent(mainWin);

    double curTime = glfwGetTime();
    double dt = std::clamp(curTime - lastTime, 0.0, 0.1);
    lastTime = curTime;
    app.nowSec = static_cast<float>(curTime);

    // 1. Tick Countdown & LTC Timecode
    if (app.countdownRunning && app.countdownSec > 0.0) {
      app.countdownSec = std::max(0.0, app.countdownSec - dt);
      if (app.countdownSec <= 0.0) app.countdownRunning = false;
    }
    if (app.ltc.isRunning()) {
      app.ltc.tick(dt);
      std::string tcStr = app.ltc.formatTimecode();
      if (tcStr != app.lastTriggeredTc) {
        auto& pg = app.curPage();
        for (int ci = 0; ci < static_cast<int>(pg.cues.size()); ++ci) {
          if (pg.cues[ci].tcEnabled && pg.cues[ci].tc == tcStr) {
            app.lastTriggeredTc = tcStr;
            app.triggerCue(ci, true);
            break;
          }
        }
      }
    }

    // 2. Poll real WinMM MIDI input -> trigger bound Cue
    int midiNote = -1;
    while (app.midi.popNote(midiNote)) {
      auto& pg = app.curPage();
      for (int ci = 0; ci < static_cast<int>(pg.cues.size()); ++ci) {
        if (pg.cues[ci].midiNote == midiNote) {
          app.triggerCue(ci, true);
          break;
        }
      }
    }

    // 3. Poll real UDP Backup Sync packets
    SyncCommand syncCmd;
    while (app.backup.pollCommand(syncCmd)) {
      if (syncCmd.pageIndex >= 0 && syncCmd.pageIndex < static_cast<int>(app.pages.size())) {
        app.activePageIdx = syncCmd.pageIndex;
      }
      if (syncCmd.action == "go") app.triggerCue(syncCmd.cueIndex, syncCmd.flag != 0, true);
      else if (syncCmd.action == "play") app.setPlayState(PlayState::Playing, true);
      else if (syncCmd.action == "pause") app.setPlayState(PlayState::Paused, true);
      else if (syncCmd.action == "stop") app.setPlayState(PlayState::Stopped, true);
      else if (syncCmd.action == "hold") { if (app.hold != (syncCmd.flag != 0)) app.toggleHold(true); }
      else if (syncCmd.action == "blackout") { if (app.blackout != (syncCmd.flag != 0)) app.toggleBlackout(true); }
    }

    // 4. Periodic 5-min .svp autosave
    if (app.autosaveMin > 0 && app.dirty && (curTime - app.lastAutosaveSec) >= app.autosaveMin * 60.0) {
      app.lastAutosaveSec = curTime;
      std::string autoPath = app.projectPath.empty() ? "SVP_AutoSave.svp" : (app.projectPath + ".autosave.svp");
      std::string err;
      saveProjectToFile(autoPath, app.makeSnapshot(), err);
    }

    // 5. Update every LayerPlayer + resolve active Cue cells + render GPU stage
    auto& pg = app.curPage();
    const CueConfig* activeCue = (app.activeCueIdx >= 0 && app.activeCueIdx < static_cast<int>(pg.cues.size()))
      ? &pg.cues[app.activeCueIdx] : nullptr;

    std::vector<RenderLayerSlot> renderSlots;
    renderSlots.reserve(app.layers.size());

    for (auto& lp : app.layers) {
      if (!lp) continue;
      const CellConfig* cell = nullptr;
      const MediaItem* media = nullptr;
      if (activeCue) {
        auto it = pg.cells.find(app.cellKey(lp->params.id, activeCue->id));
        if (it != pg.cells.end() && !it->second.mediaId.empty()) {
          cell = &it->second;
          media = app.findMedia(cell->mediaId);
        }
      }
      lp->syncAudioAndSpeed(
        app.masterVolume,
        cell ? cell->muted : false,
        cell ? cell->volume : 100.0f,
        cell ? cell->speed : 1.0f,
        cell ? (cell->playMode == PlayEndAction::Loop) : true
      );
      lp->updateAndRenderToFbo();
      renderSlots.push_back({ lp.get(), cell, media });
    }

    if (app.previewActive && app.previewPlayer && app.previewPlayer->hasMedia()) {
      app.previewPlayer->syncAudioAndSpeed(0.0f, true); // Strictly silent!
      app.previewPlayer->updateAndRenderToFbo();
    }

    app.compositor.renderStage(renderSlots, app.patternRenderer, app.masterBrightness, app.nowSec);

    // 6. Present shared GPU texture to ALL open physical monitors (0ms sync, per-Screen crop + fill!)
    GLuint outTex = app.hold ? app.compositor.holdTexture() : app.compositor.liveTexture();
    app.outputs.presentAll(mainWin, outTex, app.compositor.width(), app.compositor.height(), app.screens, app.blackout);

    // 7. Render full SVP 3.0 Pro Console UI
    ImGui_ImplOpenGL3_NewFrame();
    ImGui_ImplGlfw_NewFrame();
    ImGui::NewFrame();

    app.renderConsoleUI();

    ImGui::Render();
    int fbW = 1, fbH = 1;
    glfwGetFramebufferSize(mainWin, &fbW, &fbH);
    glViewport(0, 0, fbW, fbH);
    glClearColor(0.05f, 0.055f, 0.068f, 1.0f);
    glClear(GL_COLOR_BUFFER_BIT);
    ImGui_ImplOpenGL3_RenderDrawData(ImGui::GetDrawData());
    glfwSwapBuffers(mainWin);
  }

  // Clean shutdown
  app.ltc.stop();
  app.midi.close();
  app.backup.shutdown();
  app.outputs.closeAll(mainWin);
  app.previewPlayer.reset();
  app.layers.clear();
  app.patternRenderer.destroy();
  app.compositor.destroy();
  ImGui_ImplOpenGL3_Shutdown();
  ImGui_ImplGlfw_Shutdown();
  ImGui::DestroyContext();
  glfwDestroyWindow(mainWin);
  mpv::unloadLibrary();
  glfwTerminate();
  return 0;
}

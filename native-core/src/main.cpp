#include "gl_loader.h"
#include "mpv_bridge.h"
#include "layer_player.h"
#include "compositor.h"
#include "output_manager.h"
#include "win_dialogs.h"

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

struct AppState {
  std::vector<std::unique_ptr<LayerPlayer>> layers;
  int selectedLayer = 0;
  bool isPlaying = false;
  bool hold = false;
  bool blackout = false;
  bool syncSeek = true;
  float masterBrightness = 100.0f;
  float masterVolume = 100.0f;
  int stagePreset = 0; // 0: 1920x1080, 1: 3840x2160, 2: 3840x1080
  std::string statusMsg = "就绪 — 可拖拽视频文件到窗口，或点击图层「加载」直接播放 HAP / DXV3 / H.264 / HEVC";
};

AppState* g_app = nullptr;

std::string fmtTime(double sec) {
  if (sec < 0.0) sec = 0.0;
  int total = static_cast<int>(sec);
  int m = total / 60;
  int s = total % 60;
  int ms = static_cast<int>((sec - total) * 10.0);
  char buf[32];
  std::snprintf(buf, sizeof(buf), "%02d:%02d.%d", m, s, ms);
  return buf;
}

void onFileDrop(GLFWwindow* /*win*/, int count, const char** paths) {
  if (!g_app || count <= 0 || g_app->layers.empty()) return;
  int idx = std::clamp(g_app->selectedLayer, 0, static_cast<int>(g_app->layers.size()) - 1);
  for (int i = 0; i < count; ++i) {
    int target = idx + i;
    if (target >= static_cast<int>(g_app->layers.size())) break;
    g_app->layers[target]->loadFile(paths[i], g_app->isPlaying);
    g_app->statusMsg = "已加载到 " + g_app->layers[target]->params.name + ": " + g_app->layers[target]->fileName();
  }
}

void applyProDarkStyle() {
  ImGuiStyle& s = ImGui::GetStyle();
  s.WindowRounding = 0.0f;
  s.FrameRounding = 3.0f;
  s.GrabRounding = 3.0f;
  s.TabRounding = 3.0f;
  s.ItemSpacing = ImVec2(8, 6);
  s.FramePadding = ImVec2(8, 5);
  s.WindowPadding = ImVec2(10, 10);

  ImVec4* c = s.Colors;
  c[ImGuiCol_WindowBg] = ImVec4(0.075f, 0.082f, 0.098f, 1.0f);
  c[ImGuiCol_ChildBg] = ImVec4(0.095f, 0.104f, 0.125f, 1.0f);
  c[ImGuiCol_FrameBg] = ImVec4(0.145f, 0.160f, 0.195f, 1.0f);
  c[ImGuiCol_FrameBgHovered] = ImVec4(0.200f, 0.225f, 0.275f, 1.0f);
  c[ImGuiCol_FrameBgActive] = ImVec4(0.240f, 0.275f, 0.340f, 1.0f);
  c[ImGuiCol_Button] = ImVec4(0.165f, 0.185f, 0.225f, 1.0f);
  c[ImGuiCol_ButtonHovered] = ImVec4(0.230f, 0.265f, 0.330f, 1.0f);
  c[ImGuiCol_ButtonActive] = ImVec4(0.180f, 0.480f, 0.850f, 1.0f);
  c[ImGuiCol_Header] = ImVec4(0.160f, 0.240f, 0.360f, 1.0f);
  c[ImGuiCol_HeaderHovered] = ImVec4(0.200f, 0.310f, 0.470f, 1.0f);
  c[ImGuiCol_HeaderActive] = ImVec4(0.220f, 0.380f, 0.600f, 1.0f);
  c[ImGuiCol_SliderGrab] = ImVec4(0.220f, 0.600f, 0.940f, 1.0f);
  c[ImGuiCol_SliderGrabActive] = ImVec4(0.350f, 0.720f, 1.000f, 1.0f);
  c[ImGuiCol_Border] = ImVec4(0.180f, 0.200f, 0.245f, 1.0f);
  c[ImGuiCol_Text] = ImVec4(0.920f, 0.935f, 0.960f, 1.0f);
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
      io.Fonts->AddFontFromFileTTF(path, 17.0f, nullptr, io.Fonts->GetGlyphRangesChineseFull());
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
  MessageBoxW(nullptr, wmsg.c_str(), L"SVP 原生内核启动失败", MB_OK | MB_ICONERROR);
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

  GLFWwindow* mainWin = glfwCreateWindow(1480, 900, "SVP 3.0 原生 C++ 播放内核测试版 (libmpv + OpenGL 共享显存)", nullptr, nullptr);
  if (!mainWin) {
    showFatalError("创建 OpenGL 3.3 主窗口失败，请确认显卡驱动支持 OpenGL 3.3+");
    mpv::unloadLibrary();
    glfwTerminate();
    return 1;
  }

  glfwMakeContextCurrent(mainWin);
  glfwSwapInterval(1); // VSync on main window only; secondary outputs use SwapInterval(0)

  if (!gl::loadFunctions()) {
    showFatalError("加载 OpenGL 3.3 Core 函数失败");
    glfwDestroyWindow(mainWin);
    mpv::unloadLibrary();
    glfwTerminate();
    return 1;
  }

  StageCompositor compositor;
  if (!compositor.init(1920, 1080)) {
    showFatalError("初始化 GPU GLSL 合成器失败");
    glfwDestroyWindow(mainWin);
    mpv::unloadLibrary();
    glfwTerminate();
    return 1;
  }

  OutputManager outputs;
  AppState app;
  g_app = &app;
  glfwSetDropCallback(mainWin, onFileDrop);

  // Create 3 independent native layers by default
  for (int i = 1; i <= 3; ++i) {
    auto lp = std::make_unique<LayerPlayer>("Layer " + std::to_string(i));
    if (lp->init()) {
      app.layers.push_back(std::move(lp));
    }
  }

  // Initialize Dear ImGui
  IMGUI_CHECKVERSION();
  ImGui::CreateContext();
  ImGuiIO& io = ImGui::GetIO();
  io.ConfigFlags |= ImGuiConfigFlags_NavEnableKeyboard;
  loadChineseFont(io);
  applyProDarkStyle();

  ImGui_ImplGlfw_InitForOpenGL(mainWin, true);
  ImGui_ImplOpenGL3_Init("#version 330");

  auto setAllPlaying = [&](bool play) {
    app.isPlaying = play;
    for (auto& l : app.layers) {
      if (l->hasMedia()) l->setPaused(!play);
    }
  };

  auto stopAll = [&]() {
    app.isPlaying = false;
    for (auto& l : app.layers) {
      if (l->hasMedia()) l->stopAndReset();
    }
  };

  auto seekAll = [&](double targetSec) {
    for (auto& l : app.layers) {
      if (l->hasMedia()) l->seekAbsolute(targetSec);
    }
  };

  auto toggleHold = [&]() {
    if (!app.hold) {
      // Capture current live GPU frame in 1 blit — NEVER pause any decoder!
      compositor.captureHoldFrame();
      app.hold = true;
    } else {
      // Resume live output immediately on next frame — ZERO seek, ZERO freeze!
      app.hold = false;
    }
  };

  // Main 60fps native loop
  while (!glfwWindowShouldClose(mainWin)) {
    glfwPollEvents();
    glfwMakeContextCurrent(mainWin);

    // Spacebar Play/Pause when not typing into a text input
    if (!io.WantTextInput && ImGui::IsKeyPressed(ImGuiKey_Space, false)) {
      setAllPlaying(!app.isPlaying);
    }

    // 1. Update every independent LayerPlayer (native libmpv -> its own GPU FBO)
    for (auto& l : app.layers) {
      l->syncAudioAndSpeed(app.masterVolume);
      l->updateAndRenderToFbo();
    }

    // 2. GPU GLSL composite all layers into live stageFbo (single decode!)
    compositor.renderStage(app.layers, app.masterBrightness);

    // 3. Present shared VRAM texture to ALL open physical output displays (0ms sync!)
    GLuint outputTex = app.hold ? compositor.holdTexture() : compositor.liveTexture();
    outputs.presentAll(mainWin, outputTex, app.blackout);

    // 4. Render native ImGui test console in mainWin
    ImGui_ImplOpenGL3_NewFrame();
    ImGui_ImplGlfw_NewFrame();
    ImGui::NewFrame();

    int winW = 1, winH = 1;
    glfwGetWindowSize(mainWin, &winW, &winH);

    ImGui::SetNextWindowPos(ImVec2(0, 0));
    ImGui::SetNextWindowSize(ImVec2(static_cast<float>(winW), static_cast<float>(winH)));
    ImGuiWindowFlags rootFlags = ImGuiWindowFlags_NoTitleBar | ImGuiWindowFlags_NoResize | ImGuiWindowFlags_NoMove | ImGuiWindowFlags_NoCollapse | ImGuiWindowFlags_NoBringToFrontOnFocus;
    ImGui::Begin("##SVPRoot", nullptr, rootFlags);

    // ==================== TOP TRANSPORT BAR ====================
    {
      if (app.isPlaying) ImGui::PushStyleColor(ImGuiCol_Button, ImVec4(0.10f, 0.56f, 0.28f, 1.0f));
      if (ImGui::Button(app.isPlaying ? " 暂停 (Space) " : " 播放 (Space) ", ImVec2(130, 34))) {
        setAllPlaying(!app.isPlaying);
      }
      if (app.isPlaying) ImGui::PopStyleColor();

      ImGui::SameLine();
      if (ImGui::Button(" 停止重置 ", ImVec2(95, 34))) {
        stopAll();
      }

      ImGui::SameLine(0, 18);
      if (app.hold) ImGui::PushStyleColor(ImGuiCol_Button, ImVec4(0.86f, 0.55f, 0.06f, 1.0f));
      if (ImGui::Button(app.hold ? " HOLD 冻结中 " : " HOLD 冻结输出 ", ImVec2(135, 34))) {
        toggleHold();
      }
      if (app.hold) ImGui::PopStyleColor();

      ImGui::SameLine();
      if (app.blackout) ImGui::PushStyleColor(ImGuiCol_Button, ImVec4(0.80f, 0.16f, 0.16f, 1.0f));
      if (ImGui::Button(app.blackout ? " BLACKOUT 黑场中 " : " BLACKOUT 黑场 ", ImVec2(145, 34))) {
        app.blackout = !app.blackout;
      }
      if (app.blackout) ImGui::PopStyleColor();

      ImGui::SameLine(0, 20);
      ImGui::SetNextItemWidth(130);
      ImGui::SliderFloat("主亮度##mb", &app.masterBrightness, 0.0f, 100.0f, "%.0f%%");
      ImGui::SameLine(0, 14);
      ImGui::SetNextItemWidth(130);
      ImGui::SliderFloat("主音量##mv", &app.masterVolume, 0.0f, 100.0f, "%.0f%%");

      ImGui::SameLine(0, 18);
      const char* stagePresets[] = { "画布 1920x1080", "画布 3840x2160 (4K)", "画布 3840x1080" };
      ImGui::SetNextItemWidth(165);
      if (ImGui::Combo("##stageRes", &app.stagePreset, stagePresets, 3)) {
        int nw = (app.stagePreset == 0) ? 1920 : 3840;
        int nh = (app.stagePreset == 1) ? 2160 : 1080;
        compositor.resize(nw, nh);
        for (auto& l : app.layers) {
          l->params.w = static_cast<float>(nw);
          l->params.h = static_cast<float>(nh);
        }
      }

      ImGui::SameLine(0, 16);
      ImGui::TextColored(ImVec4(0.35f, 0.85f, 0.55f, 1.0f), "%.1f FPS | 活跃输出: %zu", io.Framerate, outputs.activeCount());
    }

    ImGui::Separator();

    float availH = ImGui::GetContentRegionAvail().y - 26.0f;
    float leftW = 350.0f;
    float rightW = 340.0f;
    float centerW = std::max(320.0f, ImGui::GetContentRegionAvail().x - leftW - rightW - 16.0f);

    // ==================== LEFT PANEL: OUTPUTS + LAYERS ====================
    ImGui::BeginChild("##LeftPane", ImVec2(leftW, availH), true);
    {
      ImGui::TextColored(ImVec4(0.40f, 0.78f, 1.0f, 1.0f), "物理扩展屏输出 (最多 4 路无边框)");
      auto displays = outputs.enumerateDisplays();
      for (const auto& d : displays) {
        bool active = outputs.isMonitorActive(d.index);
        ImGui::PushID(d.index);
        if (active) ImGui::PushStyleColor(ImGuiCol_Button, ImVec4(0.10f, 0.55f, 0.30f, 1.0f));
        char btnLabel[160];
        std::snprintf(btnLabel, sizeof(btnLabel), "%s #%d %s (%dx%d @%dHz)%s",
          active ? "[已输出]" : "[开启]", d.index + 1, d.primary ? "主屏" : "扩展屏",
          d.width, d.height, d.refreshRate, active ? " - 点击关闭" : "");
        if (ImGui::Button(btnLabel, ImVec2(-1, 30))) {
          if (active) outputs.closeOutputOnMonitor(mainWin, d.index);
          else outputs.openOutputOnMonitor(mainWin, d.index);
        }
        if (active) ImGui::PopStyleColor();
        ImGui::PopID();
      }
      if (outputs.activeCount() > 0) {
        if (ImGui::Button("关闭全部扩展输出", ImVec2(-1, 26))) {
          outputs.closeAll(mainWin);
        }
      }

      ImGui::Spacing();
      ImGui::Separator();
      ImGui::Spacing();

      ImGui::TextColored(ImVec4(0.40f, 0.78f, 1.0f, 1.0f), "图层列表 (每层独立解码实例，上层盖下层)");
      if (ImGui::Button("+ 添加图层", ImVec2(105, 28)) && app.layers.size() < 16) {
        auto lp = std::make_unique<LayerPlayer>("Layer " + std::to_string(app.layers.size() + 1));
        lp->params.w = static_cast<float>(compositor.width());
        lp->params.h = static_cast<float>(compositor.height());
        if (lp->init()) {
          app.layers.push_back(std::move(lp));
          app.selectedLayer = static_cast<int>(app.layers.size()) - 1;
        }
      }
      ImGui::SameLine();
      if (ImGui::Button("- 删除选中", ImVec2(105, 28)) && app.layers.size() > 1) {
        app.layers.erase(app.layers.begin() + app.selectedLayer);
        app.selectedLayer = std::clamp(app.selectedLayer, 0, static_cast<int>(app.layers.size()) - 1);
      }
      ImGui::SameLine();
      if (ImGui::Button("复制到全层", ImVec2(-1, 28))) {
        if (app.selectedLayer >= 0 && app.selectedLayer < static_cast<int>(app.layers.size())) {
          std::string src = app.layers[app.selectedLayer]->filePath();
          if (!src.empty()) {
            for (auto& l : app.layers) l->loadFile(src, app.isPlaying);
            app.statusMsg = "已将同一视频加载到全部 " + std::to_string(app.layers.size()) + " 个独立图层（可测试单层开声绝不倍速）";
          }
        }
      }

      ImGui::Spacing();

      for (int i = 0; i < static_cast<int>(app.layers.size()); ++i) {
        auto& l = app.layers[i];
        bool isSel = (i == app.selectedLayer);
        ImGui::PushID(i);

        ImVec4 bg = isSel ? ImVec4(0.14f, 0.24f, 0.38f, 1.0f) : ImVec4(0.11f, 0.12f, 0.145f, 1.0f);
        ImGui::PushStyleColor(ImGuiCol_ChildBg, bg);
        ImGui::BeginChild("##LCard", ImVec2(-1, 86), true);

        if (ImGui::Selectable(l->params.name.c_str(), isSel, 0, ImVec2(95, 22))) {
          app.selectedLayer = i;
        }
        ImGui::SameLine();
        if (ImGui::SmallButton(l->params.visible ? "显示" : "隐藏")) {
          l->params.visible = !l->params.visible;
        }
        ImGui::SameLine();
        if (!l->params.muted) ImGui::PushStyleColor(ImGuiCol_Button, ImVec4(0.14f, 0.48f, 0.28f, 1.0f));
        if (ImGui::SmallButton(l->params.muted ? "静音" : "有声")) {
          l->params.muted = !l->params.muted;
        }
        if (!l->params.muted) ImGui::PopStyleColor();
        ImGui::SameLine();
        if (ImGui::SmallButton("加载")) {
          app.selectedLayer = i;
          std::string path = openMediaFileDialog();
          if (!path.empty()) {
            l->loadFile(path, app.isPlaying);
            app.statusMsg = "已加载到 " + l->params.name + ": " + l->fileName();
          }
        }
        ImGui::SameLine();
        if (ImGui::SmallButton("清空")) {
          l->unload();
        }

        if (l->hasMedia()) {
          ImGui::TextWrapped("%s", l->fileName().c_str());
          ImGui::TextColored(ImVec4(0.55f, 0.78f, 0.98f, 1.0f),
            "编码: %s | 解码: %s | %dx%d",
            l->codecName().empty() ? "检测中..." : l->codecName().c_str(),
            l->hwdecCurrent().empty() ? "Native FFmpeg" : l->hwdecCurrent().c_str(),
            l->texWidth(), l->texHeight());
        } else {
          ImGui::TextDisabled("空图层 — 点击「加载」或直接拖入视频文件");
        }

        ImGui::EndChild();
        ImGui::PopStyleColor();
        ImGui::PopID();
      }
    }
    ImGui::EndChild();

    ImGui::SameLine();

    // ==================== CENTER PANEL: LIVE GPU PREVIEW + SCRUBBING ====================
    ImGui::BeginChild("##CenterPane", ImVec2(centerW, availH), true);
    {
      ImGui::TextColored(ImVec4(0.40f, 0.78f, 1.0f, 1.0f),
        "舞台实时预览 (%dx%d) — 与扩展屏共享同一显存纹理 (0ms 同步)",
        compositor.width(), compositor.height());

      float previewH = availH * 0.56f;
      ImVec2 pAvail = ImVec2(ImGui::GetContentRegionAvail().x, previewH);
      float stageAspect = static_cast<float>(compositor.width()) / std::max(1.0f, static_cast<float>(compositor.height()));
      float drawW = pAvail.x;
      float drawH = drawW / stageAspect;
      if (drawH > pAvail.y) {
        drawH = pAvail.y;
        drawW = drawH * stageAspect;
      }
      float padX = (pAvail.x - drawW) * 0.5f;
      float padY = (pAvail.y - drawH) * 0.5f;
      if (padY > 0) ImGui::Dummy(ImVec2(0, padY));
      if (padX > 0) ImGui::SetCursorPosX(ImGui::GetCursorPosX() + padX);

      // UV (0,1) -> (1,0) flips OpenGL bottom-up texture to ImGui top-down
      ImGui::Image(
        (ImTextureID)(uintptr_t)compositor.liveTexture(),
        ImVec2(drawW, drawH),
        ImVec2(0.0f, 1.0f),
        ImVec2(1.0f, 0.0f),
        ImVec4(1, 1, 1, 1),
        ImVec4(0.22f, 0.26f, 0.34f, 1.0f)
      );

      ImGui::Spacing();
      ImGui::Separator();
      ImGui::Spacing();

      // Master & Per-Layer Scrubbing Panel
      ImGui::TextColored(ImVec4(0.40f, 0.78f, 1.0f, 1.0f), "播放状态与实时拖动进度条 (原生支持 HAP / DXV3 瞬时拖动)");
      ImGui::SameLine(0, 16);
      ImGui::Checkbox("同步拖动全部活跃图层", &app.syncSeek);

      // Compute master max duration & representative current time
      double masterDur = 0.0;
      double masterPos = 0.0;
      for (const auto& l : app.layers) {
        if (l->hasMedia() && l->duration() > masterDur) {
          masterDur = l->duration();
          masterPos = l->currentTime();
        }
      }

      float mPosF = static_cast<float>(masterPos);
      float mDurF = static_cast<float>(std::max(1.0, masterDur));
      ImGui::Text("总进度: %s / %s", fmtTime(masterPos).c_str(), fmtTime(masterDur).c_str());
      ImGui::SetNextItemWidth(-1);
      if (ImGui::SliderFloat("##masterSeek", &mPosF, 0.0f, mDurF, "%.1f s")) {
        seekAll(static_cast<double>(mPosF));
      }

      ImGui::Spacing();

      // Individual active layer scrub bars
      ImGui::BeginChild("##LayerScrubs", ImVec2(-1, 0), false);
      for (int i = 0; i < static_cast<int>(app.layers.size()); ++i) {
        auto& l = app.layers[i];
        if (!l->hasMedia()) continue;
        ImGui::PushID(1000 + i);
        float posF = static_cast<float>(l->currentTime());
        float durF = static_cast<float>(std::max(1.0, l->duration()));
        ImGui::Text("%s · %s  [%s / %s]",
          l->params.name.c_str(), l->fileName().c_str(),
          fmtTime(l->currentTime()).c_str(), fmtTime(l->duration()).c_str());
        ImGui::SetNextItemWidth(-1);
        if (ImGui::SliderFloat("##lseek", &posF, 0.0f, durF, "%.1f s")) {
          if (app.syncSeek) seekAll(static_cast<double>(posF));
          else l->seekAbsolute(static_cast<double>(posF));
        }
        ImGui::PopID();
      }
      ImGui::EndChild();
    }
    ImGui::EndChild();

    ImGui::SameLine();

    // ==================== RIGHT PANEL: SELECTED LAYER GPU INSPECTOR ====================
    ImGui::BeginChild("##RightPane", ImVec2(rightW, availH), true);
    if (app.selectedLayer >= 0 && app.selectedLayer < static_cast<int>(app.layers.size())) {
      auto& l = app.layers[app.selectedLayer];
      auto& p = l->params;

      ImGui::TextColored(ImVec4(0.40f, 0.78f, 1.0f, 1.0f), "图层属性 (实时 GPU 着色器) — %s", p.name.c_str());
      ImGui::Separator();

      if (ImGui::CollapsingHeader("基础与音频", ImGuiTreeNodeFlags_DefaultOpen)) {
        ImGui::Checkbox("图层显示", &p.visible);
        ImGui::SameLine();
        ImGui::Checkbox("静音", &p.muted);
        ImGui::SameLine();
        ImGui::Checkbox("循环播放", &p.loop);
        ImGui::SliderFloat("音量", &p.volume, 0.0f, 100.0f, "%.0f%%");
        ImGui::SliderFloat("不透明度", &p.opacity, 0.0f, 100.0f, "%.0f%%");
        ImGui::SliderFloat("播放倍速", &p.speed, 0.25f, 4.0f, "%.2fx");
      }

      if (ImGui::CollapsingHeader("位置 / 尺寸 / 混合", ImGuiTreeNodeFlags_DefaultOpen)) {
        ImGui::DragFloat("X 位置", &p.x, 2.0f, -3840.0f, 3840.0f, "%.0f px");
        ImGui::DragFloat("Y 位置", &p.y, 2.0f, -2160.0f, 2160.0f, "%.0f px");
        ImGui::DragFloat("宽度 W", &p.w, 2.0f, 64.0f, 7680.0f, "%.0f px");
        ImGui::DragFloat("高度 H", &p.h, 2.0f, 64.0f, 4320.0f, "%.0f px");
        ImGui::SliderFloat("旋转角度", &p.rotation, -180.0f, 180.0f, "%.1f°");
        const char* scaleItems[] = { "自适应 (Fit)", "等比裁切 (Fill)", "拉伸填满 (Stretch)" };
        int sm = static_cast<int>(p.scaleMode);
        if (ImGui::Combo("缩放模式", &sm, scaleItems, 3)) p.scaleMode = static_cast<ScaleMode>(sm);
        const char* blendItems[] = { "正常 (Normal)", "叠加 (Add)", "正片叠底 (Multiply)", "滤色 (Screen)" };
        int bm = static_cast<int>(p.blendMode);
        if (ImGui::Combo("叠加模式", &bm, blendItems, 4)) p.blendMode = static_cast<BlendMode>(bm);
        if (ImGui::Button("一键全屏适配", ImVec2(-1, 26))) {
          p.x = 0; p.y = 0;
          p.w = static_cast<float>(compositor.width());
          p.h = static_cast<float>(compositor.height());
          p.rotation = 0;
        }
      }

      if (ImGui::CollapsingHeader("颜色调整 (GPU)")) {
        ImGui::SliderFloat("亮度", &p.brightness, 0.0f, 200.0f, "%.0f%%");
        ImGui::SliderFloat("对比度", &p.contrast, 0.0f, 200.0f, "%.0f%%");
        ImGui::SliderFloat("饱和度", &p.saturation, 0.0f, 200.0f, "%.0f%%");
        ImGui::SliderFloat("伽马 Gamma", &p.gamma, 0.4f, 3.0f, "%.2f");
        ImGui::SliderFloat("色温 (K)", &p.tempKelvin, 2000.0f, 10000.0f, "%.0f K");
        ImGui::SliderFloat("色相 Hue", &p.hue, -180.0f, 180.0f, "%.0f°");
        ImGui::SliderFloat("红 R", &p.rgb[0], 0.0f, 255.0f, "%.0f");
        ImGui::SliderFloat("绿 G", &p.rgb[1], 0.0f, 255.0f, "%.0f");
        ImGui::SliderFloat("蓝 B", &p.rgb[2], 0.0f, 255.0f, "%.0f");
        if (ImGui::Button("一键恢复颜色", ImVec2(-1, 24))) {
          p.brightness = 100.0f; p.contrast = 100.0f; p.saturation = 100.0f;
          p.gamma = 2.2f; p.tempKelvin = 6500.0f; p.hue = 0.0f;
          p.rgb[0] = p.rgb[1] = p.rgb[2] = 255.0f;
        }
      }

      if (ImGui::CollapsingHeader("裁剪与羽化 (GPU)")) {
        ImGui::SliderFloat("裁切-上", &p.cropTop, 0.0f, 45.0f, "%.1f%%");
        ImGui::SliderFloat("裁切-下", &p.cropBottom, 0.0f, 45.0f, "%.1f%%");
        ImGui::SliderFloat("裁切-左", &p.cropLeft, 0.0f, 45.0f, "%.1f%%");
        ImGui::SliderFloat("裁切-右", &p.cropRight, 0.0f, 45.0f, "%.1f%%");
        ImGui::Separator();
        ImGui::SliderFloat("羽化-上", &p.featherTop, 0.0f, 45.0f, "%.1f%%");
        ImGui::SliderFloat("羽化-下", &p.featherBottom, 0.0f, 45.0f, "%.1f%%");
        ImGui::SliderFloat("羽化-左", &p.featherLeft, 0.0f, 45.0f, "%.1f%%");
        ImGui::SliderFloat("羽化-右", &p.featherRight, 0.0f, 45.0f, "%.1f%%");
        if (ImGui::Button("重置裁剪与羽化", ImVec2(-1, 24))) {
          p.cropTop = p.cropBottom = p.cropLeft = p.cropRight = 0.0f;
          p.featherTop = p.featherBottom = p.featherLeft = p.featherRight = 0.0f;
        }
      }

      if (ImGui::CollapsingHeader("实时抠像 (GPU Shader)")) {
        ImGui::Checkbox("启用 GPU 抠像", &p.keyEnabled);
        const char* keyModes[] = { "色键抠像 (Chroma Key)", "亮度抠像 (Luma Key)" };
        ImGui::Combo("抠像模式", &p.keyMode, keyModes, 2);
        if (p.keyMode == 0) {
          ImGui::ColorEdit3("抠像目标色", p.keyColor);
        }
        ImGui::SliderFloat("容差", &p.keyTolerance, 0.0f, 1.0f, "%.2f");
        ImGui::SliderFloat("边缘柔和", &p.keySoftness, 0.0f, 0.5f, "%.2f");
      }
    }
    ImGui::EndChild();

    ImGui::TextDisabled("%s", app.statusMsg.c_str());
    ImGui::End();

    // Final render to mainWin
    ImGui::Render();
    int fbW = 1, fbH = 1;
    glfwGetFramebufferSize(mainWin, &fbW, &fbH);
    glViewport(0, 0, fbW, fbH);
    glClearColor(0.06f, 0.07f, 0.085f, 1.0f);
    glClear(GL_COLOR_BUFFER_BIT);
    ImGui_ImplOpenGL3_RenderDrawData(ImGui::GetDrawData());
    glfwSwapBuffers(mainWin);
  }

  // Clean shutdown
  outputs.closeAll(mainWin);
  app.layers.clear();
  compositor.destroy();
  ImGui_ImplOpenGL3_Shutdown();
  ImGui_ImplGlfw_Shutdown();
  ImGui::DestroyContext();
  glfwDestroyWindow(mainWin);
  mpv::unloadLibrary();
  glfwTerminate();
  return 0;
}

#pragma once

#include "types.h"
#include <imgui.h>

namespace svp {

struct ThemePalette {
  ImVec4 accent;
  ImVec4 ok;
  ImVec4 warn;
  ImVec4 danger;
  ImVec4 bgCanvas;
  ImVec4 cardBg;
  ImVec4 cardSelected;
  ImVec4 textMuted;
};

inline ThemePalette applyTheme(ThemeId id) {
  ImGuiStyle& s = ImGui::GetStyle();
  s.WindowRounding = 0.0f;
  s.ChildRounding = 3.0f;
  s.FrameRounding = 3.0f;
  s.PopupRounding = 4.0f;
  s.GrabRounding = 3.0f;
  s.TabRounding = 3.0f;
  s.ScrollbarRounding = 4.0f;
  s.ItemSpacing = ImVec2(7, 5);
  s.FramePadding = ImVec2(8, 5);
  s.WindowPadding = ImVec2(8, 8);
  s.WindowBorderSize = 1.0f;
  s.ChildBorderSize = 1.0f;

  ImVec4* c = s.Colors;
  ThemePalette pal{};

  if (id == ThemeId::TitaniumSlate) {
    // 钛金灰蓝 (Watchout / Swiss Instrument inspired cool titanium)
    c[ImGuiCol_WindowBg]        = ImVec4(0.125f, 0.140f, 0.165f, 1.0f);
    c[ImGuiCol_ChildBg]         = ImVec4(0.155f, 0.172f, 0.200f, 1.0f);
    c[ImGuiCol_PopupBg]         = ImVec4(0.145f, 0.162f, 0.192f, 0.98f);
    c[ImGuiCol_MenuBarBg]       = ImVec4(0.105f, 0.118f, 0.142f, 1.0f);
    c[ImGuiCol_FrameBg]         = ImVec4(0.205f, 0.228f, 0.265f, 1.0f);
    c[ImGuiCol_FrameBgHovered]  = ImVec4(0.260f, 0.290f, 0.340f, 1.0f);
    c[ImGuiCol_FrameBgActive]   = ImVec4(0.280f, 0.340f, 0.430f, 1.0f);
    c[ImGuiCol_Button]          = ImVec4(0.225f, 0.252f, 0.295f, 1.0f);
    c[ImGuiCol_ButtonHovered]   = ImVec4(0.285f, 0.325f, 0.385f, 1.0f);
    c[ImGuiCol_ButtonActive]    = ImVec4(0.150f, 0.560f, 0.880f, 1.0f);
    c[ImGuiCol_Header]          = ImVec4(0.200f, 0.310f, 0.440f, 1.0f);
    c[ImGuiCol_HeaderHovered]   = ImVec4(0.240f, 0.380f, 0.540f, 1.0f);
    c[ImGuiCol_HeaderActive]    = ImVec4(0.200f, 0.460f, 0.720f, 1.0f);
    c[ImGuiCol_Tab]             = ImVec4(0.175f, 0.195f, 0.230f, 1.0f);
    c[ImGuiCol_TabHovered]      = ImVec4(0.240f, 0.380f, 0.560f, 1.0f);
    c[ImGuiCol_TabActive]       = ImVec4(0.170f, 0.460f, 0.760f, 1.0f);
    c[ImGuiCol_SliderGrab]      = ImVec4(0.200f, 0.680f, 0.960f, 1.0f);
    c[ImGuiCol_SliderGrabActive]= ImVec4(0.380f, 0.800f, 1.000f, 1.0f);
    c[ImGuiCol_Border]          = ImVec4(0.265f, 0.295f, 0.345f, 1.0f);
    c[ImGuiCol_Text]            = ImVec4(0.950f, 0.965f, 0.985f, 1.0f);
    c[ImGuiCol_TextDisabled]    = ImVec4(0.600f, 0.650f, 0.720f, 1.0f);

    pal.accent       = ImVec4(0.22f, 0.72f, 0.98f, 1.0f);
    pal.ok           = ImVec4(0.20f, 0.82f, 0.48f, 1.0f);
    pal.warn         = ImVec4(0.96f, 0.68f, 0.14f, 1.0f);
    pal.danger       = ImVec4(0.92f, 0.26f, 0.26f, 1.0f);
    pal.bgCanvas     = ImVec4(0.08f, 0.09f, 0.11f, 1.0f);
    pal.cardBg       = ImVec4(0.18f, 0.20f, 0.24f, 1.0f);
    pal.cardSelected = ImVec4(0.18f, 0.34f, 0.52f, 1.0f);
    pal.textMuted    = ImVec4(0.65f, 0.70f, 0.78f, 1.0f);
  } else if (id == ThemeId::TheaterAmber) {
    // 剧场暖钨 (Warm Tungsten / Dark Console)
    c[ImGuiCol_WindowBg]        = ImVec4(0.075f, 0.068f, 0.062f, 1.0f);
    c[ImGuiCol_ChildBg]         = ImVec4(0.102f, 0.092f, 0.084f, 1.0f);
    c[ImGuiCol_PopupBg]         = ImVec4(0.095f, 0.086f, 0.078f, 0.98f);
    c[ImGuiCol_MenuBarBg]       = ImVec4(0.060f, 0.055f, 0.050f, 1.0f);
    c[ImGuiCol_FrameBg]         = ImVec4(0.160f, 0.142f, 0.125f, 1.0f);
    c[ImGuiCol_FrameBgHovered]  = ImVec4(0.220f, 0.190f, 0.160f, 1.0f);
    c[ImGuiCol_FrameBgActive]   = ImVec4(0.290f, 0.230f, 0.170f, 1.0f);
    c[ImGuiCol_Button]          = ImVec4(0.185f, 0.162f, 0.140f, 1.0f);
    c[ImGuiCol_ButtonHovered]   = ImVec4(0.265f, 0.220f, 0.175f, 1.0f);
    c[ImGuiCol_ButtonActive]    = ImVec4(0.840f, 0.520f, 0.120f, 1.0f);
    c[ImGuiCol_Header]          = ImVec4(0.320f, 0.220f, 0.110f, 1.0f);
    c[ImGuiCol_HeaderHovered]   = ImVec4(0.420f, 0.285f, 0.130f, 1.0f);
    c[ImGuiCol_HeaderActive]    = ImVec4(0.620f, 0.390f, 0.120f, 1.0f);
    c[ImGuiCol_Tab]             = ImVec4(0.140f, 0.122f, 0.105f, 1.0f);
    c[ImGuiCol_TabHovered]      = ImVec4(0.450f, 0.300f, 0.120f, 1.0f);
    c[ImGuiCol_TabActive]       = ImVec4(0.700f, 0.440f, 0.110f, 1.0f);
    c[ImGuiCol_SliderGrab]      = ImVec4(0.950f, 0.640f, 0.160f, 1.0f);
    c[ImGuiCol_SliderGrabActive]= ImVec4(1.000f, 0.760f, 0.300f, 1.0f);
    c[ImGuiCol_Border]          = ImVec4(0.235f, 0.200f, 0.165f, 1.0f);
    c[ImGuiCol_Text]            = ImVec4(0.960f, 0.940f, 0.905f, 1.0f);
    c[ImGuiCol_TextDisabled]    = ImVec4(0.620f, 0.575f, 0.520f, 1.0f);

    pal.accent       = ImVec4(0.96f, 0.66f, 0.18f, 1.0f);
    pal.ok           = ImVec4(0.24f, 0.80f, 0.45f, 1.0f);
    pal.warn         = ImVec4(0.98f, 0.74f, 0.18f, 1.0f);
    pal.danger       = ImVec4(0.92f, 0.24f, 0.22f, 1.0f);
    pal.bgCanvas     = ImVec4(0.045f, 0.042f, 0.038f, 1.0f);
    pal.cardBg       = ImVec4(0.125f, 0.112f, 0.098f, 1.0f);
    pal.cardSelected = ImVec4(0.360f, 0.240f, 0.105f, 1.0f);
    pal.textMuted    = ImVec4(0.65f, 0.60f, 0.54f, 1.0f);
  } else {
    // 演播暗夜 (Studio Dark - default Disguise/Broadcast obsidian)
    c[ImGuiCol_WindowBg]        = ImVec4(0.068f, 0.074f, 0.088f, 1.0f);
    c[ImGuiCol_ChildBg]         = ImVec4(0.092f, 0.100f, 0.120f, 1.0f);
    c[ImGuiCol_PopupBg]         = ImVec4(0.086f, 0.094f, 0.115f, 0.98f);
    c[ImGuiCol_MenuBarBg]       = ImVec4(0.055f, 0.060f, 0.072f, 1.0f);
    c[ImGuiCol_FrameBg]         = ImVec4(0.140f, 0.155f, 0.188f, 1.0f);
    c[ImGuiCol_FrameBgHovered]  = ImVec4(0.195f, 0.220f, 0.270f, 1.0f);
    c[ImGuiCol_FrameBgActive]   = ImVec4(0.230f, 0.270f, 0.340f, 1.0f);
    c[ImGuiCol_Button]          = ImVec4(0.158f, 0.176f, 0.215f, 1.0f);
    c[ImGuiCol_ButtonHovered]   = ImVec4(0.220f, 0.255f, 0.320f, 1.0f);
    c[ImGuiCol_ButtonActive]    = ImVec4(0.165f, 0.490f, 0.860f, 1.0f);
    c[ImGuiCol_Header]          = ImVec4(0.145f, 0.235f, 0.360f, 1.0f);
    c[ImGuiCol_HeaderHovered]   = ImVec4(0.190f, 0.310f, 0.475f, 1.0f);
    c[ImGuiCol_HeaderActive]    = ImVec4(0.200f, 0.390f, 0.620f, 1.0f);
    c[ImGuiCol_Tab]             = ImVec4(0.115f, 0.128f, 0.155f, 1.0f);
    c[ImGuiCol_TabHovered]      = ImVec4(0.195f, 0.325f, 0.500f, 1.0f);
    c[ImGuiCol_TabActive]       = ImVec4(0.155f, 0.430f, 0.760f, 1.0f);
    c[ImGuiCol_SliderGrab]      = ImVec4(0.220f, 0.600f, 0.940f, 1.0f);
    c[ImGuiCol_SliderGrabActive]= ImVec4(0.350f, 0.720f, 1.000f, 1.0f);
    c[ImGuiCol_Border]          = ImVec4(0.175f, 0.195f, 0.240f, 1.0f);
    c[ImGuiCol_Text]            = ImVec4(0.925f, 0.940f, 0.965f, 1.0f);
    c[ImGuiCol_TextDisabled]    = ImVec4(0.540f, 0.585f, 0.660f, 1.0f);

    pal.accent       = ImVec4(0.24f, 0.64f, 0.96f, 1.0f);
    pal.ok           = ImVec4(0.18f, 0.80f, 0.46f, 1.0f);
    pal.warn         = ImVec4(0.95f, 0.64f, 0.12f, 1.0f);
    pal.danger       = ImVec4(0.90f, 0.22f, 0.22f, 1.0f);
    pal.bgCanvas     = ImVec4(0.045f, 0.050f, 0.060f, 1.0f);
    pal.cardBg       = ImVec4(0.105f, 0.115f, 0.140f, 1.0f);
    pal.cardSelected = ImVec4(0.135f, 0.245f, 0.390f, 1.0f);
    pal.textMuted    = ImVec4(0.58f, 0.63f, 0.72f, 1.0f);
  }
  return pal;
}

} // namespace svp

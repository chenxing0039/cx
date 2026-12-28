#pragma once

#include <string>
#include <vector>
#include <map>
#include <cstdint>

namespace svp {

enum class MediaKind : int {
  Video = 0,
  Image = 1,
  Audio = 2,
  Pattern = 3,
};

enum class PatternKind : int {
  None = 0,
  Solid = 1,      // 纯色（自定义颜色）
  Grayscale = 2,  // 灰阶
  ColorBars = 3,  // 彩条
  Crosshair = 4,  // 十字线与安全框
  ScreenId = 5,   // 屏幕编号对位网格
  Strobe = 6,     // 频闪同步测试
  Radar = 7,      // 平滑雷达扫描（横/纵/横纵同时/平滑扇形）
  Breathe = 8,    // 全屏动态呼吸渐变（3~7色）
};

struct PatternParams {
  float colorA[3] = { 1.0f, 1.0f, 1.0f };
  float lineThickness = 2.0f;    // 1..12 px
  float safeFrameMargin = 10.0f; // 2..30 %
  int screenNumber = 1;
  int gridSize = 128;            // px
  float strobeHz = 2.0f;         // 0.5..30 Hz
  int radarMode = 0;             // 0=横向, 1=纵向, 2=横纵同时, 3=平滑扇形
  float radarSpeed = 0.5f;       // 0.1..4.0
  int breatheCount = 4;          // 3..7 colors
  float breatheSpeed = 0.35f;    // 0.05..2.0
  float breatheColors[7][3] = {
    { 0.10f, 0.45f, 0.95f },
    { 0.55f, 0.20f, 0.90f },
    { 0.92f, 0.22f, 0.50f },
    { 0.12f, 0.78f, 0.65f },
    { 0.96f, 0.62f, 0.12f },
    { 0.22f, 0.82f, 0.35f },
    { 0.95f, 0.95f, 0.95f }
  };
};

struct MediaFolder {
  std::string id;
  std::string name;
  bool builtin = false;
};

struct MediaItem {
  std::string id;
  std::string folderId;
  std::string name;
  std::string path;       // Local file path (empty for patterns)
  MediaKind kind = MediaKind::Video;
  PatternKind pattern = PatternKind::None;
  PatternParams patternParams;
  std::string codec;
  double duration = 60.0;
  int width = 1920;
  int height = 1080;
  bool builtin = false;
};

struct ColorGrade {
  float brightness = 100.0f; // 0..200
  float contrast = 100.0f;   // 0..200
  float saturation = 100.0f; // 0..200
  float gamma = 2.2f;        // 0.4..3.0
  float tempKelvin = 6500.0f;// 2000..10000K
  float rgb[3] = { 255.0f, 255.0f, 255.0f };
  float hue = 0.0f;          // -180..180
};

struct Edge4 {
  float top = 0.0f, bottom = 0.0f, left = 0.0f, right = 0.0f;
};

struct KeyingParams {
  bool enabled = false;
  int mode = 0; // 0=Chroma, 1=Luma
  float color[3] = { 0.0f, 1.0f, 0.0f };
  float tolerance = 0.25f;
  float softness = 0.10f;
};

struct LedPitchSpec {
  const char* label;
  float pitchMm;
};

static constexpr LedPitchSpec kLedPitches[] = {
  { "手动自定义", 0.0f },
  { "P1.25 (1.25mm)", 1.25f },
  { "P1.56 (1.56mm)", 1.5625f },
  { "P1.86 (1.86mm)", 1.86f },
  { "P2.0 (2.0mm)", 2.0f },
  { "P2.5 (2.5mm)", 2.5f },
  { "P2.6 (2.604mm)", 2.604f },
  { "P2.97 (2.976mm)", 2.976f },
  { "P3.91 (3.91mm)", 3.91f },
  { "P4.81 (4.81mm)", 4.81f },
  { "P5.0 (5.0mm)", 5.0f },
};

struct ScreenConfig {
  std::string id;
  std::string name = "Screen 1";
  int monitorIndex = -1; // -1 = unassigned, 0..N = physical display
  float x = 0.0f;
  float y = 0.0f;
  float w = 1920.0f;
  float h = 1080.0f;
  float rotation = 0.0f;

  // LED physical dimension helper
  int ledPitchIdx = 0;
  float ledWidthMeters = 6.0f;
  float ledHeightMeters = 3.0f;

  bool showLabel = true;
  bool showCoords = true;
  bool showGrid = false;
  int gridSize = 128;

  ColorGrade color;
  Edge4 feather;
};

enum class PlayEndAction : int {
  HoldLast = 0,  // 结尾停最后一帧
  Loop = 1,      // 循环播放
  StopBlack = 2, // 结束黑场
  JumpCue = 3,   // 跳转指定 Cue
};

struct CellConfig {
  std::string mediaId;
  bool muted = false;
  float volume = 100.0f;
  float speed = 1.0f;
  double trimIn = 0.0;
  double trimOut = 0.0; // 0 = full duration
  int scaleMode = -1;   // -1 = inherit layer, 0=Fit, 1=Fill, 2=Stretch
  int blendMode = -1;   // -1 = inherit layer, 0=Normal, 1=Add, 2=Multiply, 3=Screen
  PlayEndAction playMode = PlayEndAction::Loop;
  std::string jumpTargetCueId;

  ColorGrade color;
  Edge4 crop;
  Edge4 feather;
  bool featherAlpha = false;
  bool flipH = false;
  bool flipV = false;
  KeyingParams keying;
};

struct CueConfig {
  std::string id;
  std::string title; // "Cue 01", "Cue 02" ...
  std::string name;  // Empty by default (user editable)
  std::string section;
  std::string note;
  std::string tc = "01:00:00:00";
  bool tcEnabled = false;
  float fadeIn = 0.5f;
  float fadeOut = 0.5f;
  PlayEndAction endAction = PlayEndAction::HoldLast;
  std::string jumpTargetCueId;
  char hotkey = 0; // '0'-'9', 'A'-'Z'
  int midiNote = -1; // -1 = unbound, 0..127
  float color[3] = { 0.22f, 0.60f, 0.93f };
};

struct RunShowPage {
  std::string id;
  std::string name;
  std::vector<CueConfig> cues;
  std::map<std::string, CellConfig> cells; // key: layerId + "_" + cueId
};

enum class ThemeId : int {
  StudioDark = 0,    // 演播暗夜
  TitaniumSlate = 1, // 钛金灰蓝
  TheaterAmber = 2,  // 剧场暖钨
};

enum class LangId : int {
  ZhCN = 0, // 简体中文
  ZhTW = 1, // 繁體中文
  EnUS = 2, // English
  KoKR = 3, // 한국어
  JaJP = 4, // 日本語
};

} // namespace svp

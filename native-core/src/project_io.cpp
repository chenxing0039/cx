#include "project_io.h"
#include <nlohmann/json.hpp>
#include <filesystem>
#include <fstream>
#include <cstdio>

using json = nlohmann::json;

namespace svp {

void populateBuiltinMedia(std::vector<MediaFolder>& folders, std::vector<MediaItem>& media) {
  folders.clear();
  media.clear();

  MediaFolder builtinDir;
  builtinDir.id = "folder_builtin";
  builtinDir.name = "内置测试素材";
  builtinDir.builtin = true;
  folders.push_back(builtinDir);

  auto addPat = [&](const std::string& id, const std::string& name, PatternKind pk, PatternParams pp = {}) {
    MediaItem m;
    m.id = id;
    m.folderId = "folder_builtin";
    m.name = name;
    m.kind = MediaKind::Pattern;
    m.pattern = pk;
    m.patternParams = pp;
    m.codec = "GPU Shader";
    m.duration = 60.0;
    m.width = 1920;
    m.height = 1080;
    m.builtin = true;
    media.push_back(m);
  };

  PatternParams solidP; solidP.colorA[0] = 1.0f; solidP.colorA[1] = 1.0f; solidP.colorA[2] = 1.0f;
  addPat("pat_solid",     "纯色 (可自定义颜色)", PatternKind::Solid, solidP);
  addPat("pat_grayscale", "灰阶 (16 级标准)",    PatternKind::Grayscale);
  addPat("pat_colorbars", "彩条 (SMPTE)",        PatternKind::ColorBars);

  PatternParams crossP; crossP.colorA[0] = 0.25f; crossP.colorA[1] = 0.78f; crossP.colorA[2] = 1.0f;
  addPat("pat_crosshair", "十字线与安全框",      PatternKind::Crosshair, crossP);

  PatternParams gridP; gridP.colorA[0] = 0.28f; gridP.colorA[1] = 0.70f; gridP.colorA[2] = 0.98f; gridP.gridSize = 128;
  addPat("pat_grid",      "LED 像素对位网格",    PatternKind::ScreenId, gridP);

  PatternParams strobeP; strobeP.colorA[0] = 1.0f; strobeP.colorA[1] = 1.0f; strobeP.colorA[2] = 1.0f; strobeP.strobeHz = 2.0f;
  addPat("pat_strobe",    "频闪同步测试",        PatternKind::Strobe, strobeP);

  PatternParams radarP; radarP.colorA[0] = 0.15f; radarP.colorA[1] = 0.85f; radarP.colorA[2] = 1.0f; radarP.radarMode = 0; radarP.radarSpeed = 0.45f;
  addPat("pat_radar",     "平滑雷达扫描",        PatternKind::Radar, radarP);

  PatternParams breatheP; breatheP.breatheCount = 4; breatheP.breatheSpeed = 0.35f;
  addPat("pat_breathe",   "动态呼吸渐变",        PatternKind::Breathe, breatheP);
}

RunShowPage createDefaultPage(int pageNumber) {
  RunShowPage page;
  page.id = "page_" + std::to_string(pageNumber);
  page.name = "Page " + std::to_string(pageNumber);
  const float cueColors[3][3] = {
    { 0.22f, 0.60f, 0.93f },
    { 0.20f, 0.82f, 0.56f },
    { 0.65f, 0.55f, 0.98f }
  };
  for (int i = 1; i <= 3; ++i) {
    CueConfig c;
    c.id = page.id + "_cue_" + std::to_string(i);
    char buf[32];
    std::snprintf(buf, sizeof(buf), "Cue %02d", i);
    c.title = buf;
    c.name = ""; // Always empty by default per user spec
    c.fadeIn = 0.5f;
    c.fadeOut = 0.5f;
    c.hotkey = static_cast<char>('0' + i);
    c.color[0] = cueColors[i - 1][0];
    c.color[1] = cueColors[i - 1][1];
    c.color[2] = cueColors[i - 1][2];
    page.cues.push_back(c);
  }
  return page;
}

static json colorToJson(const ColorGrade& c) {
  return {
    {"brightness", c.brightness}, {"contrast", c.contrast}, {"saturation", c.saturation},
    {"gamma", c.gamma}, {"tempKelvin", c.tempKelvin}, {"hue", c.hue},
    {"rgb", {c.rgb[0], c.rgb[1], c.rgb[2]}}
  };
}

static void jsonToColor(const json& j, ColorGrade& c) {
  if (!j.is_object()) return;
  c.brightness = j.value("brightness", 100.0f);
  c.contrast   = j.value("contrast", 100.0f);
  c.saturation = j.value("saturation", 100.0f);
  c.gamma      = j.value("gamma", 2.2f);
  c.tempKelvin = j.value("tempKelvin", 6500.0f);
  c.hue        = j.value("hue", 0.0f);
  if (j.contains("rgb") && j["rgb"].is_array() && j["rgb"].size() == 3) {
    c.rgb[0] = j["rgb"][0]; c.rgb[1] = j["rgb"][1]; c.rgb[2] = j["rgb"][2];
  }
}

static json edgeToJson(const Edge4& e) {
  return {{"top", e.top}, {"bottom", e.bottom}, {"left", e.left}, {"right", e.right}};
}

static void jsonToEdge(const json& j, Edge4& e) {
  if (!j.is_object()) return;
  e.top = j.value("top", 0.0f); e.bottom = j.value("bottom", 0.0f);
  e.left = j.value("left", 0.0f); e.right = j.value("right", 0.0f);
}

bool saveProjectToFile(const std::string& utf8Path, const ProjectSnapshot& snap, std::string& outErr) {
  try {
    json root;
    root["svpVersion"] = "3.0.0-native";
    root["projectName"] = snap.projectName;
    root["stageWidth"] = snap.stageWidth;
    root["stageHeight"] = snap.stageHeight;
    root["theme"] = static_cast<int>(snap.theme);
    root["lang"] = static_cast<int>(snap.lang);
    root["autosaveMin"] = snap.autosaveMin;
    root["hotkeyRequireAlt"] = snap.hotkeyRequireAlt;
    root["audioDevice"] = snap.audioDevice;
    root["activePageIdx"] = snap.activePageIdx;
    root["activeCueIdx"] = snap.activeCueIdx;

    json jScreens = json::array();
    for (const auto& s : snap.screens) {
      jScreens.push_back({
        {"id", s.id}, {"name", s.name}, {"monitorIndex", s.monitorIndex},
        {"x", s.x}, {"y", s.y}, {"w", s.w}, {"h", s.h}, {"rotation", s.rotation},
        {"ledPitchIdx", s.ledPitchIdx}, {"ledWidthMeters", s.ledWidthMeters}, {"ledHeightMeters", s.ledHeightMeters},
        {"showLabel", s.showLabel}, {"showCoords", s.showCoords}, {"showGrid", s.showGrid}, {"gridSize", s.gridSize},
        {"color", colorToJson(s.color)}, {"feather", edgeToJson(s.feather)}
      });
    }
    root["screens"] = jScreens;

    json jLayers = json::array();
    for (const auto& l : snap.layerParams) {
      jLayers.push_back({
        {"id", l.id}, {"name", l.name}, {"isAudioOnly", l.isAudioOnly},
        {"visible", l.visible}, {"locked", l.locked}, {"muted", l.muted},
        {"showLabel", l.showLabel}, {"showCoords", l.showCoords},
        {"volume", l.volume}, {"opacity", l.opacity}, {"speed", l.speed}, {"loop", l.loop},
        {"x", l.x}, {"y", l.y}, {"w", l.w}, {"h", l.h}, {"rotation", l.rotation},
        {"scaleMode", static_cast<int>(l.scaleMode)}, {"blendMode", static_cast<int>(l.blendMode)},
        {"brightness", l.brightness}, {"contrast", l.contrast}, {"saturation", l.saturation},
        {"gamma", l.gamma}, {"tempKelvin", l.tempKelvin}, {"hue", l.hue},
        {"rgb", {l.rgb[0], l.rgb[1], l.rgb[2]}},
        {"crop", {l.cropTop, l.cropBottom, l.cropLeft, l.cropRight}},
        {"feather", {l.featherTop, l.featherBottom, l.featherLeft, l.featherRight}},
        {"keyEnabled", l.keyEnabled}, {"keyMode", l.keyMode},
        {"keyColor", {l.keyColor[0], l.keyColor[1], l.keyColor[2]}},
        {"keyTolerance", l.keyTolerance}, {"keySoftness", l.keySoftness}
      });
    }
    root["layers"] = jLayers;

    json jFolders = json::array();
    for (const auto& f : snap.folders) {
      if (f.builtin) continue;
      jFolders.push_back({{"id", f.id}, {"name", f.name}});
    }
    root["folders"] = jFolders;

    json jMedia = json::array();
    for (const auto& m : snap.media) {
      if (m.builtin) continue;
      jMedia.push_back({
        {"id", m.id}, {"folderId", m.folderId}, {"name", m.name}, {"path", m.path},
        {"kind", static_cast<int>(m.kind)}, {"codec", m.codec}, {"duration", m.duration}
      });
    }
    root["media"] = jMedia;

    json jPages = json::array();
    for (const auto& pg : snap.pages) {
      json jCues = json::array();
      for (const auto& c : pg.cues) {
        jCues.push_back({
          {"id", c.id}, {"title", c.title}, {"name", c.name}, {"section", c.section}, {"note", c.note},
          {"tc", c.tc}, {"tcEnabled", c.tcEnabled}, {"fadeIn", c.fadeIn}, {"fadeOut", c.fadeOut},
          {"endAction", static_cast<int>(c.endAction)}, {"jumpTargetCueId", c.jumpTargetCueId},
          {"hotkey", static_cast<int>(c.hotkey)}, {"midiNote", c.midiNote},
          {"color", {c.color[0], c.color[1], c.color[2]}}
        });
      }
      json jCells = json::object();
      for (const auto& [k, cl] : pg.cells) {
        jCells[k] = {
          {"mediaId", cl.mediaId}, {"muted", cl.muted}, {"volume", cl.volume}, {"speed", cl.speed},
          {"trimIn", cl.trimIn}, {"trimOut", cl.trimOut},
          {"scaleMode", cl.scaleMode}, {"blendMode", cl.blendMode},
          {"playMode", static_cast<int>(cl.playMode)}, {"jumpTargetCueId", cl.jumpTargetCueId},
          {"color", colorToJson(cl.color)}, {"crop", edgeToJson(cl.crop)}, {"feather", edgeToJson(cl.feather)},
          {"keyEnabled", cl.keying.enabled}, {"keyMode", cl.keying.mode},
          {"keyColor", {cl.keying.color[0], cl.keying.color[1], cl.keying.color[2]}},
          {"keyTolerance", cl.keying.tolerance}, {"keySoftness", cl.keying.softness}
        };
      }
      jPages.push_back({{"id", pg.id}, {"name", pg.name}, {"cues", jCues}, {"cells", jCells}});
    }
    root["pages"] = jPages;

    std::ofstream ofs(std::filesystem::u8path(utf8Path), std::ios::binary | std::ios::trunc);
    if (!ofs.is_open()) {
      outErr = "无法写入工程文件: " + utf8Path;
      return false;
    }
    ofs << root.dump(2);
    return true;
  } catch (const std::exception& e) {
    outErr = e.what();
    return false;
  }
}

bool loadProjectFromFile(const std::string& utf8Path, ProjectSnapshot& outSnap, std::string& outErr) {
  try {
    std::ifstream ifs(std::filesystem::u8path(utf8Path), std::ios::binary);
    if (!ifs.is_open()) {
      outErr = "无法打开工程文件: " + utf8Path;
      return false;
    }
    json root = json::parse(ifs);

    outSnap = ProjectSnapshot{};
    populateBuiltinMedia(outSnap.folders, outSnap.media);

    outSnap.projectName = root.value("projectName", "Untitled Show");
    outSnap.stageWidth = root.value("stageWidth", 1920);
    outSnap.stageHeight = root.value("stageHeight", 1080);
    outSnap.theme = static_cast<ThemeId>(root.value("theme", 0));
    outSnap.lang = static_cast<LangId>(root.value("lang", 0));
    outSnap.autosaveMin = root.value("autosaveMin", 5);
    outSnap.hotkeyRequireAlt = root.value("hotkeyRequireAlt", true);
    outSnap.audioDevice = root.value("audioDevice", "auto");
    outSnap.activePageIdx = root.value("activePageIdx", 0);
    outSnap.activeCueIdx = root.value("activeCueIdx", 0);

    if (root.contains("screens") && root["screens"].is_array()) {
      for (const auto& js : root["screens"]) {
        ScreenConfig s;
        s.id = js.value("id", "scr_1");
        s.name = js.value("name", "Screen 1");
        s.monitorIndex = js.value("monitorIndex", -1);
        s.x = js.value("x", 0.0f); s.y = js.value("y", 0.0f);
        s.w = js.value("w", 1920.0f); s.h = js.value("h", 1080.0f);
        s.rotation = js.value("rotation", 0.0f);
        s.ledPitchIdx = js.value("ledPitchIdx", 0);
        s.ledWidthMeters = js.value("ledWidthMeters", 6.0f);
        s.ledHeightMeters = js.value("ledHeightMeters", 3.0f);
        s.showLabel = js.value("showLabel", true);
        s.showCoords = js.value("showCoords", true);
        s.showGrid = js.value("showGrid", false);
        s.gridSize = js.value("gridSize", 128);
        if (js.contains("color")) jsonToColor(js["color"], s.color);
        if (js.contains("feather")) jsonToEdge(js["feather"], s.feather);
        outSnap.screens.push_back(s);
      }
    }

    if (root.contains("layers") && root["layers"].is_array()) {
      for (const auto& jl : root["layers"]) {
        LayerParams l;
        l.id = jl.value("id", "layer_1");
        l.name = jl.value("name", "Layer 1");
        l.isAudioOnly = jl.value("isAudioOnly", false);
        l.visible = jl.value("visible", true);
        l.locked = jl.value("locked", false);
        l.muted = jl.value("muted", false);
        l.showLabel = jl.value("showLabel", true);
        l.showCoords = jl.value("showCoords", true);
        l.volume = jl.value("volume", 100.0f);
        l.opacity = jl.value("opacity", 100.0f);
        l.speed = jl.value("speed", 1.0f);
        l.loop = jl.value("loop", true);
        l.x = jl.value("x", 0.0f); l.y = jl.value("y", 0.0f);
        l.w = jl.value("w", 1920.0f); l.h = jl.value("h", 1080.0f);
        l.rotation = jl.value("rotation", 0.0f);
        l.scaleMode = static_cast<ScaleMode>(jl.value("scaleMode", 0));
        l.blendMode = static_cast<BlendMode>(jl.value("blendMode", 0));
        l.brightness = jl.value("brightness", 100.0f);
        l.contrast = jl.value("contrast", 100.0f);
        l.saturation = jl.value("saturation", 100.0f);
        l.gamma = jl.value("gamma", 2.2f);
        l.tempKelvin = jl.value("tempKelvin", 6500.0f);
        l.hue = jl.value("hue", 0.0f);
        if (jl.contains("rgb") && jl["rgb"].is_array() && jl["rgb"].size() == 3) {
          l.rgb[0] = jl["rgb"][0]; l.rgb[1] = jl["rgb"][1]; l.rgb[2] = jl["rgb"][2];
        }
        if (jl.contains("crop") && jl["crop"].is_array() && jl["crop"].size() == 4) {
          l.cropTop = jl["crop"][0]; l.cropBottom = jl["crop"][1]; l.cropLeft = jl["crop"][2]; l.cropRight = jl["crop"][3];
        }
        if (jl.contains("feather") && jl["feather"].is_array() && jl["feather"].size() == 4) {
          l.featherTop = jl["feather"][0]; l.featherBottom = jl["feather"][1]; l.featherLeft = jl["feather"][2]; l.featherRight = jl["feather"][3];
        }
        l.keyEnabled = jl.value("keyEnabled", false);
        l.keyMode = jl.value("keyMode", 0);
        if (jl.contains("keyColor") && jl["keyColor"].is_array() && jl["keyColor"].size() == 3) {
          l.keyColor[0] = jl["keyColor"][0]; l.keyColor[1] = jl["keyColor"][1]; l.keyColor[2] = jl["keyColor"][2];
        }
        l.keyTolerance = jl.value("keyTolerance", 0.25f);
        l.keySoftness = jl.value("keySoftness", 0.10f);
        outSnap.layerParams.push_back(l);
      }
    }

    if (root.contains("folders") && root["folders"].is_array()) {
      for (const auto& jf : root["folders"]) {
        MediaFolder f;
        f.id = jf.value("id", "folder_user");
        f.name = jf.value("name", "素材夹");
        f.builtin = false;
        outSnap.folders.push_back(f);
      }
    }

    if (root.contains("media") && root["media"].is_array()) {
      for (const auto& jm : root["media"]) {
        MediaItem m;
        m.id = jm.value("id", "");
        m.folderId = jm.value("folderId", "");
        m.name = jm.value("name", "");
        m.path = jm.value("path", "");
        m.kind = static_cast<MediaKind>(jm.value("kind", 0));
        m.codec = jm.value("codec", "");
        m.duration = jm.value("duration", 60.0);
        m.builtin = false;
        outSnap.media.push_back(m);
      }
    }

    if (root.contains("pages") && root["pages"].is_array()) {
      for (const auto& jp : root["pages"]) {
        RunShowPage pg;
        pg.id = jp.value("id", "page_1");
        pg.name = jp.value("name", "Page 1");
        if (jp.contains("cues") && jp["cues"].is_array()) {
          for (const auto& jc : jp["cues"]) {
            CueConfig c;
            c.id = jc.value("id", "");
            c.title = jc.value("title", "Cue");
            c.name = jc.value("name", "");
            c.section = jc.value("section", "");
            c.note = jc.value("note", "");
            c.tc = jc.value("tc", "01:00:00:00");
            c.tcEnabled = jc.value("tcEnabled", false);
            c.fadeIn = jc.value("fadeIn", 0.5f);
            c.fadeOut = jc.value("fadeOut", 0.5f);
            c.endAction = static_cast<PlayEndAction>(jc.value("endAction", 0));
            c.jumpTargetCueId = jc.value("jumpTargetCueId", "");
            c.hotkey = static_cast<char>(jc.value("hotkey", 0));
            c.midiNote = jc.value("midiNote", -1);
            if (jc.contains("color") && jc["color"].is_array() && jc["color"].size() == 3) {
              c.color[0] = jc["color"][0]; c.color[1] = jc["color"][1]; c.color[2] = jc["color"][2];
            }
            pg.cues.push_back(c);
          }
        }
        if (jp.contains("cells") && jp["cells"].is_object()) {
          for (auto it = jp["cells"].begin(); it != jp["cells"].end(); ++it) {
            const auto& jcl = it.value();
            CellConfig cl;
            cl.mediaId = jcl.value("mediaId", "");
            cl.muted = jcl.value("muted", false);
            cl.volume = jcl.value("volume", 100.0f);
            cl.speed = jcl.value("speed", 1.0f);
            cl.trimIn = jcl.value("trimIn", 0.0);
            cl.trimOut = jcl.value("trimOut", 0.0);
            cl.scaleMode = jcl.value("scaleMode", -1);
            cl.blendMode = jcl.value("blendMode", -1);
            cl.playMode = static_cast<PlayEndAction>(jcl.value("playMode", 1));
            cl.jumpTargetCueId = jcl.value("jumpTargetCueId", "");
            if (jcl.contains("color")) jsonToColor(jcl["color"], cl.color);
            if (jcl.contains("crop")) jsonToEdge(jcl["crop"], cl.crop);
            if (jcl.contains("feather")) jsonToEdge(jcl["feather"], cl.feather);
            cl.keying.enabled = jcl.value("keyEnabled", false);
            cl.keying.mode = jcl.value("keyMode", 0);
            if (jcl.contains("keyColor") && jcl["keyColor"].is_array() && jcl["keyColor"].size() == 3) {
              cl.keying.color[0] = jcl["keyColor"][0]; cl.keying.color[1] = jcl["keyColor"][1]; cl.keying.color[2] = jcl["keyColor"][2];
            }
            cl.keying.tolerance = jcl.value("keyTolerance", 0.25f);
            cl.keying.softness = jcl.value("keySoftness", 0.10f);
            pg.cells[it.key()] = cl;
          }
        }
        outSnap.pages.push_back(pg);
      }
    }

    if (outSnap.pages.empty()) outSnap.pages.push_back(createDefaultPage(1));
    return true;
  } catch (const std::exception& e) {
    outErr = e.what();
    return false;
  }
}

} // namespace svp

#pragma once

#include "types.h"
#include <array>
#include <string>
#include <unordered_map>

namespace svp {

class I18n {
public:
  static void setLang(LangId lang) { current_ = lang; }
  static LangId lang() { return current_; }

  static const char* tr(const char* key) {
    static const std::unordered_map<std::string, std::array<const char*, 5>> dict = {
      // Top menus
      { "menu.file",        { "文件", "檔案", "File", "파일", "ファイル" } },
      { "menu.edit",        { "编辑", "編輯", "Edit", "편집", "編集" } },
      { "menu.stage",       { "舞台", "舞台", "Stage", "스테이지", "ステージ" } },
      { "menu.output",      { "输出", "輸出", "Output", "출력", "出力" } },
      { "menu.timecode",    { "时间码", "時間碼", "Timecode", "타임코드", "タイムコード" } },
      { "menu.backup",      { "主备联机", "主備連線", "Backup Sync", "백업 동기화", "バックアップ" } },
      { "menu.view",        { "视图", "檢視", "View", "보기", "表示" } },
      { "menu.help",        { "帮助", "說明", "Help", "도움말", "ヘルプ" } },

      // File menu items
      { "file.new",         { "新建工程", "新增專案", "New Project", "새 프로젝트", "新規プロジェクト" } },
      { "file.open",        { "打开工程 (.svp)...", "開啟專案 (.svp)...", "Open Project (.svp)...", "프로젝트 열기 (.svp)...", "プロジェクトを開く (.svp)..." } },
      { "file.save",        { "保存工程", "儲存專案", "Save Project", "프로젝트 저장", "プロジェクト保存" } },
      { "file.saveas",      { "导出 / 另存工程...", "匯出 / 另存專案...", "Export / Save As...", "다른 이름으로 저장...", "名前を付けて保存..." } },
      { "file.import",      { "导入媒体文件...", "匯入媒體檔案...", "Import Media Files...", "미디어 가져오기...", "メディアを読み込む..." } },
      { "file.importdir",   { "导入整个文件夹...", "匯入整個資料夾...", "Import Folder...", "폴더 가져오기...", "フォルダを読み込む..." } },
      { "file.close_save",  { "关闭工程并保存", "關閉專案並儲存", "Close & Save Project", "저장 후 닫기", "保存して閉じる" } },

      // Edit menu
      { "edit.copy",        { "复制 (Ctrl+C)", "複製 (Ctrl+C)", "Copy (Ctrl+C)", "복사 (Ctrl+C)", "コピー (Ctrl+C)" } },
      { "edit.paste",       { "粘贴 (Ctrl+V)", "貼上 (Ctrl+V)", "Paste (Ctrl+V)", "붙여넣기 (Ctrl+V)", "貼り付け (Ctrl+V)" } },

      // Output menu
      { "out.enable",       { "启用输出", "啟用輸出", "Enable Output", "출력 활성화", "出力を有効化" } },
      { "out.disable",      { "关闭输出", "關閉輸出", "Disable Output", "출력 비활성화", "出力を無効化" } },

      // Help / Prefs
      { "help.prefs",       { "偏好设置...", "偏好設定...", "Preferences...", "환경설정...", "環境設定..." } },

      // Panels
      { "panel.media",      { "媒体库", "媒體庫", "Media Library", "미디어 라이브러리", "メディアライブラリ" } },
      { "panel.stage",      { "舞台预览", "舞台預覽", "Stage Preview", "스테이지 미리보기", "ステージプレビュー" } },
      { "panel.runshow",    { "Run Show 播控矩阵", "Run Show 播控矩陣", "Run Show Matrix", "Run Show 매트릭스", "Run Show マトリクス" } },
      { "panel.inspector",  { "属性", "屬性", "Inspector", "속성", "プロパティ" } },
      { "panel.cuelist",    { "CueList Pro", "CueList Pro", "CueList Pro", "CueList Pro", "CueList Pro" } },
      { "panel.status",     { "播放状态", "播放狀態", "Playback Status", "재생 상태", "再生ステータス" } },
      { "panel.preview",    { "预监窗口 (静音)", "預監視窗 (靜音)", "Preview (Silent)", "미리보기 (무음)", "プレビュー (消音)" } },

      // Transport & controls
      { "btn.play",         { "播放", "播放", "PLAY", "재생", "再生" } },
      { "btn.pause",        { "暂停", "暫停", "PAUSE", "일시정지", "一時停止" } },
      { "btn.stop",         { "停止", "停止", "STOP", "정지", "停止" } },
      { "btn.reset",        { "重置", "重置", "RESET", "초기화", "リセット" } },
      { "btn.screen",       { "屏幕", "螢幕", "Screen", "스크린", "スクリーン" } },
      { "btn.layer",        { "Layer", "Layer", "Layer", "레이어", "レイヤー" } },
      { "btn.add_screen",   { "+ 添加屏幕", "+ 新增螢幕", "+ Add Screen", "+ 스크린 추가", "+ スクリーン追加" } },
      { "btn.add_layer",    { "+ 视频层", "+ 視訊層", "+ Video Layer", "+ 비디오 레이어", "+ ビデオ層" } },
      { "btn.add_audio",    { "+ 音频层", "+ 音訊層", "+ Audio Layer", "+ 오디오 레이어", "+ オーディオ層" } },
      { "btn.add_cue",      { "+ Cue", "+ Cue", "+ Cue", "+ Cue", "+ Cue" } },
      { "btn.add_page",     { "+ 页面", "+ 頁面", "+ Page", "+ 페이지", "+ ページ" } },

      // Preferences modal
      { "prefs.title",      { "偏好设置", "偏好設定", "Preferences", "환경설정", "環境設定" } },
      { "prefs.theme",      { "界面主题", "介面主題", "UI Theme", "UI 테마", "UI テーマ" } },
      { "prefs.lang",       { "界面语言", "介面語言", "Language", "언어", "言語" } },
      { "prefs.audio",      { "音频输出设备 (WASAPI)", "音訊輸出裝置 (WASAPI)", "Audio Output Device", "오디오 출력 장치", "オーディオ出力デバイス" } },
      { "prefs.midi",       { "MIDI 外置控制设备", "MIDI 外接控制裝置", "MIDI Input Device", "MIDI 입력 장치", "MIDI 入力デバイス" } },
      { "prefs.autosave",   { "自动保存间隔 (分钟)", "自動儲存間隔 (分鐘)", "Autosave Interval (min)", "자동 저장 간격 (분)", "自動保存間隔 (分)" } },
      { "prefs.hotkey_guard",{ "快捷键防误触模式", "快捷鍵防誤觸模式", "Hotkey Safety Guard", "단축키 오작동 방지", "ショートカット誤操作防止" } },
    };

    auto it = dict.find(key);
    if (it == dict.end()) return key;
    int idx = static_cast<int>(current_);
    if (idx < 0 || idx >= 5) idx = 0;
    return it->second[idx];
  }

private:
  static inline LangId current_ = LangId::ZhCN;
};

inline const char* TR(const char* key) { return I18n::tr(key); }

} // namespace svp

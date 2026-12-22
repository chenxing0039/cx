export type LangCode = 'zh-CN' | 'zh-TW' | 'en' | 'ko' | 'ja';

const DICT: Record<string, Record<LangCode, string>> = {
  'menu.file':        { 'zh-CN': '文件',     'zh-TW': '檔案',     'en': 'File',       'ko': '파일',       'ja': 'ファイル' },
  'menu.edit':        { 'zh-CN': '编辑',     'zh-TW': '編輯',     'en': 'Edit',       'ko': '편집',       'ja': '編集' },
  'menu.view':        { 'zh-CN': '视图',     'zh-TW': '檢視',     'en': 'View',       'ko': '보기',       'ja': '表示' },
  'menu.stage':       { 'zh-CN': '舞台',     'zh-TW': '舞台',     'en': 'Stage',      'ko': '스테이지',   'ja': 'ステージ' },
  'menu.play':        { 'zh-CN': '播放',     'zh-TW': '播放',     'en': 'Playback',   'ko': '재생',       'ja': '再生' },
  'menu.timecode':    { 'zh-CN': '时间码',   'zh-TW': '時間碼',   'en': 'Timecode',   'ko': '타임코드',   'ja': 'タイムコード' },
  'menu.output':      { 'zh-CN': '输出',     'zh-TW': '輸出',     'en': 'Output',     'ko': '출력',       'ja': '出力' },
  'menu.help':        { 'zh-CN': '帮助',     'zh-TW': '說明',     'en': 'Help',       'ko': '도움말',     'ja': 'ヘルプ' },

  'file.new':         { 'zh-CN': '新建工程',       'zh-TW': '新增專案',       'en': 'New Project',          'ko': '새 프로젝트',     'ja': '新規プロジェクト' },
  'file.open':        { 'zh-CN': '打开工程',       'zh-TW': '開啟專案',       'en': 'Open Project',         'ko': '프로젝트 열기',   'ja': 'プロジェクトを開く' },
  'file.save':        { 'zh-CN': '保存工程',       'zh-TW': '儲存專案',       'en': 'Save Project',         'ko': '프로젝트 저장',   'ja': 'プロジェクト保存' },
  'file.export':      { 'zh-CN': '导出工程',       'zh-TW': '匯出專案',       'en': 'Export Project',       'ko': '프로젝트 내보내기','ja': 'プロジェクト書出' },
  'file.import':      { 'zh-CN': '导入媒体文件',   'zh-TW': '匯入媒體檔案',   'en': 'Import Media Files',   'ko': '미디어 가져오기', 'ja': 'メディア読込' },
  'file.importdir':   { 'zh-CN': '导入文件夹',     'zh-TW': '匯入資料夾',     'en': 'Import Folder',        'ko': '폴더 가져오기',   'ja': 'フォルダ読込' },
  'file.close_save':  { 'zh-CN': '关闭工程并保存', 'zh-TW': '關閉專案並儲存', 'en': 'Close & Save Project', 'ko': '저장 후 닫기',    'ja': '保存して閉じる' },

  'edit.undo':        { 'zh-CN': '撤销', 'zh-TW': '復原', 'en': 'Undo',  'ko': '실행 취소', 'ja': '元に戻す' },
  'edit.copy':        { 'zh-CN': '复制', 'zh-TW': '複製', 'en': 'Copy',  'ko': '복사',      'ja': 'コピー' },
  'edit.paste':       { 'zh-CN': '粘贴', 'zh-TW': '貼上', 'en': 'Paste', 'ko': '붙여넣기',  'ja': '貼り付け' },

  'view.preview':     { 'zh-CN': '预监面板',     'zh-TW': '預監面板',     'en': 'Silent Preview',  'ko': '미리보기 패널', 'ja': 'プレビュー' },
  'view.inspector':   { 'zh-CN': '属性',         'zh-TW': '屬性',         'en': 'Inspector',       'ko': '속성',          'ja': 'プロパティ' },
  'view.cuelist':     { 'zh-CN': 'CueList Pro',  'zh-TW': 'CueList Pro',  'en': 'CueList Pro',     'ko': 'CueList Pro',   'ja': 'CueList Pro' },
  'view.status':      { 'zh-CN': '播放状态',     'zh-TW': '播放狀態',     'en': 'Playback Status', 'ko': '재생 상태',     'ja': '再生ステータス' },
  'view.save_layout': { 'zh-CN': '保存当前布局', 'zh-TW': '儲存目前版面', 'en': 'Save Layout',     'ko': '레이아웃 저장', 'ja': 'レイアウト保存' },
  'view.reset_layout':{ 'zh-CN': '恢复默认布局', 'zh-TW': '恢復預設版面', 'en': 'Reset Layout',    'ko': '기본 레이아웃', 'ja': 'レイアウト初期化' },

  'out.enable':       { 'zh-CN': '启用输出',     'zh-TW': '啟用輸出',     'en': 'Enable Output',       'ko': '출력 활성화',     'ja': '出力を有効化' },
  'out.disable':      { 'zh-CN': '关闭输出',     'zh-TW': '關閉輸出',     'en': 'Disable Output',      'ko': '출력 비활성화',   'ja': '出力を無効化' },
  'out.cap_screen':   { 'zh-CN': '导出屏幕截图', 'zh-TW': '匯出螢幕截圖', 'en': 'Export Screen Shot',  'ko': '스크린 캡처',     'ja': '画面キャプチャ' },
  'out.cap_stage':    { 'zh-CN': '导出舞台截图', 'zh-TW': '匯出舞台截圖', 'en': 'Export Stage Shot',   'ko': '스테이지 캡처',   'ja': 'ステージ保存' },

  'help.prefs':       { 'zh-CN': '偏好设置…',    'zh-TW': '偏好設定…',    'en': 'Preferences…',        'ko': '환경설정…',       'ja': '環境設定…' },
  'prefs.title':      { 'zh-CN': '偏好设置',     'zh-TW': '偏好設定',     'en': 'Preferences',         'ko': '환경설정',        'ja': '環境設定' },
  'prefs.general':    { 'zh-CN': '常规与外观',   'zh-TW': '一般與外觀',   'en': 'General & Theme',     'ko': '일반 및 테마',    'ja': '一般・外観' },
  'prefs.audio':      { 'zh-CN': '声音与声卡',   'zh-TW': '聲音與音效卡', 'en': 'Audio Device',        'ko': '오디오 장치',     'ja': 'オーディオ' },
  'prefs.midi':       { 'zh-CN': 'MIDI 设备',    'zh-TW': 'MIDI 裝置',    'en': 'MIDI Device',         'ko': 'MIDI 장치',       'ja': 'MIDI デバイス' },
  'prefs.lang':       { 'zh-CN': '界面语言',     'zh-TW': '介面語言',     'en': 'Language',            'ko': '언어',            'ja': '言語' },
  'prefs.theme':      { 'zh-CN': '主题模式',     'zh-TW': '主題模式',     'en': 'Theme',               'ko': '테마',            'ja': 'テーマ' },
  'prefs.autosave':   { 'zh-CN': '自动保存 (.svp)', 'zh-TW': '自動儲存 (.svp)', 'en': 'Autosave (.svp)', 'ko': '자동 저장 (.svp)', 'ja': '自動保存 (.svp)' },
  'prefs.ending':     { 'zh-CN': '最后 10 秒预警变色', 'zh-TW': '最後 10 秒預警變色', 'en': '10s Ending Warning', 'ko': '종료 10초 경고', 'ja': '終了10秒前警告' },

  'panel.media':      { 'zh-CN': '媒体库',       'zh-TW': '媒體庫',       'en': 'Media Library',       'ko': '미디어 라이브러리','ja': 'メディア' },
  'panel.stage':      { 'zh-CN': '舞台预览',     'zh-TW': '舞台預覽',     'en': 'Stage Preview',       'ko': '스테이지 미리보기','ja': 'ステージ' },
  'btn.screen':       { 'zh-CN': '屏幕',         'zh-TW': '螢幕',         'en': 'Screen',              'ko': '스크린',          'ja': 'スクリーン' },
  'btn.layer':        { 'zh-CN': 'Layer',        'zh-TW': 'Layer',        'en': 'Layer',               'ko': 'Layer',           'ja': 'Layer' },
  'btn.show_lock':    { 'zh-CN': '演出锁',       'zh-TW': '演出鎖',       'en': 'Show Lock',           'ko': '쇼 잠금',         'ja': 'ロック' },
  'btn.backup':       { 'zh-CN': '主备',         'zh-TW': '主備',         'en': 'Backup',              'ko': '백업',            'ja': 'バックアップ' }
};

export function tr(lang: string, key: string): string {
  const entry = DICT[key];
  if (!entry) return key;
  const code = (lang in entry ? lang : 'zh-CN') as LangCode;
  return entry[code] || entry['zh-CN'] || key;
}

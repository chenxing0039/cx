import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import logoImg from '../../assets/icon.png';
import { tr } from '../i18n';
import {
  BlendMode,
  CellConfig,
  ColorAdjust,
  createDefaultColor,
  createDefaultKeying,
  CueConfig,
  CueEndAction,
  DisplayInfo,
  InspectorTarget,
  LayerConfig,
  LED_PITCH_PRESETS,
  MediaFolder,
  MediaItem,
  PlayMode,
  ProbedFileResult,
  RunShowPage,
  ScaleMode,
  ScreenConfig,
  ThemeId,
  TimecodeFpsMode,
  TimecodeWorkMode
} from '../types/svp';
import {
  drawTestPattern,
  getActiveMediaTimes,
  getMediaElement,
  getMediaPlaybackInfo,
  getRealStereoDb,
  pauseAllMediaPools,
  pausePreviewMediaPool,
  renderLayerContent,
  seekMediaUrl,
  syncActiveMediaUrls,
  syncMultiLayerPlayback
} from '../engine/stageRenderer';
import {
  formatSecondsToTimecode,
  LtcAudioGenerator,
  LtcAudioReceiver,
  parseTimecodeToSeconds
} from '../engine/ltcGenerator';
import { MidiManager } from '../engine/midiController';

// 4-quadrant dynamic native stage bounding box covering all screens AND video layers (including negative X/Y!)
function computeNativeStageSize(screens: ScreenConfig[], layers?: LayerConfig[]): { originX: number; originY: number; stageW: number; stageH: number } {
  let minX = 0;
  let minY = 0;
  let maxX = 1920;
  let maxY = 1080;
  screens.forEach((s) => {
    minX = Math.min(minX, s.x);
    minY = Math.min(minY, s.y);
    maxX = Math.max(maxX, s.x + s.w);
    maxY = Math.max(maxY, s.y + s.h);
  });
  (layers || []).forEach((l) => {
    if (l.kind === 'video') {
      minX = Math.min(minX, l.x);
      minY = Math.min(minY, l.y);
      maxX = Math.max(maxX, l.x + l.w);
      maxY = Math.max(maxY, l.y + l.h);
    }
  });
  const originX = Math.floor(minX / 1920) * 1920;
  const originY = Math.floor(minY / 1080) * 1080;
  const endX = Math.ceil(maxX / 1920) * 1920;
  const endY = Math.ceil(maxY / 1080) * 1080;
  const stageW = Math.min(15360, Math.max(1920, endX - originX));
  const stageH = Math.min(8640, Math.max(1080, endY - originY));
  return { originX, originY, stageW, stageH };
}

// Clean numeric input: lets user freely clear/type without premature min clamping (fixes "64920" bug)
const NumericInput: React.FC<{
  value: number;
  min?: number;
  max?: number;
  step?: number;
  className?: string;
  onCommit: (val: number) => void;
}> = ({ value, min = -99999, max = 99999, step = 1, className = 'pro-num w-14 border-0', onCommit }) => {
  const [draft, setDraft] = useState(String(value));
  const [focused, setFocused] = useState(false);

  useEffect(() => {
    if (!focused) setDraft(String(value));
  }, [value, focused]);

  const commit = (raw: string) => {
    const parsed = Number(raw);
    if (raw.trim() === '' || Number.isNaN(parsed)) {
      setDraft(String(value));
      return;
    }
    const clamped = Math.max(min, Math.min(max, parsed));
    setDraft(String(clamped));
    onCommit(clamped);
  };

  return (
    <input
      type="text"
      inputMode="decimal"
      value={focused ? draft : String(value)}
      onFocus={(e) => { setFocused(true); setDraft(String(value)); e.currentTarget.select(); }}
      onChange={(e) => {
        const raw = e.target.value;
        setDraft(raw);
        const parsed = Number(raw);
        if (raw.trim() !== '' && !Number.isNaN(parsed) && parsed >= min && parsed <= max) {
          onCommit(parsed);
        }
      }}
      onBlur={() => { setFocused(false); commit(draft); }}
      onKeyDown={(e) => {
        if (e.key === 'Enter') { commit(draft); e.currentTarget.blur(); }
        else if (e.key === 'Escape') { setFocused(false); setDraft(String(value)); e.currentTarget.blur(); }
      }}
      onWheel={(e) => {
        e.preventDefault();
        const next = Math.max(min, Math.min(max, Math.round((value + (e.deltaY < 0 ? step : -step)) * 100) / 100));
        setDraft(String(next));
        onCommit(next);
      }}
      className={className}
    />
  );
};

// Top-level ParamRow (NEVER defined inside render!) so <input type="range"> drags smoothly at 60fps
const ParamRow: React.FC<{
  label: string;
  val: number;
  min: number;
  max: number;
  step?: number;
  unit?: string;
  defVal?: number;
  onChange: (v: number) => void;
}> = ({ label, val, min, max, step = 1, unit = '%', defVal = 0, onChange }) => (
  <div className="flex items-center gap-1.5">
    <span className="w-12 text-[11px] shrink-0 truncate" style={{ color: 'var(--text-secondary)' }}>{label}</span>
    <input
      type="range"
      min={min}
      max={max}
      step={step}
      value={val}
      onChange={(e) => onChange(Number(e.target.value))}
      onWheel={(e) => { e.preventDefault(); onChange(Math.max(min, Math.min(max, Math.round((val + (e.deltaY < 0 ? step : -step)) * 100) / 100))); }}
      className="pro-slider flex-1"
    />
    <NumericInput value={val} min={min} max={max} step={step} className="pro-num w-14" onCommit={onChange} />
    <span className="text-[10px] w-3" style={{ color: 'var(--text-muted)' }}>{unit}</span>
    <button onClick={() => onChange(defVal)} className="w-5 h-5 pro-btn text-[10px] flex items-center justify-center shrink-0">↺</button>
  </div>
);

const SCALE_MODES: Array<{ id: ScaleMode; label: string }> = [
  { id: 'fit', label: '自适应' },
  { id: 'fill', label: '等比裁切' },
  { id: 'stretch', label: '拉伸填满' }
];
const BLEND_MODES: Array<{ id: BlendMode; label: string }> = [
  { id: 'source-over', label: '正常' },
  { id: 'screen', label: '滤色' },
  { id: 'lighter', label: '相加' },
  { id: 'overlay', label: '叠加' },
  { id: 'multiply', label: '正片叠底' },
  { id: 'lighten', label: '变亮' },
  { id: 'soft-light', label: '柔光' },
  { id: 'difference', label: '差值' }
];
const PLAY_MODES: Array<{ id: PlayMode; label: string }> = [
  { id: 'loop', label: '循环播放' },
  { id: 'hold_last', label: '结尾暂停最后一帧' },
  { id: 'next_cue', label: '播放下一个Cue' },
  { id: 'jump_cue', label: '跳转指定Cue' },
  { id: 'jump_media', label: '跳转指定媒体' },
  { id: 'stop_end', label: '播放结束停止' }
];
const CUE_END_ACTIONS: Array<{ id: CueEndAction; label: string }> = [
  { id: 'hold', label: '人工切换 / 保持' },
  { id: 'black', label: '结束后黑屏' },
  { id: 'loop', label: '循环Cue' },
  { id: 'next', label: '自动下一Cue' },
  { id: 'jump', label: '跳转指定Cue' }
];
const CUE_PALETTE = [
  '#3898ec', '#34d399', '#a78bfa', '#f59e0b', '#fb7185', '#38bdf8',
  '#f472b6', '#84cc16', '#fb923c', '#818cf8', '#facc15', '#22d3ee',
  '#2563eb', '#10b981', '#7c3aed', '#d97706', '#e11d48', '#0891b2'
];

const INITIAL_TEST_MEDIA: MediaItem[] = [
  { id: 't1', name: '十字线 + 安全框', type: 'image', codec: '', duration: 0, res: '3840×2160', path: '', hasAudio: false, pattern: 'grid', params: { safePct: 86, lineWidth: 2, gridStep: 128, lineColor: '#38bdf8' } },
  { id: 't2', name: '标准色条 (SMPTE)', type: 'image', codec: '', duration: 0, res: '3840×2160', path: '', hasAudio: false, pattern: 'bars', params: {} },
  { id: 't3', name: '灰阶测试', type: 'image', codec: '', duration: 0, res: '3840×2160', path: '', hasAudio: false, pattern: 'grayscale', params: { steps: 16 } },
  { id: 't4', name: '纯色画面', type: 'image', codec: '', duration: 0, res: '3840×2160', path: '', hasAudio: false, pattern: 'solid', params: { color: '#ffffff' } },
  { id: 't5', name: '屏幕编号 · 方向校准', type: 'image', codec: '', duration: 0, res: '3840×2160', path: '', hasAudio: false, pattern: 'screenid', params: { screenNum: 1, prefix: 'SCREEN', fontScale: 100 } },
  { id: 't7', name: '频闪同步测试', type: 'video', codec: '', duration: 60, res: '3840×2160', path: '', hasAudio: false, pattern: 'strobe', params: { freq: 4.0, duty: 50, color: '#ffffff', bgColor: '#000000' } },
  { id: 't8', name: '雷达扫描', type: 'video', codec: '', duration: 60, res: '3840×2160', path: '', hasAudio: false, pattern: 'radar', params: { direction: 'sector', speed: 0.45, trail: 58, color: '#22d3ee' } },
  { id: 't9', name: '动态呼吸渐变', type: 'video', codec: '', duration: 60, res: '3840×2160', path: '', hasAudio: false, pattern: 'breathe', params: { speed: 0.35, depth: 22, colors: ['#0ea5e9', '#6366f1', '#ec4899', '#f59e0b', '#10b981'] } },
  { id: 'ta1', name: '左右声道测试 · L/R 立体声', type: 'audio', codec: 'PCM WAV', duration: 16, res: '48kHz 立体声', path: '', hasAudio: true, audioCodec: 'pcm_s16le', params: {} },
  { id: 'ta2', name: '试音音乐 01 · Stage Ambient', type: 'audio', codec: 'PCM WAV', duration: 16, res: '48kHz 立体声', path: '', hasAudio: true, audioCodec: 'pcm_s16le', params: {} },
  { id: 'ta3', name: '试音音乐 02 · Warm Groove', type: 'audio', codec: 'PCM WAV', duration: 16, res: '48kHz 立体声', path: '', hasAudio: true, audioCodec: 'pcm_s16le', params: {} }
];

const DEFAULT_LAYOUT = { leftW: 268, rightW: 342, stagePct: 52, pvwH: 215 };

function fmtHMS(sec: number): string {
  const s = Math.max(0, Math.floor(sec));
  return `${String(Math.floor(s / 3600)).padStart(2, '0')}:${String(Math.floor((s % 3600) / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;
}
function fmtMS(sec: number): string {
  const s = Math.max(0, Math.floor(sec));
  return `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;
}

function createInitialLayers(): LayerConfig[] {
  return [
    { id: 'l3', name: 'Layer 3', kind: 'video', color: '#a78bfa', x: 3840, y: 0, w: 1920, h: 1080, rotation: 0, opacity: 100, blendMode: 'source-over', scaleMode: 'fit', visible: true, showLabel: true, showCoords: true, locked: false, muted: false, volume: 100, screenId: 'none', lockAspect: false, lockedRatio: 16 / 9, feather: { top: 0, bottom: 0, left: 0, right: 0 }, keying: createDefaultKeying(), elapsed: 0 },
    { id: 'l2', name: 'Layer 2', kind: 'video', color: '#34d399', x: 1920, y: 0, w: 1920, h: 1080, rotation: 0, opacity: 100, blendMode: 'source-over', scaleMode: 'fit', visible: true, showLabel: true, showCoords: true, locked: false, muted: false, volume: 100, screenId: 'none', lockAspect: false, lockedRatio: 16 / 9, feather: { top: 0, bottom: 0, left: 0, right: 0 }, keying: createDefaultKeying(), elapsed: 0 },
    { id: 'l1', name: 'Layer 1', kind: 'video', color: '#3898ec', x: 0, y: 0, w: 1920, h: 1080, rotation: 0, opacity: 100, blendMode: 'source-over', scaleMode: 'fit', visible: true, showLabel: true, showCoords: true, locked: false, muted: false, volume: 100, screenId: 'none', lockAspect: false, lockedRatio: 16 / 9, feather: { top: 0, bottom: 0, left: 0, right: 0 }, keying: createDefaultKeying(), elapsed: 0 },
    { id: 'a1', name: 'Audio 1', kind: 'audio', color: '#f59e0b', x: 0, y: 0, w: 0, h: 0, rotation: 0, opacity: 100, blendMode: 'source-over', scaleMode: 'fit', visible: true, showLabel: true, showCoords: false, locked: false, muted: false, volume: 85, screenId: 'none', lockAspect: false, lockedRatio: 1, feather: { top: 0, bottom: 0, left: 0, right: 0 }, keying: createDefaultKeying(), elapsed: 0 }
  ];
}

function createInitialCues(prefix = 'c'): CueConfig[] {
  const ts = Date.now();
  return [
    { id: `${prefix}_${ts}_1`, title: 'Cue 01', name: '', section: '主演出', tc: '01:00:00:00', ltcEnabled: false, fadeIn: 0.5, fadeOut: 0.5, endAction: 'hold', jumpTargetCueId: `${prefix}_${ts}_2`, hotkey: '1', midi: '未设置', duration: 60, elapsed: 0, mode: 'PLAY', color: '#3898ec', note: '', notes: [] },
    { id: `${prefix}_${ts}_2`, title: 'Cue 02', name: '', section: '主演出', tc: '01:05:00:00', ltcEnabled: false, fadeIn: 0.5, fadeOut: 0.5, endAction: 'hold', jumpTargetCueId: `${prefix}_${ts}_3`, hotkey: '2', midi: '未设置', duration: 60, elapsed: 0, mode: 'PLAY', color: '#34d399', note: '', notes: [] },
    { id: `${prefix}_${ts}_3`, title: 'Cue 03', name: '', section: '主演出', tc: '01:10:00:00', ltcEnabled: false, fadeIn: 0.5, fadeOut: 0.5, endAction: 'hold', jumpTargetCueId: `${prefix}_${ts}_1`, hotkey: '3', midi: '未设置', duration: 60, elapsed: 0, mode: 'PLAY', color: '#a78bfa', note: '', notes: [] }
  ];
}

function createInitialPage(index = 1): RunShowPage {
  return {
    id: `p_${Date.now()}_${index}`,
    name: `Run Show ${String(index).padStart(2, '0')}`,
    cues: createInitialCues(`p${index}`),
    cells: {}
  };
}

function createCellData(media: MediaItem, defaultCueId: string): CellConfig {
  return {
    mediaId: media.id,
    inPoint: 0,
    outPoint: media.duration || 60,
    playMode: 'hold_last',
    jumpTargetCueId: defaultCueId,
    jumpTargetMediaId: media.id,
    speed: 1,
    scaleMode: 'fit',
    blendMode: 'source-over',
    muted: false,
    volume: 100,
    color: createDefaultColor(),
    crop: { top: 0, bottom: 0, left: 0, right: 0 },
    feather: { top: 0, bottom: 0, left: 0, right: 0 },
    keying: createDefaultKeying()
  };
}

export const AppConsole: React.FC = () => {
  const [platform, setPlatform] = useState<string>('win32');
  const [displays, setDisplays] = useState<DisplayInfo[]>([]);
  const [projectPath, setProjectPath] = useState<string | null>(null);
  const [projectName, setProjectName] = useState('未命名演出工程');

  // Theme & Layout
  const [theme, setTheme] = useState<ThemeId>('studio');
  const [lang, setLang] = useState('zh-CN');
  const [autosaveMin, setAutosaveMin] = useState(5);
  const [endingAlert, setEndingAlert] = useState(true);
  const [layout, setLayout] = useState(() => {
    try {
      const raw = localStorage.getItem('svp_3_layout');
      if (raw) return { ...DEFAULT_LAYOUT, ...JSON.parse(raw) };
    } catch { /* ignore */ }
    return DEFAULT_LAYOUT;
  });

  // Top Controls
  const [hotkeyArmed, setHotkeyArmed] = useState(false);
  const [showLock, setShowLock] = useState(false);
  const [backupRole, setBackupRole] = useState<'master' | 'backup' | 'off'>('off');
  const [backupIp, setBackupIp] = useState('192.168.10.22');
  const [backupPort, setBackupPort] = useState(9420);
  const [hold, setHold] = useState(false);
  const [blackout, setBlackout] = useState(false);
  const [masterBrightness, setMasterBrightness] = useState(100);
  const [masterVolume, setMasterVolume] = useState(100);
  const [outputsActive, setOutputsActive] = useState(false);

  // Countdown Card
  const [cdLeft, setCdLeft] = useState(10);
  const [cdColors, setCdColors] = useState({ normal: '#eceef2', warn: '#fbbf24', urgent: '#ef4444', border: '#d93870' });
  const [cdPopoverOpen, setCdPopoverOpen] = useState(false);

  // Panels & Modals
  const [panels, setPanels] = useState({ preview: true, inspector: true, cuelist: true, status: true });
  const [rightTab, setRightTab] = useState<'inspector' | 'cuelist' | 'status'>('inspector');
  const [openMenu, setOpenMenu] = useState<string | null>(null);
  const [modal, setModal] = useState<'none' | 'prefs' | 'tc' | 'ltc' | 'backup'>('none');
  const [prefTab, setPrefTab] = useState<'general' | 'audio' | 'midi'>('general');
  const [toast, setToast] = useState<string | null>(null);
  const [inputModal, setInputModal] = useState<{ title: string; value: string; onConfirm: (val: string) => void } | null>(null);
  const [quitModalOpen, setQuitModalOpen] = useState(false);

  // Stage 2D Camera & Mode
  const [stageMode, setStageMode] = useState<'screen' | 'layer'>('layer');
  const [screenLocked, setScreenLocked] = useState(false);
  const [snapEnabled, setSnapEnabled] = useState(true);
  const camRef = useRef({ scale: 0.11, panX: 44, panY: 56 });
  const [zoomLabel, setZoomLabel] = useState('11%');
  const snapLinesRef = useRef<Array<{ axis: 'x' | 'y'; pos: number; kind: string }>>([]);

  // Core Show Data (multi-page Run Show with independent cues & cells per page)
  const [pages, setPages] = useState<RunShowPage[]>(() => [createInitialPage(1)]);
  const [activePageIdx, setActivePageIdx] = useState(0);
  const [screens, setScreens] = useState<ScreenConfig[]>([]);
  const [layers, setLayers] = useState<LayerConfig[]>(createInitialLayers);
  const [testMedia, setTestMedia] = useState<MediaItem[]>(INITIAL_TEST_MEDIA);
  const [mediaFolders, setMediaFolders] = useState<MediaFolder[]>([]);
  const [userMedia, setUserMedia] = useState<MediaItem[]>([]);
  const [mediaDragOver, setMediaDragOver] = useState(false);
  const [testOpen, setTestOpen] = useState(true);
  const [mediaFilter, setMediaFilter] = useState<'all' | 'video' | 'image' | 'audio'>('all');
  const [mediaSearch, setMediaSearch] = useState('');
  const [selectedMediaIds, setSelectedMediaIds] = useState<Set<string>>(new Set());
  const [selectedMediaId, setSelectedMediaId] = useState<string>('');
  const [flashMediaId, setFlashMediaId] = useState<string | null>(null);

  // Active page cues & cells accessors (keeps all existing setCues/setCells calls working seamlessly per page!)
  const safePageIdx = Math.min(activePageIdx, Math.max(0, pages.length - 1));
  const currentPage = pages[safePageIdx];
  const cues = currentPage.cues;
  const cells = currentPage.cells;
  const setCues = (updater: CueConfig[] | ((prev: CueConfig[]) => CueConfig[])) => {
    setPages((prevPages) => prevPages.map((pg, idx) => {
      if (idx !== safePageIdx) return pg;
      const nextCues = typeof updater === 'function' ? updater(pg.cues) : updater;
      return { ...pg, cues: nextCues };
    }));
  };
  const setCells = (updater: Record<string, CellConfig> | ((prev: Record<string, CellConfig>) => Record<string, CellConfig>)) => {
    setPages((prevPages) => prevPages.map((pg, idx) => {
      if (idx !== safePageIdx) return pg;
      const nextCells = typeof updater === 'function' ? updater(pg.cells) : updater;
      return { ...pg, cells: nextCells };
    }));
  };

  // Selection & Playback
  const [inspectorTarget, setInspectorTarget] = useState<InspectorTarget>('layer');
  const [selectedLayerIdx, setSelectedLayerIdx] = useState(0);
  const [selectedScreenIdx, setSelectedScreenIdx] = useState(-1);
  const [selectedCueIdx, setSelectedCueIdx] = useState(0);
  const [selectedCell, setSelectedCell] = useState({ layerIdx: 0, cueIdx: 0 });
  const [editingLabelKey, setEditingLabelKey] = useState<string | null>(null);
  const [activeCueIdx, setActiveCueIdx] = useState(0);
  const [playState, setPlayState] = useState<'playing' | 'paused' | 'stopped'>('stopped');
  const [playbackSync, setPlaybackSync] = useState(true);
  const [cuelistSearch, setCuelistSearch] = useState('');

  const LABEL_PRESET_COLORS = ['#f8fafc', '#facc15', '#fb923c', '#f87171', '#4ade80', '#38bdf8', '#c084fc', '#f472b6'];
  const LABEL_FONT_SIZES = [11, 12, 14, 16, 18];
  const fmtFileSize = (bytes?: number) => {
    if (!bytes || bytes <= 0) return '--';
    if (bytes >= 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
    if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(bytes >= 100 * 1024 * 1024 ? 0 : 1)} MB`;
    return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  };
  const fmtBitrate = (kbps?: number) => {
    if (!kbps || kbps <= 0) return '--';
    if (kbps >= 1000) return `${(kbps / 1000).toFixed(kbps >= 10000 ? 0 : 1)} Mbps`;
    return `${Math.round(kbps)}k`;
  };
  const transitionRef = useRef<{ fromCueIdx: number; toCueIdx: number; fromCueId: string; toCueId: string; startTs: number; startEpochMs: number; durationMs: number } | null>(null);

  // Silent Preview Monitor (PVW) — ONLY active when user clicks Eye icon!
  const [preview, setPreview] = useState<{ mode: 'idle' | 'cue' | 'media'; cueIdx: number; layerIdx: number; mediaId: string; locked: boolean; playing: boolean }>({
    mode: 'idle', cueIdx: -1, layerIdx: -1, mediaId: '', locked: false, playing: true
  });
  const previewElapsedRef = useRef(0);
  const [pvwTimeDisplay, setPvwTimeDisplay] = useState('00:00');

  // Accordion states (ALL collapsed by default!)
  const [acc, setAcc] = useState<Record<string, boolean>>({
    color: false, crop: false, feather: false, keying: false,
    lFeather: false, lKeying: false, sColor: false, sLed: true, cuePalette: false
  });
  const toggleAcc = (k: string) => setAcc((prev) => ({ ...prev, [k]: !prev[k] }));

  // Single-cell double-click independent per-layer cue tracking (layerId -> cueId)
  const [soloLayerId, setSoloLayerId] = useState<string | null>(null);
  const [layerActiveCues, setLayerActiveCues] = useState<Record<string, string>>({});

  // Real Undo History Stack (up to 40 snapshots, debounced so drags/sliders record 1 clean step)
  const undoStackRef = useRef<Array<{ screens: ScreenConfig[]; layers: LayerConfig[]; pages: RunShowPage[]; activePageIdx: number }>>([]);
  const lastUndoSnapRef = useRef<string>('');
  const isUndoingRef = useRef<boolean>(false);

  // Clipboard & Context Menus
  const clipboardCellRef = useRef<CellConfig | null>(null);
  const clipboardCueRef = useRef<{ cue: CueConfig; cells: Record<string, CellConfig> } | null>(null);
  const clipboardScreenRef = useRef<ScreenConfig | null>(null);
  const clipboardLayerRef = useRef<LayerConfig | null>(null);
  const [ctxMenu, setCtxMenu] = useState<{ kind: 'media' | 'folder' | 'mediaBlank' | 'cue' | 'cell' | 'layer' | 'stageScreen' | 'stageLayer'; x: number; y: number; id?: string; lIdx?: number; cIdx?: number; sIdx?: number } | null>(null);
  const [layerInsertSubOpen, setLayerInsertSubOpen] = useState(false);
  const [stageQualitySubOpen, setStageQualitySubOpen] = useState(false);
  const ctxMenuRef = useRef<HTMLDivElement | null>(null);
  const [ctxMenuPos, setCtxMenuPos] = useState<{ left: number; top: number }>({ left: 8, top: 8 });
  const lastSyncedStageRef = useRef<{ ox: number; oy: number; w: number; h: number; mismatchSince: number }>({ ox: 0, oy: 0, w: 5760, h: 1080, mismatchSince: 0 });

  // Modular Right-Side Dockable Workspace (Arbitrarily combinable panels: preview / inspector / cuelist / status)
  type DockPanelId = 'preview' | 'inspector' | 'cuelist' | 'status';
  interface DockPanelItem { id: DockPanelId; col: 0 | 1; collapsed: boolean; }
  const DEFAULT_DOCK_PANELS: DockPanelItem[] = [
    { id: 'inspector', col: 0, collapsed: false },
    { id: 'preview', col: 1, collapsed: false },
    { id: 'cuelist', col: 1, collapsed: false },
    { id: 'status', col: 1, collapsed: false }
  ];
  const [rightDockMode, setRightDockMode] = useState<'single' | 'dual'>(() => {
    try {
      const saved = localStorage.getItem('svp_right_dock_mode');
      if (saved === 'single' || saved === 'dual') return saved;
    } catch { /* ignore */ }
    return 'dual';
  });
  const [rightDockPanels, setRightDockPanels] = useState<DockPanelItem[]>(() => {
    try {
      const raw = localStorage.getItem('svp_right_dock_panels');
      if (raw) {
        const parsed = JSON.parse(raw) as DockPanelItem[];
        if (Array.isArray(parsed) && parsed.length === 4) return parsed;
      }
    } catch { /* ignore */ }
    return DEFAULT_DOCK_PANELS;
  });
  const [dragDockId, setDragDockId] = useState<DockPanelId | null>(null);
  useEffect(() => {
    try {
      localStorage.setItem('svp_right_dock_mode', rightDockMode);
      localStorage.setItem('svp_right_dock_panels', JSON.stringify(rightDockPanels));
    } catch { /* ignore */ }
  }, [rightDockMode, rightDockPanels]);

  useLayoutEffect(() => {
    if (!ctxMenu) return;
    const el = ctxMenuRef.current;
    const w = el ? el.offsetWidth : 210;
    const h = el ? el.offsetHeight : 320;
    const pad = 8;
    const hasSubmenu = ctxMenu.kind === 'layer' || ctxMenu.kind === 'stageScreen' || ctxMenu.kind === 'stageLayer';
    const maxLeft = Math.max(pad, window.innerWidth - (hasSubmenu ? w + 196 : w) - pad);
    const left = Math.max(pad, Math.min(ctxMenu.x, maxLeft));
    // If menu would overflow bottom, flip upward or clamp cleanly inside viewport
    let top = ctxMenu.y;
    if (top + h > window.innerHeight - pad) {
      top = Math.max(pad, window.innerHeight - h - pad);
    }
    setCtxMenuPos({ left, top });
  }, [ctxMenu]);

  // Timecode & MIDI (Real SMPTE LTC Generator + Real LTC Audio Input Receiver)
  const ltcGenRef = useRef<LtcAudioGenerator | null>(null);
  const ltcRxRef = useRef<LtcAudioReceiver | null>(null);
  const midiRef = useRef<MidiManager | null>(null);
  const [ltcRunning, setLtcRunning] = useState(false);
  const [ltcDisplay, setLtcDisplay] = useState('01:00:00:00');
  const [extTc, setExtTc] = useState('00:00:00:00');
  const [midiDevices, setMidiDevices] = useState<string[]>([]);
  const [showTimecodeBar, setShowTimecodeBar] = useState(false); // Default hidden; toggle from View menu
  const [tcLeft, setTcLeft] = useState(356);
  const [tcMode, setTcMode] = useState<TimecodeWorkMode>('cue_tx');
  const [tcFps, setTcFps] = useState<TimecodeFpsMode>('25');
  const [tcTxPower, setTcTxPower] = useState(true);
  const [tcGainDb, setTcGainDb] = useState(-12);
  const [tcGenStart, setTcGenStart] = useState('01:00:00:00');
  const [tcGenRunning, setTcGenRunning] = useState(false);
  const [tcOutDeviceId, setTcOutDeviceId] = useState('');
  const [tcInDeviceId, setTcInDeviceId] = useState('');
  const [tcPopoverOpen, setTcPopoverOpen] = useState(false);
  const [tcRxLocked, setTcRxLocked] = useState(false);
  const [webAudioOuts, setWebAudioOuts] = useState<Array<{ deviceId: string; label: string }>>([]);
  const [webAudioIns, setWebAudioIns] = useState<Array<{ deviceId: string; label: string }>>([]);
  const tcReadoutRef = useRef<HTMLSpanElement | null>(null);
  const tcPulseRef = useRef<HTMLSpanElement | null>(null);
  const tcRxLastSecRef = useRef<number>(-1);
  const tcRxTriggeredCueRef = useRef<string>('');

  // Pure Native C++ Engine (svp-engine.exe + libmpv + OpenGL 3.3 Shared VRAM)
  const [nativePort, setNativePort] = useState<number>(0);
  const [bridgeEnabled, setBridgeEnabled] = useState<boolean>(true);
  const [stagePreviewQuality, setStagePreviewQuality] = useState<'full' | 'half' | 'quarter'>(() => {
    try {
      const saved = localStorage.getItem('svp_stage_preview_quality');
      if (saved === 'full' || saved === 'half' || saved === 'quarter') return saved;
    } catch { /* ignore */ }
    return 'half';
  });
  const [nativeAudioDevices, setNativeAudioDevices] = useState<Array<{ name: string; description: string }>>([]);
  const [selectedAudioDevice, setSelectedAudioDevice] = useState<string>('auto');
  const [selectedMidiIdx, setSelectedMidiIdx] = useState<number>(-1);
  const [nativeDisplays, setNativeDisplays] = useState<Array<{ index: number; name: string; width: number; height: number; primary: boolean }>>([]);
  const nativePortRef = useRef<number>(0);
  nativePortRef.current = nativePort;
  const nativeStageImgRef = useRef<HTMLImageElement | null>(null);
  const nativePvwImgRef = useRef<HTMLImageElement | null>(null);
  const nativeTelemetryRef = useRef<{
    fps: number;
    playState: string;
    stageW: number;
    stageH: number;
    stageOriginX: number;
    stageOriginY: number;
    outputsActive: number;
    ltc: string;
    vuL: number;
    vuR: number;
    vuSignal: boolean;
    layers: Record<string, { t: number; d: number; hasMedia: boolean; cueId?: string; codec: string; hw: string }>;
  }>({ fps: 60, playState: 'stopped', stageW: 0, stageH: 0, stageOriginX: 0, stageOriginY: 0, outputsActive: 0, ltc: '01:00:00:00', vuL: -60, vuR: -60, vuSignal: false, layers: {} });

  // Live DOM Refs (for 60fps canvas + in-place VU meter & topbar countdown without React re-render lag)
  const stageCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const pvwCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const miniThumbRef = useRef<HTMLCanvasElement | null>(null);
  const vuMaskLRef = useRef<HTMLDivElement | null>(null);
  const vuMaskRRef = useRef<HTMLDivElement | null>(null);
  const vuPkLRef = useRef<HTMLSpanElement | null>(null);
  const vuPkRRef = useRef<HTMLSpanElement | null>(null);
  const vuClLRef = useRef<HTMLSpanElement | null>(null);
  const vuClRRef = useRef<HTMLSpanElement | null>(null);
  const vuPeakRef = useRef<HTMLDivElement | null>(null);
  const cdMeterLRef = useRef<HTMLDivElement | null>(null);
  const cdMeterRRef = useRef<HTMLDivElement | null>(null);
  const cdTrackRef = useRef<HTMLDivElement | null>(null);
  const cdRemRef = useRef<HTMLDivElement | null>(null);
  const cdSubRef = useRef<HTMLDivElement | null>(null);
  const cdProgRef = useRef<HTMLDivElement | null>(null);
  const stageBadgeRef = useRef<HTMLDivElement | null>(null);
  const clipboardCellPropsRef = useRef<Partial<CellConfig> | null>(null);
  const lastSeekTsRef = useRef<number>(0);

  const fmtHMSms = (sec: number) => {
    const s = Math.max(0, Number.isFinite(sec) ? sec : 0);
    const hrs = Math.floor(s / 3600);
    const mins = Math.floor((s % 3600) / 60);
    const secs = Math.floor(s % 60);
    const ms = Math.round((s - Math.floor(s)) * 1000);
    return `${String(hrs).padStart(2, '0')}:${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}.${String(Math.min(999, ms)).padStart(3, '0')}`;
  };
  const parseHMSms = (raw: string): number | null => {
    const t = raw.trim();
    if (!t) return null;
    if (/^\d+(\.\d+)?$/.test(t)) return Math.max(0, parseFloat(t));
    const parts = t.split(':');
    if (parts.length === 2) {
      const m = Number(parts[0]), s = Number(parts[1]);
      if (Number.isFinite(m) && Number.isFinite(s)) return Math.max(0, m * 60 + s);
    } else if (parts.length === 3) {
      const h = Number(parts[0]), m = Number(parts[1]), s = Number(parts[2]);
      if (Number.isFinite(h) && Number.isFinite(m) && Number.isFinite(s)) return Math.max(0, h * 3600 + m * 60 + s);
    }
    return null;
  };
  const getPlayModeBadge = (pm: PlayMode): { icon: string; title: string; color: string } => {
    switch (pm) {
      case 'loop': return { icon: '↻', title: '循环播放', color: '#38bdf8' };
      case 'hold_last': return { icon: '⏸', title: '停在最后一帧', color: '#fbbf24' };
      case 'stop_end': return { icon: '⏹', title: '停止播放', color: '#f87171' };
      case 'next_cue': return { icon: '⏭', title: '播放下一个 Cue', color: '#34d399' };
      case 'jump_cue': return { icon: '↱', title: '跳转指定 Cue', color: '#c084fc' };
      case 'jump_media': return { icon: '⇄', title: '跳转指定素材', color: '#60a5fa' };
      default: return { icon: '⏸', title: '停在最后一帧', color: '#94a3b8' };
    }
  };

  const allMedia = useMemo(() => [...userMedia, ...testMedia], [userMedia, testMedia]);
  const usedMediaIds = useMemo(() => {
    const s = new Set<string>();
    Object.values(cells).forEach((c) => { if (c?.mediaId) s.add(c.mediaId); });
    return s;
  }, [cells]);

  // Keep fresh state snapshot in ref for 60fps rAF loop & event listeners
  const stateRef = useRef({
    screens, layers, cues, cells, allMedia, activeCueIdx, playState, hold, blackout,
    masterBrightness, masterVolume, stageMode, selectedLayerIdx, selectedScreenIdx,
    inspectorTarget, selectedCell, screenLocked, snapEnabled, preview, panels,
    tcMode, tcFps, tcGenStart, tcTxPower, soloLayerId, layerActiveCues, cdColors, playbackSync, displays, outputsActive
  });
  stateRef.current = {
    screens, layers, cues, cells, allMedia, activeCueIdx, playState, hold, blackout,
    masterBrightness, masterVolume, stageMode, selectedLayerIdx, selectedScreenIdx,
    inspectorTarget, selectedCell, screenLocked, snapEnabled, preview, panels,
    tcMode, tcFps, tcGenStart, tcTxPower, soloLayerId, layerActiveCues, cdColors, playbackSync, displays, outputsActive
  };

  // Real Undo recorder (ignores transient elapsed playback ticks; debounced 250ms)
  useEffect(() => {
    if (isUndoingRef.current) {
      isUndoingRef.current = false;
      return;
    }
    const t = window.setTimeout(() => {
      const cleanLayers = layers.map(({ elapsed: _e, ...rest }) => rest);
      const cleanPages = pages.map((p) => ({
        ...p,
        cues: p.cues.map(({ elapsed: _e, ...rest }) => rest)
      }));
      const sig = JSON.stringify({ screens, cleanLayers, cleanPages, activePageIdx });
      if (sig === lastUndoSnapRef.current) return;
      if (lastUndoSnapRef.current) {
        // Push previous snapshot onto stack (max 40)
        try {
          const prev = JSON.parse(lastUndoSnapRef.current);
          undoStackRef.current.push({
            screens: prev.screens,
            layers: prev.cleanLayers.map((l: any) => ({ ...l, elapsed: 0 })),
            pages: prev.cleanPages.map((p: any) => ({ ...p, cues: p.cues.map((c: any) => ({ ...c, elapsed: 0 })) })),
            activePageIdx: prev.activePageIdx
          });
          if (undoStackRef.current.length > 40) undoStackRef.current.shift();
        } catch { /* ignore */ }
      }
      lastUndoSnapRef.current = sig;
    }, 250);
    return () => window.clearTimeout(t);
  }, [screens, layers, pages, activePageIdx]);

  const performUndo = () => {
    const snap = undoStackRef.current.pop();
    if (!snap) return;
    isUndoingRef.current = true;
    const cleanLayers = snap.layers.map(({ elapsed: _e, ...rest }) => rest);
    const cleanPages = snap.pages.map((p) => ({ ...p, cues: p.cues.map(({ elapsed: _e, ...rest }) => rest) }));
    lastUndoSnapRef.current = JSON.stringify({ screens: snap.screens, cleanLayers, cleanPages, activePageIdx: snap.activePageIdx });
    setScreens(snap.screens);
    setLayers(snap.layers);
    setPages(snap.pages);
    setActivePageIdx(Math.min(snap.activePageIdx, Math.max(0, snap.pages.length - 1)));
    setSelectedScreenIdx((idx) => Math.max(0, Math.min(idx, Math.max(0, snap.screens.length - 1))));
    setSelectedLayerIdx((idx) => Math.max(0, Math.min(idx, Math.max(0, snap.layers.length - 1))));
  };

  const showToastMsg = (msg: string) => {
    setToast(msg);
    window.clearTimeout((showToastMsg as unknown as { t?: number }).t);
    (showToastMsg as unknown as { t?: number }).t = window.setTimeout(() => setToast(null), 2000);
  };

  // Boot environment, theme, MIDI
  useEffect(() => {
    document.documentElement.setAttribute('data-theme', theme);
  }, [theme]);

  const [cdTrackW, setCdTrackW] = useState<number>(720);

  useEffect(() => {
    const el = cdTrackRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const updateW = () => {
      if (el.clientWidth > 0) setCdTrackW(el.clientWidth);
    };
    updateW();
    const ro = new ResizeObserver(updateW);
    ro.observe(el);
    return () => ro.disconnect();
  }, [platform]);

  useEffect(() => {
    window.svpApi?.getEnv().then((env) => {
      setPlatform(env.platform);
      setDisplays(env.displays);
      const ba = env.builtinAudio;
      if (ba) {
        const map: Record<string, { path: string; mediaUrl: string; sizeBytes?: number } | null | undefined> = {
          ta1: ba.lrTest,
          ta2: ba.soundcheck,
          ta3: ba.groove
        };
        setTestMedia((prev) => prev.map((m) => {
          const f = map[m.id];
          return f ? { ...m, path: f.path, mediaUrl: f.mediaUrl, sizeBytes: f.sizeBytes ?? m.sizeBytes, format: 'wav' } : m;
        }));
      }
      if (env.platform === 'darwin') {
        setPanels((p) => ({ ...p, preview: false }));
      }
    }).catch(() => {});

    midiRef.current = new MidiManager();
    midiRef.current.init((_noteName, raw) => {
      if (raw.length >= 3 && (raw[0] & 0xf0) === 0x90 && raw[2] > 0) {
        const idx = raw[1] % Math.max(1, stateRef.current.cues.length);
        triggerCue(idx);
      }
    }).then((devs) => setMidiDevices(devs.map((d) => d.name))).catch(() => {});

    const unsub = window.svpApi?.onBackupPacket((pkt: any) => {
      if (pkt?.type === 'trigger_cue' && typeof pkt.cueIdx === 'number') {
        triggerCue(pkt.cueIdx, true);
      } else if (pkt?.type === 'stop') {
        stopCue(stateRef.current.activeCueIdx);
      }
    });
    const unsubClose = window.svpApi?.onRequestClose(() => {
      setQuitModalOpen(true);
    });

    const handleEngineMsg = (ev: Record<string, unknown> | null) => {
      if (!ev) return;
      if (ev.type === 'ready') {
        const port = Number(ev.previewPort || 0);
        if (port > 0) setNativePort(port);
        if (Array.isArray(ev.audioDevices)) {
          setNativeAudioDevices(ev.audioDevices as Array<{ name: string; description: string }>);
        }
        if (Array.isArray(ev.midiDevices)) {
          setMidiDevices(ev.midiDevices as string[]);
        }
        if (Array.isArray(ev.displays)) {
          setNativeDisplays(ev.displays as Array<{ index: number; name: string; width: number; height: number; primary: boolean }>);
        }
      } else if (ev.type === 'telemetry') {
        nativeTelemetryRef.current = {
          fps: Number(ev.fps || 60),
          playState: String(ev.playState || 'stopped'),
          stageW: Number(ev.stageW || 0),
          stageH: Number(ev.stageH || 0),
          stageOriginX: Number(ev.stageOriginX || 0),
          stageOriginY: Number(ev.stageOriginY || 0),
          outputsActive: Number(ev.outputsActive || 0),
          ltc: String(ev.ltc || '01:00:00:00'),
          vuL: Number(ev.vuL ?? -60),
          vuR: Number(ev.vuR ?? -60),
          vuSignal: Boolean(ev.vuSignal),
          layers: (ev.layers as Record<string, { t: number; d: number; hasMedia: boolean; cueId?: string; codec: string; hw: string }>) || {}
        };
        if (ev.ltcRunning && typeof ev.ltc === 'string') {
          setLtcDisplay(ev.ltc);
          setExtTc(ev.ltc);
        }
      } else if (ev.type === 'cell_eof') {
        const st = stateRef.current;
        const lid = String(ev.layerId || '');
        const cid = String(ev.cueId || '');
        if (!lid || !cid) return;
        const curCueIdx = st.cues.findIndex((c) => c.id === cid);
        const cell = st.cells[`${lid}_${cid}`];
        if (cell) {
          if (cell.playMode === 'next_cue' && curCueIdx >= 0) {
            triggerCue((curCueIdx + 1) % st.cues.length, false, true);
            return;
          }
          if (cell.playMode === 'jump_cue' && cell.jumpTargetCueId) {
            const tIdx = st.cues.findIndex((c) => c.id === cell.jumpTargetCueId);
            if (tIdx >= 0) { triggerCue(tIdx, false, true); return; }
          }
          if (cell.playMode === 'jump_media' && cell.jumpTargetMediaId) {
            const key = `${lid}_${cid}`;
            setCells((prev) => ({ ...prev, [key]: { ...cell, mediaId: cell.jumpTargetMediaId } }));
            const lIdx = st.layers.findIndex((l) => l.id === lid);
            if (lIdx >= 0 && curCueIdx >= 0) {
              window.setTimeout(() => triggerSingleCell(lIdx, curCueIdx), 30);
            }
            return;
          }
          if (cell.playMode === 'stop_end') {
            stopCue(curCueIdx >= 0 ? curCueIdx : st.activeCueIdx);
            return;
          }
        }
      } else if (ev.type === 'midi_note' && typeof ev.note === 'number') {
        const idx = ev.note % Math.max(1, stateRef.current.cues.length);
        triggerCue(idx);
      }
    };

    window.svpApi?.getEngineReady?.().then((r) => handleEngineMsg(r)).catch(() => {});
    const unsubEngine = window.svpApi?.onEngineEvent?.((ev) => handleEngineMsg(ev));

    return () => { unsub?.(); unsubClose?.(); unsubEngine?.(); };
  }, []);

  // Enumerate real WebAudio output & input devices for SMPTE LTC routing
  useEffect(() => {
    const refreshAudioDevices = async () => {
      try {
        if (!navigator.mediaDevices?.enumerateDevices) return;
        const list = await navigator.mediaDevices.enumerateDevices();
        setWebAudioOuts(list.filter((d) => d.kind === 'audiooutput').map((d, i) => ({ deviceId: d.deviceId, label: d.label || `输出设备 ${i + 1}` })));
        setWebAudioIns(list.filter((d) => d.kind === 'audioinput').map((d, i) => ({ deviceId: d.deviceId, label: d.label || `输入设备 ${i + 1}` })));
      } catch { /* ignore */ }
    };
    refreshAudioDevices();
    return () => {
      ltcGenRef.current?.stop();
      ltcRxRef.current?.stop();
    };
  }, []);

  // Real SMPTE LTC TX/RX Engine Controller (Cue-Linked TX / Manual Generator TX / Live Audio RX)
  useEffect(() => {
    const activeCue = cues[activeCueIdx];
    const shouldCueTx = tcMode === 'cue_tx' && tcTxPower && playState === 'playing' && !!activeCue?.ltcTxEnabled;
    const shouldGenTx = tcMode === 'gen_tx' && tcTxPower && tcGenRunning;
    const shouldRx = tcMode === 'rx';

    if (shouldRx) {
      ltcGenRef.current?.stop();
      setLtcRunning(false);
      if (!ltcRxRef.current) ltcRxRef.current = new LtcAudioReceiver();
      ltcRxRef.current.start(tcFps, tcInDeviceId, (tcStr, rxSec) => {
        tcRxLastSecRef.current = rxSec;
        if (tcReadoutRef.current) tcReadoutRef.current.textContent = tcStr;
        setTcRxLocked(true);
        const st = stateRef.current;
        for (let i = 0; i < st.cues.length; i++) {
          const q = st.cues[i];
          if (!q.ltcEnabled || !q.tc) continue;
          const targetSec = parseTimecodeToSeconds(q.tc, tcFps);
          if (Math.abs(rxSec - targetSec) < 0.16 && tcRxTriggeredCueRef.current !== q.id) {
            tcRxTriggeredCueRef.current = q.id;
            triggerCue(i);
            break;
          }
        }
      });
      return;
    }

    ltcRxRef.current?.stop();
    setTcRxLocked(false);

    if (shouldCueTx || shouldGenTx) {
      if (!ltcGenRef.current) ltcGenRef.current = new LtcAudioGenerator();
      const baseStartSec = shouldCueTx
        ? parseTimecodeToSeconds(activeCue?.ltcTxStart || activeCue?.tc || '01:00:00:00', tcFps) + (activeCue?.elapsed || 0)
        : parseTimecodeToSeconds(tcGenStart, tcFps);
      if (!ltcGenRef.current.isRunning()) {
        ltcGenRef.current.start(tcFps, baseStartSec, tcGainDb, tcOutDeviceId);
      } else {
        ltcGenRef.current.setFpsMode(tcFps);
        ltcGenRef.current.setGainDb(tcGainDb);
        ltcGenRef.current.setSinkDevice(tcOutDeviceId);
        if (shouldCueTx && Math.abs(ltcGenRef.current.getCurrentSeconds() - baseStartSec) > 0.25) {
          ltcGenRef.current.setTimecodeSeconds(baseStartSec);
        }
      }
      setLtcRunning(true);
    } else {
      ltcGenRef.current?.stop();
      setLtcRunning(false);
    }
  }, [tcMode, tcFps, tcTxPower, tcGainDb, tcOutDeviceId, tcInDeviceId, tcGenStart, tcGenRunning, playState, activeCueIdx, cues]);

  // Push live scene graph to Pure Native C++ Engine (svp-engine) whenever anything changes
  const sendNativeSceneSync = () => {
    if (nativePortRef.current <= 0) return;
    const st = stateRef.current;
    const activeCue = st.cues[st.activeCueIdx];
    const { originX, originY, stageW, stageH } = computeNativeStageSize(st.screens, st.layers);
    const dispList = displays;
    window.svpApi?.engineCmd?.({
      cmd: 'sync_scene',
      stageW,
      stageH,
      stageOriginX: originX,
      stageOriginY: originY,
      masterBrightness: st.masterBrightness,
      masterVolume: st.masterVolume,
      playbackSync: st.playbackSync,
      activeCueId: activeCue?.id || '',
      activeCueEndAction: activeCue?.endAction || 'hold',
      screens: st.screens.map((s) => {
        const monIdx = dispList.findIndex((d) => d.id === s.displayId);
        return {
          id: s.id, name: s.name, monitorIndex: monIdx,
          x: s.x, y: s.y, w: s.w, h: s.h, rotation: s.rotation || 0,
          color: s.color,
          feather: { top: 0, bottom: 0, left: 0, right: 0 }
        };
      }),
      layers: st.layers.filter((l) => l.kind !== 'label').map((l) => ({
        id: l.id, name: l.name, kind: l.kind, visible: l.visible, muted: l.muted,
        volume: l.volume, opacity: l.opacity, x: l.x, y: l.y, w: l.w, h: l.h,
        rotation: l.rotation, scaleMode: l.scaleMode, blendMode: l.blendMode,
        color: l.color, feather: l.feather, featherAlpha: !!l.featherAlpha, keying: l.keying
      })),
      cells: Object.fromEntries(
        Object.entries(st.cells).map(([k, c]) => [
          k,
          { ...c, trimIn: c.inPoint || 0, trimOut: c.outPoint || 0, flipH: !!c.flipH, flipV: !!c.flipV }
        ])
      ),
      media: st.allMedia.map((m) => {
        const po = m.params || {};
        const rDir = po.direction ?? po.radarMode ?? 'horizontal';
        return {
          id: m.id, name: m.name, path: m.path || '', type: m.type,
          pattern: m.pattern || '', colorA: po.solidColor || po.color || m.colorA || '#ffffff',
          patternParams: {
            colorA: po.strobeColor || po.radarColor || po.solidColor || po.color || m.colorA || '#ffffff',
            lineThickness: po.lineWidth ?? 2,
            safeFrameMargin: po.safeScale ? Math.max(2, (100 - po.safeScale) / 2) : 10,
            gridSize: 128,
            strobeHz: po.strobeHz ?? po.freq ?? 2,
            radarMode: rDir === 'vertical' ? 1 : rDir === 'cross' ? 2 : rDir === 'sector' ? 3 : 0,
            radarSpeed: po.radarSpeed ?? po.speed ?? 0.5,
            breatheCount: Array.isArray(po.breatheColors) ? po.breatheColors.length : 4,
            breatheSpeed: po.breatheSpeed ?? po.speed ?? 0.35,
            breatheColors: Array.isArray(po.breatheColors) ? po.breatheColors : ['#1d74c7', '#8b5cf6', '#ec4899', '#10b981']
          }
        };
      })
    });
  };

  useEffect(() => {
    if (nativePort <= 0) return;
    sendNativeSceneSync();
  }, [nativePort, screens, layers, cells, cues, allMedia, activeCueIdx, masterBrightness, masterVolume, displays, playbackSync]);

  useEffect(() => {
    if (nativePort <= 0) return;
    window.svpApi?.engineCmd?.({ cmd: 'hold', value: hold });
  }, [nativePort, hold]);

  useEffect(() => {
    if (nativePort <= 0) return;
    window.svpApi?.engineCmd?.({ cmd: 'blackout', value: blackout });
  }, [nativePort, blackout]);

  useEffect(() => {
    try { localStorage.setItem('svp_stage_preview_quality', stagePreviewQuality); } catch { /* ignore */ }
    if (nativePort <= 0) return;
    window.svpApi?.engineCmd?.({ cmd: 'preview_quality', quality: stagePreviewQuality });
  }, [nativePort, stagePreviewQuality]);

  useEffect(() => {
    if (nativePort <= 0) return;
    if (preview.mode === 'idle') {
      window.svpApi?.engineCmd?.({ cmd: 'preview', active: false, mediaId: '' });
    } else if (preview.mode === 'media') {
      window.svpApi?.engineCmd?.({ cmd: 'preview', active: true, mediaId: preview.mediaId });
    } else if (preview.mode === 'cue') {
      const cue = cues[preview.cueIdx];
      let firstMid = '';
      if (cue) {
        for (const l of layers) {
          if (l.kind !== 'video') continue;
          const cl = cells[`${l.id}_${cue.id}`];
          if (cl?.mediaId) { firstMid = cl.mediaId; break; }
        }
      }
      window.svpApi?.engineCmd?.({ cmd: 'preview', active: !!firstMid, mediaId: firstMid });
    }
  }, [nativePort, preview, cues, layers, cells]);

  // 5-minute .svp autosave
  useEffect(() => {
    if (autosaveMin <= 0) return;
    const id = window.setInterval(() => {
      const payload = JSON.stringify({ projectName, screens, layers, pages, cues, cells, mediaFolders, userMedia }, null, 2);
      window.svpApi?.autosaveProject({ projectName, data: payload }).catch(() => {});
    }, autosaveMin * 60 * 1000);
    return () => window.clearInterval(id);
  }, [autosaveMin, projectName, screens, layers, pages, cues, cells, mediaFolders, userMedia]);

  const [, setStatusTick] = useState(0);

  const buildOutputPayload = (forceSeek = false) => {
    const st = stateRef.current;
    const activeCue = st.cues[st.activeCueIdx];
    const trState = transitionRef.current;
    return {
      screens: st.screens,
      layers: st.layers,
      soloLayerId: st.soloLayerId,
      playbackSync: st.playbackSync,
      cells: st.cells,
      allMedia: st.allMedia,
      activeCueId: activeCue?.id || '',
      isPlaying: st.playState === 'playing',
      playState: st.playState,
      hold: st.hold,
      blackout: st.blackout,
      masterBrightness: st.masterBrightness,
      masterVolume: st.masterVolume,
      mediaTimes: getActiveMediaTimes(),
      forceSeek,
      transition: trState ? { fromCueId: trState.fromCueId, toCueId: trState.toCueId, startEpochMs: trState.startEpochMs, durationMs: trState.durationMs } : null
    };
  };

  // Legacy fallback sync ONLY when native C++ engine is NOT available (e.g. web preview)
  useEffect(() => {
    if (!outputsActive || nativePort > 0) return;
    window.svpApi?.syncOutputs(buildOutputPayload(false));
  }, [outputsActive, nativePort, screens, layers, cells, allMedia, cues, activeCueIdx, playState, hold, blackout, masterBrightness, masterVolume, soloLayerId]);

  useEffect(() => {
    if (!outputsActive || nativePort > 0) return;
    const id = window.setInterval(() => {
      window.svpApi?.syncOutputs(buildOutputPayload(false));
    }, 250);
    return () => window.clearInterval(id);
  }, [outputsActive, nativePort]);

  // Keep CueList Pro & Playback Status smoothly updated while playing
  useEffect(() => {
    if ((!panels.status && !panels.cuelist) || playState !== 'playing') return;
    const id = window.setInterval(() => setStatusTick((t) => (t + 1) % 10000), 120);
    return () => window.clearInterval(id);
  }, [panels.status, panels.cuelist, playState]);

  // Helper getters
  const cellKey = (lIdx: number, cIdx: number) => {
    const l = layers[lIdx], c = cues[cIdx];
    return l && c ? `${l.id}_${c.id}` : '';
  };
  const getCell = (lIdx: number, cIdx: number) => cells[cellKey(lIdx, cIdx)];
  const findMedia = (id: string) => allMedia.find((m) => m.id === id) || null;
  const isMediaCompatibleWithLayer = (layer: LayerConfig | undefined, media: MediaItem | null | undefined): boolean => {
    if (!layer || !media || layer.kind === 'label') return false;
    if (layer.kind === 'audio') return media.type === 'audio';
    return media.type !== 'audio';
  };
  const isCellPlaying = (lIdx: number, cIdx: number) => {
    const l = layers[lIdx];
    const c = cues[cIdx];
    return !!(l && c && playState === 'playing' && layerActiveCues[l.id] === c.id && getCell(lIdx, cIdx));
  };

  const getCueMediaUrls = (cIdx: number): Set<string> => {
    const urls = new Set<string>();
    const st = stateRef.current;
    const cue = st.cues[cIdx];
    if (!cue) return urls;
    st.layers.forEach((l) => {
      const cell = st.cells[`${l.id}_${cue.id}`];
      const m = cell ? st.allMedia.find((x) => x.id === cell.mediaId) : null;
      if (m?.mediaUrl) urls.add(m.mediaUrl);
    });
    return urls;
  };

  const cueHasAnyMedia = (cIdx: number): boolean => {
    const st = stateRef.current;
    const cue = st.cues[cIdx];
    if (!cue) return false;
    return st.layers.some((l) => {
      const cell = st.cells[`${l.id}_${cue.id}`];
      return !!(cell && st.allMedia.some((x) => x.id === cell.mediaId));
    });
  };

  // ==================== TRANSPORT & CROSSFADE ====================
  const triggerSingleCell = (lIdx: number, cIdx: number) => {
    const st = stateRef.current;
    const layer = st.layers[lIdx];
    const targetCue = st.cues[cIdx];
    if (!layer || !targetCue || layer.kind === 'label') return;
    const cell = st.cells[`${layer.id}_${targetCue.id}`];
    if (!cell || !cell.mediaId) return;
    const media = st.allMedia.find((m) => m.id === cell.mediaId) || null;
    if (!media) return;

    // Independent single-cell playback:
    // ONLY stops/replaces this layer's content and plays this cell; all other playing layers stay untouched!
    const nextMap: Record<string, string> = st.playState === 'stopped'
      ? { [layer.id]: targetCue.id }
      : { ...st.layerActiveCues, [layer.id]: targetCue.id };

    stateRef.current.soloLayerId = null;
    stateRef.current.layerActiveCues = nextMap;
    setSoloLayerId(null);
    setLayerActiveCues(nextMap);
    setSelectedCell({ layerIdx: lIdx, cueIdx: cIdx });
    setSelectedLayerIdx(lIdx);
    setInspectorTarget('cell');
    setLayers((prev) => prev.map((l, idx) => (idx === lIdx ? { ...l, elapsed: 0 } : l)));
    transitionRef.current = null;

    if (nativePortRef.current > 0) {
      sendNativeSceneSync();
      window.svpApi?.engineCmd?.({ cmd: 'trigger_cell', layerId: layer.id, cueId: targetCue.id, autoPlay: true });
      setPlayState('playing');
      return;
    }

    const activeUrls = new Set<string>();
    st.layers.forEach((l) => {
      const cid = nextMap[l.id];
      if (!cid) return;
      const cl = st.cells[`${l.id}_${cid}`];
      const m = cl ? st.allMedia.find((x) => x.id === cl.mediaId) : null;
      if (m?.mediaUrl) activeUrls.add(`${l.id}::${m.mediaUrl}`);
    });
    syncActiveMediaUrls(activeUrls, true);
    if (media.mediaUrl) {
      seekMediaUrl(media.mediaUrl, Math.max(0, cell.inPoint || 0), layer.id);
    }
    setPlayState('playing');
  };

  const triggerCue = (cIdx: number, fromBackup = false, forcePlay = false) => {
    if (cIdx < 0 || cIdx >= stateRef.current.cues.length) return;
    const st = stateRef.current;
    const curActive = st.activeCueIdx;
    const curPlay = st.playState;
    const targetHasMedia = cueHasAnyMedia(cIdx);
    const targetCue = st.cues[cIdx];
    const buildCueLayerMap = (): Record<string, string> => {
      const m: Record<string, string> = {};
      if (targetCue && targetHasMedia) {
        st.layers.forEach((l) => {
          if (l.kind === 'label') return;
          const cl = st.cells[`${l.id}_${targetCue.id}`];
          if (cl && cl.mediaId && st.allMedia.some((x) => x.id === cl.mediaId)) {
            m[l.id] = targetCue.id;
          }
        });
      }
      return m;
    };
    const isMixedSingleCell = Object.values(st.layerActiveCues).some((cid) => cid !== targetCue?.id);
    const isFullSameCue = !forcePlay && curActive === cIdx && !st.soloLayerId && !isMixedSingleCell && Object.keys(st.layerActiveCues).length > 0;
    setSoloLayerId(null);

    // PURE NATIVE C++ ENGINE PATH (libmpv + OpenGL 3.3 Shared VRAM — ZERO Chromium <video>!)
    if (nativePortRef.current > 0) {
      sendNativeSceneSync();
      if (isFullSameCue) {
        if (!targetHasMedia) {
          stateRef.current.layerActiveCues = {};
          setLayerActiveCues({});
          window.svpApi?.engineCmd?.({ cmd: 'stop' });
          setPlayState('stopped');
        } else if (curPlay === 'stopped') {
          const nextMap = buildCueLayerMap();
          stateRef.current.layerActiveCues = nextMap;
          setLayerActiveCues(nextMap);
          const fadeSec = Math.max(0, Number(targetCue?.fadeIn ?? 0.5));
          window.svpApi?.engineCmd?.({ cmd: 'trigger_cue', cueId: targetCue?.id || '', fadeSec, autoPlay: true, soloLayerId: '' });
          setPlayState('playing');
        } else {
          const next = curPlay === 'playing' ? 'paused' : 'playing';
          window.svpApi?.engineCmd?.({ cmd: next === 'playing' ? 'play' : 'pause' });
          setPlayState(next);
        }
      } else {
        setActiveCueIdx(cIdx);
        setCues((prev) => prev.map((c, i) => (i === cIdx ? { ...c, elapsed: 0 } : c)));
        setLayers((prev) => prev.map((l) => ({ ...l, elapsed: 0 })));
        if (!targetHasMedia) {
          stateRef.current.layerActiveCues = {};
          setLayerActiveCues({});
          window.svpApi?.engineCmd?.({ cmd: 'trigger_cue', cueId: targetCue?.id || '', fadeSec: 0, autoPlay: false, soloLayerId: '' });
          window.svpApi?.engineCmd?.({ cmd: 'stop' });
          setPlayState('stopped');
        } else {
          const nextMap = buildCueLayerMap();
          stateRef.current.layerActiveCues = nextMap;
          setLayerActiveCues(nextMap);
          const fadeSec = Math.max(0, Number(targetCue?.fadeIn ?? 0.5));
          window.svpApi?.engineCmd?.({ cmd: 'trigger_cue', cueId: targetCue?.id || '', fadeSec, autoPlay: true, soloLayerId: '' });
          setPlayState('playing');
        }
      }
      if (!fromBackup && backupRole === 'master') {
        window.svpApi?.sendBackupPacket({ type: 'trigger_cue', cueIdx: cIdx });
      }
      return;
    }

    if (isFullSameCue) {
      if (!targetHasMedia) {
        pauseAllMediaPools(true);
        transitionRef.current = null;
        stateRef.current.layerActiveCues = {};
        setLayerActiveCues({});
        setPlayState('stopped');
      } else {
        const next = curPlay === 'playing' ? 'paused' : 'playing';
        setPlayState(next);
        if (next === 'paused') pauseAllMediaPools(false);
      }
    } else {
      if (!targetHasMedia) {
        pauseAllMediaPools(true);
        transitionRef.current = null;
        setActiveCueIdx(cIdx);
        stateRef.current.layerActiveCues = {};
        setLayerActiveCues({});
        setLayers((prev) => prev.map((l) => ({ ...l, elapsed: 0 })));
        setPlayState('stopped');
      } else {
        const fromCue = stateRef.current.cues[curActive];
        const fadeSec = Math.max(0, Number(targetCue?.fadeIn ?? 0.5));
        const nextUrls = getCueMediaUrls(cIdx);
        nextUrls.forEach((u) => seekMediaUrl(u, 0));

        if (fadeSec > 0 && curPlay !== 'stopped' && fromCue && targetCue) {
          const keepUrls = new Set<string>([...nextUrls, ...getCueMediaUrls(curActive)]);
          syncActiveMediaUrls(keepUrls, true);
          transitionRef.current = {
            fromCueIdx: curActive,
            toCueIdx: cIdx,
            fromCueId: fromCue.id,
            toCueId: targetCue.id,
            startTs: performance.now(),
            startEpochMs: Date.now(),
            durationMs: fadeSec * 1000
          };
        } else {
          syncActiveMediaUrls(nextUrls, true);
          transitionRef.current = null;
        }
        const nextMap = buildCueLayerMap();
        stateRef.current.layerActiveCues = nextMap;
        setLayerActiveCues(nextMap);
        setActiveCueIdx(cIdx);
        setCues((prev) => prev.map((c, i) => (i === cIdx ? { ...c, elapsed: 0 } : c)));
        setLayers((prev) => prev.map((l) => ({ ...l, elapsed: 0 })));
        setPlayState('playing');
      }
    }
    if (!fromBackup && backupRole === 'master') {
      window.svpApi?.sendBackupPacket({ type: 'trigger_cue', cueIdx: cIdx });
    }
  };

  const stopCue = (cIdx: number) => {
    setSoloLayerId(null);
    const targetCueId = stateRef.current.cues[cIdx]?.id;
    const isAnyPlayingInCue = targetCueId && Object.values(stateRef.current.layerActiveCues).includes(targetCueId);
    if (cIdx === activeCueIdx || isAnyPlayingInCue) {
      stateRef.current.layerActiveCues = {};
      setLayerActiveCues({});
      setPlayState('stopped');
      transitionRef.current = null;
      if (nativePortRef.current > 0) {
        window.svpApi?.engineCmd?.({ cmd: 'stop' });
      } else {
        pauseAllMediaPools(true);
      }
      setLayers((prev) => prev.map((l) => ({ ...l, elapsed: 0 })));
    }
    setCues((prev) => prev.map((c, i) => (i === cIdx ? { ...c, elapsed: 0 } : c)));
    if (backupRole === 'master') window.svpApi?.sendBackupPacket({ type: 'stop' });
  };

  // Delete cell media cleanly (supports video & audio layers, AND deleting while currently playing!)
  const deleteCellAt = (lIdx: number, cIdx: number) => {
    const st = stateRef.current;
    const l = st.layers[lIdx];
    const c = st.cues[cIdx];
    if (!l || !c || l.kind === 'label') return;
    const k = `${l.id}_${c.id}`;
    if (!st.cells[k]) return;

    const wasThisLayerActive = st.playState !== 'stopped' && st.layerActiveCues[l.id] === c.id;
    setCells((p) => { const n = { ...p }; delete n[k]; return n; });

    if (wasThisLayerActive) {
      const nextMap = { ...st.layerActiveCues };
      delete nextMap[l.id];
      stateRef.current.layerActiveCues = nextMap;
      setLayerActiveCues(nextMap);
      setLayers((prev) => prev.map((item, idx) => (idx === lIdx ? { ...item, elapsed: 0 } : item)));
      const anyLeft = Object.keys(nextMap).length > 0;
      if (nativePortRef.current > 0) {
        if (anyLeft) {
          window.svpApi?.engineCmd?.({ cmd: 'trigger_cell', layerId: l.id, cueId: '', autoPlay: false });
        } else {
          window.svpApi?.engineCmd?.({ cmd: 'stop' });
          setPlayState('stopped');
        }
      } else if (!anyLeft) {
        pauseAllMediaPools(true);
        setPlayState('stopped');
      }
    }
  };

  // Reset all non-active RunShow cell progress bars & timers immediately when switching Cues or stopping
  useEffect(() => {
    layers.forEach((layer, lIdx) => {
      if (layer.kind === 'label') return;
      const activeCid = playState === 'stopped' ? '' : (layerActiveCues[layer.id] || '');
      cues.forEach((cue, cIdx) => {
        if (cue.id === activeCid) return;
        const cell = cells[`${layer.id}_${cue.id}`];
        if (!cell) return;
        const media = allMedia.find((m) => m.id === cell.mediaId);
        const rawDur = (media && media.duration > 0) ? media.duration : Math.max(1, (cell.outPoint - cell.inPoint) || cue.duration);
        const trimIn = Math.max(0, cell.inPoint || 0);
        const trimOut = (cell.outPoint && cell.outPoint > trimIn + 0.1 && (rawDur <= 0 || cell.outPoint < rawDur)) ? cell.outPoint : rawDur;
        const cellDur = Math.max(0, trimOut - trimIn);
        const tEl = document.getElementById(`cell_t_${lIdx}_${cIdx}`);
        const bEl = document.getElementById(`cell_b_${lIdx}_${cIdx}`);
        if (tEl) tEl.textContent = fmtMS(cellDur);
        if (bEl) {
          bEl.style.width = '0%';
          bEl.style.background = 'var(--accent)';
        }
      });
    });
  }, [layerActiveCues, playState, activePageIdx, layers, cues, cells, allMedia]);

  const resetCue = (cIdx: number) => {
    setCues((prev) => prev.map((c, i) => (i === cIdx ? { ...c, elapsed: 0 } : c)));
    if (cIdx === activeCueIdx) {
      if (nativePortRef.current > 0) {
        window.svpApi?.engineCmd?.({ cmd: 'reset' });
      } else {
        const urls = getCueMediaUrls(cIdx);
        urls.forEach((u) => seekMediaUrl(u, 0));
        if (playState !== 'playing') pauseAllMediaPools(true);
      }
      setLayers((prev) => prev.map((l) => ({ ...l, elapsed: 0 })));
      if (playState === 'stopped') setPlayState('paused');
    }
  };

  // ==================== MEDIA & PROJECT OPERATIONS ====================
  const probeVideoThumbAndMeta = (itemId: string, mediaUrl: string, fallbackDuration: number) => {
    const v = document.createElement('video');
    v.preload = 'auto';
    v.muted = true;
    v.playsInline = true;
    v.src = mediaUrl;
    let captured = false;
    const captureFrame = () => {
      if (captured) return;
      captured = true;
      try {
        if (v.videoWidth > 0 && v.videoHeight > 0) {
          const c = document.createElement('canvas');
          c.width = 160;
          c.height = 90;
          const ctx = c.getContext('2d');
          if (ctx) {
            ctx.drawImage(v, 0, 0, 160, 90);
            const thumb = c.toDataURL('image/jpeg', 0.72);
            setUserMedia((prev) => prev.map((m) => (m.id === itemId ? { ...m, thumbUrl: thumb } : m)));
          }
        }
      } catch { /* ignore */ }
      v.pause();
      v.src = '';
    };
    v.onloadedmetadata = () => {
      const w = v.videoWidth || 0;
      const h = v.videoHeight || 0;
      const dur = Number.isFinite(v.duration) && v.duration > 0 ? Math.round(v.duration) : fallbackDuration;
      setUserMedia((prev) => prev.map((m) => (m.id === itemId ? {
        ...m,
        res: w && h ? `${w}×${h}` : m.res,
        duration: dur
      } : m)));
      const target = Math.min(1.0, dur * 0.15);
      if (target > 0.05) {
        try { v.currentTime = target; } catch { captureFrame(); }
      } else {
        captureFrame();
      }
    };
    v.onseeked = captureFrame;
    v.onloadeddata = () => {
      if (!captured && v.currentTime < 0.05) window.setTimeout(captureFrame, 120);
    };
    v.onerror = () => { v.src = ''; };
  };

  const enrichMediaMetadata = (items: MediaItem[]) => {
    items.forEach((item) => {
      if (!item.mediaUrl) return;
      // Fast real metadata + thumbnail probe via bundled ffmpeg (video, audio, image)
      if (item.path && window.svpApi?.extractThumb) {
        if (nativePortRef.current > 0 && item.type === 'video') {
          setUserMedia((prev) => prev.map((m) => (m.id === item.id ? { ...m, needsDecode: false, decoding: false } : m)));
        }
        window.svpApi.extractThumb(item.path).then((res) => {
          if (!res?.ok) return;
          setUserMedia((prev) => prev.map((m) => {
            if (m.id !== item.id) return m;
            return {
              ...m,
              thumbUrl: res.thumbUrl || m.thumbUrl,
              format: res.format || m.format,
              sizeBytes: res.sizeBytes ?? m.sizeBytes,
              duration: res.duration && res.duration > 0 ? Math.round(res.duration) : m.duration,
              res: res.width && res.height ? `${res.width}×${res.height}` : m.res,
              codec: res.videoCodec || (m.type === 'audio' && res.audioCodec ? res.audioCodec : m.codec),
              videoBitrateKbps: res.videoBitrateKbps ?? m.videoBitrateKbps,
              hasAudio: res.hasAudio !== undefined ? res.hasAudio : m.hasAudio,
              audioCodec: res.audioCodec || m.audioCodec,
              audioBitrateKbps: res.audioBitrateKbps ?? m.audioBitrateKbps
            };
          }));
        }).catch(() => {});
        if (nativePortRef.current > 0) return;
      }
      if (item.type === 'video' && item.needsDecode) {
        // HAP/DXV3 are decoded natively (libmpv) — never transcode on import
        setUserMedia((prev) => prev.map((m) => (m.id === item.id ? { ...m, needsDecode: false, decoding: false } : m)));
        probeVideoThumbAndMeta(item.id, item.mediaUrl, item.duration);
      } else if (item.type === 'video') {
        probeVideoThumbAndMeta(item.id, item.mediaUrl, item.duration);
      } else if (item.type === 'audio') {
        const a = document.createElement('audio');
        a.preload = 'metadata';
        a.src = item.mediaUrl;
        a.onloadedmetadata = () => {
          const dur = Number.isFinite(a.duration) && a.duration > 0 ? Math.round(a.duration) : item.duration;
          setUserMedia((prev) => prev.map((m) => (m.id === item.id ? { ...m, duration: dur } : m)));
          a.src = '';
        };
      } else if (item.type === 'image') {
        setUserMedia((prev) => prev.map((m) => (m.id === item.id ? { ...m, thumbUrl: item.mediaUrl } : m)));
        const img = new Image();
        img.onload = () => {
          if (img.naturalWidth && img.naturalHeight) {
            setUserMedia((prev) => prev.map((m) => (m.id === item.id ? { ...m, res: `${img.naturalWidth}×${img.naturalHeight}`, thumbUrl: item.mediaUrl } : m)));
          }
        };
        img.src = item.mediaUrl;
      }
    });
  };

  const buildMediaItems = (probed: ProbedFileResult[], folderId?: string): MediaItem[] =>
    probed.map((p, idx) => ({
      id: `m_${Date.now()}_${Math.random().toString(36).slice(2, 6)}_${idx}`,
      folderId,
      name: p.name,
      type: p.type,
      codec: p.codec,
      format: p.format || (p.name.split('.').pop() || '').toUpperCase(),
      sizeBytes: p.sizeBytes,
      duration: p.duration,
      res: `${p.width}×${p.height}`,
      path: p.path,
      mediaUrl: p.mediaUrl,
      thumbUrl: p.type === 'image' ? p.mediaUrl : undefined,
      hasAlpha: p.hasAlpha,
      needsDecode: p.needsDecode,
      decoding: !!p.needsDecode,
      hasAudio: p.type === 'audio' || p.type === 'video',
      colorA: '#0284c7',
      colorB: '#0b1829'
    }));

  const handleImportMedia = async (folderId?: string) => {
    const probed = await window.svpApi?.importMediaFiles();
    if (!probed || !probed.length) return;
    const added = buildMediaItems(probed, folderId);
    setUserMedia((prev) => [...added, ...prev]);
    enrichMediaMetadata(added);
    showToastMsg(`已导入 ${added.length} 个媒体文件`);
  };

  const handleImportFolder = async () => {
    const res = await window.svpApi?.importMediaFolder();
    if (!res || !res.folderName) return;
    const fid = `f_${Date.now()}`;
    setMediaFolders((prev) => [...prev, { id: fid, name: res.folderName, open: true }]);
    if (res.files.length) {
      const added = buildMediaItems(res.files, fid);
      setUserMedia((prev) => [...added, ...prev]);
      enrichMediaMetadata(added);
      showToastMsg(`已导入文件夹「${res.folderName}」(${added.length} 个文件)`);
    } else {
      showToastMsg(`已创建空文件夹「${res.folderName}」`);
    }
  };

  const handleDropFilesToMedia = async (e: React.DragEvent, targetFolderId?: string) => {
    e.preventDefault();
    e.stopPropagation();
    setMediaDragOver(false);
    if (!e.dataTransfer.files || e.dataTransfer.files.length === 0) return;
    const paths: string[] = [];
    for (let i = 0; i < e.dataTransfer.files.length; i++) {
      const f = e.dataTransfer.files[i];
      const p = window.svpApi?.getPathForFile(f) || (f as File & { path?: string }).path || '';
      if (p) paths.push(p);
    }
    if (!paths.length) return;
    const res = await window.svpApi?.probeDroppedPaths(paths);
    if (!res) return;
    const allAdded: MediaItem[] = [];
    if (res.files.length) {
      allAdded.push(...buildMediaItems(res.files, targetFolderId));
    }
    if (res.folders.length) {
      const newFolders: MediaFolder[] = [];
      res.folders.forEach((fld, i) => {
        const fid = `f_${Date.now()}_${i}`;
        newFolders.push({ id: fid, name: fld.name, open: true });
        allAdded.push(...buildMediaItems(fld.files, fid));
      });
      setMediaFolders((prev) => [...prev, ...newFolders]);
    }
    if (allAdded.length) {
      setUserMedia((prev) => [...allAdded, ...prev]);
      enrichMediaMetadata(allAdded);
      showToastMsg(`已拖入导入 ${allAdded.length} 个媒体文件`);
    } else if (res.folders.length) {
      showToastMsg(`已导入 ${res.folders.length} 个文件夹`);
    }
  };

  const handleReplaceMedia = async (mediaId: string) => {
    const probed = await window.svpApi?.replaceMediaFile();
    if (!probed) return;
    const updatedItem: MediaItem = {
      id: mediaId,
      name: probed.name,
      path: probed.path,
      mediaUrl: probed.mediaUrl,
      type: probed.type,
      codec: probed.codec,
      res: `${probed.width}×${probed.height}`,
      duration: probed.duration,
      hasAudio: probed.type === 'audio' || probed.type === 'video'
    };
    setUserMedia((prev) => prev.map((m) => (m.id === mediaId ? { ...m, ...updatedItem } : m)));
    enrichMediaMetadata([updatedItem]);
    showToastMsg(`已替换源文件：${probed.name}`);
  };

  const handleSaveProject = async (forceDialog = false): Promise<boolean> => {
    const data = JSON.stringify({ projectName, screens, layers, pages, cues, cells, mediaFolders, userMedia }, null, 2);
    const res = await window.svpApi?.saveProject({ filePath: projectPath, data, forceDialog });
    if (res && !res.canceled && res.filePath) {
      setProjectPath(res.filePath);
      const base = res.filePath.split(/[/\\]/).pop()?.replace(/\.svp$/i, '') || projectName;
      setProjectName(base);
      showToastMsg(`已保存工程：${base}.svp`);
      return true;
    }
    return false;
  };

  const handleCloseAndSaveProject = async () => {
    const saved = await handleSaveProject(false);
    if (!saved) return;
    pauseAllMediaPools(true);
    pausePreviewMediaPool();
    setPlayState('stopped');
    setScreens([]);
    setLayers(createInitialLayers());
    setPages([createInitialPage(1)]);
    setActivePageIdx(0);
    setActiveCueIdx(0);
    setSelectedCueIdx(0);
    setMediaFolders([]);
    setUserMedia([]);
    setProjectPath(null);
    setProjectName('未命名演出工程');
    setPreview({ mode: 'idle', cueIdx: -1, layerIdx: -1, mediaId: '', locked: false, playing: true });
    showToastMsg('已保存并关闭当前工程');
  };

  const handleOpenProject = async () => {
    const res = await window.svpApi?.openProject();
    if (!res || res.canceled || !res.data) return;
    try {
      const parsed = JSON.parse(res.data);
      pauseAllMediaPools(true);
      setPlayState('stopped');
      if (parsed.screens) setScreens(parsed.screens);
      if (parsed.layers) setLayers(parsed.layers);
      if (Array.isArray(parsed.pages) && parsed.pages.length) {
        setPages(parsed.pages);
        setActivePageIdx(0);
      } else if (parsed.cues) {
        setPages([{ id: 'p_loaded', name: 'Run Show 01', cues: parsed.cues, cells: parsed.cells || {} }]);
        setActivePageIdx(0);
      }
      if (parsed.mediaFolders) setMediaFolders(parsed.mediaFolders);
      if (parsed.userMedia) setUserMedia(parsed.userMedia);
      if (parsed.projectName) setProjectName(parsed.projectName);
      setProjectPath(res.filePath || null);
      showToastMsg('已加载 SVP 工程');
    } catch {
      showToastMsg('工程文件解析失败');
    }
  };

  const handleToggleOutputs = async (enable: boolean) => {
    if (nativePortRef.current > 0) {
      if (!enable) {
        window.svpApi?.engineCmd?.({ cmd: 'outputs', enabled: false });
        setOutputsActive(false);
        showToastMsg('已关闭原生 GPU 物理输出');
        return;
      }
      sendNativeSceneSync();
      window.svpApi?.engineCmd?.({ cmd: 'outputs', enabled: true });
      setOutputsActive(true);
      showToastMsg(`已启用原生 OpenGL 共享显存物理输出`);
      return;
    }
    if (!enable) {
      await window.svpApi?.closeOutputs();
      setOutputsActive(false);
      showToastMsg('已关闭物理输出');
      return;
    }
    if (!screens.length) {
      showToastMsg('请先点击「+ 屏幕」添加输出屏幕');
      return;
    }
    window.svpApi?.syncOutputs(buildOutputPayload());
    const res = await window.svpApi?.openOutputs(
      screens.map((s) => ({ id: s.id, name: s.name, displayId: s.displayId, x: s.x, y: s.y, w: s.w, h: s.h }))
    );
    setOutputsActive(true);
    window.setTimeout(() => window.svpApi?.syncOutputs(buildOutputPayload()), 350);
    showToastMsg(`已启用 ${res?.count || screens.length} 路物理输出`);
  };

  const handleExportStageScreenshot = async () => {
    if (!stageCanvasRef.current) return;
    const dataUrl = stageCanvasRef.current.toDataURL('image/png');
    await window.svpApi?.savePng({ defaultName: `SVP_Stage_${Date.now()}.png`, dataUrl });
    showToastMsg('已导出舞台预览截图');
  };

  const handleExportScreenScreenshot = async () => {
    const sc = screens[Math.max(0, selectedScreenIdx)];
    if (!sc) { showToastMsg('请先添加并选中屏幕'); return; }
    const cap = await window.svpApi?.captureScreenOutput(sc.id);
    if (cap?.ok && cap.dataUrl) {
      await window.svpApi?.savePng({ defaultName: `SVP_${sc.name}_${Date.now()}.png`, dataUrl: cap.dataUrl });
      showToastMsg('已导出显卡输出屏幕截图');
    } else {
      showToastMsg('请先启用物理输出后再导出屏幕截图');
    }
  };

  // ==================== SCREEN / LAYER DELETE & CLIPBOARD COPY / PASTE ====================
  const deleteScreenByIdx = (sIdx: number) => {
    if (sIdx < 0 || sIdx >= screens.length) return;
    setScreens((prev) => prev.filter((_, i) => i !== sIdx));
    setSelectedScreenIdx((prev) => Math.max(0, Math.min(prev, screens.length - 2)));
  };

  const deleteLayerByIdx = (lIdx: number) => {
    const target = layers[lIdx];
    if (!target) return;
    if (target.kind === 'video' && layers.filter((x) => x.kind === 'video').length <= 1) return;
    setLayers((prev) => prev.filter((_, i) => i !== lIdx));
    setSelectedLayerIdx((prev) => Math.max(0, Math.min(prev, layers.length - 2)));
  };

  const copySelection = () => {
    if (inspectorTarget === 'screen' && screens[selectedScreenIdx]) {
      clipboardScreenRef.current = JSON.parse(JSON.stringify(screens[selectedScreenIdx]));
      return;
    }
    if (inspectorTarget === 'layer' && layers[selectedLayerIdx]) {
      clipboardLayerRef.current = JSON.parse(JSON.stringify(layers[selectedLayerIdx]));
      return;
    }
    if (inspectorTarget === 'cue' && cues[selectedCueIdx]) {
      const cIdx = selectedCueIdx;
      const cueCells: Record<string, CellConfig> = {};
      layers.forEach((l, li) => { const c = getCell(li, cIdx); if (c) cueCells[l.id] = JSON.parse(JSON.stringify(c)); });
      clipboardCueRef.current = { cue: JSON.parse(JSON.stringify(cues[cIdx])), cells: cueCells };
      return;
    }
    const cell = getCell(selectedCell.layerIdx, selectedCell.cueIdx);
    if (!cell) return;
    clipboardCellRef.current = JSON.parse(JSON.stringify(cell));
  };

  const pasteSelection = () => {
    if (inspectorTarget === 'screen' && clipboardScreenRef.current) {
      const maxScreens = isMac ? 2 : 4;
      if (screens.length >= maxScreens) return;
      const src = JSON.parse(JSON.stringify(clipboardScreenRef.current)) as ScreenConfig;
      const n = screens.length + 1;
      const ns: ScreenConfig = {
        ...src,
        id: `scr_${Date.now()}`,
        name: `Screen ${n}`,
        x: src.x + src.w,
        displayId: null,
        outputLabel: '未指认输出'
      };
      setScreens((prev) => [...prev, ns]);
      setSelectedScreenIdx(screens.length);
      setStageMode('screen');
      setInspectorTarget('screen');
      return;
    }
    if (inspectorTarget === 'layer' && clipboardLayerRef.current) {
      const src = JSON.parse(JSON.stringify(clipboardLayerRef.current)) as LayerConfig;
      if (isMac && src.kind === 'video' && layers.filter((x) => x.kind === 'video').length >= 8) return;
      if (isMac && src.kind === 'audio' && layers.filter((x) => x.kind === 'audio').length >= 2) return;
      const count = layers.filter((x) => x.kind === src.kind).length + 1;
      const nl: LayerConfig = {
        ...src,
        id: `${src.kind === 'audio' ? 'a' : src.kind === 'label' ? 'lb' : 'l'}_${Date.now()}`,
        name: src.kind === 'audio' ? `Audio ${count}` : src.kind === 'label' ? `标签 ${count}` : `Layer ${count}`,
        x: src.x + 60,
        y: src.y + 60,
        elapsed: 0
      };
      setLayers((prev) => [...prev, nl]);
      setSelectedLayerIdx(layers.length);
      setStageMode('layer');
      setInspectorTarget('layer');
      return;
    }
    if (inspectorTarget === 'cue' && clipboardCueRef.current) {
      const pos = selectedCueIdx + 1;
      const n = cues.length + 1;
      const nc: CueConfig = { ...JSON.parse(JSON.stringify(clipboardCueRef.current.cue)), id: `c_${Date.now()}`, title: `Cue ${String(n).padStart(2, '0')}`, elapsed: 0, hotkey: '' };
      setCues((prev) => { const cp = [...prev]; cp.splice(pos, 0, nc); return cp; });
      setCells((prev) => {
        const next = { ...prev };
        layers.forEach((l) => {
          const src = clipboardCueRef.current?.cells[l.id];
          if (src) next[`${l.id}_${nc.id}`] = JSON.parse(JSON.stringify(src));
        });
        return next;
      });
      setSelectedCueIdx(pos);
      return;
    }
    if (!clipboardCellRef.current) return;
    const dstLayer = layers[selectedCell.layerIdx];
    const clipMedia = findMedia(clipboardCellRef.current.mediaId);
    if (!isMediaCompatibleWithLayer(dstLayer, clipMedia)) return;
    const k = cellKey(selectedCell.layerIdx, selectedCell.cueIdx);
    if (!k) return;
    setCells((prev) => ({ ...prev, [k]: JSON.parse(JSON.stringify(clipboardCellRef.current)) }));
  };

  // ==================== KEYBOARD SHORTCUTS ====================
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (inputModal || quitModalOpen) return;
      if (['INPUT', 'TEXTAREA', 'SELECT'].includes((document.activeElement as HTMLElement)?.tagName)) return;
      if (e.code === 'Space') {
        e.preventDefault();
        triggerCue(stateRef.current.activeCueIdx);
        return;
      }
      const isKeyO = e.code === 'KeyO' || e.key.toLowerCase() === 'o';
      if ((e.ctrlKey || e.metaKey) && e.shiftKey && !e.altKey && isKeyO) {
        e.preventDefault();
        handleToggleOutputs(true);
        return;
      }
      if ((e.ctrlKey || e.metaKey) && e.altKey && !e.shiftKey && isKeyO) {
        e.preventDefault();
        handleToggleOutputs(false);
        return;
      }
      if ((e.ctrlKey || e.metaKey) && !e.shiftKey && e.key.toLowerCase() === 'z') {
        e.preventDefault();
        performUndo();
        return;
      }
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'c') { e.preventDefault(); copySelection(); return; }
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'v') { e.preventDefault(); pasteSelection(); return; }
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') { e.preventDefault(); handleSaveProject(false); return; }
      if (e.key === 'Delete' || e.key === 'Backspace') {
        if (inspectorTarget === 'cell' && getCell(selectedCell.layerIdx, selectedCell.cueIdx)) {
          e.preventDefault();
          deleteCellAt(selectedCell.layerIdx, selectedCell.cueIdx);
          return;
        }
        if (selectedMediaIds.size > 0) {
          const toDel = [...selectedMediaIds].filter((id) => userMedia.some((m) => m.id === id));
          if (toDel.length) {
            e.preventDefault();
            setUserMedia((prev) => prev.filter((m) => !toDel.includes(m.id)));
            setSelectedMediaIds(new Set());
            return;
          }
        }
        if (inspectorTarget === 'screen' && screens[selectedScreenIdx]) {
          e.preventDefault();
          deleteScreenByIdx(selectedScreenIdx);
          return;
        }
        if (inspectorTarget === 'layer' && layers[selectedLayerIdx]) {
          e.preventDefault();
          deleteLayerByIdx(selectedLayerIdx);
          return;
        }
      } else if (e.key === 'f' || e.key === 'F') {
        const l = layers[selectedLayerIdx];
        if (l && l.kind === 'video') {
          const sc = screens[0];
          setLayers((prev) => prev.map((it, idx) => idx === selectedLayerIdx ? { ...it, x: sc ? sc.x : 0, y: sc ? sc.y : 0, w: sc ? sc.w : 3840, h: sc ? sc.h : 2160 } : it));
        }
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  // ==================== 60FPS STAGE & SILENT PVW RENDER LOOP ====================
  useEffect(() => {
    let rafId = 0;
    let lastTs = performance.now();
    let uiAccum = 0;
    let vuAccum = 0;
    let patternPhaseSec = 0;
    let extSec = 10 * 3600;
    let fCnt = 0;

    const resizeCanvases = () => {
      const sc = stageCanvasRef.current;
      if (sc && sc.parentElement) {
        const dpr = window.devicePixelRatio || 1;
        const r = sc.parentElement.getBoundingClientRect();
        const nw = Math.max(1, Math.floor(r.width * dpr)), nh = Math.max(1, Math.floor(r.height * dpr));
        if (sc.width !== nw || sc.height !== nh) { sc.width = nw; sc.height = nh; }
      }
      const pc = pvwCanvasRef.current;
      if (pc && pc.parentElement) {
        const dpr = window.devicePixelRatio || 1;
        const r = pc.parentElement.getBoundingClientRect();
        const nw = Math.max(1, Math.floor(r.width * dpr)), nh = Math.max(1, Math.floor(r.height * dpr));
        if (pc.width !== nw || pc.height !== nh) { pc.width = nw; pc.height = nh; }
      }
    };

    const drawCueLayers2D = (ctx: CanvasRenderingContext2D, cueIdx: number, alphaMul: number, showFrames: boolean) => {
      const st = stateRef.current;
      const cue = st.cues[cueIdx];
      if (!cue) return;
      const { scale, panX, panY } = camRef.current;

      // Top-to-bottom Z-order: draw highest index first so Layer 1 (index 0) ALWAYS renders ON TOP!
      for (let lIdx = st.layers.length - 1; lIdx >= 0; lIdx--) {
        const l = st.layers[lIdx];
        if (l.kind !== 'video' || !l.visible) continue;
        const x = panX + l.x * scale, y = panY + l.y * scale, w = l.w * scale, h = l.h * scale;
        const cell = st.cells[`${l.id}_${cue.id}`];
        const media = cell ? st.allMedia.find((m) => m.id === cell.mediaId) || null : null;

        ctx.save();
        ctx.translate(x + w / 2, y + h / 2);
        ctx.rotate((l.rotation * Math.PI) / 180);
        ctx.translate(-w / 2, -h / 2);

        if (st.playState !== 'stopped' && cell && media && (!st.soloLayerId || l.id === st.soloLayerId)) {
          // Stage Preview is NEVER frozen by HOLD or blacked out by BLACKOUT; ONLY masterBrightness is global!
          renderLayerContent(ctx, l, cell, media, w, h, {
            playing: st.playState === 'playing',
            hold: false,
            blackout: false,
            masterBrightness: st.masterBrightness,
            masterVolume: st.masterVolume,
            phaseSec: media.pattern ? patternPhaseSec : l.elapsed,
            alphaMul
          });
        }
        // Empty layers stay 100% transparent inside — NEVER dim or obscure lower layers!

        if (showFrames) {
          const isSel = st.stageMode === 'layer' && st.selectedLayerIdx === lIdx;
          ctx.globalCompositeOperation = 'source-over';
          ctx.globalAlpha = 1;
          ctx.strokeStyle = st.stageMode === 'layer' ? (isSel ? '#3898ec' : 'rgba(161,166,178,0.4)') : 'rgba(161,166,178,0.2)';
          ctx.lineWidth = isSel ? 2 : 1;
          ctx.strokeRect(0, 0, w, h);
          if (l.showLabel) {
            ctx.fillStyle = isSel ? '#e0f2fe' : '#a1a6b2';
            ctx.font = '600 10px sans-serif';
            ctx.fillText(l.name, 6, 14);
          }
          if (l.showCoords) {
            ctx.fillStyle = 'rgba(203,213,225,0.75)';
            ctx.font = '9px monospace';
            ctx.fillText(`(${l.x},${l.y}) ${l.w}×${l.h}`, 6, h - 6);
          }
          if (isSel) {
            ctx.fillStyle = '#34d399';
            [[0, 0], [w, 0], [0, h], [w, h]].forEach(([px, py]) => ctx.fillRect(px - 3.5, py - 3.5, 7, 7));
          }
        }
        ctx.restore();
      }
    };

    const loop = (ts: number) => {
      const dt = Math.min(0.1, Math.max(0, (ts - lastTs) / 1000));
      lastTs = ts;
      resizeCanvases();
      const st = stateRef.current;

      if (st.playState === 'playing') patternPhaseSec += dt;
      else if (st.playState === 'stopped') patternPhaseSec = 0;

      // Advance live playback clocks in-place per layer (supports independent single-cell playback!)
      const activeCue = st.cues[st.activeCueIdx];
      const activeUrls = new Set<string>();
      const inFade = !!(transitionRef.current && st.playState !== 'stopped' && (ts - transitionRef.current.startTs) < transitionRef.current.durationMs);
      if (st.playState === 'playing') {
        let maxRealTime = -1;
        let maxRealDur = 0;
        let hitFallbackEof = false;
        st.layers.forEach((l) => {
          if (l.kind === 'label') return;
          const lCueId = st.layerActiveCues[l.id];
          if (!lCueId) return;
          const cell = st.cells[`${l.id}_${lCueId}`];
          const media = cell ? st.allMedia.find((m) => m.id === cell.mediaId) || null : null;
          const lCue = st.cues.find((c) => c.id === lCueId);
          const fallbackDur = Math.max(1, (media?.duration || 0) || (cell ? (cell.outPoint - cell.inPoint) : 0) || (lCue?.duration || 60));
          if (media?.mediaUrl) {
            activeUrls.add(`${l.id}::${media.mediaUrl}`);
            // If hidden via Eye icon in fallback mode, keep decoding silently in background so re-showing never restarts!
            if (nativePortRef.current <= 0 && !l.visible && l.kind === 'video') {
              getMediaElement(media, true, true, 0, cell?.speed ?? 1, false, false, l.id);
            }
            const nInfo = nativePortRef.current > 0 ? nativeTelemetryRef.current.layers[l.id] : null;
            const info = nInfo && nInfo.hasMedia ? { currentTime: nInfo.t, duration: nInfo.d } : getMediaPlaybackInfo(media.mediaUrl, l.id);
            if (info) {
              l.elapsed = info.currentTime;
              if (info.currentTime > maxRealTime) maxRealTime = info.currentTime;
              if (info.duration > maxRealDur) maxRealDur = info.duration;
              if (nativePortRef.current <= 0 && info.duration > 0.5 && info.currentTime >= info.duration - 0.15) {
                if (cell && cell.playMode !== 'loop') hitFallbackEof = true;
              }
            } else {
              l.elapsed = cell?.playMode === 'loop' ? (l.elapsed + dt) % fallbackDur : Math.min(fallbackDur, l.elapsed + dt);
            }
          } else if (cell && media) {
            l.elapsed = cell.playMode === 'loop' ? (l.elapsed + dt) % fallbackDur : Math.min(fallbackDur, l.elapsed + dt);
          }
          if (nativePortRef.current <= 0 && l.kind === 'audio' && cell && media) {
            getMediaElement(
              media,
              true,
              l.muted || cell.muted,
              (st.masterVolume / 100) * (l.volume / 100) * (cell.volume / 100),
              cell.speed,
              false,
              false,
              l.id
            );
          }
        });
        if (nativePortRef.current <= 0) {
          if (inFade && transitionRef.current) {
            const fCue = st.cues[transitionRef.current.fromCueIdx];
            if (fCue) {
              st.layers.forEach((l) => {
                const cell = st.cells[`${l.id}_${fCue.id}`];
                const media = cell ? st.allMedia.find((m) => m.id === cell.mediaId) || null : null;
                if (media?.mediaUrl) activeUrls.add(`${l.id}::${media.mediaUrl}`);
              });
            }
          }
          syncActiveMediaUrls(activeUrls, !inFade);
          if (st.playbackSync) syncMultiLayerPlayback(Array.from(activeUrls));
          if (hitFallbackEof && activeCue) {
            for (const l of st.layers) {
              const lCueId = st.layerActiveCues[l.id] || activeCue.id;
              const cell = st.cells[`${l.id}_${lCueId}`];
              if (!cell) continue;
              if (cell.playMode === 'next_cue') { triggerCue((st.activeCueIdx + 1) % st.cues.length); break; }
              if (cell.playMode === 'jump_cue' && cell.jumpTargetCueId) {
                const tIdx = st.cues.findIndex((c) => c.id === cell.jumpTargetCueId);
                if (tIdx >= 0) { triggerCue(tIdx); break; }
              }
              if (cell.playMode === 'stop_end') { stopCue(st.activeCueIdx); break; }
            }
          }
        }
        if (activeCue) {
          if (maxRealDur > 0) activeCue.duration = Math.round(maxRealDur);
          if (maxRealTime >= 0) {
            activeCue.elapsed = maxRealTime;
          } else {
            activeCue.elapsed = (activeCue.elapsed + dt) % Math.max(1, activeCue.duration);
          }
        }
      } else if (nativePortRef.current <= 0) {
        pauseAllMediaPools(st.playState === 'stopped');
      }
      if (st.panels.preview && st.preview.mode !== 'idle' && st.preview.playing) {
        previewElapsedRef.current = (previewElapsedRef.current + dt) % 60;
      }

      // 1) Draw 2D Stage Preview
      const scCanvas = stageCanvasRef.current;
      if (scCanvas) {
        const ctx = scCanvas.getContext('2d');
        if (ctx) {
          const dpr = window.devicePixelRatio || 1;
          const vw = scCanvas.width / dpr, vh = scCanvas.height / dpr;
          ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
          ctx.clearRect(0, 0, vw, vh);
          const { scale, panX, panY } = camRef.current;

          // Origin crosshair
          ctx.save();
          ctx.strokeStyle = 'rgba(239,68,68,0.4)'; ctx.beginPath(); ctx.moveTo(0, panY); ctx.lineTo(vw, panY); ctx.stroke();
          ctx.strokeStyle = 'rgba(34,197,94,0.4)'; ctx.beginPath(); ctx.moveTo(panX, 0); ctx.lineTo(panX, vh); ctx.stroke();
          ctx.fillStyle = '#7c8290'; ctx.font = '10px monospace'; ctx.fillText('(0,0)', panX + 4, panY - 4);
          ctx.restore();

          if (nativePortRef.current > 0) {
            // PURE NATIVE C++ GPU PREVIEW STREAM — 4-quadrant origin-aware & exact aspect ratio synced!
            const fallbackSz = computeNativeStageSize(st.screens, st.layers);
            const hasTele = nativeTelemetryRef.current.stageW > 0 && nativeTelemetryRef.current.stageH > 0;
            const stageW = hasTele ? nativeTelemetryRef.current.stageW : fallbackSz.stageW;
            const stageH = hasTele ? nativeTelemetryRef.current.stageH : fallbackSz.stageH;
            const stageOX = hasTele ? nativeTelemetryRef.current.stageOriginX : fallbackSz.originX;
            const stageOY = hasTele ? nativeTelemetryRef.current.stageOriginY : fallbackSz.originY;
            const img = nativeStageImgRef.current;
            if (img && img.naturalWidth > 0 && img.naturalHeight > 0) {
              const imgAspect = img.naturalWidth / img.naturalHeight;
              const stageAspect = stageW / Math.max(1, stageH);
              const aspectErr = Math.abs(imgAspect - stageAspect) / Math.max(0.01, stageAspect);
              if (aspectErr <= 0.06) {
                lastSyncedStageRef.current = { ox: stageOX, oy: stageOY, w: stageW, h: stageH, mismatchSince: 0 };
              } else {
                // Only debounce transient 1-frame MJPEG latency (<250ms); NEVER freeze stale dimensions!
                if (lastSyncedStageRef.current.mismatchSince === 0) {
                  lastSyncedStageRef.current.mismatchSince = ts;
                } else if (ts - lastSyncedStageRef.current.mismatchSince > 250) {
                  lastSyncedStageRef.current = { ox: stageOX, oy: stageOY, w: stageW, h: stageH, mismatchSince: 0 };
                }
              }
              const drawOX = lastSyncedStageRef.current.ox;
              const drawOY = lastSyncedStageRef.current.oy;
              const drawW = lastSyncedStageRef.current.w;
              const drawH = lastSyncedStageRef.current.h;
              ctx.imageSmoothingEnabled = true;
              ctx.imageSmoothingQuality = 'high';
              ctx.drawImage(img, panX + drawOX * scale, panY + drawOY * scale, drawW * scale, drawH * scale);
            }
            // Draw crisp interactive Layer wireframes & resize handles on top (even if content hidden via Eye icon!)
            for (let li = st.layers.length - 1; li >= 0; li--) {
              const l = st.layers[li];
              if (l.kind !== 'video') continue;
              const x = panX + l.x * scale, y = panY + l.y * scale, w = l.w * scale, h = l.h * scale;
              const isSel = st.stageMode === 'layer' && st.selectedLayerIdx === li;
              ctx.save();
              ctx.translate(x + w / 2, y + h / 2);
              ctx.rotate(((l.rotation || 0) * Math.PI) / 180);
              ctx.translate(-w / 2, -h / 2);
              if (!l.visible) ctx.setLineDash([4, 4]);
              ctx.strokeStyle = isSel ? '#3898ec' : l.visible ? 'rgba(148,163,184,0.32)' : 'rgba(148,163,184,0.18)';
              ctx.lineWidth = isSel ? 2 : 1;
              ctx.strokeRect(0, 0, w, h);
              if (l.showLabel) { ctx.fillStyle = isSel ? '#7dd3fc' : 'rgba(203,213,225,0.7)'; ctx.font = '600 10px monospace'; ctx.fillText(l.visible ? l.name : `${l.name} (隐藏内容)`, 6, 14); }
              if (l.showCoords) { ctx.fillStyle = 'rgba(148,163,184,0.75)'; ctx.font = '9px monospace'; ctx.fillText(`(${l.x},${l.y}) ${l.w}×${l.h}`, 6, h - 6); }
              if (isSel && !l.locked) {
                ctx.setLineDash([]);
                ctx.fillStyle = '#3898ec';
                [[0, 0], [w, 0], [0, h], [w, h]].forEach(([px, py]) => ctx.fillRect(px - 3.5, py - 3.5, 7, 7));
              }
              ctx.restore();
            }
          } else {
            // Legacy browser preview fallback
            if (transitionRef.current && st.playState !== 'stopped') {
              const p = Math.max(0, Math.min(1, (ts - transitionRef.current.startTs) / Math.max(1, transitionRef.current.durationMs)));
              if (p < 1) {
                drawCueLayers2D(ctx, transitionRef.current.fromCueIdx, 1 - p, false);
                drawCueLayers2D(ctx, transitionRef.current.toCueIdx, p, true);
              } else {
                transitionRef.current = null;
                syncActiveMediaUrls(activeUrls, true);
                drawCueLayers2D(ctx, st.activeCueIdx, 1, true);
              }
            } else {
              drawCueLayers2D(ctx, st.activeCueIdx, 1, true);
            }
          }

          // Screens + 128x128 LED Pixel Grid + Rotation + ON AIR / STANDBY visual distinction
          st.screens.forEach((sc, idx) => {
            const x = panX + sc.x * scale, y = panY + sc.y * scale, w = sc.w * scale, h = sc.h * scale;
            const mappedDisp = sc.displayId !== null ? st.displays.find((d) => d.id === sc.displayId) : null;
            const isLiveOut = st.outputsActive && !!mappedDisp;
            const isUnboundActive = st.outputsActive && !mappedDisp;
            ctx.save();
            ctx.translate(x + w / 2, y + h / 2);
            ctx.rotate(((sc.rotation || 0) * Math.PI) / 180);
            ctx.translate(-w / 2, -h / 2);

            if (sc.showGrid) {
              const gw = Math.max(16, sc.gridW || 128) * scale;
              const gh = Math.max(16, sc.gridH || 128) * scale;
              ctx.save(); ctx.beginPath(); ctx.rect(0, 0, w, h); ctx.clip();
              ctx.strokeStyle = isLiveOut ? 'rgba(34,197,94,0.28)' : (st.stageMode === 'screen' ? 'rgba(245,158,11,0.34)' : 'rgba(245,158,11,0.18)');
              ctx.lineWidth = 0.8;
              for (let gx = gw; gx < w; gx += gw) { ctx.beginPath(); ctx.moveTo(gx, 0); ctx.lineTo(gx, h); ctx.stroke(); }
              for (let gy = gh; gy < h; gy += gh) { ctx.beginPath(); ctx.moveTo(0, gy); ctx.lineTo(w, gy); ctx.stroke(); }
              ctx.restore();
            }

            if (st.stageMode === 'layer') {
              if (isLiveOut) {
                ctx.setLineDash([]);
                ctx.strokeStyle = '#22c55e';
                ctx.lineWidth = 2;
                ctx.shadowColor = 'rgba(34,197,94,0.45)';
                ctx.shadowBlur = 8;
                ctx.strokeRect(0, 0, w, h);
                ctx.shadowBlur = 0;
              } else {
                ctx.setLineDash([5, 4]);
                ctx.strokeStyle = isUnboundActive ? 'rgba(245,158,11,0.75)' : 'rgba(148,163,184,0.45)';
                ctx.lineWidth = 1.2;
                ctx.strokeRect(0, 0, w, h);
              }
              if (sc.showLabel) {
                ctx.fillStyle = isLiveOut ? '#4ade80' : 'rgba(203,213,225,0.75)';
                ctx.font = '600 10px monospace';
                ctx.fillText(sc.name, 6, 13);
              }
              if (sc.showCoords) {
                ctx.fillStyle = isLiveOut ? 'rgba(134,239,172,0.85)' : 'rgba(148,163,184,0.7)';
                ctx.font = '9px monospace';
                ctx.fillText(`(${sc.x},${sc.y}) ${sc.w}×${sc.h}`, 6, h - 6);
              }
            } else {
              const isSel = st.selectedScreenIdx === idx;
              if (isLiveOut) {
                ctx.setLineDash([]);
                ctx.strokeStyle = isSel ? '#4ade80' : '#22c55e';
                ctx.lineWidth = isSel ? 2.5 : 2;
                ctx.shadowColor = 'rgba(34,197,94,0.5)';
                ctx.shadowBlur = 10;
                ctx.strokeRect(0, 0, w, h);
                ctx.shadowBlur = 0;
                ctx.fillStyle = isSel ? 'rgba(34,197,94,0.10)' : 'rgba(34,197,94,0.04)';
                ctx.fillRect(0, 0, w, h);
              } else {
                ctx.setLineDash(isSel ? [] : [5, 4]);
                ctx.strokeStyle = isSel ? '#f59e0b' : 'rgba(148,163,184,0.55)';
                ctx.lineWidth = isSel ? 2 : 1.2;
                ctx.strokeRect(0, 0, w, h);
                ctx.fillStyle = isSel ? 'rgba(245,158,11,0.10)' : 'rgba(148,163,184,0.04)';
                ctx.fillRect(0, 0, w, h);
              }
              if (sc.showLabel) { ctx.fillStyle = isLiveOut ? '#86efac' : '#fde68a'; ctx.font = '600 10px monospace'; ctx.fillText(sc.name, 6, 14); }
              if (sc.showCoords) { ctx.fillStyle = isLiveOut ? '#4ade80' : '#fcd34d'; ctx.font = '9px monospace'; ctx.fillText(`(${sc.x},${sc.y}) ${sc.w}×${sc.h}`, 6, h - 6); }
              if (isSel && !st.screenLocked) {
                ctx.setLineDash([]);
                ctx.fillStyle = isLiveOut ? '#22c55e' : '#f59e0b';
                [[0, 0], [w, 0], [0, h], [w, h]].forEach(([px, py]) => ctx.fillRect(px - 3.5, py - 3.5, 7, 7));
              }
            }

            if (w >= 92 && h >= 42) {
              const badgeText = isLiveOut ? '● 已输出' : isUnboundActive ? '⚠ 未绑屏' : '○ 未输出';
              ctx.font = '700 9.5px sans-serif';
              const twBadge = ctx.measureText(badgeText).width + 12;
              const bx = w - twBadge - 5;
              const by = 4;
              ctx.setLineDash([]);
              ctx.fillStyle = isLiveOut ? 'rgba(22,163,74,0.88)' : isUnboundActive ? 'rgba(180,83,9,0.85)' : 'rgba(30,41,59,0.82)';
              ctx.fillRect(bx, by, twBadge, 16);
              ctx.strokeStyle = isLiveOut ? '#4ade80' : isUnboundActive ? '#fbbf24' : '#475569';
              ctx.lineWidth = 0.8;
              ctx.strokeRect(bx, by, twBadge, 16);
              ctx.fillStyle = isLiveOut ? '#ffffff' : isUnboundActive ? '#fef3c7' : '#cbd5e1';
              ctx.fillText(badgeText, bx + 6, by + 11.5);
            }
            ctx.restore();
          });

          // Snap Guides
          snapLinesRef.current.forEach((line) => {
            ctx.save();
            ctx.strokeStyle = line.kind === 'center' ? '#ec4899' : line.kind === 'grid' ? '#f59e0b' : '#3898ec';
            ctx.lineWidth = 1.2;
            if (line.kind !== 'edge') ctx.setLineDash([5, 3]);
            ctx.beginPath();
            if (line.axis === 'x') { const sx = panX + line.pos * scale; ctx.moveTo(sx, 0); ctx.lineTo(sx, vh); }
            else { const sy = panY + line.pos * scale; ctx.moveTo(0, sy); ctx.lineTo(vw, sy); }
            ctx.stroke(); ctx.restore();
          });

          if (stageBadgeRef.current) {
            if (st.stageMode === 'layer') {
              const l = st.layers[st.selectedLayerIdx];
              stageBadgeRef.current.textContent = l ? `${l.name} · X:${l.x} Y:${l.y} · ${l.w}×${l.h}` : 'Layer 模式';
            } else {
              const s = st.screens[st.selectedScreenIdx];
              stageBadgeRef.current.textContent = s ? `${s.name} · X:${s.x} Y:${s.y} · ${s.w}×${s.h} · ${s.rotation || 0}°` : '屏幕模式 (0 屏幕)';
            }
          }
        }
      }

      // 2) Draw Silent PVW Monitor (ONLY when explicitly triggered via Eye button)
      const pc = pvwCanvasRef.current;
      if (pc && st.panels.preview) {
        const pctx = pc.getContext('2d');
        if (pctx) {
          const dpr = window.devicePixelRatio || 1;
          const vw = pc.width / dpr, vh = pc.height / dpr;
          pctx.setTransform(dpr, 0, 0, dpr, 0, 0);
          pctx.clearRect(0, 0, vw, vh);
          if (st.preview.mode === 'idle') {
            if (nativePortRef.current <= 0) pausePreviewMediaPool();
          } else if (nativePortRef.current > 0) {
            const pImg = nativePvwImgRef.current;
            if (pImg && pImg.naturalWidth > 0) {
              const pad = 8, ar = pImg.naturalWidth / Math.max(1, pImg.naturalHeight);
              let w = vw - pad * 2, h = w / ar;
              if (h > vh - pad * 2) { h = vh - pad * 2; w = h * ar; }
              pctx.drawImage(pImg, (vw - w) / 2, (vh - h) / 2, w, h);
            }
          } else if (st.preview.mode === 'cue') {
            const cue = st.cues[st.preview.cueIdx];
            const vLayers = st.layers.map((l, idx) => ({ l, idx })).filter((x) => x.l.kind === 'video' && x.l.visible);
            if (cue && vLayers.length) {
              let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
              vLayers.forEach(({ l }) => { minX = Math.min(minX, l.x); minY = Math.min(minY, l.y); maxX = Math.max(maxX, l.x + l.w); maxY = Math.max(maxY, l.y + l.h); });
              const bw = Math.max(1, maxX - minX), bh = Math.max(1, maxY - minY), pad = 10;
              const sc = Math.min((vw - pad * 2) / bw, (vh - pad * 2) / bh);
              const ox = (vw - bw * sc) / 2 - minX * sc, oy = (vh - bh * sc) / 2 - minY * sc;
              for (let i = vLayers.length - 1; i >= 0; i--) {
                const { l } = vLayers[i];
                const cell = st.cells[`${l.id}_${cue.id}`];
                const media = cell ? st.allMedia.find((m) => m.id === cell.mediaId) || null : null;
                const x = ox + l.x * sc, y = oy + l.y * sc, w = l.w * sc, h = l.h * sc;
                pctx.save();
                pctx.translate(x + w / 2, y + h / 2); pctx.rotate((l.rotation * Math.PI) / 180); pctx.translate(-w / 2, -h / 2);
                if (cell && media) {
                  renderLayerContent(pctx, l, cell, media, w, h, {
                    playing: st.preview.playing, hold: false, blackout: false, masterBrightness: 100, masterVolume: 0,
                    phaseSec: previewElapsedRef.current, silentPreview: true
                  });
                }
                pctx.globalCompositeOperation = 'source-over'; pctx.globalAlpha = 1;
                pctx.strokeStyle = 'rgba(161,166,178,0.45)'; pctx.lineWidth = 1; pctx.strokeRect(0, 0, w, h);
                pctx.fillStyle = '#d1d5db'; pctx.font = '600 9px sans-serif'; pctx.fillText(l.name, 4, 11);
                pctx.restore();
              }
            }
          } else {
            const media = st.allMedia.find((m) => m.id === st.preview.mediaId) || null;
            if (!media) {
              pctx.fillStyle = '#525866'; pctx.font = '11px sans-serif'; pctx.textAlign = 'center';
              pctx.fillText('空单元格', vw / 2, vh / 2 + 4); pctx.textAlign = 'left';
            } else {
              const pad = 10, ar = 16 / 9;
              let w = vw - pad * 2, h = w / ar;
              if (h > vh - pad * 2) { h = vh - pad * 2; w = h * ar; }
              const x = (vw - w) / 2, y = (vh - h) / 2;
              pctx.save(); pctx.translate(x, y);
              if (media.pattern) drawTestPattern(pctx, media, w, h, previewElapsedRef.current);
              else {
                const dummyLayer = st.layers[0];
                const cell = st.preview.layerIdx >= 0 && st.preview.cueIdx >= 0 ? st.cells[`${st.layers[st.preview.layerIdx]?.id}_${st.cues[st.preview.cueIdx]?.id}`] : createCellData(media, 'c1');
                if (dummyLayer && cell) {
                  renderLayerContent(pctx, dummyLayer, cell, media, w, h, {
                    playing: st.preview.playing, hold: false, blackout: false, masterBrightness: 100, masterVolume: 0,
                    phaseSec: previewElapsedRef.current, silentPreview: true
                  });
                }
              }
              pctx.strokeStyle = 'rgba(56,152,236,0.6)'; pctx.lineWidth = 1; pctx.strokeRect(0, 0, w, h);
              pctx.restore();
            }
          }
        }
      }

      // 3) Real Stereo dB VU Meter (Windows WASAPI Peak Meter in Native Mode, Web Audio fallback otherwise)
      vuAccum += dt;
      if (vuAccum >= 0.08) {
        vuAccum = 0;
        let dbL = -60, dbR = -60, active = false;
        if (nativePortRef.current > 0) {
          const nt = nativeTelemetryRef.current;
          dbL = nt.vuL;
          dbR = nt.vuR;
          active = nt.vuSignal && st.playState === 'playing' && st.masterVolume > 0;
        } else {
          const realDb = getRealStereoDb();
          dbL = realDb.dbL; dbR = realDb.dbR; active = realDb.hasSignal;
        }
        const rulerDb = [0, -3, -6, -12, -18, -24, -36, -48, -60];
        const dbfsToPct = (db: number) => {
          if (db >= 0) return 100;
          if (db <= -60) return 0;
          for (let i = 0; i < rulerDb.length - 1; i++) {
            const hi = rulerDb[i], lo = rulerDb[i + 1];
            if (db <= hi && db >= lo) {
              const topP = 100 - (i / (rulerDb.length - 1)) * 100;
              const botP = 100 - ((i + 1) / (rulerDb.length - 1)) * 100;
              return botP + ((db - lo) / (hi - lo)) * (topP - botP);
            }
          }
          return 0;
        };
        const setLamp = (el: HTMLSpanElement | null, on: boolean, onCol: string, offCol: string) => {
          if (!el) return;
          el.style.background = on ? onCol : offCol;
          el.style.boxShadow = on ? `0 0 6px ${onCol}` : 'none';
        };
        if (active) {
          const pctL = dbfsToPct(dbL);
          const pctR = dbfsToPct(dbR);
          if (vuMaskLRef.current) vuMaskLRef.current.style.height = `${(100 - pctL).toFixed(1)}%`;
          if (vuMaskRRef.current) vuMaskRRef.current.style.height = `${(100 - pctR).toFixed(1)}%`;
          if (cdMeterLRef.current) cdMeterLRef.current.style.height = `${pctL.toFixed(0)}%`;
          if (cdMeterRRef.current) cdMeterRRef.current.style.height = `${pctR.toFixed(0)}%`;
          setLamp(vuPkLRef.current, dbL >= -6, '#fbbf24', '#3d3014');
          setLamp(vuPkRRef.current, dbR >= -6, '#fbbf24', '#3d3014');
          setLamp(vuClLRef.current, dbL >= -0.6, '#ef4444', '#3d1a1a');
          setLamp(vuClRRef.current, dbR >= -0.6, '#ef4444', '#3d1a1a');
        } else {
          if (vuMaskLRef.current) vuMaskLRef.current.style.height = '100%';
          if (vuMaskRRef.current) vuMaskRRef.current.style.height = '100%';
          if (cdMeterLRef.current) cdMeterLRef.current.style.height = '0%';
          if (cdMeterRRef.current) cdMeterRRef.current.style.height = '0%';
          setLamp(vuPkLRef.current, false, '#fbbf24', '#3d3014');
          setLamp(vuPkRRef.current, false, '#fbbf24', '#3d3014');
          setLamp(vuClLRef.current, false, '#ef4444', '#3d1a1a');
          setLamp(vuClRRef.current, false, '#ef4444', '#3d1a1a');
        }

        // Helper: resolve countdown focus target (ALWAYS prioritizes clicked selectedCell with media, else first playing layer)
        let fLayer: LayerConfig | null = null;
        let fCue: CueConfig | null = null;
        let fCell: CellConfig | null = null;
        let fMedia: MediaItem | null = null;
        {
          const sl = st.layers[st.selectedCell.layerIdx];
          const scue = st.cues[st.selectedCell.cueIdx];
          if (sl && scue && sl.kind !== 'label') {
            const sc = st.cells[`${sl.id}_${scue.id}`];
            const sm = sc ? st.allMedia.find((m) => m.id === sc.mediaId) || null : null;
            if (sc && sm) { fLayer = sl; fCue = scue; fCell = sc; fMedia = sm; }
          }
          if (!fMedia && st.playState !== 'stopped') {
            for (let i = 0; i < st.layers.length; i++) {
              const l = st.layers[i];
              if (l.kind === 'label') continue;
              const lcid = st.layerActiveCues[l.id];
              if (!lcid) continue;
              const c = st.cells[`${l.id}_${lcid}`];
              const m = c ? st.allMedia.find((x) => x.id === c.mediaId) || null : null;
              const cq = st.cues.find((x) => x.id === lcid) || null;
              if (c && m && cq) { fLayer = l; fCue = cq; fCell = c; fMedia = m; break; }
            }
          }
          if (!fMedia && activeCue) {
            for (let i = 0; i < st.layers.length; i++) {
              const l = st.layers[i];
              if (l.kind === 'label') continue;
              const c = st.cells[`${l.id}_${activeCue.id}`];
              const m = c ? st.allMedia.find((x) => x.id === c.mediaId) || null : null;
              if (c && m) { fLayer = l; fCue = activeCue; fCell = c; fMedia = m; break; }
            }
          }
        }

        const isFocusLive = !!(fLayer && fCue && st.playState !== 'stopped' && st.layerActiveCues[fLayer.id] === fCue.id);

        // Draw live full-frame preview of the focused cell into top countdown miniThumbRef!
        const mc = miniThumbRef.current;
        if (mc) {
          const mctx = mc.getContext('2d');
          if (mctx) {
            mctx.clearRect(0, 0, mc.width, mc.height);
            if (isFocusLive && fLayer && fCell && fMedia && fLayer.kind === 'video') {
              if (nativePortRef.current > 0 && nativeStageImgRef.current && nativeStageImgRef.current.naturalWidth > 0) {
                const img = nativeStageImgRef.current;
                const fallbackSz = computeNativeStageSize(st.screens, st.layers);
                const hasTele = nativeTelemetryRef.current.stageW > 0 && nativeTelemetryRef.current.stageH > 0;
                const swMax = hasTele ? nativeTelemetryRef.current.stageW : fallbackSz.stageW;
                const shMax = hasTele ? nativeTelemetryRef.current.stageH : fallbackSz.stageH;
                const ox = hasTele ? nativeTelemetryRef.current.stageOriginX : fallbackSz.originX;
                const oy = hasTele ? nativeTelemetryRef.current.stageOriginY : fallbackSz.originY;
                if (fLayer.w > 0 && fLayer.h > 0) {
                  const sx = Math.max(0, Math.min(img.naturalWidth - 1, ((fLayer.x - ox) / swMax) * img.naturalWidth));
                  const sy = Math.max(0, Math.min(img.naturalHeight - 1, ((fLayer.y - oy) / shMax) * img.naturalHeight));
                  const sw = Math.max(1, Math.min(img.naturalWidth - sx, (fLayer.w / swMax) * img.naturalWidth));
                  const sh = Math.max(1, Math.min(img.naturalHeight - sy, (fLayer.h / shMax) * img.naturalHeight));
                  mctx.drawImage(img, sx, sy, sw, sh, 0, 0, mc.width, mc.height);
                } else {
                  mctx.drawImage(img, 0, 0, mc.width, mc.height);
                }
              } else {
                renderLayerContent(mctx, fLayer, fCell, fMedia, mc.width, mc.height, {
                  playing: st.playState === 'playing',
                  hold: false,
                  blackout: false,
                  masterBrightness: 100,
                  masterVolume: 0,
                  phaseSec: fMedia.pattern ? patternPhaseSec : fLayer.elapsed,
                  alphaMul: 1,
                  silentPreview: true
                });
              }
            }
          }
        }
      }

      // Live frame-accurate topbar Timecode readout (zero React re-render overhead)
      if (tcReadoutRef.current) {
        if (st.tcMode === 'rx') {
          const locked = ltcRxRef.current?.isLocked() ?? false;
          tcReadoutRef.current.textContent = locked ? (ltcRxRef.current?.getLastTimecode() || '00:00:00:00') : '00:00:00:00';
          if (tcPulseRef.current) tcPulseRef.current.style.background = locked ? '#10b981' : '#475569';
        } else if (ltcGenRef.current?.isRunning()) {
          tcReadoutRef.current.textContent = ltcGenRef.current.getTimecodeString();
          if (tcPulseRef.current) tcPulseRef.current.style.background = '#f59e0b';
        } else {
          const previewSec = st.tcMode === 'cue_tx'
            ? parseTimecodeToSeconds(activeCue?.ltcTxStart || activeCue?.tc || '01:00:00:00', st.tcFps) + (st.playState === 'stopped' ? 0 : (activeCue?.elapsed || 0))
            : parseTimecodeToSeconds(st.tcGenStart, st.tcFps);
          tcReadoutRef.current.textContent = formatSecondsToTimecode(previewSec, st.tcFps);
          if (tcPulseRef.current) tcPulseRef.current.style.background = '#475569';
        }
      }

      // 4) In-place DOM updates every 100ms (Live Topbar Countdown + RunShow Cell Timers — ZERO React re-render lag!)
      uiAccum += dt;
      if (uiAccum >= 0.1) {
        uiAccum = 0;
        extSec += 0.1; fCnt = (fCnt + 3) % 25;
        if (st.panels.preview && st.preview.mode !== 'idle') {
          setPvwTimeDisplay(fmtMS(previewElapsedRef.current));
        }
        if (ltcGenRef.current?.isRunning()) setLtcDisplay(ltcGenRef.current.getTimecodeString());

        // 4a) Update Topbar Standalone Countdown Card directly in DOM (always ticks smoothly on EVERY tab!)
        {
          let fLayer: LayerConfig | null = null;
          let fCue: CueConfig | null = null;
          let fCell: CellConfig | null = null;
          let fMedia: MediaItem | null = null;
          const sl = st.layers[st.selectedCell.layerIdx];
          const scue = st.cues[st.selectedCell.cueIdx];
          if (sl && scue && sl.kind !== 'label') {
            const sc = st.cells[`${sl.id}_${scue.id}`];
            const sm = sc ? st.allMedia.find((m) => m.id === sc.mediaId) || null : null;
            if (sc && sm) { fLayer = sl; fCue = scue; fCell = sc; fMedia = sm; }
          }
          if (!fMedia && st.playState !== 'stopped') {
            for (let i = 0; i < st.layers.length; i++) {
              const l = st.layers[i];
              if (l.kind === 'label') continue;
              const lcid = st.layerActiveCues[l.id];
              if (!lcid) continue;
              const c = st.cells[`${l.id}_${lcid}`];
              const m = c ? st.allMedia.find((x) => x.id === c.mediaId) || null : null;
              const cq = st.cues.find((x) => x.id === lcid) || null;
              if (c && m && cq) { fLayer = l; fCue = cq; fCell = c; fMedia = m; break; }
            }
          }
          if (!fMedia && activeCue) {
            for (let i = 0; i < st.layers.length; i++) {
              const l = st.layers[i];
              if (l.kind === 'label') continue;
              const c = st.cells[`${l.id}_${activeCue.id}`];
              const m = c ? st.allMedia.find((x) => x.id === c.mediaId) || null : null;
              if (c && m) { fLayer = l; fCue = activeCue; fCell = c; fMedia = m; break; }
            }
          }
          const isFocusLive = !!(fLayer && fCue && st.playState !== 'stopped' && st.layerActiveCues[fLayer.id] === fCue.id);
          const nInfo = fLayer && nativePortRef.current > 0 ? nativeTelemetryRef.current.layers[fLayer.id] : null;
          const useNativeT = isFocusLive && nInfo?.hasMedia && (!nInfo.cueId || nInfo.cueId === fCue?.id);
          const rawElapsed = !isFocusLive ? 0 : (useNativeT ? nInfo!.t : (fLayer?.elapsed ?? 0));
          const rawDur = (useNativeT && nInfo!.d > 0) ? nInfo!.d : (fMedia?.duration || fCue?.duration || 0);
          const trimIn = Math.max(0, fCell?.inPoint || 0);
          const trimOut = (fCell?.outPoint && fCell.outPoint > trimIn + 0.1 && (rawDur <= 0 || fCell.outPoint < rawDur)) ? fCell.outPoint : rawDur;
          const focusDur = Math.max(0, trimOut - trimIn);
          const focusElapsed = !isFocusLive ? 0 : Math.max(0, Math.min(focusDur, rawElapsed - trimIn));
          const focusRem = Math.max(0, focusDur - focusElapsed);
          const focusPct = !isFocusLive || focusDur <= 0 ? 0 : Math.min(100, Math.max(0, (focusElapsed / focusDur) * 100));
          const fmtClock = (sec: number) => (sec >= 3600 ? fmtHMS(sec) : fmtMS(sec));

          if (cdRemRef.current) {
            cdRemRef.current.textContent = isFocusLive ? `-${fmtClock(focusRem)}` : fmtClock(focusRem);
            cdRemRef.current.style.color = !isFocusLive
              ? '#6e7482'
              : focusRem <= 5
                ? st.cdColors.urgent
                : focusRem <= 10
                  ? st.cdColors.warn
                  : st.cdColors.normal;
          }
          if (cdSubRef.current) {
            cdSubRef.current.textContent = `${fmtClock(focusElapsed)} / ${fmtClock(focusDur)}`;
          }
          if (cdProgRef.current) {
            cdProgRef.current.style.width = `${focusPct}%`;
            cdProgRef.current.style.background = focusRem <= 5 && isFocusLive
              ? '#ef4444'
              : focusRem <= 10 && isFocusLive
                ? '#f59e0b'
                : 'linear-gradient(90deg, #3898ec 0%, #22c55e 100%)';
          }
        }

        // 4b) Update every playing layer's RunShow cell timer & progress bar independently
        st.layers.forEach((layer, lIdx) => {
          if (layer.kind === 'label') return;
          const lCueId = st.layerActiveCues[layer.id];
          if (!lCueId) return;
          const cIdx = st.cues.findIndex((c) => c.id === lCueId);
          if (cIdx < 0) return;
          const cell = st.cells[`${layer.id}_${lCueId}`];
          if (!cell) return;
          const isAct = st.playState !== 'stopped';
          const nInfo = nativePortRef.current > 0 ? nativeTelemetryRef.current.layers[layer.id] : null;
          const media = st.allMedia.find((m) => m.id === cell.mediaId);
          const rawDur = (nInfo?.hasMedia && nInfo.d > 0)
            ? nInfo.d
            : ((media && media.duration > 0) ? media.duration : Math.max(1, (cell.outPoint - cell.inPoint) || st.cues[cIdx].duration));
          const trimIn = Math.max(0, cell.inPoint || 0);
          const trimOut = (cell.outPoint && cell.outPoint > trimIn + 0.1 && (rawDur <= 0 || cell.outPoint < rawDur)) ? cell.outPoint : rawDur;
          const cellDur = Math.max(0.1, trimOut - trimIn);
          const effElapsed = Math.max(0, Math.min(cellDur, layer.elapsed - trimIn));
          const rem = Math.max(0, cellDur - effElapsed);
          const pct = isAct && cellDur > 0 ? Math.min(100, (effElapsed / cellDur) * 100) : 0;
          const tEl = document.getElementById(`cell_t_${lIdx}_${cIdx}`);
          const bEl = document.getElementById(`cell_b_${lIdx}_${cIdx}`);
          if (tEl) tEl.textContent = isAct ? `${fmtMS(effElapsed)} / -${fmtMS(rem)}` : fmtMS(cellDur);
          if (bEl) {
            bEl.style.width = `${pct}%`;
            bEl.style.background = isAct && endingAlert ? (rem <= 5 ? '#ef4444' : rem <= 10 ? '#f59e0b' : 'var(--accent)') : 'var(--accent)';
          }
        });
      }

      rafId = requestAnimationFrame(loop);
    };

    rafId = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(rafId);
  }, [endingAlert]);

  // ==================== STAGE 2D INTERACTION (PAN, WHEEL ZOOM, DRAG/RESIZE + GRID SNAPPING) ====================
  const zoomStageBy = (factor: number, cx?: number, cy?: number) => {
    const sc = stageCanvasRef.current; if (!sc) return;
    const r = sc.getBoundingClientRect();
    const px = cx ?? r.width / 2, py = cy ?? r.height / 2;
    const wx = (px - camRef.current.panX) / camRef.current.scale;
    const wy = (py - camRef.current.panY) / camRef.current.scale;
    camRef.current.scale = Math.max(0.03, Math.min(0.65, camRef.current.scale * factor));
    camRef.current.panX = px - wx * camRef.current.scale;
    camRef.current.panY = py - wy * camRef.current.scale;
    setZoomLabel(`${Math.round(camRef.current.scale * 100)}%`);
  };

  const resetStageCamera = () => {
    const sc = stageCanvasRef.current; if (!sc) return;
    const r = sc.getBoundingClientRect();
    const fit = Math.min((r.width - 80) / 5760, (r.height - 80) / 1400);
    camRef.current.scale = Math.max(0.06, Math.min(0.22, fit));
    camRef.current.panX = 40;
    camRef.current.panY = Math.max(40, (r.height - 1080 * camRef.current.scale) / 2);
    setZoomLabel(`${Math.round(camRef.current.scale * 100)}%`);
  };

  const handleStageMouseDown = (e: React.MouseEvent<HTMLCanvasElement>) => {
    if (e.button === 2) return;
    const canvas = stageCanvasRef.current; if (!canvas) return;
    const r = canvas.getBoundingClientRect();
    const mx = e.clientX - r.left, my = e.clientY - r.top;
    const { scale, panX, panY } = camRef.current;

    let drag: any = null;
    if (e.button === 1) {
      drag = { kind: 'pan', sx: mx, sy: my, ox: panX, oy: panY };
    } else if (stageMode === 'layer') {
      // Top-to-bottom Z-order hit-testing!
      for (let i = 0; i < layers.length; i++) {
        const l = layers[i]; if (l.kind !== 'video' || l.locked || !l.visible) continue;
        const x = panX + l.x * scale, y = panY + l.y * scale, w = l.w * scale, h = l.h * scale;
        if (Math.abs(mx - (x + w)) < 11 && Math.abs(my - (y + h)) < 11) {
          drag = { kind: 'layer', idx: i, handle: 'br', sx: mx, sy: my, ox: l.x, oy: l.y, ow: l.w, oh: l.h };
          setSelectedLayerIdx(i); setInspectorTarget('layer'); break;
        }
        if (mx >= x && mx <= x + w && my >= y && my <= y + h) {
          drag = { kind: 'layer', idx: i, handle: 'move', sx: mx, sy: my, ox: l.x, oy: l.y, ow: l.w, oh: l.h };
          setSelectedLayerIdx(i); setInspectorTarget('layer'); break;
        }
      }
    } else if (!screenLocked) {
      for (let i = screens.length - 1; i >= 0; i--) {
        const s = screens[i], x = panX + s.x * scale, y = panY + s.y * scale, w = s.w * scale, h = s.h * scale;
        if (Math.abs(mx - (x + w)) < 11 && Math.abs(my - (y + h)) < 11) {
          drag = { kind: 'screen', idx: i, handle: 'br', sx: mx, sy: my, ox: s.x, oy: s.y, ow: s.w, oh: s.h };
          setSelectedScreenIdx(i); setInspectorTarget('screen'); break;
        }
        if (mx >= x && mx <= x + w && my >= y && my <= y + h) {
          drag = { kind: 'screen', idx: i, handle: 'move', sx: mx, sy: my, ox: s.x, oy: s.y, ow: s.w, oh: s.h };
          setSelectedScreenIdx(i); setInspectorTarget('screen'); break;
        }
      }
    }
    if (!drag) drag = { kind: 'pan', sx: mx, sy: my, ox: panX, oy: panY };

    const onMove = (ev: MouseEvent) => {
      const cr = canvas.getBoundingClientRect();
      const cmx = ev.clientX - cr.left, cmy = ev.clientY - cr.top;
      if (drag.kind === 'pan') {
        camRef.current.panX = drag.ox + (cmx - drag.sx);
        camRef.current.panY = drag.oy + (cmy - drag.sy);
        return;
      }
      const dx = (cmx - drag.sx) / camRef.current.scale;
      const dy = (cmy - drag.sy) / camRef.current.scale;
      snapLinesRef.current = [];
      const st = stateRef.current;

      if (drag.kind === 'layer') {
        const l = st.layers[drag.idx]; if (!l) return;
        const tX: Array<{ pos: number; kind: string }> = [{ pos: 0, kind: 'edge' }];
        const tY: Array<{ pos: number; kind: string }> = [{ pos: 0, kind: 'edge' }];
        st.screens.forEach((s) => {
          tX.push({ pos: s.x, kind: 'edge' }, { pos: s.x + s.w, kind: 'edge' }, { pos: s.x + s.w / 2, kind: 'center' });
          tY.push({ pos: s.y, kind: 'edge' }, { pos: s.y + s.h, kind: 'edge' }, { pos: s.y + s.h / 2, kind: 'center' });
          if (s.showGrid) {
            const gw = Math.max(16, s.gridW || 128), gh = Math.max(16, s.gridH || 128);
            for (let gx = s.x + gw; gx < s.x + s.w; gx += gw) tX.push({ pos: Math.round(gx), kind: 'grid' });
            for (let gy = s.y + gh; gy < s.y + s.h; gy += gh) tY.push({ pos: Math.round(gy), kind: 'grid' });
          }
        });
        st.layers.forEach((ol, oi) => {
          if (oi === drag.idx || ol.kind !== 'video') return;
          tX.push({ pos: ol.x, kind: 'edge' }, { pos: ol.x + ol.w, kind: 'edge' }, { pos: ol.x + ol.w / 2, kind: 'center' });
          tY.push({ pos: ol.y, kind: 'edge' }, { pos: ol.y + ol.h, kind: 'edge' }, { pos: ol.y + ol.h / 2, kind: 'center' });
        });

        if (drag.handle === 'move') {
          let nx = Math.round(drag.ox + dx), ny = Math.round(drag.oy + dy);
          if (st.snapEnabled) {
            let bdx = 46, sx = nx, lx: any = null;
            tX.forEach((t) => {
              [[nx, t.pos], [nx + l.w, t.pos - l.w], [nx + l.w / 2, t.pos - l.w / 2]].forEach(([e0, sn]) => {
                const d = Math.abs(e0 - t.pos); if (d < bdx) { bdx = d; sx = Math.round(sn); lx = { axis: 'x', pos: t.pos, kind: t.kind }; }
              });
            });
            let bdy = 46, sy = ny, ly: any = null;
            tY.forEach((t) => {
              [[ny, t.pos], [ny + l.h, t.pos - l.h], [ny + l.h / 2, t.pos - l.h / 2]].forEach(([e0, sn]) => {
                const d = Math.abs(e0 - t.pos); if (d < bdy) { bdy = d; sy = Math.round(sn); ly = { axis: 'y', pos: t.pos, kind: t.kind }; }
              });
            });
            nx = sx; ny = sy;
            if (lx) snapLinesRef.current.push(lx);
            if (ly) snapLinesRef.current.push(ly);
          }
          setLayers((prev) => prev.map((it, i) => (i === drag.idx ? { ...it, x: nx, y: ny } : it)));
        } else {
          let nw = Math.max(64, Math.round(drag.ow + dx));
          let nh = l.lockAspect ? Math.max(64, Math.round(nw / (l.lockedRatio || 16 / 9))) : Math.max(64, Math.round(drag.oh + dy));
          if (st.snapEnabled) {
            let bdx = 42, sr: any = null;
            tX.forEach((t) => { const d = Math.abs(l.x + nw - t.pos); if (d < bdx && t.pos - l.x >= 64) { bdx = d; sr = t; } });
            if (sr) { nw = Math.round(sr.pos - l.x); snapLinesRef.current.push({ axis: 'x', pos: sr.pos, kind: sr.kind }); }
            if (l.lockAspect) nh = Math.max(64, Math.round(nw / (l.lockedRatio || 16 / 9)));
            else {
              let bdy = 42, sb: any = null;
              tY.forEach((t) => { const d = Math.abs(l.y + nh - t.pos); if (d < bdy && t.pos - l.y >= 64) { bdy = d; sb = t; } });
              if (sb) { nh = Math.round(sb.pos - l.y); snapLinesRef.current.push({ axis: 'y', pos: sb.pos, kind: sb.kind }); }
            }
          }
          setLayers((prev) => prev.map((it, i) => (i === drag.idx ? { ...it, w: nw, h: nh } : it)));
        }
      } else if (drag.kind === 'screen') {
        const s = st.screens[drag.idx]; if (!s) return;
        const tX: Array<{ pos: number; kind: string }> = [{ pos: 0, kind: 'edge' }, { pos: 1920, kind: 'center' }];
        const tY: Array<{ pos: number; kind: string }> = [{ pos: 0, kind: 'edge' }, { pos: 1080, kind: 'center' }];
        st.screens.forEach((os, oi) => {
          if (oi === drag.idx) return;
          tX.push({ pos: os.x, kind: 'edge' }, { pos: os.x + os.w, kind: 'edge' }, { pos: os.x + os.w / 2, kind: 'center' });
          tY.push({ pos: os.y, kind: 'edge' }, { pos: os.y + os.h, kind: 'edge' }, { pos: os.y + os.h / 2, kind: 'center' });
        });
        if (drag.handle === 'move') {
          let nx = Math.round(drag.ox + dx), ny = Math.round(drag.oy + dy);
          if (st.snapEnabled) {
            let bdx = 46, sx = nx, lx: any = null;
            tX.forEach((t) => {
              [[nx, t.pos], [nx + s.w, t.pos - s.w], [nx + s.w / 2, t.pos - s.w / 2]].forEach(([e0, sn]) => {
                const d = Math.abs(e0 - t.pos); if (d < bdx) { bdx = d; sx = Math.round(sn); lx = { axis: 'x', pos: t.pos, kind: t.kind }; }
              });
            });
            let bdy = 46, sy = ny, ly: any = null;
            tY.forEach((t) => {
              [[ny, t.pos], [ny + s.h, t.pos - s.h], [ny + s.h / 2, t.pos - s.h / 2]].forEach(([e0, sn]) => {
                const d = Math.abs(e0 - t.pos); if (d < bdy) { bdy = d; sy = Math.round(sn); ly = { axis: 'y', pos: t.pos, kind: t.kind }; }
              });
            });
            nx = sx; ny = sy;
            if (lx) snapLinesRef.current.push(lx);
            if (ly) snapLinesRef.current.push(ly);
          }
          setScreens((prev) => prev.map((it, i) => (i === drag.idx ? { ...it, x: nx, y: ny } : it)));
        } else {
          let nw = Math.max(128, Math.round(drag.ow + dx)), nh = Math.max(128, Math.round(drag.oh + dy));
          if (st.snapEnabled) {
            let bdx = 42, sr: any = null;
            tX.forEach((t) => { const d = Math.abs(s.x + nw - t.pos); if (d < bdx && t.pos - s.x >= 128) { bdx = d; sr = t; } });
            if (sr) { nw = Math.round(sr.pos - s.x); snapLinesRef.current.push({ axis: 'x', pos: sr.pos, kind: sr.kind }); }
            let bdy = 42, sb: any = null;
            tY.forEach((t) => { const d = Math.abs(s.y + nh - t.pos); if (d < bdy && t.pos - s.y >= 128) { bdy = d; sb = t; } });
            if (sb) { nh = Math.round(sb.pos - s.y); snapLinesRef.current.push({ axis: 'y', pos: sb.pos, kind: sb.kind }); }
          }
          setScreens((prev) => prev.map((it, i) => (i === drag.idx ? { ...it, w: nw, h: nh, ledPitch: 'manual' } : it)));
        }
      }
    };
    const onUp = () => {
      snapLinesRef.current = [];
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
    };
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
  };

  // ==================== LAYOUT SPLITTERS ====================
  const startSplitter = (kind: 'left' | 'right' | 'center' | 'pvw', e: React.MouseEvent) => {
    e.preventDefault();
    const sx = e.clientX, sy = e.clientY;
    const init = { ...layout };
    const centerEl = document.getElementById('centerColumn');
    const totalH = centerEl?.offsetHeight || 600;
    const onMove = (ev: MouseEvent) => {
      if (kind === 'left') setLayout((p: typeof DEFAULT_LAYOUT) => ({ ...p, leftW: Math.max(200, Math.min(440, init.leftW + (ev.clientX - sx))) }));
      else if (kind === 'right') setLayout((p: typeof DEFAULT_LAYOUT) => ({ ...p, rightW: Math.max(270, Math.min(500, init.rightW - (ev.clientX - sx))) }));
      else if (kind === 'center') {
        const pct = Math.max(25, Math.min(75, init.stagePct + ((ev.clientY - sy) / Math.max(1, totalH)) * 100));
        setLayout((p: typeof DEFAULT_LAYOUT) => ({ ...p, stagePct: Math.round(pct) }));
      } else if (kind === 'pvw') {
        setLayout((p: typeof DEFAULT_LAYOUT) => ({ ...p, pvwH: Math.max(140, Math.min(420, init.pvwH + (ev.clientY - sy))) }));
      }
    };
    const onUp = () => { window.removeEventListener('mousemove', onMove); window.removeEventListener('mouseup', onUp); };
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
  };

  // ==================== HELPERS FOR INSPECTOR RENDERING ====================
  const renderColorSection = (c: ColorAdjust, setC: (next: ColorAdjust) => void) => (
    <div className="space-y-1.5">
      <ParamRow label="亮度" val={c.brightness} min={0} max={200} defVal={100} onChange={(v) => setC({ ...c, brightness: v })} />
      <ParamRow label="对比度" val={c.contrast} min={0} max={200} defVal={100} onChange={(v) => setC({ ...c, contrast: v })} />
      <ParamRow label="饱和度" val={c.saturation} min={0} max={200} defVal={100} onChange={(v) => setC({ ...c, saturation: v })} />
      <ParamRow label="伽马值" val={c.gamma} min={0.1} max={4.0} step={0.05} unit="" defVal={2.2} onChange={(v) => setC({ ...c, gamma: v })} />
      <ParamRow label="色温" val={c.temp} min={2000} max={10000} step={50} unit="K" defVal={6500} onChange={(v) => setC({ ...c, temp: v })} />
      <ParamRow label="R 红" val={c.r} min={0} max={255} step={1} unit="" defVal={255} onChange={(v) => setC({ ...c, r: v })} />
      <ParamRow label="G 绿" val={c.g} min={0} max={255} step={1} unit="" defVal={255} onChange={(v) => setC({ ...c, g: v })} />
      <ParamRow label="B 蓝" val={c.b} min={0} max={255} step={1} unit="" defVal={255} onChange={(v) => setC({ ...c, b: v })} />
      <ParamRow label="色相" val={c.hue} min={-180} max={180} unit="°" defVal={0} onChange={(v) => setC({ ...c, hue: v })} />
    </div>
  );

  const activeCue = cues[activeCueIdx];
  const cdRem = playState === 'stopped' || !activeCue ? 0 : Math.max(0, activeCue.duration - activeCue.elapsed);
  const videoLayerIndices = layers.map((l, i) => (l.kind !== 'audio' ? i : -1)).filter((i) => i !== -1);
  const audioLayerIndices = layers.map((l, i) => (l.kind === 'audio' ? i : -1)).filter((i) => i !== -1);
  const isMac = platform === 'darwin';
  const anyRightTabs = panels.inspector || panels.cuelist || panels.status;
  const anyRight = (!isMac && panels.preview) || anyRightTabs;

  const LAYER_PALETTE = ['#3898ec', '#34d399', '#a78bfa', '#f472b6', '#fb923c', '#2dd4bf', '#60a5fa', '#c084fc'];

  const createNewVideoLayer = (existing: LayerConfig[]): LayerConfig => {
    const vCount = existing.filter((x) => x.kind === 'video').length;
    const n = vCount + 1;
    return {
      ...createInitialLayers()[2],
      id: `l_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      name: `Layer ${n}`,
      color: LAYER_PALETTE[(n - 1) % LAYER_PALETTE.length],
      x: 0,
      y: 0
    };
  };

  const createNewLabelLayer = (existing: LayerConfig[]): LayerConfig => {
    const n = existing.filter((x) => x.kind === 'label').length + 1;
    return {
      ...createInitialLayers()[2],
      id: `lb_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      name: `标签 ${n}`,
      kind: 'label',
      color: '#facc15'
    };
  };

  const addVideoLayerSafe = () => {
    const vCount = layers.filter((x) => x.kind === 'video').length;
    if (isMac && vCount >= 8) {
      showToastMsg('macOS 版最多支持 8 个并发视频图层，以保证稳定不掉帧');
      return;
    }
    setLayers((prev) => [createNewVideoLayer(prev), ...prev]);
    setSelectedLayerIdx(0);
    setInspectorTarget('layer');
  };

  const addLabelLayerSafe = () => {
    setLayers((prev) => [createNewLabelLayer(prev), ...prev]);
    setSelectedLayerIdx(0);
    setSelectedCell({ layerIdx: 0, cueIdx: 0 });
    setInspectorTarget('labelCell');
  };

  const addAudioLayerSafe = () => {
    if (isMac && audioLayerIndices.length >= 2) {
      showToastMsg('macOS 版最多支持 2 个音频图层');
      return;
    }
    const n = audioLayerIndices.length + 1;
    setLayers((prev) => [...prev, { ...createInitialLayers()[3], id: `a_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`, name: `Audio ${n}` }]);
  };

  const insertLayerAt = (atIdx: number, kind: 'video' | 'label' | 'copied') => {
    if (kind === 'video') {
      const vCount = layers.filter((x) => x.kind === 'video').length;
      if (isMac && vCount >= 8) {
        showToastMsg('macOS 版最多支持 8 个并发视频图层，以保证稳定不掉帧');
        return;
      }
    }
    if (kind === 'copied' && !clipboardLayerRef.current) return;
    const clampedIdx = Math.max(0, Math.min(atIdx, layers.length));
    setLayers((prev) => {
      const cp = [...prev];
      const nl: LayerConfig = kind === 'copied'
        ? {
            ...clipboardLayerRef.current!,
            id: `${clipboardLayerRef.current!.kind === 'audio' ? 'a' : clipboardLayerRef.current!.kind === 'label' ? 'lb' : 'l'}_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
            name: `${clipboardLayerRef.current!.name} 副本`,
            feather: { ...clipboardLayerRef.current!.feather },
            keying: { ...clipboardLayerRef.current!.keying },
            elapsed: 0
          }
        : kind === 'label'
          ? createNewLabelLayer(prev)
          : createNewVideoLayer(prev);
      cp.splice(Math.max(0, Math.min(clampedIdx, cp.length)), 0, nl);
      return cp;
    });
    setSelectedLayerIdx(clampedIdx);
    if (kind === 'label') {
      setSelectedCell({ layerIdx: clampedIdx, cueIdx: selectedCell.cueIdx >= 0 ? selectedCell.cueIdx : 0 });
      setInspectorTarget('labelCell');
    } else {
      setInspectorTarget('layer');
    }
  };

  const focusStageOnLayer = (lIdx: number) => {
    const l = layers[lIdx];
    if (!l) return;
    setStageMode('layer');
    setSelectedLayerIdx(lIdx);
    setInspectorTarget(l.kind === 'label' ? 'labelCell' : 'layer');
    const sc = stageCanvasRef.current;
    if (sc && l.kind === 'video' && l.w > 0 && l.h > 0) {
      const r = sc.getBoundingClientRect();
      const s = camRef.current.scale;
      camRef.current.panX = r.width / 2 - (l.x + l.w / 2) * s;
      camRef.current.panY = r.height / 2 - (l.y + l.h / 2) * s;
    }
  };

  // Menu items (100% real 5-language I18n!)
  const menus: Array<{ label: string; items: Array<{ text?: string; shortcut?: string; divider?: boolean; checked?: boolean; fn?: () => void }> }> = [
    {
      label: tr(lang, 'menu.file'), items: [
        { text: tr(lang, 'file.new'), fn: () => { if (nativePortRef.current > 0) window.svpApi?.engineCmd?.({ cmd: 'stop' }); else pauseAllMediaPools(true); setPlayState('stopped'); setScreens([]); setLayers(createInitialLayers()); setPages([createInitialPage(1)]); setActivePageIdx(0); setActiveCueIdx(0); setSelectedCueIdx(0); setMediaFolders([]); setUserMedia([]); setProjectPath(null); setProjectName('未命名演出工程'); setPreview({ mode: 'idle', cueIdx: -1, layerIdx: -1, mediaId: '', locked: false, playing: true }); showToastMsg('已新建空白工程'); } },
        { text: tr(lang, 'file.open'), fn: handleOpenProject },
        { text: tr(lang, 'file.save'), shortcut: isMac ? '⌘S' : 'Ctrl+S', fn: () => handleSaveProject(false) },
        { text: tr(lang, 'file.export'), fn: () => handleSaveProject(true) },
        { divider: true },
        { text: tr(lang, 'file.import'), fn: () => handleImportMedia() },
        { text: tr(lang, 'file.importdir'), fn: () => handleImportFolder() },
        { divider: true },
        { text: tr(lang, 'file.close_save'), fn: () => handleCloseAndSaveProject() }
      ]
    },
    {
      label: tr(lang, 'menu.edit'), items: [
        { text: tr(lang, 'edit.undo'), shortcut: isMac ? '⌘Z' : 'Ctrl+Z', fn: performUndo },
        { text: tr(lang, 'edit.copy'), shortcut: isMac ? '⌘C' : 'Ctrl+C', fn: copySelection },
        { text: tr(lang, 'edit.paste'), shortcut: isMac ? '⌘V' : 'Ctrl+V', fn: pasteSelection }
      ]
    },
    {
      label: tr(lang, 'menu.view'), items: [
        { text: '时间码', checked: showTimecodeBar, fn: () => setShowTimecodeBar((prev) => {
          const next = !prev;
          if (next) {
            const tw = cdTrackRef.current?.clientWidth || 720;
            const CD_W = 352, TC_W = 304, GAP = 8;
            let nl = cdLeft;
            if (nl + CD_W + GAP + TC_W > tw) nl = 4;
            setCdLeft(nl);
            setTcLeft(Math.max(nl + CD_W + GAP, Math.min(Math.max(nl + CD_W + GAP, tw - TC_W - 4), nl + CD_W + 10)));
          }
          return next;
        }) },
        { divider: true },
        ...(!isMac ? [{ text: tr(lang, 'view.preview'), checked: panels.preview, fn: () => setPanels((p) => ({ ...p, preview: !p.preview })) }] : []),
        { text: tr(lang, 'view.inspector'), checked: panels.inspector, fn: () => setPanels((p) => ({ ...p, inspector: !p.inspector })) },
        { text: tr(lang, 'view.cuelist'), checked: panels.cuelist, fn: () => setPanels((p) => ({ ...p, cuelist: !p.cuelist })) },
        { text: tr(lang, 'view.status'), checked: panels.status, fn: () => setPanels((p) => ({ ...p, status: !p.status })) },
        { divider: true },
        { text: tr(lang, 'view.save_layout'), fn: () => { try { localStorage.setItem('svp_3_layout', JSON.stringify(layout)); } catch { /* ignore */ } showToastMsg('已保存当前窗口布局'); } },
        { text: tr(lang, 'view.reset_layout'), fn: () => { try { localStorage.removeItem('svp_3_layout'); } catch { /* ignore */ } setLayout(DEFAULT_LAYOUT); showToastMsg('已恢复默认窗口布局'); } }
      ]
    },
    {
      label: tr(lang, 'menu.stage'), items: [
        { text: '添加视频 Layer', fn: addVideoLayerSafe },
        { text: '添加 Audio 图层', fn: addAudioLayerSafe },
        { text: '添加屏幕', fn: () => addScreen() },
        { text: '添加 Cue', fn: () => insertCueAt(cues.length) }
      ]
    },
    {
      label: tr(lang, 'menu.play'), items: [
        { text: '播放 / 暂停', shortcut: 'Space', fn: () => triggerCue(activeCueIdx) },
        { text: '触发下一 Cue', fn: () => triggerCue((activeCueIdx + 1) % cues.length) },
        { text: '重置当前 Cue', fn: () => resetCue(activeCueIdx) },
        { text: '全部停止', fn: () => stopCue(activeCueIdx) }
      ]
    },
    {
      label: tr(lang, 'menu.timecode'), items: [
        { text: '外部时间码接收 (RX)', fn: () => { setTcMode('rx'); setShowTimecodeBar(true); } },
        { text: '随 CUE 发送时间码 (TX)', fn: () => { setTcMode('cue_tx'); setShowTimecodeBar(true); } },
        { text: '内部 LTC 发生器 (GEN)', fn: () => { setTcMode('gen_tx'); setShowTimecodeBar(true); } }
      ]
    },
    {
      label: tr(lang, 'menu.output'), items: [
        { text: tr(lang, 'out.enable'), shortcut: isMac ? '⌘⇧O' : 'Ctrl+Shift+O', fn: () => handleToggleOutputs(true) },
        { text: tr(lang, 'out.disable'), shortcut: isMac ? '⌘⌥O' : 'Ctrl+Alt+O', fn: () => handleToggleOutputs(false) },
        { divider: true },
        { text: tr(lang, 'out.cap_screen'), fn: handleExportScreenScreenshot },
        { text: tr(lang, 'out.cap_stage'), fn: handleExportStageScreenshot },
        { divider: true },
        { text: 'StarMap 本地桥接 (127.0.0.1:19420)', checked: bridgeEnabled, fn: () => handleToggleBridge() }
      ]
    },
    {
      label: tr(lang, 'menu.help'), items: [
        { text: tr(lang, 'help.prefs'), fn: () => { setPrefTab('general'); setModal('prefs'); } },
        { divider: true },
        { text: '关于 Stage Visual Player', fn: () => showToastMsg(`Stage Visual Player 3.0 (${isMac ? 'macOS' : 'Windows'}) · Native C++ Engine · Chen Xing`) }
      ]
    }
  ];

  const menuActionRef = useRef<(action: string) => void>(() => {});
  menuActionRef.current = (action: string) => {
    switch (action) {
      case 'file.new':
        if (nativePortRef.current > 0) window.svpApi?.engineCmd?.({ cmd: 'stop' });
        else pauseAllMediaPools(true);
        setPlayState('stopped'); setScreens([]); setLayers(createInitialLayers());
        setPages([createInitialPage(1)]); setActivePageIdx(0); setActiveCueIdx(0); setSelectedCueIdx(0);
        setMediaFolders([]); setUserMedia([]); setProjectPath(null); setProjectName('未命名演出工程');
        setPreview({ mode: 'idle', cueIdx: -1, layerIdx: -1, mediaId: '', locked: false, playing: true });
        showToastMsg('已新建空白工程');
        break;
      case 'file.open': handleOpenProject(); break;
      case 'file.save': handleSaveProject(false); break;
      case 'file.export': handleSaveProject(true); break;
      case 'file.import': handleImportMedia(); break;
      case 'file.importdir': handleImportFolder(); break;
      case 'file.close_save': handleCloseAndSaveProject(); break;
      case 'edit.undo': performUndo(); break;
      case 'edit.copy': copySelection(); break;
      case 'edit.paste': pasteSelection(); break;
      case 'view.timecode':
        setShowTimecodeBar((prev) => {
          const next = !prev;
          if (next) {
            const tw = cdTrackRef.current?.clientWidth || 720;
            const CD_W = 328, TC_W = 336, GAP = 8;
            let nl = cdLeft;
            if (nl + CD_W + GAP + TC_W > tw) nl = 4;
            setCdLeft(nl);
            setTcLeft(Math.max(nl + CD_W + GAP, Math.min(Math.max(nl + CD_W + GAP, tw - TC_W - 4), nl + CD_W + 10)));
          }
          return next;
        });
        break;
      case 'view.inspector': setPanels((p) => ({ ...p, inspector: !p.inspector })); break;
      case 'view.cuelist': setPanels((p) => ({ ...p, cuelist: !p.cuelist })); break;
      case 'view.status': setPanels((p) => ({ ...p, status: !p.status })); break;
      case 'view.save_layout':
        try { localStorage.setItem('svp_3_layout', JSON.stringify(layout)); } catch { /* ignore */ }
        showToastMsg('已保存当前窗口布局');
        break;
      case 'view.reset_layout':
        try { localStorage.removeItem('svp_3_layout'); } catch { /* ignore */ }
        setLayout(DEFAULT_LAYOUT);
        showToastMsg('已恢复默认窗口布局');
        break;
      case 'stage.add_video': addVideoLayerSafe(); break;
      case 'stage.add_label': {
        const n = layers.filter((x) => x.kind === 'label').length + 1;
        const nl: LayerConfig = { ...createInitialLayers()[0], id: `lb_${Date.now()}`, name: `标签 ${n}`, kind: 'label', color: '#facc15' };
        setLayers((p) => [nl, ...p]);
        setSelectedLayerIdx(0);
        setSelectedCell({ layerIdx: 0, cueIdx: 0 });
        setInspectorTarget('labelCell');
        break;
      }
      case 'stage.add_audio': addAudioLayerSafe(); break;
      case 'stage.add_screen': addScreen(); break;
      case 'stage.add_cue': insertCueAt(cues.length); break;
      case 'play.toggle': triggerCue(activeCueIdx); break;
      case 'play.next': triggerCue((activeCueIdx + 1) % cues.length); break;
      case 'play.reset': resetCue(activeCueIdx); break;
      case 'play.stop': stopCue(activeCueIdx); break;
      case 'tc.monitor': setTcMode('rx'); setShowTimecodeBar(true); break;
      case 'tc.ltc': setTcMode('cue_tx'); setShowTimecodeBar(true); break;
      case 'out.toggle': handleToggleOutputs(!outputsActive); break;
      case 'out.enable': handleToggleOutputs(true); break;
      case 'out.disable': handleToggleOutputs(false); break;
      case 'out.cap_screen': handleExportScreenScreenshot(); break;
      case 'out.cap_stage': handleExportStageScreenshot(); break;
      case 'out.bridge_toggle': handleToggleBridge(); break;
      case 'help.prefs': setPrefTab('general'); setModal('prefs'); break;
      case 'help.about': showToastMsg('Stage Visual Player 3.0 · Native C++ Engine · Chen Xing'); break;
    }
  };

  const handleToggleBridge = async () => {
    const next = !bridgeEnabled;
    const res = await window.svpApi?.setBridgeEnabled?.(next);
    const active = res ? res.enabled : next;
    setBridgeEnabled(active);
    showToastMsg(active ? 'StarMap 本地桥接已开启 (127.0.0.1:19420)' : 'StarMap 本地桥接已关闭');
  };

  useEffect(() => {
    window.svpApi?.syncBridgeLayout?.({
      projectName,
      screens: screens.map((s) => ({ id: s.id, name: s.name, x: s.x, y: s.y, w: s.w, h: s.h })),
      layers: layers.map((l) => ({ id: l.id, name: l.name, kind: l.kind, x: l.x, y: l.y, w: l.w, h: l.h }))
    });
  }, [projectName, screens, layers]);

  const bridgeImportRef = useRef<(item: { name: string; filePath: string }) => void>(() => {});
  bridgeImportRef.current = async (item) => {
    try {
      const res = await window.svpApi?.probeDroppedPaths([item.filePath]);
      if (res && res.files && res.files.length) {
        const added = buildMediaItems(res.files);
        if (added.length) {
          setUserMedia((prev) => [...added, ...prev]);
          enrichMediaMetadata(added);
          showToastMsg(`已从 StarMap 接收对位图：${item.name}`);
        }
      }
    } catch { /* ignore */ }
  };
  useEffect(() => {
    const unsub = window.svpApi?.onBridgeImportMedia?.((item) => bridgeImportRef.current(item));
    return () => { unsub?.(); };
  }, []);

  useEffect(() => {
    const unsub = window.svpApi?.onMenuAction?.((act) => menuActionRef.current(act));
    return () => { unsub?.(); };
  }, []);

  const addScreen = () => {
    const maxScreens = isMac ? 2 : 4;
    if (screens.length >= maxScreens) {
      showToastMsg(isMac ? 'macOS 版最多支持 2 路 4K 独立屏幕输出' : '最多支持 4 路 4K 独立屏幕输出');
      return;
    }
    const idx = screens.length + 1;
    const last = screens[screens.length - 1];
    const sc: ScreenConfig = {
      id: `s_${Date.now()}`,
      name: `Screen ${idx}`,
      x: last ? last.x + last.w : 0,
      y: 0,
      w: 1920,
      h: 1080,
      rotation: 0,
      ledPitch: 'manual',
      widthM: 6,
      heightM: 3,
      showGrid: false,
      gridW: 128,
      gridH: 128,
      displayId: null,
      outputLabel: '未指派',
      showLabel: true,
      showCoords: true,
      color: createDefaultColor()
    };
    setScreens((prev) => [...prev, sc]);
    setSelectedScreenIdx(screens.length);
    setStageMode('screen');
    setInspectorTarget('screen');
  };

  const reorderCues = (fromIdx: number, toIdx: number) => {
    if (fromIdx === toIdx || fromIdx < 0 || toIdx < 0 || fromIdx >= cues.length || toIdx >= cues.length) return;
    const activeId = cues[activeCueIdx]?.id;
    const selectedId = cues[selectedCueIdx]?.id;
    const next = [...cues];
    const [moved] = next.splice(fromIdx, 1);
    next.splice(toIdx, 0, moved);
    setCues(next);
    if (activeId) {
      const ni = next.findIndex((c) => c.id === activeId);
      if (ni >= 0) setActiveCueIdx(ni);
    }
    if (selectedId) {
      const si = next.findIndex((c) => c.id === selectedId);
      if (si >= 0) setSelectedCueIdx(si);
    }
  };

  const insertCueAt = (pos: number) => {
    const n = cues.length + 1;
    const nc: CueConfig = {
      id: `c_${Date.now()}`, title: `Cue ${String(n).padStart(2, '0')}`, name: '', section: '主演出',
      tc: '01:00:00:00', ltcEnabled: false, fadeIn: 0.5, fadeOut: 0.5, endAction: 'hold',
      jumpTargetCueId: cues[0]?.id || '', hotkey: '', midi: '未设置', duration: 60, elapsed: 0,
      mode: 'PLAY', color: CUE_PALETTE[(n - 1) % CUE_PALETTE.length], note: '', notes: []
    };
    setCues((prev) => { const cp = [...prev]; cp.splice(pos, 0, nc); return cp; });
    setSelectedCueIdx(pos); setInspectorTarget('cue');
  };

  const deleteCueAt = (cIdx: number) => {
    if (cues.length <= 1 || (playState === 'playing' && cIdx === activeCueIdx)) return;
    setCues((prev) => prev.filter((_, i) => i !== cIdx));
    setActiveCueIdx((a) => Math.min(a, cues.length - 2));
    setSelectedCueIdx((s) => Math.min(s, cues.length - 2));
  };

  const updateTestPatternParam = (mediaId: string, patch: Record<string, any>) => {
    setTestMedia((prev) => prev.map((m) => (m.id === mediaId ? { ...m, params: { ...(m.params || {}), ...patch } } : m)));
  };

  const renderTestPatternEditor = (m: MediaItem | null) => {
    if (!m?.pattern) return null;
    const p = m.params || {};
    if (m.pattern === 'grid') {
      return (
        <div className="p-2.5 rounded border space-y-2" style={{ background: 'var(--bg-surface)', borderColor: 'var(--border-subtle)' }}>
          <div className="text-[11px] font-semibold" style={{ color: 'var(--accent)' }}>十字线与安全框参数</div>
          <ParamRow label="安全框" val={p.safePct ?? 86} min={50} max={98} defVal={86} onChange={(v) => updateTestPatternParam(m.id, { safePct: v })} />
          <ParamRow label="线粗" val={p.lineWidth ?? 2} min={1} max={12} unit="px" defVal={2} onChange={(v) => updateTestPatternParam(m.id, { lineWidth: v })} />
          <ParamRow label="网格" val={p.gridStep ?? 128} min={32} max={256} step={16} unit="px" defVal={128} onChange={(v) => updateTestPatternParam(m.id, { gridStep: v })} />
          <div className="flex items-center justify-between"><span className="text-[11px]" style={{ color: 'var(--text-secondary)' }}>线条颜色</span><input type="color" value={p.lineColor || '#38bdf8'} onChange={(e) => updateTestPatternParam(m.id, { lineColor: e.target.value })} className="w-8 h-5 bg-transparent border-0" /></div>
        </div>
      );
    }
    if (m.pattern === 'solid') {
      return (
        <div className="p-2.5 rounded border space-y-2" style={{ background: 'var(--bg-surface)', borderColor: 'var(--border-subtle)' }}>
          <div className="text-[11px] font-semibold" style={{ color: 'var(--accent)' }}>纯色自定义</div>
          <div className="flex items-center justify-between">
            <span className="text-[11px]" style={{ color: 'var(--text-secondary)' }}>输出颜色</span>
            <div className="flex items-center gap-1.5">
              {['#ffffff', '#ff0000', '#00ff00', '#0000ff', '#808080', '#000000'].map((c) => (
                <button key={c} onClick={() => updateTestPatternParam(m.id, { color: c })} className="w-4 h-4 rounded-sm border border-white/30" style={{ background: c }} />
              ))}
              <input type="color" value={p.color || '#ffffff'} onChange={(e) => updateTestPatternParam(m.id, { color: e.target.value })} className="w-6 h-5 bg-transparent border-0" />
            </div>
          </div>
        </div>
      );
    }
    if (m.pattern === 'screenid') {
      return (
        <div className="p-2.5 rounded border space-y-2" style={{ background: 'var(--bg-surface)', borderColor: 'var(--border-subtle)' }}>
          <div className="text-[11px] font-semibold" style={{ color: 'var(--accent)' }}>屏幕编号参数</div>
          <div className="grid grid-cols-2 gap-1.5">
            <label className="block"><span className="text-[10px]" style={{ color: 'var(--text-muted)' }}>前缀</span><input value={p.prefix ?? 'SCREEN'} onChange={(e) => updateTestPatternParam(m.id, { prefix: e.target.value })} className="mt-0.5 w-full pro-input" /></label>
            <label className="block"><span className="text-[10px]" style={{ color: 'var(--text-muted)' }}>编号</span><input type="number" min={0} max={99} value={p.screenNum ?? 1} onChange={(e) => updateTestPatternParam(m.id, { screenNum: Number(e.target.value) })} className="mt-0.5 w-full pro-num" /></label>
          </div>
          <ParamRow label="字号" val={p.fontScale ?? 100} min={50} max={200} defVal={100} onChange={(v) => updateTestPatternParam(m.id, { fontScale: v })} />
        </div>
      );
    }
    if (m.pattern === 'grayscale') {
      return (
        <div className="p-2.5 rounded border space-y-2" style={{ background: 'var(--bg-surface)', borderColor: 'var(--border-subtle)' }}>
          <div className="text-[11px] font-semibold" style={{ color: 'var(--accent)' }}>灰阶参数</div>
          <ParamRow label="阶数" val={p.steps ?? 16} min={4} max={32} step={2} unit="级" defVal={16} onChange={(v) => updateTestPatternParam(m.id, { steps: v })} />
        </div>
      );
    }
    if (m.pattern === 'strobe') {
      return (
        <div className="p-2.5 rounded border space-y-2" style={{ background: 'var(--bg-surface)', borderColor: 'var(--border-subtle)' }}>
          <div className="text-[11px] font-semibold" style={{ color: 'var(--accent)' }}>频闪同步参数</div>
          <ParamRow label="频率" val={p.freq ?? 4} min={0.5} max={30} step={0.5} unit="Hz" defVal={4} onChange={(v) => updateTestPatternParam(m.id, { freq: v })} />
          <ParamRow label="占空比" val={p.duty ?? 50} min={10} max={90} step={5} defVal={50} onChange={(v) => updateTestPatternParam(m.id, { duty: v })} />
          <div className="flex items-center justify-between"><span className="text-[11px]" style={{ color: 'var(--text-secondary)' }}>闪光颜色</span><input type="color" value={p.color || '#ffffff'} onChange={(e) => updateTestPatternParam(m.id, { color: e.target.value })} className="w-8 h-5 bg-transparent border-0" /></div>
          <div className="flex items-center justify-between"><span className="text-[11px]" style={{ color: 'var(--text-secondary)' }}>底色</span><input type="color" value={p.bgColor || '#000000'} onChange={(e) => updateTestPatternParam(m.id, { bgColor: e.target.value })} className="w-8 h-5 bg-transparent border-0" /></div>
        </div>
      );
    }
    if (m.pattern === 'radar') {
      return (
        <div className="p-2.5 rounded border space-y-2" style={{ background: 'var(--bg-surface)', borderColor: 'var(--border-subtle)' }}>
          <div className="text-[11px] font-semibold" style={{ color: 'var(--accent)' }}>雷达扫描参数</div>
          <div className="flex items-center gap-2">
            <span className="w-12 text-[11px]" style={{ color: 'var(--text-secondary)' }}>模式</span>
            <select value={p.direction || 'sector'} onChange={(e) => updateTestPatternParam(m.id, { direction: e.target.value })} className="flex-1 pro-select">
              <option value="sector">扇形雷达 (360° 丝滑)</option>
              <option value="horizontal">横向平滑扫描</option>
              <option value="vertical">纵向平滑扫描</option>
              <option value="both">横纵双向同时扫描</option>
            </select>
          </div>
          <ParamRow label="速度" val={p.speed ?? 0.45} min={0.1} max={3.0} step={0.05} unit="×" defVal={0.45} onChange={(v) => updateTestPatternParam(m.id, { speed: v })} />
          <ParamRow label="尾迹" val={p.trail ?? 58} min={15} max={90} defVal={58} onChange={(v) => updateTestPatternParam(m.id, { trail: v })} />
          <div className="flex items-center justify-between"><span className="text-[11px]" style={{ color: 'var(--text-secondary)' }}>扫描颜色</span><input type="color" value={p.color || '#22d3ee'} onChange={(e) => updateTestPatternParam(m.id, { color: e.target.value })} className="w-8 h-5 bg-transparent border-0" /></div>
        </div>
      );
    }
    if (m.pattern === 'breathe') {
      const cols: string[] = p.colors || ['#0ea5e9', '#6366f1', '#ec4899'];
      return (
        <div className="p-2.5 rounded border space-y-2" style={{ background: 'var(--bg-surface)', borderColor: 'var(--border-subtle)' }}>
          <div className="flex items-center justify-between">
            <span className="text-[11px] font-semibold" style={{ color: 'var(--accent)' }}>动态呼吸渐变 ({cols.length} 色)</span>
            <div className="flex items-center gap-1">
              <button disabled={cols.length <= 3} onClick={() => updateTestPatternParam(m.id, { colors: cols.slice(0, -1) })} className="px-1.5 py-0.5 text-[10px] pro-btn disabled:opacity-40">-</button>
              <button disabled={cols.length >= 7} onClick={() => updateTestPatternParam(m.id, { colors: [...cols, '#a855f7'] })} className="px-1.5 py-0.5 text-[10px] pro-btn disabled:opacity-40">+ 颜色</button>
            </div>
          </div>
          <div className="flex items-center gap-1.5 flex-wrap">
            {cols.map((c, idx) => (
              <input key={idx} type="color" value={c} onChange={(e) => { const n = [...cols]; n[idx] = e.target.value; updateTestPatternParam(m.id, { colors: n }); }} className="w-7 h-6 rounded bg-transparent border border-white/20 cursor-pointer" />
            ))}
          </div>
          <ParamRow label="速度" val={p.speed ?? 0.35} min={0.1} max={2.0} step={0.05} unit="×" defVal={0.35} onChange={(v) => updateTestPatternParam(m.id, { speed: v })} />
          <ParamRow label="深度" val={p.depth ?? 22} min={0} max={50} defVal={22} onChange={(v) => updateTestPatternParam(m.id, { depth: v })} />
        </div>
      );
    }
    return null;
  };

  return (
    <div className="flex flex-col h-screen w-screen overflow-hidden" onClick={() => { setOpenMenu(null); setCdPopoverOpen(false); setTcPopoverOpen(false); setCtxMenu(null); }}>

      {/* ================= UNIFIED SINGLE CONSOLE HEADER (V3.1: 84px Win / 70px Mac, Menu Bar Down, 1:1 Matched Countdown + Timecode) ================= */}
      <header
        onDoubleClick={(e) => {
          const el = e.target as HTMLElement | null;
          if (el?.closest('button, input, select, .app-no-drag')) return;
          window.svpApi?.winMaximize();
        }}
        className={`${isMac ? 'h-[70px] pl-20 pr-3 items-center' : 'h-[84px] px-3 items-stretch'} shrink-0 border-b flex gap-3 relative z-40 app-drag`}
        style={{ background: 'linear-gradient(180deg, #141820 0%, #0b0d12 100%)', borderColor: '#282e3b' }}>

        {/* 1. LEFT ZONE: Brand (top) + Menu Bar (bottom) on Windows; Brand only on macOS */}
        <div className={`flex ${isMac ? 'items-center gap-2' : 'flex-col justify-between py-2'} shrink-0 z-10`}>
          <div className="flex items-center gap-2">
            <img src={logoImg} alt="SVP" className="w-[24px] h-[24px] rounded-md object-contain pointer-events-none shrink-0" />
            <span className="text-[14px] font-bold tracking-wide whitespace-nowrap" style={{ color: '#f8fafc' }}>Stage Visual Player</span>
            <span className="mono text-[10px] font-bold px-1.5 py-0.5 rounded border" style={{ background: 'rgba(56,152,236,0.16)', borderColor: 'rgba(56,152,236,0.32)', color: '#7dd3fc' }}>3.0</span>
            <button
              onClick={handleToggleBridge}
              title="StarMap 本地桥接 (127.0.0.1:19420) — 点击开启/关闭，供独立版 SVP StarMap Studio 读取布局与回传对位图"
              className="app-no-drag ml-1 px-2 py-0.5 rounded text-[11px] font-medium border transition-colors hover:brightness-110 whitespace-nowrap flex items-center gap-1.5"
              style={bridgeEnabled
                ? { background: 'rgba(16,185,129,0.14)', borderColor: 'rgba(16,185,129,0.42)', color: '#6ee7b7' }
                : { background: 'rgba(100,116,139,0.14)', borderColor: 'rgba(100,116,139,0.35)', color: '#94a3b8' }}>
              <span className="w-1.5 h-1.5 rounded-full" style={{ background: bridgeEnabled ? '#10b981' : '#64748b' }} />
              {bridgeEnabled ? 'StarMap 桥接' : '桥接已关'}
            </button>
          </div>

          {!isMac && (
            <nav className="flex items-center gap-0.5 -ml-1.5 relative app-no-drag">
              {menus.map((m) => (
                <div key={m.label} className="relative app-no-drag">
                  <button
                    onClick={(e) => { e.stopPropagation(); setOpenMenu(openMenu === m.label ? null : m.label); }}
                    onMouseEnter={() => { if (openMenu && openMenu !== m.label) setOpenMenu(m.label); }}
                    className="px-2 py-1 rounded text-[12px] font-medium transition-colors whitespace-nowrap"
                    style={openMenu === m.label ? { background: '#232a38', color: '#fff' } : { color: '#cbd5e1' }}>
                    {m.label}
                  </button>
                  {openMenu === m.label && (
                    <div className="app-no-drag absolute left-0 top-[30px] w-64 border rounded-md shadow-2xl py-1.5 z-50" style={{ background: 'var(--bg-panel)', borderColor: 'var(--border-strong)' }}>
                      {m.items.map((it, idx) => it.divider ? (
                        <div key={idx} className="my-1 border-t" style={{ borderColor: 'var(--border-subtle)' }} />
                      ) : (
                        <button key={idx} onClick={() => { setOpenMenu(null); it.fn?.(); }} className="w-full px-3 py-1.5 text-left flex items-center justify-between gap-3 text-[12.5px] hover:bg-sky-500/20">
                          <span className="flex items-center gap-2 min-w-0">
                            <span className="w-3.5 text-center shrink-0" style={{ color: 'var(--accent)' }}>{it.checked ? '✓' : ''}</span>
                            <span className="truncate">{it.text}</span>
                          </span>
                          {it.shortcut && <span className="mono text-[10.5px] shrink-0" style={{ color: 'var(--text-muted)' }}>{it.shortcut}</span>}
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              ))}
            </nav>
          )}
        </div>

        {/* Subtle Vertical Zone Separator */}
        <div className={`${isMac ? 'h-[44px]' : 'h-[56px]'} w-px self-center shrink-0`} style={{ background: 'linear-gradient(180deg, transparent 0%, #2b3242 20%, #2b3242 80%, transparent 100%)' }} />

        {/* 2. CENTER ZONE: Flex Flow right after Menus — Large Solo Countdown OR 1:1 Matched Countdown + 2-Row Timecode */}
        <div ref={cdTrackRef} className="flex-1 min-w-0 flex items-center justify-start gap-2.5 py-1.5 relative">
          {(() => {
            const tw = cdTrackW || cdTrackRef.current?.clientWidth || 720;
            const compact = showTimecodeBar && tw < 620;
            const ultraCompact = showTimecodeBar && tw < 500;

            let focusLayer: LayerConfig | null = null;
            let focusCue: CueConfig | null = null;
            let focusMedia: MediaItem | null = null;
            let focusCell: CellConfig | null = null;
            {
              // PRIORITY 1: Always follow whichever media cell the user clicked!
              const sl = layers[selectedCell.layerIdx];
              const scue = cues[selectedCell.cueIdx];
              if (sl && scue && sl.kind !== 'label') {
                const scell = cells[`${sl.id}_${scue.id}`];
                const sm = scell ? findMedia(scell.mediaId) : null;
                if (sm && scell) {
                  focusLayer = sl;
                  focusCue = scue;
                  focusMedia = sm;
                  focusCell = scell;
                }
              }
              // PRIORITY 2: If clicked cell is empty, fall back to the first currently playing layer
              if (!focusMedia && playState !== 'stopped') {
                for (let i = 0; i < layers.length; i++) {
                  const l = layers[i];
                  if (l.kind === 'label') continue;
                  const lcid = layerActiveCues[l.id];
                  if (!lcid) continue;
                  const c = cells[`${l.id}_${lcid}`];
                  const m = c ? findMedia(c.mediaId) : null;
                  const cq = cues.find((x) => x.id === lcid) || null;
                  if (m && c && cq) { focusLayer = l; focusCue = cq; focusMedia = m; focusCell = c; break; }
                }
              }
              // PRIORITY 3: Fall back to first media in activeCue
              if (!focusMedia && activeCue) {
                for (let i = 0; i < layers.length; i++) {
                  const l = layers[i];
                  if (l.kind === 'label') continue;
                  const c = getCell(i, activeCueIdx);
                  const m = c ? findMedia(c.mediaId) : null;
                  if (m && c) { focusLayer = l; focusCue = activeCue; focusMedia = m; focusCell = c; break; }
                }
              }
            }
            const isFocusLive = !!(focusLayer && focusCue && playState !== 'stopped' && layerActiveCues[focusLayer.id] === focusCue.id);
            const nInfo = focusLayer && nativePort > 0 ? nativeTelemetryRef.current.layers[focusLayer.id] : null;
            const useNativeT = isFocusLive && nInfo?.hasMedia && (!nInfo.cueId || nInfo.cueId === focusCue?.id);
            const rawElapsed = !isFocusLive ? 0 : (useNativeT ? nInfo!.t : (focusLayer?.elapsed ?? 0));
            const rawDur = (useNativeT && nInfo!.d > 0) ? nInfo!.d : (focusMedia?.duration || focusCue?.duration || 0);
            const trimIn = Math.max(0, focusCell?.inPoint || 0);
            const trimOut = (focusCell?.outPoint && focusCell.outPoint > trimIn + 0.1 && (rawDur <= 0 || focusCell.outPoint < rawDur)) ? focusCell.outPoint : rawDur;
            const focusDur = Math.max(0, trimOut - trimIn);
            const focusElapsed = !isFocusLive ? 0 : Math.max(0, Math.min(focusDur, rawElapsed - trimIn));
            const focusRem = Math.max(0, focusDur - focusElapsed);
            const focusPct = !isFocusLive || focusDur <= 0 ? 0 : Math.min(100, Math.max(0, (focusElapsed / focusDur) * 100));
            const fmtClock = (sec: number) => (sec >= 3600 ? fmtHMS(sec) : fmtMS(sec));

            return (
              <>
                {/* Card A: Countdown Module (Solo = Extra-Large 464×64; Dual = 1:1 Matched flex-1 max-w-[396px]×64) */}
                <div
                  className={`app-no-drag relative ${isMac ? 'h-[56px]' : 'h-[64px]'} ${showTimecodeBar ? 'flex-1 max-w-[396px] min-w-[235px] px-2.5 gap-2' : 'flex-[0_1_464px] min-w-[260px] px-3 gap-2.5'} rounded-[8px] flex items-center overflow-hidden`}
                  style={{
                    background: 'linear-gradient(180deg, #0e1219 0%, #07090e 100%)',
                    border: `1.5px solid ${cdColors.border}`,
                    boxShadow: 'inset 0 1px 0 rgba(255,255,255,0.06), 0 4px 14px rgba(0,0,0,0.62)'
                  }}>
                  {!ultraCompact && (
                    <div
                      className={`${compact ? 'w-[44px] h-[28px]' : (showTimecodeBar || isMac) ? 'w-[58px] h-[36px]' : 'w-[72px] h-[42px]'} rounded-[5px] bg-black border overflow-hidden shrink-0 relative flex items-center justify-center`}
                      style={{ borderColor: '#3d4558' }}>
                      {focusMedia?.type === 'audio' ? (
                        <span className="mono text-[10px] font-bold text-amber-300">{focusMedia.id === 'ta1' ? 'L / R' : '♪ AUDIO'}</span>
                      ) : focusMedia?.thumbUrl && !isFocusLive ? (
                        <img src={focusMedia.thumbUrl} alt="" className="w-full h-full object-cover" />
                      ) : (
                        <canvas ref={miniThumbRef} width={72} height={42} className="w-full h-full block" />
                      )}
                    </div>
                  )}

                  <div className="flex-1 min-w-[56px] overflow-hidden">
                    <div className={`${showTimecodeBar ? 'text-[12px]' : 'text-[13px]'} font-bold leading-tight truncate`} style={{ color: '#f8fafc' }}>
                      {focusMedia ? focusMedia.name : (playState === 'stopped' ? '未播放' : (activeCue?.name || activeCue?.title || '未播放'))}
                    </div>
                    <div className="text-[10.5px] mono leading-tight truncate mt-0.5" style={{ color: '#94a3b8' }}>
                      {focusLayer && focusCue ? `${focusCue.title} · ${focusLayer.name}` : (activeCue?.title || 'Cue 01')}
                    </div>
                  </div>

                  <div className="h-[36px] w-px shrink-0" style={{ background: '#2b3140' }} />

                  <div className="flex flex-col justify-center items-end shrink-0">
                    <div
                      ref={cdRemRef}
                      className={`mono ${compact ? 'text-[19px]' : showTimecodeBar ? 'text-[24px]' : isMac ? 'text-[25px]' : 'text-[29px]'} font-extrabold leading-none tracking-tight`}
                      style={{ color: !isFocusLive ? '#6e7482' : focusRem <= 5 ? cdColors.urgent : focusRem <= 10 ? cdColors.warn : cdColors.normal }}>
                      {isFocusLive ? `-${fmtClock(focusRem)}` : fmtClock(focusRem)}
                    </div>
                    <div ref={cdSubRef} className="mono text-[10.5px] leading-none mt-1" style={{ color: '#94a3b8' }}>
                      {fmtClock(focusElapsed)} / {fmtClock(focusDur)}
                    </div>
                  </div>

                  <div className={`${compact ? 'hidden' : 'flex'} items-end gap-[2.5px] ${(showTimecodeBar || isMac) ? 'h-[34px]' : 'h-[38px]'} shrink-0`}>
                    <div className="w-[4px] h-full rounded-sm overflow-hidden flex flex-col justify-end" style={{ background: '#1b202b' }}>
                      <div ref={cdMeterLRef} className="w-full" style={{ height: '0%', background: 'linear-gradient(0deg, #10b981 0%, #22c55e 65%, #facc15 88%, #ef4444 100%)' }} />
                    </div>
                    <div className="w-[4px] h-full rounded-sm overflow-hidden flex flex-col justify-end" style={{ background: '#1b202b' }}>
                      <div ref={cdMeterRRef} className="w-full" style={{ height: '0%', background: 'linear-gradient(0deg, #10b981 0%, #22c55e 65%, #facc15 88%, #ef4444 100%)' }} />
                    </div>
                  </div>

                  <button
                    onMouseDown={(e) => e.stopPropagation()}
                    onClick={(e) => { e.stopPropagation(); setCdPopoverOpen((o) => !o); setTcPopoverOpen(false); }}
                    className="w-[22px] h-[22px] rounded border flex items-center justify-center text-[11px] shrink-0 hover:text-white"
                    style={{ background: '#181d26', borderColor: '#2f3646', color: '#cbd5e1' }}>
                    ⚙
                  </button>

                  {/* Bottom 3.5px Live Progress Strip */}
                  <div className="absolute left-0 right-0 bottom-0 h-[3.5px]" style={{ background: 'rgba(255,255,255,0.06)' }}>
                    <div
                      ref={cdProgRef}
                      className="h-full transition-[width] duration-100"
                      style={{
                        width: `${focusPct}%`,
                        background: focusRem <= 5 && isFocusLive
                          ? '#ef4444'
                          : focusRem <= 10 && isFocusLive
                            ? '#f59e0b'
                            : 'linear-gradient(90deg, #3898ec 0%, #22c55e 100%)'
                      }}
                    />
                  </div>
                </div>

                {/* Card B: Matched 1:1 2-Row Timecode Module (100% Content Visible — NEVER Clipped!) */}
                {showTimecodeBar && (
                  <div
                    className={`app-no-drag relative ${isMac ? 'h-[56px] py-1 px-2' : 'h-[64px] py-1.5 px-2.5'} flex-1 max-w-[396px] min-w-[235px] rounded-[8px] flex flex-col justify-between overflow-hidden`}
                    style={{
                      background: 'linear-gradient(180deg, #0e1219 0%, #07090e 100%)',
                      border: `1.5px solid ${tcMode === 'rx' ? (tcRxLocked ? '#10b981' : '#374151') : '#d97706'}`,
                      boxShadow: 'inset 0 1px 0 rgba(255,255,255,0.05), 0 4px 14px rgba(0,0,0,0.58)'
                    }}>
                    {/* Row 1: All controls cleanly visible */}
                    <div className="flex items-center justify-between gap-1.5 w-full">
                      <div className="flex items-center gap-1.5 min-w-0">
                        <button
                          onClick={(e) => {
                            e.stopPropagation();
                            const order: TimecodeWorkMode[] = ['cue_tx', 'gen_tx', 'rx'];
                            setTcMode(order[(order.indexOf(tcMode) + 1) % order.length]);
                          }}
                          className="h-[20px] px-1.5 rounded text-[10px] font-bold shrink-0 border whitespace-nowrap flex items-center"
                          style={tcMode === 'rx'
                            ? { background: 'rgba(16,185,129,0.16)', borderColor: 'rgba(16,185,129,0.45)', color: '#34d399' }
                            : { background: 'rgba(245,158,11,0.16)', borderColor: 'rgba(245,158,11,0.45)', color: '#fbbf24' }}>
                          {tcMode === 'cue_tx' ? 'CUE发码' : tcMode === 'gen_tx' ? '手动发码' : '外部接收'}
                        </button>
                        <select
                          onClick={(e) => e.stopPropagation()}
                          value={tcFps}
                          onChange={(e) => setTcFps(e.target.value as TimecodeFpsMode)}
                          className="mono text-[10px] h-[20px] px-1 rounded border shrink-0"
                          style={{ background: '#141821', borderColor: '#2b3140', color: '#cbd5e1' }}>
                          <option value="23.976">23.976</option>
                          <option value="24">24fps</option>
                          <option value="25">25fps</option>
                          <option value="29.97df">29.97DF</option>
                          <option value="29.97ndf">29.97</option>
                          <option value="30">30fps</option>
                        </select>
                      </div>

                      <div className="flex items-center gap-1.5 shrink-0">
                        {tcMode !== 'rx' ? (
                          <button
                            onClick={(e) => { e.stopPropagation(); setTcTxPower((p) => !p); }}
                            className="h-[20px] px-2 rounded text-[10px] font-bold shrink-0 whitespace-nowrap"
                            style={tcTxPower ? { background: '#d97706', color: '#fff' } : { background: '#262a34', color: '#9ca3af' }}>
                            {tcTxPower ? '发码开' : '发码关'}
                          </button>
                        ) : (
                          <span className="h-[20px] px-2 rounded text-[10px] font-bold shrink-0 whitespace-nowrap flex items-center" style={tcRxLocked ? { background: 'rgba(16,185,129,0.2)', color: '#34d399' } : { background: '#262a34', color: '#9ca3af' }}>
                            {tcRxLocked ? '已锁定' : '未锁定'}
                          </span>
                        )}
                        <button
                          onClick={(e) => { e.stopPropagation(); setTcPopoverOpen((o) => !o); setCdPopoverOpen(false); }}
                          className="w-[20px] h-[20px] rounded border flex items-center justify-center text-[11px] shrink-0 hover:text-white"
                          style={{ background: '#181d26', borderColor: '#2f3646', color: '#cbd5e1' }}>
                          ⚙
                        </button>
                      </div>
                    </div>

                    {/* Row 2: Large Broadcast SMPTE Readout (Matches Countdown digit size!) */}
                    <div
                      className={`flex items-center justify-between gap-2 ${isMac ? 'h-[25px] px-2' : 'h-[30px] px-2.5'} rounded-[5px] border`}
                      style={{ background: '#040507', borderColor: '#232835' }}>
                      <div className="flex items-center gap-2 min-w-0">
                        <span ref={tcPulseRef} className="w-[7px] h-[7px] rounded-full shrink-0" style={{ background: '#475569' }} />
                        <span
                          ref={tcReadoutRef}
                          className={`mono ${ultraCompact ? 'text-[16px]' : compact ? 'text-[18px]' : isMac ? 'text-[19px]' : 'text-[22px]'} font-extrabold leading-none tracking-wider`}
                          style={{ color: tcMode === 'rx' ? '#34d399' : '#fbbf24' }}>
                          01:00:00:00
                        </span>
                      </div>
                      {!compact && (
                        <span className="mono text-[10px] font-bold shrink-0" style={{ color: '#64748b' }}>
                          {tcMode === 'rx' ? 'LTC · RX' : tcMode === 'cue_tx' ? 'LTC · TX' : 'LTC · GEN'}
                        </span>
                      )}
                    </div>
                  </div>
                )}

                {/* Floating Popovers anchored cleanly below Countdown / Timecode */}
                {cdPopoverOpen && (
                  <div
                    onClick={(e) => e.stopPropagation()}
                    onMouseDown={(e) => e.stopPropagation()}
                    className={`app-no-drag absolute left-0 ${isMac ? 'top-[64px]' : 'top-[76px]'} w-64 border rounded shadow-2xl p-3 z-50 space-y-2 text-xs`}
                    style={{ background: 'var(--bg-panel)', borderColor: 'var(--border-strong)' }}>
                    <div className="grid grid-cols-2 gap-1.5">
                      <label className="flex items-center justify-between px-2 py-1 border rounded" style={{ background: 'var(--bg-input)', borderColor: 'var(--border-subtle)' }}><span>正常</span><input type="color" value={cdColors.normal} onChange={(e) => setCdColors((p) => ({ ...p, normal: e.target.value }))} className="w-5 h-4 bg-transparent border-0" /></label>
                      <label className="flex items-center justify-between px-2 py-1 border rounded" style={{ background: 'var(--bg-input)', borderColor: 'var(--border-subtle)' }}><span>提醒</span><input type="color" value={cdColors.warn} onChange={(e) => setCdColors((p) => ({ ...p, warn: e.target.value }))} className="w-5 h-4 bg-transparent border-0" /></label>
                      <label className="flex items-center justify-between px-2 py-1 border rounded" style={{ background: 'var(--bg-input)', borderColor: 'var(--border-subtle)' }}><span>紧急</span><input type="color" value={cdColors.urgent} onChange={(e) => setCdColors((p) => ({ ...p, urgent: e.target.value }))} className="w-5 h-4 bg-transparent border-0" /></label>
                      <label className="flex items-center justify-between px-2 py-1 border rounded" style={{ background: 'var(--bg-input)', borderColor: 'var(--border-subtle)' }}><span>描边</span><input type="color" value={cdColors.border} onChange={(e) => setCdColors((p) => ({ ...p, border: e.target.value }))} className="w-5 h-4 bg-transparent border-0" /></label>
                    </div>
                    <button onClick={() => setCdColors({ normal: '#eceef2', warn: '#fbbf24', urgent: '#ef4444', border: '#d93870' })} className="w-full py-1 pro-btn text-[11px]">恢复默认配色</button>
                  </div>
                )}

                {showTimecodeBar && tcPopoverOpen && (
                  <div
                    onClick={(e) => e.stopPropagation()}
                    onMouseDown={(e) => e.stopPropagation()}
                    className={`app-no-drag absolute right-0 ${isMac ? 'top-[64px]' : 'top-[76px]'} w-[280px] border rounded shadow-2xl p-3 z-50 space-y-2.5 text-xs`}
                    style={{ background: 'var(--bg-panel)', borderColor: 'var(--border-strong)' }}>
                    <div className="flex items-center justify-between pb-1 border-b" style={{ borderColor: 'var(--border-subtle)' }}>
                      <span className="font-bold text-[11px]">时间码设置</span>
                      <button onClick={() => { setTcPopoverOpen(false); setShowTimecodeBar(false); }} className="text-[11px] px-1.5 py-0.5 rounded pro-btn">隐藏时间码栏</button>
                    </div>
                    <div className="grid grid-cols-3 gap-1">
                      {([['cue_tx', 'CUE发码'], ['gen_tx', '手动发码'], ['rx', '外部接收']] as const).map(([m, lbl]) => (
                        <button key={m} onClick={() => setTcMode(m)} className="py-1 rounded border text-[11px] font-semibold"
                          style={tcMode === m ? { background: m === 'rx' ? '#059669' : '#d97706', borderColor: 'transparent', color: '#fff' } : { borderColor: 'var(--border-subtle)', color: 'var(--text-secondary)' }}>
                          {lbl}
                        </button>
                      ))}
                    </div>

                    <div className="flex items-center justify-between gap-2">
                      <span className="text-[11px]" style={{ color: 'var(--text-secondary)' }}>帧率格式</span>
                      <select value={tcFps} onChange={(e) => setTcFps(e.target.value as TimecodeFpsMode)} className="pro-select mono w-32">
                        <option value="23.976">23.976 fps</option>
                        <option value="24">24 fps</option>
                        <option value="25">25 fps</option>
                        <option value="29.97df">29.97 DF</option>
                        <option value="29.97ndf">29.97 NDF</option>
                        <option value="30">30 fps</option>
                      </select>
                    </div>

                    {tcMode === 'gen_tx' && (
                      <div className="space-y-1.5 p-2 rounded border" style={{ background: 'var(--bg-surface)', borderColor: 'var(--border-subtle)' }}>
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-[11px]" style={{ color: 'var(--text-secondary)' }}>起始时码</span>
                          <input value={tcGenStart} onChange={(e) => setTcGenStart(e.target.value)} className="pro-input mono w-28 text-center" />
                        </div>
                        <div className="grid grid-cols-3 gap-1">
                          <button onClick={() => setTcGenRunning(true)} className="py-1 rounded text-[11px] font-semibold bg-emerald-600 text-white">▶ 发码</button>
                          <button onClick={() => setTcGenRunning(false)} className="py-1 rounded text-[11px] pro-btn">⏸ 暂停</button>
                          <button onClick={() => { ltcGenRef.current?.setTimecodeSeconds(parseTimecodeToSeconds(tcGenStart, tcFps)); }} className="py-1 rounded text-[11px] pro-btn">↺ 复位</button>
                        </div>
                      </div>
                    )}

                    {tcMode !== 'rx' ? (
                      <div className="space-y-2">
                        <label className="block space-y-1">
                          <span className="text-[11px]" style={{ color: 'var(--text-secondary)' }}>LTC 输出通道</span>
                          <select value={tcOutDeviceId} onChange={(e) => setTcOutDeviceId(e.target.value)} className="w-full pro-select">
                            <option value="">系统默认输出</option>
                            {webAudioOuts.map((d) => <option key={d.deviceId} value={d.deviceId}>{d.label}</option>)}
                          </select>
                        </label>
                        <label className="block space-y-1">
                          <span className="text-[11px]" style={{ color: 'var(--text-secondary)' }}>输出电平</span>
                          <select value={tcGainDb} onChange={(e) => setTcGainDb(Number(e.target.value))} className="w-full pro-select">
                            <option value={-6}>-6 dBFS</option>
                            <option value={-12}>-12 dBFS</option>
                            <option value={-18}>-18 dBFS</option>
                          </select>
                        </label>
                      </div>
                    ) : (
                      <label className="block space-y-1">
                        <span className="text-[11px]" style={{ color: 'var(--text-secondary)' }}>LTC 输入声卡</span>
                        <select value={tcInDeviceId} onChange={(e) => setTcInDeviceId(e.target.value)} className="w-full pro-select">
                          <option value="">系统默认输入</option>
                          {webAudioIns.map((d) => <option key={d.deviceId} value={d.deviceId}>{d.label}</option>)}
                        </select>
                      </label>
                    )}
                  </div>
                )}
              </>
            );
          })()}
        </div>

        {/* 3. RIGHT ZONE: Existing Master Console Style + Top-Right Backup & Window Buttons */}
        <div className={`flex ${isMac ? 'flex-row items-center gap-2' : 'flex-col justify-between items-end py-1 gap-1'} shrink-0 z-10 app-no-drag`}>
          {/* Top-right utility strip (主备联机 + Windows 窗口控制三键) */}
          <div className="flex items-center gap-2 h-[20px]">
            <button
              onClick={() => setModal('backup')}
              className="h-[20px] px-2 rounded border text-[10.5px] font-semibold flex items-center gap-1.5 transition-colors hover:text-white whitespace-nowrap"
              style={{ background: '#151922', borderColor: '#2f3646', color: '#cbd5e1' }}>
              <span className="w-1.5 h-1.5 rounded-full" style={{ background: backupRole === 'off' ? 'var(--text-muted)' : 'var(--ok)' }} />
              <span>主备联机</span>
            </button>
            {!isMac && (
              <div className="flex items-center gap-0.5 pl-1.5 border-l" style={{ borderColor: '#242936', color: '#94a3b8' }}>
                <button onClick={() => window.svpApi?.winMinimize()} className="w-6 h-[20px] flex items-center justify-center rounded hover:bg-white/10 hover:text-white text-[11px]">—</button>
                <button onClick={() => window.svpApi?.winMaximize()} className="w-6 h-[20px] flex items-center justify-center rounded hover:bg-white/10 hover:text-white text-[11px]">□</button>
                <button onClick={() => setQuitModalOpen(true)} className="w-6 h-[20px] flex items-center justify-center rounded hover:bg-red-600 hover:text-white text-[11px]">✕</button>
              </div>
            )}
          </div>

          {/* Bottom-right Existing Master Rack + HOLD / BLACKOUT / 演出锁 */}
          <div className="flex items-center gap-1.5">
            <div
              className="h-[50px] px-2.5 rounded-[7px] border flex items-center gap-2"
              style={{
                background: 'linear-gradient(180deg, #161a22 0%, #101319 100%)',
                borderColor: '#2d3342',
                boxShadow: 'inset 0 1px 0 rgba(255,255,255,0.07), 0 2px 8px rgba(0,0,0,0.45)'
              }}>
              <span
                className="mono text-[9px] font-extrabold tracking-[1.4px] pr-1.5 border-r h-[34px] flex items-center justify-center select-none"
                style={{ writingMode: 'vertical-rl', color: '#22c55e', borderColor: '#282e3b' }}>
                MASTER
              </span>

              <div className="flex flex-col justify-center gap-1">
                <div className="flex items-center gap-1.5">
                  <span className="flex items-center gap-1 w-[46px] text-[11px] font-bold shrink-0" style={{ color: '#cbd5e1' }}>
                    <svg viewBox="0 0 24 24" className="w-[13px] h-[13px] shrink-0" fill="none" stroke="#fbbf24" strokeWidth="2.2" strokeLinecap="round">
                      <circle cx="12" cy="12" r="4" />
                      <path d="M12 2v2M12 20v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M2 12h2M20 12h2M4.93 19.07l1.41-1.41M17.66 6.34l1.41-1.41" />
                    </svg>
                    <span>亮度</span>
                  </span>
                  <input
                    type="range"
                    min={0}
                    max={100}
                    value={masterBrightness}
                    onChange={(e) => setMasterBrightness(Number(e.target.value))}
                    className="console-slider dim"
                    style={{ background: `linear-gradient(90deg, #f59e0b 0%, #f59e0b ${masterBrightness}%, #080a0e ${masterBrightness}%)` }}
                  />
                  <span className="mono text-[11px] font-bold w-[34px] text-right" style={{ color: '#f1f5f9' }}>{masterBrightness}%</span>
                </div>

                <div className="flex items-center gap-1.5">
                  <span className="flex items-center gap-1 w-[46px] text-[11px] font-bold shrink-0" style={{ color: '#cbd5e1' }}>
                    <svg viewBox="0 0 24 24" className="w-[13px] h-[13px] shrink-0" fill="none" stroke="#34d399" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
                      <polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5" />
                      <path d="M15.54 8.46a5 5 0 0 1 0 7.07M19.07 4.93a10 10 0 0 1 0 14.14" />
                    </svg>
                    <span>音量</span>
                  </span>
                  <input
                    type="range"
                    min={0}
                    max={100}
                    value={masterVolume}
                    onChange={(e) => setMasterVolume(Number(e.target.value))}
                    className="console-slider vol"
                    style={{ background: `linear-gradient(90deg, #10b981 0%, #10b981 ${masterVolume}%, #080a0e ${masterVolume}%)` }}
                  />
                  <span className="mono text-[11px] font-bold w-[34px] text-right" style={{ color: '#f1f5f9' }}>{masterVolume}%</span>
                </div>
              </div>
            </div>

            <button
              onClick={() => setHold((h) => !h)}
              className="h-[50px] min-w-[72px] px-2.5 rounded-[7px] flex flex-col items-center justify-center gap-0.5 transition-all"
              style={hold
                ? {
                    background: 'linear-gradient(180deg, #eab308 0%, #ca8a04 100%)',
                    border: '1.5px solid #fef08a',
                    color: '#09090b',
                    boxShadow: '0 0 16px rgba(234, 179, 8, 0.55)'
                  }
                : {
                    background: 'linear-gradient(180deg, #212632 0%, #151922 100%)',
                    border: '1.5px solid rgba(234, 179, 8, 0.42)',
                    boxShadow: 'inset 0 1px 0 rgba(255,255,255,0.12), inset 0 -2px 0 rgba(0,0,0,0.55), 0 3px 8px rgba(0,0,0,0.55)'
                  }}>
              <span className="text-[11.5px] font-extrabold tracking-wide leading-none" style={{ color: hold ? '#09090b' : '#fde047' }}>⏸ HOLD</span>
              <span className="text-[10px] font-semibold leading-none mt-0.5" style={{ color: hold ? '#09090b' : '#94a3b8' }}>冻结输出</span>
            </button>

            <button
              onClick={() => setBlackout((b) => !b)}
              className="h-[50px] min-w-[84px] px-2.5 rounded-[7px] flex flex-col items-center justify-center gap-0.5 transition-all"
              style={blackout
                ? {
                    background: 'linear-gradient(180deg, #ef4444 0%, #b91c1c 100%)',
                    border: '1.5px solid #fecaca',
                    color: '#fff',
                    boxShadow: '0 0 18px rgba(239, 68, 68, 0.6)'
                  }
                : {
                    background: 'linear-gradient(180deg, #212632 0%, #151922 100%)',
                    border: '1.5px solid rgba(239, 68, 68, 0.45)',
                    boxShadow: 'inset 0 1px 0 rgba(255,255,255,0.12), inset 0 -2px 0 rgba(0,0,0,0.55), 0 3px 8px rgba(0,0,0,0.55)'
                  }}>
              <span className="text-[11.5px] font-extrabold tracking-wide leading-none" style={{ color: blackout ? '#fff' : '#fca5a5' }}>■ BLACKOUT</span>
              <span className="text-[10px] font-semibold leading-none mt-0.5" style={{ color: blackout ? '#fff' : '#94a3b8' }}>黑场输出</span>
            </button>

            <button
              onClick={() => setShowLock((l) => !l)}
              className="h-[50px] min-w-[52px] px-2 rounded-[7px] border flex flex-col items-center justify-center gap-0.5 text-[10px] font-bold transition-colors"
              style={showLock
                ? { background: 'rgba(234, 179, 8, 0.16)', borderColor: '#eab308', color: '#fde047' }
                : { background: 'linear-gradient(180deg, #1b1f29 0%, #13161e 100%)', borderColor: '#303746', color: '#cbd5e1' }}>
              <span className="text-[13px] leading-none">{showLock ? '🔒' : '🔓'}</span>
              <span className="leading-none mt-0.5">{showLock ? '已锁定' : '演出锁'}</span>
            </button>
          </div>
        </div>
      </header>

      {/* RESIZABLE 4-PANEL WORKSPACE */}
      <div className="flex-1 flex min-h-0 overflow-hidden p-1" style={{ background: 'var(--bg-app)' }}>

        {/* LEFT: MEDIA LIBRARY (STYLE E, OS DRAG-DROP FILES & FOLDERS) */}
        <aside
          onDragOver={(e) => {
            if (e.dataTransfer.types.includes('Files')) {
              e.preventDefault();
              setMediaDragOver(true);
            }
          }}
          onDragLeave={() => setMediaDragOver(false)}
          onDrop={(e) => handleDropFilesToMedia(e)}
          style={{ width: layout.leftW, borderColor: mediaDragOver ? 'var(--accent)' : undefined }}
          className="shrink-0 rounded border flex flex-col min-h-0 overflow-hidden transition-colors ma3-panel-media">
          <div className="h-8 px-2.5 border-b flex items-center relative" style={{ background: 'var(--media-header)', borderColor: 'var(--media-border)' }}>
            <div className="absolute top-0 left-0 right-0 h-[2px]" style={{ background: 'linear-gradient(90deg, #38bdf8, transparent 65%)' }} />
            <span className="text-[11.5px] font-bold px-2 h-full flex items-center shrink-0" style={{ color: 'var(--text-primary)' }}>媒体库</span>
          </div>
          <div className="p-2 border-b space-y-1.5" style={{ borderColor: 'var(--media-border)' }}>
            <input type="text" placeholder="搜索素材…" value={mediaSearch} onChange={(e) => setMediaSearch(e.target.value)} className="w-full pro-input" />
            <div className="grid grid-cols-4 gap-1">
              {(['all', 'video', 'image', 'audio'] as const).map((f) => (
                <button key={f} onClick={() => setMediaFilter(f)} className="py-1 rounded text-[11px]"
                  style={mediaFilter === f ? { background: 'var(--accent-solid)', color: '#fff' } : { background: 'var(--bg-surface)', color: 'var(--text-secondary)' }}>
                  {f === 'all' ? '全部' : f === 'video' ? '视频' : f === 'image' ? '图片' : '音频'}
                </button>
              ))}
            </div>
          </div>
          <div className="flex-1 overflow-y-auto p-2 space-y-2" onContextMenu={(e) => { e.preventDefault(); setCtxMenu({ kind: 'mediaBlank', x: e.clientX, y: e.clientY }); }}>
            {(() => {
              const renderImportedCard = (m: MediaItem) => {
                const isPvw = preview.mode === 'media' && preview.mediaId === m.id;
                const fmt = m.format || (m.name.split('.').pop() || '').toUpperCase();
                const isDxv = /^DXV/i.test(m.codec || '');
                const isHap = /^HAP/i.test(m.codec || '');
                const audioInfo = m.type === 'image'
                  ? '图片'
                  : m.hasAudio === false
                    ? '无音频'
                    : m.audioCodec
                      ? `${m.audioCodec}${m.audioBitrateKbps ? ` ${fmtBitrate(m.audioBitrateKbps)}` : ''}`
                      : (m.type === 'audio' ? `${m.codec}${m.audioBitrateKbps ? ` ${fmtBitrate(m.audioBitrateKbps)}` : ''}` : '含音频');
                return (
                  <div key={m.id} id={`media_card_${m.id}`} draggable
                    onDragStart={(e) => e.dataTransfer.setData('text/svp-media-id', m.id)}
                    onClick={(e) => {
                      if (e.ctrlKey || e.metaKey) setSelectedMediaIds((prev) => { const n = new Set(prev); if (n.has(m.id)) n.delete(m.id); else n.add(m.id); return n; });
                      else setSelectedMediaIds(new Set([m.id]));
                      setSelectedMediaId(m.id);
                    }}
                    onContextMenu={(e) => { e.preventDefault(); e.stopPropagation(); setSelectedMediaId(m.id); setSelectedMediaIds(new Set([m.id])); setCtxMenu({ kind: 'media', id: m.id, x: e.clientX, y: e.clientY }); }}
                    className={`media-card ${selectedMediaIds.has(m.id) ? 'selected' : ''} ${flashMediaId === m.id ? 'flash-locate' : ''}`}>
                    {/* Clean unobstructed thumbnail (Option A) */}
                    <div className="w-[60px] h-[42px] rounded shrink-0 flex items-center justify-center border relative overflow-hidden" style={{ background: m.type === 'audio' ? 'linear-gradient(135deg,#b45309,#1c1408)' : `linear-gradient(135deg,${m.colorA || '#0284c7'},${m.colorB || '#0f172a'})`, borderColor: 'rgba(255,255,255,0.12)' }}>
                      {m.thumbUrl && <img src={m.thumbUrl} alt="" className="w-full h-full object-cover" />}
                      {m.decoding && (
                        <span className="absolute inset-0 bg-black/70 flex items-center justify-center mono text-[8px] font-bold text-amber-300">解码中</span>
                      )}
                    </div>
                    <div className="min-w-0 flex-1 flex flex-col justify-between gap-0.5">
                      <div className="flex items-center justify-between gap-1">
                        <span className="text-[11.5px] font-semibold truncate" style={{ color: 'var(--text-primary)' }} title={m.name}>{m.name}</span>
                        {!isMac && (
                          <button
                            onClick={(e) => {
                              e.stopPropagation();
                              setPreview((p) => (p.mode === 'media' && p.mediaId === m.id ? { ...p, mode: 'idle', mediaId: '' } : { ...p, mode: 'media', mediaId: m.id, layerIdx: -1, cueIdx: -1 }));
                            }}
                            className="text-[11px] px-1 rounded hover:bg-white/10 shrink-0"
                            style={{ color: isPvw ? 'var(--accent)' : 'var(--text-muted)' }}
                            title="预监此素材">👁</button>
                        )}
                      </div>
                      <div className="mono text-[9.5px] flex items-center gap-1.5 flex-wrap leading-tight" style={{ color: 'var(--text-secondary)' }}>
                        {m.type !== 'audio' && <span>{m.res}</span>}
                        {m.codec && (
                          <span className="px-1 rounded text-[8.5px] font-bold" style={{
                            background: isDxv ? 'rgba(251,146,60,0.2)' : isHap ? 'rgba(56,189,248,0.2)' : 'rgba(148,163,184,0.18)',
                            color: isDxv ? '#fb923c' : isHap ? '#38bdf8' : '#cbd5e1'
                          }}>{m.codec}</span>
                        )}
                        {fmt && <span style={{ color: 'var(--text-muted)' }}>{fmt}</span>}
                        <span className="ml-auto font-semibold" style={{ color: 'var(--text-primary)' }}>{m.duration > 0 ? fmtMS(m.duration) : '静帧'}</span>
                      </div>
                      <div className="mono text-[9px] truncate leading-tight" style={{ color: 'var(--text-muted)' }}>
                        {fmtFileSize(m.sizeBytes)}
                        {m.type === 'video' && m.videoBitrateKbps ? ` · ${fmtBitrate(m.videoBitrateKbps)}` : ''}
                        {` · ${audioInfo}`}
                      </div>
                    </div>
                  </div>
                );
              };

              const rootItems = userMedia.filter((m) => !m.folderId && (mediaFilter === 'all' || m.type === mediaFilter) && (!mediaSearch || m.name.toLowerCase().includes(mediaSearch.toLowerCase())));
              return (
                <>
                  {rootItems.length > 0 && (
                    <div className="space-y-1.5">
                      {rootItems.map(renderImportedCard)}
                    </div>
                  )}
                  {mediaFolders.map((fl) => {
                    const items = userMedia.filter((m) => m.folderId === fl.id && (mediaFilter === 'all' || m.type === mediaFilter) && (!mediaSearch || m.name.toLowerCase().includes(mediaSearch.toLowerCase())));
                    return (
                      <div key={fl.id} className="space-y-1.5"
                        onDragOver={(e) => { if (e.dataTransfer.types.includes('Files')) { e.preventDefault(); e.stopPropagation(); } }}
                        onDrop={(e) => handleDropFilesToMedia(e, fl.id)}>
                        <div
                          onClick={() => setMediaFolders((p) => p.map((x) => (x.id === fl.id ? { ...x, open: !x.open } : x)))}
                          onContextMenu={(e) => { e.preventDefault(); e.stopPropagation(); setCtxMenu({ kind: 'folder', id: fl.id, x: e.clientX, y: e.clientY }); }}
                          className="px-2 py-1 rounded flex items-center justify-between cursor-pointer hover:bg-white/5 text-[11px] font-semibold" style={{ color: 'var(--text-secondary)' }}>
                          <span className="truncate">{fl.open ? '▾' : '▸'} {fl.name}</span>
                          <span className="mono text-[10px] shrink-0" style={{ color: 'var(--text-muted)' }}>{items.length}</span>
                        </div>
                        {fl.open && (
                          <div className="space-y-1.5 pl-1">
                            {items.map(renderImportedCard)}
                          </div>
                        )}
                      </div>
                    );
                  })}
                </>
              );
            })()}

            {/* Built-in Test Media (ZERO '测试图' badge!) */}
            <div className={`space-y-1.5 ${(mediaFolders.length > 0 || userMedia.length > 0) ? 'pt-1 border-t' : ''}`} style={{ borderColor: 'var(--border-subtle)' }}>
              <div onClick={() => setTestOpen((o) => !o)} className="px-2 py-1 rounded flex items-center justify-between cursor-pointer hover:bg-white/5 text-[11px] font-semibold" style={{ color: 'var(--text-secondary)' }}>
                <span>{testOpen ? '▾' : '▸'} 内置测试素材</span>
                <span className="mono text-[10px]" style={{ color: 'var(--text-muted)' }}>{testMedia.length}</span>
              </div>
              {testOpen && (
                <div className="space-y-1.5 pl-1">
                  {testMedia.filter((m) => (mediaFilter === 'all' || m.type === mediaFilter) && (!mediaSearch || m.name.toLowerCase().includes(mediaSearch.toLowerCase()))).map((m) => {
                    let bg = '#0b0d11';
                    if (m.pattern === 'solid') bg = m.params?.color || '#ffffff';
                    else if (m.pattern === 'grayscale') bg = 'linear-gradient(90deg,#000,#fff)';
                    else if (m.pattern === 'bars') bg = 'linear-gradient(90deg,#ccc 14%,#cc0 28%,#0cc 42%,#0c0 56%,#c0c 70%,#c00 84%,#00c 100%)';
                    else if (m.pattern === 'strobe') bg = 'linear-gradient(135deg,#fff 50%,#09090b 50%)';
                    else if (m.pattern === 'radar') bg = 'radial-gradient(circle, rgba(34,211,238,0.45) 0%, #07090d 72%)';
                    else if (m.pattern === 'breathe') bg = `linear-gradient(135deg, ${(m.params?.colors || ['#0ea5e9', '#6366f1', '#ec4899']).join(', ')})`;
                    else if (m.type === 'audio') bg = 'linear-gradient(135deg,#b45309,#1c1408)';
                    const isPvw = preview.mode === 'media' && preview.mediaId === m.id;
                    return (
                      <div key={m.id} id={`media_card_${m.id}`} draggable
                        onDragStart={(e) => e.dataTransfer.setData('text/svp-media-id', m.id)}
                        onClick={() => {
                          setSelectedMediaId(m.id); setSelectedMediaIds(new Set([m.id]));
                          setInspectorTarget('testmedia');
                        }}
                        className={`media-card ${selectedMediaId === m.id ? 'selected' : ''}`}>
                        <div className="w-12 h-8 rounded shrink-0 flex items-center justify-center border" style={{ background: bg, borderColor: 'rgba(255,255,255,0.14)' }}>
                          {m.pattern === 'screenid' && <span className="mono text-[10px] font-bold text-white">{String(m.params?.screenNum ?? 1).padStart(2, '0')}</span>}
                          {m.type === 'audio' && <span className="mono text-[10px] font-bold text-amber-200">{m.id === 'ta1' ? 'L/R' : '♪ WAV'}</span>}
                        </div>
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center justify-between gap-1">
                            <span className="text-[11px] font-medium truncate">{m.name}</span>
                            {!isMac && (
                              <button
                                onClick={(e) => {
                                  e.stopPropagation();
                                  setPreview((p) => (p.mode === 'media' && p.mediaId === m.id ? { ...p, mode: 'idle', mediaId: '' } : { ...p, mode: 'media', mediaId: m.id, layerIdx: -1, cueIdx: -1 }));
                                }}
                                className="text-[11px] px-1 rounded hover:bg-white/10 shrink-0"
                                style={{ color: isPvw ? 'var(--accent)' : 'var(--text-muted)' }}
                                title="预监此素材">👁</button>
                            )}
                          </div>
                          <div className="mono text-[9px] flex justify-between mt-0.5" style={{ color: 'var(--text-muted)' }}>
                            <span>{m.res}</span><span>{m.duration > 0 ? fmtMS(m.duration) : '静帧'}</span>
                          </div>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          </div>
        </aside>

        <div onMouseDown={(e) => startSplitter('left', e)} className="splitter-v" />

        {/* CENTER: STAGE PREVIEW (PURE 2D) + RUN SHOW */}
        <main id="centerColumn" className="flex-1 flex flex-col min-w-[360px] min-h-0">
          <section style={{ height: `${layout.stagePct}%` }} className="min-h-[180px] rounded border flex flex-col overflow-hidden shrink-0 ma3-panel-stage">
            <div className="h-10 px-3 border-b flex items-center justify-between gap-3" style={{ background: 'var(--stage-header)', borderColor: 'var(--stage-border)' }}>
              <div className="flex items-center gap-3">
                <span className="text-[13px] font-bold px-2.5 h-full flex items-center panel-tab-active">舞台预览</span>
                <div className="flex items-center gap-2 border rounded p-1" style={{ background: 'var(--bg-input)', borderColor: 'var(--border-subtle)' }}>
                  <button onClick={() => setStageMode('screen')} className="px-3.5 py-1 rounded text-[13px] font-semibold" style={stageMode === 'screen' ? { background: 'var(--warn)', color: '#000' } : { color: 'var(--text-secondary)' }}>屏幕</button>
                  <button onClick={() => setStageMode('layer')} className="px-3.5 py-1 rounded text-[13px] font-semibold" style={stageMode === 'layer' ? { background: 'var(--accent-solid)', color: '#fff' } : { color: 'var(--text-secondary)' }}>Layer</button>
                </div>
                <button onClick={addScreen} className="px-3 py-1 text-[13px] font-semibold pro-btn">+ 屏幕</button>
                {screens.length > 0 && (
                  <button onClick={() => deleteScreenByIdx(selectedScreenIdx)} className="px-2.5 py-1 text-[12px] font-semibold pro-btn text-rose-400 hover:text-rose-300">- 删除屏幕</button>
                )}
              </div>
              <div className="flex items-center gap-2">
                {stageMode === 'screen' && (
                  <button onClick={() => setScreenLocked((l) => !l)} className="px-2 py-0.5 text-[10px] pro-btn">{screenLocked ? '屏幕已锁定' : '屏幕可编辑'}</button>
                )}
                <label className="flex items-center gap-1 text-[11px] cursor-pointer" style={{ color: 'var(--text-secondary)' }}>
                  <input type="checkbox" checked={snapEnabled} onChange={(e) => setSnapEnabled(e.target.checked)} className="accent-sky-400" />
                  <span>吸附</span>
                </label>
                <div className="flex items-center border rounded text-[11px]" style={{ background: 'var(--bg-input)', borderColor: 'var(--border-subtle)' }}>
                  <span className="px-2 mono" style={{ color: 'var(--text-secondary)' }}>{zoomLabel}</span>
                  <button onClick={() => zoomStageBy(0.85)} className="px-1.5 py-0.5 border-l" style={{ borderColor: 'var(--border-subtle)' }}>-</button>
                  <button onClick={() => zoomStageBy(1.18)} className="px-1.5 py-0.5 border-l" style={{ borderColor: 'var(--border-subtle)' }}>+</button>
                  <button onClick={resetStageCamera} className="px-2 py-0.5 border-l" style={{ borderColor: 'var(--border-subtle)' }}>回到原点</button>
                </div>
              </div>
            </div>

            <div className="flex-1 flex min-h-0 overflow-hidden">
              <div className="flex-1 stage-grid relative overflow-hidden">
                <canvas
                  ref={stageCanvasRef}
                  onMouseDown={handleStageMouseDown}
                  onWheel={(e) => { const r = e.currentTarget.getBoundingClientRect(); zoomStageBy(e.deltaY < 0 ? 1.12 : 0.89, e.clientX - r.left, e.clientY - r.top); }}
                  onContextMenu={(e) => {
                    e.preventDefault(); e.stopPropagation();
                    setCtxMenu({ kind: 'stageScreen', sIdx: selectedScreenIdx, lIdx: selectedLayerIdx, x: e.clientX, y: e.clientY });
                  }}
                  className="w-full h-full block"
                />
                <div ref={stageBadgeRef} className="absolute top-2 left-2.5 px-2 py-0.5 rounded text-[10px] mono pointer-events-none border" style={{ background: 'rgba(16,17,20,0.85)', borderColor: 'var(--border-strong)', color: 'var(--text-primary)' }} />
              </div>

              {/* PRO DIGITAL 0..-60 dBFS SMOOTH GRADIENT VU METER (PK/CL LEDs, NO PEAK HOLD LINE) */}
              <div className="w-[74px] shrink-0 border-l flex flex-col py-2 px-1.5" style={{ background: '#101217', borderColor: 'var(--border-subtle)' }}>
                <div className="flex items-start justify-between mb-1.5 px-0.5">
                  <span className="text-[9px] font-semibold leading-none mt-1" style={{ color: 'var(--text-muted)' }}>dBFS</span>
                  <div className="flex items-center gap-1.5">
                    <div className="flex flex-col items-center gap-1">
                      <div className="flex items-center gap-0.5 leading-none">
                        <span ref={vuPkLRef} className="w-1.5 h-1.5 rounded-full inline-block" style={{ background: '#3d3014' }} />
                        <span className="text-[7.5px] font-bold" style={{ color: '#9a7b32' }}>PK</span>
                      </div>
                      <div className="flex items-center gap-0.5 leading-none">
                        <span ref={vuClLRef} className="w-1.5 h-1.5 rounded-full inline-block" style={{ background: '#3d1a1a' }} />
                        <span className="text-[7.5px] font-bold" style={{ color: '#9e4747' }}>CL</span>
                      </div>
                    </div>
                    <div className="flex flex-col items-center gap-1">
                      <div className="flex items-center gap-0.5 leading-none">
                        <span ref={vuPkRRef} className="w-1.5 h-1.5 rounded-full inline-block" style={{ background: '#3d3014' }} />
                        <span className="text-[7.5px] font-bold" style={{ color: '#9a7b32' }}>PK</span>
                      </div>
                      <div className="flex items-center gap-0.5 leading-none">
                        <span ref={vuClRRef} className="w-1.5 h-1.5 rounded-full inline-block" style={{ background: '#3d1a1a' }} />
                        <span className="text-[7.5px] font-bold" style={{ color: '#9e4747' }}>CL</span>
                      </div>
                    </div>
                  </div>
                </div>
                <div className="flex-1 w-full flex items-stretch gap-1 min-h-0 relative">
                  <div className="w-[22px] flex flex-col justify-between items-end pr-0.5 mono text-[8.5px] leading-none shrink-0 py-[1px]">
                    <span className="font-bold" style={{ color: '#f87171' }}>0</span>
                    <span style={{ color: '#fb923c' }}>-3</span>
                    <span style={{ color: '#facc15' }}>-6</span>
                    <span style={{ color: '#cbd5e1' }}>-12</span>
                    <span className="font-semibold" style={{ color: '#cbd5e1' }}>-18</span>
                    <span style={{ color: '#94a3b8' }}>-24</span>
                    <span style={{ color: '#94a3b8' }}>-36</span>
                    <span style={{ color: '#94a3b8' }}>-48</span>
                    <span style={{ color: '#64748b' }}>-60</span>
                  </div>
                  <div className="w-[4px] border-r border-slate-700/70 flex flex-col justify-between py-[3px] shrink-0">
                    <div className="w-full h-[1.5px] bg-red-400" />
                    <div className="w-full h-px bg-orange-400/80" />
                    <div className="w-full h-px bg-yellow-400/80" />
                    <div className="w-full h-px bg-slate-500" />
                    <div className="w-full h-[1.5px] bg-sky-300/80" />
                    <div className="w-full h-px bg-slate-500" />
                    <div className="w-full h-px bg-slate-500" />
                    <div className="w-full h-px bg-slate-500" />
                    <div className="w-full h-px bg-slate-600" />
                  </div>
                  <div className="flex-1 flex items-stretch justify-center gap-1.5 relative">
                    <div className="absolute left-0 right-0 h-px bg-sky-300/20 pointer-events-none" style={{ top: '50%' }} />
                    <div className="vu-bar-track"><div className="vu-bar-gradient" /><div ref={vuMaskLRef} className="vu-bar-mask" style={{ height: '100%' }} /></div>
                    <div className="vu-bar-track"><div className="vu-bar-gradient" /><div ref={vuMaskRRef} className="vu-bar-mask" style={{ height: '100%' }} /></div>
                  </div>
                </div>
                <div className="flex items-center justify-end w-full pr-2 gap-2.5 mt-1.5 text-[10px] font-bold leading-none" style={{ color: '#e2e8f0' }}><span>L</span><span>R</span></div>
              </div>
            </div>
          </section>

          <div onMouseDown={(e) => startSplitter('center', e)} className="splitter-h" />

          {/* RUN SHOW MATRIX */}
          <section className="flex-1 min-h-[180px] rounded border flex flex-col overflow-hidden ma3-panel-runshow">
            <div className="h-8 px-2.5 border-b flex items-center gap-1 overflow-x-auto relative" style={{ background: 'var(--runshow-header)', borderColor: 'var(--runshow-border)' }}>
              <div className="absolute top-0 left-0 right-0 h-[2px] pointer-events-none" style={{ background: 'linear-gradient(90deg, #eab308, transparent 55%)' }} />
              {pages.map((p, i) => (
                <div key={p.id} className="flex items-center rounded overflow-hidden shrink-0"
                  style={i === safePageIdx ? { background: 'var(--accent-solid)', color: '#fff' } : { color: 'var(--text-secondary)' }}>
                  <button
                    onClick={() => {
                      if (i === safePageIdx) return;
                      pauseAllMediaPools(true);
                      setPlayState('stopped');
                      setActivePageIdx(i);
                      setActiveCueIdx(0);
                      setSelectedCueIdx(0);
                      setPreview({ mode: 'idle', cueIdx: -1, layerIdx: -1, mediaId: '', locked: false, playing: true });
                    }}
                    className="px-2.5 py-0.5 text-[11px] font-semibold">
                    {p.name}
                  </button>
                  {pages.length > 1 && (
                    <button
                      onClick={(e) => {
                        e.stopPropagation();
                        pauseAllMediaPools(true);
                        setPlayState('stopped');
                        setPages((prev) => prev.filter((_, idx) => idx !== i));
                        setActivePageIdx((cur) => (cur >= i ? Math.max(0, cur - 1) : cur));
                        setActiveCueIdx(0);
                        setSelectedCueIdx(0);
                        showToastMsg(`已删除页面 ${p.name}`);
                      }}
                      className="pr-1.5 pl-0.5 py-0.5 text-[10px] hover:text-rose-300"
                      title="删除页面">×</button>
                  )}
                </div>
              ))}
              <button onClick={() => {
                const n = pages.length + 1;
                pauseAllMediaPools(true);
                setPlayState('stopped');
                setPages((prev) => [...prev, createInitialPage(n)]);
                setActivePageIdx(pages.length);
                setActiveCueIdx(0);
                setSelectedCueIdx(0);
                setPreview({ mode: 'idle', cueIdx: -1, layerIdx: -1, mediaId: '', locked: false, playing: true });
              }} className="px-2 py-0.5 text-[11px] hover:text-white shrink-0" style={{ color: 'var(--text-muted)' }}>+ 页面</button>
            </div>

            <div className="flex-1 overflow-auto pt-1.5 pr-2 pb-2 pl-0" style={{ background: 'var(--runshow-bg)' }}>
              <div className="w-max">
                <table className="border-separate border-spacing-1.5 -ml-1.5">
                  <thead>
                    <tr>
                      <th className="w-[122px] min-w-[122px] max-w-[122px] border border-l-0 rounded p-2 text-left align-top ma3-sticky-col" style={{ background: 'var(--runshow-sticky)', borderColor: 'var(--runshow-cell-border)' }}>
                        <div className="text-[11.5px] font-bold" style={{ color: 'var(--text-secondary)' }}>Layer / Cue</div>
                        <div className="flex items-center gap-1 mt-2">
                          <button onClick={() => triggerCue(activeCueIdx)} className="cue-act-btn flex-1 text-sky-400">{playState === 'playing' ? '⏸' : '▶'}</button>
                          <button onClick={() => stopCue(activeCueIdx)} className="cue-act-btn flex-1 text-rose-400">■</button>
                          <button onClick={() => resetCue(activeCueIdx)} className="cue-act-btn flex-1 text-amber-400">↺</button>
                        </div>
                      </th>
                      {cues.map((cue, cIdx) => {
                        const isCueHasLive = playState !== 'stopped' && Object.values(layerActiveCues).includes(cue.id);
                        const isAct = cIdx === activeCueIdx || isCueHasLive;
                        const isSel = inspectorTarget === 'cue' && selectedCueIdx === cIdx;
                        const isLive = isCueHasLive && playState === 'playing';
                        const isPvwCue = preview.mode === 'cue' && preview.cueIdx === cIdx;
                        return (
                          <th key={cue.id}
                            draggable
                            onDragStart={(e) => { e.dataTransfer.setData('text/svp-cue-reorder', String(cIdx)); }}
                            onDragOver={(e) => e.preventDefault()}
                            onDrop={(e) => {
                              e.preventDefault();
                              const fromRaw = e.dataTransfer.getData('text/svp-cue-reorder');
                              if (fromRaw !== '') reorderCues(Number(fromRaw), cIdx);
                            }}
                            onClick={() => { setInspectorTarget('cue'); setSelectedCueIdx(cIdx); }}
                            onDoubleClick={() => triggerCue(cIdx)}
                            onContextMenu={(e) => { e.preventDefault(); e.stopPropagation(); setSelectedCueIdx(cIdx); setInspectorTarget('cue'); setCtxMenu({ kind: 'cue', cIdx, x: e.clientX, y: e.clientY }); }}
                            className="w-[154px] min-w-[154px] max-w-[154px] rounded p-2 text-left align-top cursor-pointer border ma3-keycap"
                            style={{ background: isAct ? '#202630' : 'var(--runshow-cue)', borderColor: isSel ? 'var(--accent)' : isLive ? 'var(--ok)' : isAct ? '#9aa3b5' : 'var(--runshow-cell-border)' }}>
                            <div className="h-[3px] w-full rounded-full mb-1.5" style={{ background: cue.color }} />
                            <div className="flex items-center justify-between gap-1 h-[20px]">
                              <span className="text-[12.5px] font-bold truncate" style={{ color: 'var(--text-primary)' }}>{cue.title}</span>
                              <div className="flex items-center gap-1 shrink-0">
                                {cue.ltcEnabled && <span className="mono text-[8px] px-1 rounded shrink-0" style={{ background: 'rgba(34,197,94,0.18)', color: 'var(--ok)' }}>TC</span>}
                                {!isMac && (
                                  <button
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      setPreview((p) => (p.mode === 'cue' && p.cueIdx === cIdx ? { ...p, mode: 'idle', cueIdx: -1 } : { ...p, mode: 'cue', cueIdx: cIdx, layerIdx: -1, mediaId: '' }));
                                    }}
                                    className="px-1 rounded hover:bg-white/10 text-[11px]"
                                    style={{ color: isPvwCue ? 'var(--accent)' : 'var(--text-muted)' }}
                                    title="预监整组 Cue">👁</button>
                                )}
                                {cue.hotkey && <span className="mono text-[9.5px] px-1 rounded border" style={{ borderColor: 'var(--border-strong)', color: 'var(--text-secondary)' }}>{cue.hotkey}</span>}
                              </div>
                            </div>
                            <div className="grid grid-cols-3 gap-1 mt-2" onClick={(e) => e.stopPropagation()}>
                              <button onClick={() => triggerCue(cIdx)} className="cue-act-btn text-[11px] font-bold" style={isLive ? { background: '#16a34a', borderColor: '#4ade80', color: '#fff' } : { color: '#3898ec' }}>{isLive ? '⏸' : '▶'}</button>
                              <button onClick={() => stopCue(cIdx)} className="cue-act-btn text-[10px] font-bold text-rose-400">■</button>
                              <button onClick={() => resetCue(cIdx)} className="cue-act-btn text-[11px] font-bold text-amber-400">↺</button>
                            </div>
                          </th>
                        );
                      })}
                    </tr>
                  </thead>
                  <tbody>
                    {[...videoLayerIndices, ...audioLayerIndices].map((lIdx, rowPos) => {
                      const l = layers[lIdx];
                      const isAudio = l.kind === 'audio';
                      const isLabel = l.kind === 'label';
                      const isSelL = (inspectorTarget === 'layer' || inspectorTarget === 'labelCell') && selectedLayerIdx === lIdx;
                      return (
                        <React.Fragment key={l.id}>
                          {rowPos === videoLayerIndices.length && audioLayerIndices.length > 0 && (
                            <tr><td colSpan={cues.length + 1} className="py-0.5"><div className="border-t" style={{ borderColor: 'var(--border-strong)' }} /></td></tr>
                          )}
                          <tr>
                            <td
                              draggable={!l.locked}
                              onDragStart={(e) => {
                                if (l.locked) { e.preventDefault(); return; }
                                e.dataTransfer.setData('text/svp-layer-reorder', String(lIdx));
                              }}
                              onDragOver={(e) => e.preventDefault()}
                              onDrop={(e) => {
                                e.preventDefault();
                                const raw = e.dataTransfer.getData('text/svp-layer-reorder');
                                if (raw !== '') {
                                  const src = Number(raw);
                                  const sameGroup = (layers[src]?.kind === 'audio') === (l.kind === 'audio');
                                  if (src !== lIdx && layers[src] && !layers[src].locked && !l.locked && sameGroup) {
                                    setLayers((prev) => {
                                      const cp = [...prev];
                                      const [mv] = cp.splice(src, 1);
                                      cp.splice(lIdx, 0, mv);
                                      return cp;
                                    });
                                    setSelectedLayerIdx(lIdx);
                                  }
                                }
                              }}
                              onClick={() => {
                                setSelectedLayerIdx(lIdx);
                                if (isLabel) {
                                  setSelectedCell({ layerIdx: lIdx, cueIdx: selectedCell.cueIdx >= 0 ? selectedCell.cueIdx : 0 });
                                  setInspectorTarget('labelCell');
                                } else {
                                  setInspectorTarget('layer');
                                }
                              }}
                              onContextMenu={(e) => {
                                e.preventDefault();
                                e.stopPropagation();
                                setSelectedLayerIdx(lIdx);
                                if (isLabel) {
                                  setSelectedCell({ layerIdx: lIdx, cueIdx: selectedCell.cueIdx >= 0 ? selectedCell.cueIdx : 0 });
                                  setInspectorTarget('labelCell');
                                } else {
                                  setInspectorTarget('layer');
                                }
                                setLayerInsertSubOpen(false);
                                setCtxMenu({ kind: 'layer', lIdx, x: e.clientX, y: e.clientY });
                              }}
                              className={`w-[122px] min-w-[122px] max-w-[122px] border border-l-0 rounded px-2 py-2 cursor-pointer ma3-sticky-col ${isLabel ? 'h-[48px]' : 'h-[64px]'}`}
                              style={{
                                background: isSelL
                                  ? 'linear-gradient(90deg, rgba(56,152,236,0.22), var(--runshow-sticky) 85%)'
                                  : isLabel
                                    ? 'linear-gradient(90deg, rgba(234,179,8,0.16), var(--runshow-sticky) 78%)'
                                    : 'var(--runshow-sticky)',
                                borderColor: isSelL ? 'var(--accent)' : isLabel ? 'rgba(234,179,8,0.48)' : 'var(--runshow-cell-border)'
                              }}>
                              <div className="flex items-center justify-between gap-1">
                                <div className="flex items-center gap-1.5 min-w-0">
                                  <span className="w-2 h-2 rounded-full shrink-0" style={{ background: isLabel ? '#facc15' : l.color }} />
                                  <span className="text-[13px] font-bold truncate" style={{ color: 'var(--text-primary)' }}>{l.name}</span>
                                </div>
                                {isLabel && <span className="text-[9px] font-bold px-1 py-0.5 rounded shrink-0" style={{ background: 'rgba(234,179,8,0.18)', color: '#facc15' }}>标签</span>}
                              </div>
                              {!isLabel && (
                                <div className="flex items-center justify-between mt-1.5 px-0.5 text-[13px]" onClick={(e) => e.stopPropagation()}>
                                  <button title={l.locked ? '已锁定（不可编辑/拖动）' : '已解锁（可编辑/拖动）'} onClick={() => setLayers((p) => p.map((x, i) => (i === lIdx ? { ...x, locked: !x.locked } : x)))} style={{ color: l.locked ? 'var(--warn)' : 'var(--text-muted)' }}>{l.locked ? '🔒' : '🔓'}</button>
                                  {!isAudio && <button title={l.visible ? '内容显示中（点击仅隐藏内容）' : '内容已隐藏'} onClick={() => setLayers((p) => p.map((x, i) => (i === lIdx ? { ...x, visible: !x.visible } : x)))} style={{ color: l.visible ? 'var(--accent)' : 'var(--text-muted)', opacity: l.visible ? 1 : 0.45 }}>👁</button>}
                                  <button title={l.muted ? '已静音（画面保留）' : '声音开启'} onClick={() => setLayers((p) => p.map((x, i) => (i === lIdx ? { ...x, muted: !x.muted } : x)))} style={{ color: l.muted ? 'var(--danger)' : 'var(--text-secondary)' }}>{l.muted ? '🔇' : '🔊'}</button>
                                </div>
                              )}
                            </td>
                            {cues.map((cue, cIdx) => {
                              const k = cellKey(lIdx, cIdx);
                              const cell = getCell(lIdx, cIdx);

                              // LABEL LAYER CELL: double-click inline text edit, single-click opens Label Inspector
                              if (isLabel) {
                                const isSelLb = inspectorTarget === 'labelCell' && selectedCell.layerIdx === lIdx && selectedCell.cueIdx === cIdx;
                                const isEditing = editingLabelKey === k;
                                const lbText = cell?.labelText || '';
                                const lbColor = cell?.labelColor || '#f8fafc';
                                const lbSize = cell?.labelSize || 12;
                                const commitLabel = (val: string) => {
                                  setCells((prev) => {
                                    const existing = prev[k] || createCellData(testMedia[0], cues[0]?.id || '');
                                    return {
                                      ...prev,
                                      [k]: { ...existing, mediaId: '', labelText: val, labelColor: existing.labelColor || '#f8fafc', labelSize: existing.labelSize || 12 }
                                    };
                                  });
                                  setEditingLabelKey(null);
                                };
                                return (
                                  <td key={cue.id}
                                    onClick={() => {
                                      if (editingLabelKey && editingLabelKey !== k) setEditingLabelKey(null);
                                      setSelectedCell({ layerIdx: lIdx, cueIdx: cIdx });
                                      setSelectedLayerIdx(lIdx);
                                      setInspectorTarget('labelCell');
                                    }}
                                    onDoubleClick={(e) => {
                                      e.stopPropagation();
                                      setSelectedCell({ layerIdx: lIdx, cueIdx: cIdx });
                                      setSelectedLayerIdx(lIdx);
                                      setInspectorTarget('labelCell');
                                      setEditingLabelKey(k);
                                    }}
                                    className={`w-[154px] min-w-[154px] max-w-[154px] h-[48px] rounded px-2 py-1.5 align-middle cursor-pointer border ${lbText ? 'ma3-keycap' : 'ma3-slot-empty'}`}
                                    style={{
                                      background: isSelLb ? 'rgba(234,179,8,0.14)' : lbText ? 'var(--runshow-keycap)' : undefined,
                                      borderColor: isSelLb ? '#facc15' : lbText ? 'var(--runshow-cell-border)' : '#181a21'
                                    }}>
                                    {isEditing ? (
                                      <input
                                        autoFocus
                                        defaultValue={lbText}
                                        onClick={(e) => e.stopPropagation()}
                                        onKeyDown={(e) => {
                                          if (e.key === 'Enter') { e.preventDefault(); commitLabel((e.target as HTMLInputElement).value); }
                                          if (e.key === 'Escape') { e.preventDefault(); setEditingLabelKey(null); }
                                        }}
                                        onBlur={(e) => commitLabel(e.target.value)}
                                        className="w-full h-8 px-1.5 rounded border outline-none font-semibold"
                                        style={{ background: '#07080a', borderColor: '#facc15', color: lbColor, fontSize: `${lbSize}px`, userSelect: 'text' }}
                                      />
                                    ) : lbText ? (
                                      <div className="font-semibold leading-snug line-clamp-2 break-words" style={{ color: lbColor, fontSize: `${lbSize}px` }}>{lbText}</div>
                                    ) : (
                                      <div className="text-[10.5px] italic" style={{ color: '#454a57' }}>双击输入备注…</div>
                                    )}
                                  </td>
                                );
                              }

                              const media = cell ? findMedia(cell.mediaId) : null;
                              const isSelC = inspectorTarget === 'cell' && selectedCell.layerIdx === lIdx && selectedCell.cueIdx === cIdx;
                              const isActC = !!media && playState !== 'stopped' && layerActiveCues[l.id] === cue.id;
                              const isPvwCell = preview.mode === 'media' && preview.layerIdx === lIdx && preview.cueIdx === cIdx;
                              return (
                                <td key={cue.id}
                                  draggable={!!cell}
                                  onDragStart={(e) => {
                                    if (!cell) return;
                                    e.dataTransfer.setData('text/svp-cell', JSON.stringify({ lIdx, cIdx }));
                                  }}
                                  onDragOver={(e) => e.preventDefault()}
                                  onDrop={(e) => {
                                    e.preventDefault();
                                    // 1) Move cell to another cell (strictly isolated: audio <-> audio only, video/image <-> video layer only)
                                    const cellRaw = e.dataTransfer.getData('text/svp-cell');
                                    if (cellRaw) {
                                      try {
                                        const src = JSON.parse(cellRaw) as { lIdx: number; cIdx: number };
                                        if (src.lIdx === lIdx && src.cIdx === cIdx) return;
                                        if (layers[src.lIdx]?.kind === 'label') return;
                                        {
                                          const sc = cells[cellKey(src.lIdx, src.cIdx) || ''];
                                          const sm = sc ? findMedia(sc.mediaId) : null;
                                          if (!isMediaCompatibleWithLayer(l, sm)) return;
                                        }
                                        if (isCellPlaying(src.lIdx, src.cIdx)) {
                                          showToastMsg('播放中的单元格不支持移动位置');
                                          return;
                                        }
                                        const srcK = cellKey(src.lIdx, src.cIdx);
                                        const dstK = cellKey(lIdx, cIdx);
                                        if (!srcK || !dstK) return;
                                        setCells((prev) => {
                                          const srcCell = prev[srcK];
                                          if (!srcCell) return prev;
                                          const next = { ...prev };
                                          delete next[srcK];
                                          next[dstK] = srcCell;
                                          return next;
                                        });
                                        setSelectedCell({ layerIdx: lIdx, cueIdx: cIdx });
                                        setInspectorTarget('cell');
                                      } catch { /* ignore */ }
                                      return;
                                    }
                                    // 2) Drag from Media Library (audio layer accepts audio ONLY; video layer rejects audio!)
                                    const mid = e.dataTransfer.getData('text/svp-media-id');
                                    const m = findMedia(mid);
                                    if (!isMediaCompatibleWithLayer(l, m) || !m) return;
                                    setCells((prev) => ({ ...prev, [k]: createCellData(m, cues[0]?.id || '') }));
                                    setSelectedCell({ layerIdx: lIdx, cueIdx: cIdx }); setInspectorTarget('cell');
                                  }}
                                  onClick={() => {
                                    setSelectedMediaIds(new Set());
                                    setInspectorTarget('cell'); setSelectedCell({ layerIdx: lIdx, cueIdx: cIdx }); setSelectedLayerIdx(lIdx);
                                  }}
                                  onDoubleClick={() => triggerSingleCell(lIdx, cIdx)}
                                  onContextMenu={(e) => {
                                    e.preventDefault(); e.stopPropagation();
                                    setSelectedCell({ layerIdx: lIdx, cueIdx: cIdx }); setInspectorTarget('cell');
                                    setCtxMenu({ kind: 'cell', lIdx, cIdx, x: e.clientX, y: e.clientY });
                                  }}
                                  className={`w-[154px] min-w-[154px] max-w-[154px] h-[64px] rounded p-2 align-top cursor-pointer border ${media ? 'ma3-keycap' : 'ma3-slot-empty'}`}
                                  style={{
                                    background: isSelC ? 'var(--accent-soft)' : isActC ? '#142119' : media ? 'var(--runshow-keycap)' : undefined,
                                    borderColor: isSelC ? 'var(--accent)' : isActC ? 'var(--ok)' : media ? 'var(--runshow-cell-border)' : '#181a21'
                                  }}>
                                  {media && cell && (
                                    <div className="h-full flex flex-col justify-between">
                                      <div className="flex items-center justify-between gap-1">
                                        <div className="flex items-center gap-1.5 min-w-0">
                                          <span className="w-1.5 h-3.5 rounded-sm shrink-0" style={{ background: media.colorA || media.params?.color || 'var(--accent)' }} />
                                          <span className="text-[11.5px] font-semibold truncate">{media.name}</span>
                                        </div>
                                        <div className="flex items-center gap-1 shrink-0">
                                          {(() => {
                                            const b = getPlayModeBadge(cell.playMode);
                                            return (
                                              <span
                                                title={b.title}
                                                className="w-[16px] h-[16px] rounded-full border flex items-center justify-center text-[9.5px] font-bold leading-none shrink-0"
                                                style={{ background: 'rgba(15,23,42,0.85)', borderColor: `${b.color}66`, color: b.color }}>
                                                {b.icon}
                                              </span>
                                            );
                                          })()}
                                          {!isMac && (
                                            <button
                                              onClick={(e) => {
                                                e.stopPropagation();
                                                setPreview((p) => (p.mode === 'media' && p.layerIdx === lIdx && p.cueIdx === cIdx
                                                  ? { ...p, mode: 'idle', mediaId: '', layerIdx: -1, cueIdx: -1 }
                                                  : { ...p, mode: 'media', layerIdx: lIdx, cueIdx: cIdx, mediaId: cell.mediaId }));
                                              }}
                                              className="px-0.5 rounded hover:bg-white/10 text-[10px] shrink-0"
                                              style={{ color: isPvwCell ? 'var(--accent)' : 'var(--text-muted)' }}
                                              title="预监此单元格">👁</button>
                                          )}
                                        </div>
                                      </div>
                                      <div className="flex items-center justify-between mono text-[10px]">
                                        <span className="text-[9px]" style={{ color: 'var(--text-muted)' }}>{media.codec}</span>
                                        <span id={`cell_t_${lIdx}_${cIdx}`} className="font-semibold" style={{ color: isActC ? '#fff' : 'var(--text-secondary)' }}>{fmtMS(cell.outPoint - cell.inPoint)}</span>
                                      </div>
                                      <div className="w-full h-[3px] rounded-full overflow-hidden" style={{ background: 'rgba(0,0,0,0.65)' }}>
                                        <div id={`cell_b_${lIdx}_${cIdx}`} className="h-full" style={{ width: '0%', background: 'var(--accent)' }} />
                                      </div>
                                    </div>
                                  )}
                                </td>
                              );
                            })}
                          </tr>
                        </React.Fragment>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </div>

            <div className="h-8 px-2.5 border-t flex items-center justify-between" style={{ background: 'var(--runshow-header)', borderColor: 'var(--runshow-border)' }}>
              <div className="flex items-center gap-2">
                <div className="flex items-center">
                  <button onClick={addVideoLayerSafe} className="px-2 py-0.5 text-[11px] pro-btn rounded-r-none">+ 视频层</button>
                  <button onClick={() => {
                    const vCount = layers.filter((x) => x.kind === 'video').length;
                    if (vCount <= 1) return;
                    const l = layers[selectedLayerIdx];
                    if (l && l.kind === 'video') { setLayers((p) => p.filter((_, i) => i !== selectedLayerIdx)); setSelectedLayerIdx(0); }
                  }} className="px-1.5 py-0.5 text-[11px] pro-btn border-l-0 rounded-l-none">-</button>
                </div>
                <div className="flex items-center">
                  <button onClick={() => {
                    const n = layers.filter((x) => x.kind === 'label').length + 1;
                    const nl: LayerConfig = { ...createInitialLayers()[0], id: `lb_${Date.now()}`, name: `标签 ${n}`, kind: 'label', color: '#facc15' };
                    setLayers((p) => [nl, ...p]);
                    setSelectedLayerIdx(0);
                    setSelectedCell({ layerIdx: 0, cueIdx: 0 });
                    setInspectorTarget('labelCell');
                  }} className="px-2 py-0.5 text-[11px] pro-btn rounded-r-none" style={{ borderColor: 'rgba(234,179,8,0.5)', color: '#facc15' }}>+ 标签层</button>
                  <button onClick={() => {
                    const sel = layers[selectedLayerIdx];
                    const delIdx = sel?.kind === 'label' ? selectedLayerIdx : layers.findIndex((x) => x.kind === 'label');
                    if (delIdx === -1) return;
                    setLayers((p) => p.filter((_, i) => i !== delIdx));
                    setSelectedLayerIdx(0);
                    setInspectorTarget('layer');
                  }} className="px-1.5 py-0.5 text-[11px] pro-btn border-l-0 rounded-l-none" style={{ borderColor: 'rgba(234,179,8,0.5)' }} title="删除标签图层">-</button>
                </div>
                <div className="flex items-center">
                  <button onClick={addAudioLayerSafe} className="px-2 py-0.5 text-[11px] pro-btn rounded-r-none">+ 音频层</button>
                  <button onClick={() => { const idx = audioLayerIndices[audioLayerIndices.length - 1]; if (idx !== undefined) setLayers((p) => p.filter((_, i) => i !== idx)); }} className="px-1.5 py-0.5 text-[11px] pro-btn border-l-0 rounded-l-none">-</button>
                </div>
                <div className="flex items-center">
                  <button onClick={() => insertCueAt(cues.length)} className="px-2 py-0.5 text-[11px] pro-btn rounded-r-none">+ Cue</button>
                  <button onClick={() => deleteCueAt(selectedCueIdx)} className="px-1.5 py-0.5 text-[11px] pro-btn border-l-0 rounded-l-none">-</button>
                </div>
                <button onClick={() => {
                  deleteCellAt(selectedCell.layerIdx, selectedCell.cueIdx);
                }} className="px-2 py-0.5 text-[11px] pro-btn">清空单元格</button>
              </div>
              <div className="mono text-[10px]" style={{ color: 'var(--text-muted)' }}>
                {layers.filter((x) => x.kind === 'video').length} Layer · {layers.filter((x) => x.kind === 'label').length > 0 ? `${layers.filter((x) => x.kind === 'label').length} 标签 · ` : ''}{audioLayerIndices.length} Audio · {cues.length} Cue
              </div>
            </div>
          </section>
        </main>

        {anyRight && <div onMouseDown={(e) => startSplitter('right', e)} className="splitter-v" />}

        {/* RIGHT COLUMN: MODULAR ARBITRARILY COMBINABLE WORKSPACE (PREVIEW / INSPECTOR / CUELIST PRO / STATUS) */}
        {anyRight && (() => {
          const isPanelVisible = (id: DockPanelId) => (id === 'preview' ? (!isMac && panels.preview) : panels[id]);
          const visibleDockPanels = rightDockPanels.filter((p) => isPanelVisible(p.id));
          const col0Panels = visibleDockPanels.filter((p) => p.col === 0);
          const col1Panels = visibleDockPanels.filter((p) => p.col === 1);
          const useDualCols = rightDockMode === 'dual' && col0Panels.length > 0 && col1Panels.length > 0;
          const asideWidth = useDualCols ? Math.max(layout.rightW, 560) : layout.rightW;

          const previewBody = (
            <div className="flex-1 flex flex-col min-h-[150px] overflow-hidden">
              <div className="flex-1 stage-grid relative overflow-hidden min-h-0">
                <canvas ref={pvwCanvasRef} className="w-full h-full block" />
              </div>
              <div className="h-7 px-2 border-t flex items-center gap-2 shrink-0" style={{ background: 'var(--inspector-header)', borderColor: 'var(--inspector-border)' }}>
                <button onClick={() => setPreview((p) => ({ ...p, playing: !p.playing }))} className="cue-act-btn w-6 h-5 text-[10px]" style={{ color: 'var(--accent)' }}>{preview.playing ? '⏸' : '▶'}</button>
                <input type="range" min={0} max={60} step={0.25} value={previewElapsedRef.current} onChange={(e) => { previewElapsedRef.current = Number(e.target.value); setPvwTimeDisplay(fmtMS(previewElapsedRef.current)); }} className="pro-slider flex-1" />
                <span className="mono text-[10px] shrink-0" style={{ color: 'var(--text-secondary)' }}>{pvwTimeDisplay}</span>
              </div>
            </div>
          );

          const inspectorBody = (
                  <div className="flex-1 overflow-y-auto p-3 space-y-2.5">
                    {inspectorTarget === 'testmedia' && renderTestPatternEditor(findMedia(selectedMediaId))}

                    {inspectorTarget === 'labelCell' && layers[selectedCell.layerIdx]?.kind === 'label' && (() => {
                      const lbLayer = layers[selectedCell.layerIdx];
                      const lbCue = cues[selectedCell.cueIdx];
                      const k = cellKey(selectedCell.layerIdx, selectedCell.cueIdx);
                      const cell = cells[k];
                      const lbText = cell?.labelText || '';
                      const lbColor = cell?.labelColor || '#f8fafc';
                      const lbSize = cell?.labelSize || 12;
                      const updateLabelCell = (patch: { labelText?: string; labelColor?: string; labelSize?: number }) => {
                        if (!k) return;
                        setCells((prev) => {
                          const existing = prev[k] || createCellData(testMedia[0], cues[0]?.id || '');
                          return {
                            ...prev,
                            [k]: { ...existing, mediaId: '', labelText: lbText, labelColor: lbColor, labelSize: lbSize, ...patch }
                          };
                        });
                      };
                      return (
                        <div className="space-y-2.5">
                          <div className="flex items-center gap-2">
                            <span className="w-16 text-[11px]" style={{ color: 'var(--text-secondary)' }}>图层名称</span>
                            <input value={lbLayer.name} onChange={(e) => setLayers((prev) => prev.map((x, i) => (i === selectedCell.layerIdx ? { ...x, name: e.target.value } : x)))} className="flex-1 pro-input" />
                          </div>
                          <div className="p-2.5 rounded border space-y-2" style={{ background: 'var(--inspector-card)', borderColor: 'var(--inspector-border)' }}>
                            <div className="flex items-center justify-between text-[11px] font-semibold">
                              <span>备注文字</span>
                              <span className="mono text-[10px]" style={{ color: 'var(--text-muted)' }}>{lbCue?.title || ''}</span>
                            </div>
                            <input
                              value={lbText}
                              placeholder="也可双击表格单元格直接输入…"
                              onChange={(e) => updateLabelCell({ labelText: e.target.value })}
                              className="w-full pro-input py-1.5"
                              style={{ userSelect: 'text' }}
                            />
                          </div>
                          <div className="p-2.5 rounded border space-y-2" style={{ background: 'var(--inspector-card)', borderColor: 'var(--inspector-border)' }}>
                            <div className="flex items-center justify-between text-[11px] font-semibold">
                              <span>文字颜色</span>
                              <span className="mono text-[10px]" style={{ color: lbColor }}>{lbColor}</span>
                            </div>
                            <div className="grid grid-cols-8 gap-1.5">
                              {LABEL_PRESET_COLORS.map((hex) => (
                                <button key={hex} onClick={() => updateLabelCell({ labelColor: hex })} className="h-5 rounded-sm" style={{ background: hex, outline: lbColor === hex ? '2px solid #fff' : 'none' }} />
                              ))}
                            </div>
                          </div>
                          <div className="p-2.5 rounded border space-y-2" style={{ background: 'var(--inspector-card)', borderColor: 'var(--inspector-border)' }}>
                            <div className="flex items-center justify-between text-[11px] font-semibold">
                              <span>文字字号</span>
                              <span className="mono text-[10px]" style={{ color: '#facc15' }}>{lbSize} px</span>
                            </div>
                            <div className="grid grid-cols-5 gap-1.5">
                              {LABEL_FONT_SIZES.map((sz) => (
                                <button key={sz} onClick={() => updateLabelCell({ labelSize: sz })} className="py-1 rounded text-[11px] pro-btn"
                                  style={lbSize === sz ? { background: '#eab308', borderColor: '#facc15', color: '#09090b', fontWeight: 700 } : undefined}>
                                  {sz}px
                                </button>
                              ))}
                            </div>
                          </div>
                          <div className="grid grid-cols-2 gap-1.5">
                            <button onClick={() => updateLabelCell({ labelText: '' })} className="py-1.5 text-[11px] pro-btn">清空当前备注</button>
                            <button onClick={() => {
                              setLayers((p) => p.filter((_, i) => i !== selectedCell.layerIdx));
                              setSelectedLayerIdx(0);
                              setInspectorTarget('layer');
                            }} className="py-1.5 text-[11px] pro-btn text-rose-400">删除此标签层</button>
                          </div>
                        </div>
                      );
                    })()}

                    {inspectorTarget === 'screen' && screens[selectedScreenIdx] && (() => {
                      const sc = screens[selectedScreenIdx];
                      const preset = LED_PITCH_PRESETS.find((p) => p.id === sc.ledPitch) || LED_PITCH_PRESETS[0];
                      const updateSc = (patch: Partial<ScreenConfig>) => setScreens((prev) => prev.map((x, i) => (i === selectedScreenIdx ? { ...x, ...patch } : x)));
                      return (
                        <div className="space-y-2.5">
                          <div className="flex items-center gap-2"><span className="w-12 text-[11px]" style={{ color: 'var(--text-secondary)' }}>名称</span><input value={sc.name} onChange={(e) => updateSc({ name: e.target.value })} className="flex-1 pro-input" /></div>
                          <div className="flex items-center gap-2">
                            <span className="w-12 text-[11px]" style={{ color: 'var(--text-secondary)' }}>输出口</span>
                            <select value={sc.displayId ?? ''} onChange={(e) => updateSc({ displayId: e.target.value ? Number(e.target.value) : null })} className="flex-1 pro-select">
                              <option value="">未分配</option>
                              {displays.map((d) => <option key={d.id} value={d.id}>{d.label}</option>)}
                            </select>
                          </div>

                          {/* LED Pitch Calculator + 128x128 Pixel Grid */}
                          <div className="rounded border overflow-hidden" style={{ background: 'var(--bg-surface)', borderColor: 'var(--border-subtle)' }}>
                            <button onClick={() => toggleAcc('sLed')} className="w-full px-3 py-2 flex items-center justify-between text-[11px] font-semibold">
                              <span>LED 屏规格与像素网格</span><span>{acc.sLed ? '▾' : '▸'}</span>
                            </button>
                            {acc.sLed && (
                              <div className="p-2.5 pt-2 space-y-2 border-t" style={{ borderColor: 'var(--border-subtle)' }}>
                                <div className="flex items-center gap-1.5">
                                  <span className="w-12 text-[11px]" style={{ color: 'var(--text-secondary)' }}>点间距</span>
                                  <select value={sc.ledPitch} onChange={(e) => {
                                    const pr = LED_PITCH_PRESETS.find((x) => x.id === e.target.value);
                                    if (pr && pr.pxPerM > 0) updateSc({ ledPitch: pr.id, w: Math.round(sc.widthM * pr.pxPerM), h: Math.round(sc.heightM * pr.pxPerM) });
                                    else updateSc({ ledPitch: e.target.value });
                                  }} className="flex-1 pro-select">
                                    {LED_PITCH_PRESETS.map((p) => <option key={p.id} value={p.id}>{p.label}</option>)}
                                  </select>
                                </div>
                                {sc.ledPitch !== 'manual' && (
                                  <div className="grid grid-cols-2 gap-1.5">
                                    <label className="flex justify-between px-2 py-1 rounded border" style={{ background: 'var(--bg-input)', borderColor: 'var(--border-subtle)' }}><span className="text-[10px]" style={{ color: 'var(--text-muted)' }}>屏宽(米)</span><NumericInput value={sc.widthM} min={0.5} max={200} step={0.5} className="pro-num w-12 border-0" onCommit={(wm) => updateSc({ widthM: wm, w: Math.round(wm * preset.pxPerM) })} /></label>
                                    <label className="flex justify-between px-2 py-1 rounded border" style={{ background: 'var(--bg-input)', borderColor: 'var(--border-subtle)' }}><span className="text-[10px]" style={{ color: 'var(--text-muted)' }}>屏高(米)</span><NumericInput value={sc.heightM} min={0.5} max={200} step={0.5} className="pro-num w-12 border-0" onCommit={(hm) => updateSc({ heightM: hm, h: Math.round(hm * preset.pxPerM) })} /></label>
                                  </div>
                                )}
                                <label className="flex items-center justify-between text-[11px]"><span>显示像素网格</span><input type="checkbox" checked={sc.showGrid} onChange={(e) => updateSc({ showGrid: e.target.checked })} /></label>
                                <div className="grid grid-cols-2 gap-1.5">
                                  <label className="flex justify-between px-2 py-1 rounded border" style={{ background: 'var(--bg-input)', borderColor: 'var(--border-subtle)' }}><span className="text-[10px]" style={{ color: 'var(--text-muted)' }}>网格宽</span><NumericInput value={sc.gridW} min={16} max={2048} step={16} className="pro-num w-12 border-0" onCommit={(v) => updateSc({ gridW: v })} /></label>
                                  <label className="flex justify-between px-2 py-1 rounded border" style={{ background: 'var(--bg-input)', borderColor: 'var(--border-subtle)' }}><span className="text-[10px]" style={{ color: 'var(--text-muted)' }}>网格高</span><NumericInput value={sc.gridH} min={16} max={2048} step={16} className="pro-num w-12 border-0" onCommit={(v) => updateSc({ gridH: v })} /></label>
                                </div>
                              </div>
                            )}
                          </div>

                          <div className="grid grid-cols-2 gap-1.5">
                            <label className="flex justify-between px-2 py-1 rounded border" style={{ background: 'var(--bg-input)', borderColor: 'var(--border-subtle)' }}><span className="text-[10px]" style={{ color: 'var(--text-muted)' }}>W</span><NumericInput value={sc.w} min={64} max={32768} step={10} onCommit={(v) => updateSc({ w: v, ledPitch: 'manual' })} /></label>
                            <label className="flex justify-between px-2 py-1 rounded border" style={{ background: 'var(--bg-input)', borderColor: 'var(--border-subtle)' }}><span className="text-[10px]" style={{ color: 'var(--text-muted)' }}>H</span><NumericInput value={sc.h} min={64} max={32768} step={10} onCommit={(v) => updateSc({ h: v, ledPitch: 'manual' })} /></label>
                            <label className="flex justify-between px-2 py-1 rounded border" style={{ background: 'var(--bg-input)', borderColor: 'var(--border-subtle)' }}><span className="text-[10px]" style={{ color: 'var(--text-muted)' }}>X</span><NumericInput value={sc.x} step={10} onCommit={(v) => updateSc({ x: v })} /></label>
                            <label className="flex justify-between px-2 py-1 rounded border" style={{ background: 'var(--bg-input)', borderColor: 'var(--border-subtle)' }}><span className="text-[10px]" style={{ color: 'var(--text-muted)' }}>Y</span><NumericInput value={sc.y} step={10} onCommit={(v) => updateSc({ y: v })} /></label>
                          </div>
                          <ParamRow label="旋转" val={sc.rotation || 0} min={-180} max={180} unit="°" defVal={0} onChange={(v) => updateSc({ rotation: v })} />
                          <div className="grid grid-cols-2 gap-1.5 text-[11px]">
                            <label className="flex items-center gap-1.5"><input type="checkbox" checked={sc.showLabel} onChange={(e) => updateSc({ showLabel: e.target.checked })} /> 显示标签</label>
                            <label className="flex items-center gap-1.5"><input type="checkbox" checked={sc.showCoords} onChange={(e) => updateSc({ showCoords: e.target.checked })} /> 显示坐标</label>
                          </div>
                          <div className="rounded border overflow-hidden" style={{ background: 'var(--bg-surface)', borderColor: 'var(--border-subtle)' }}>
                            <button onClick={() => toggleAcc('sColor')} className="w-full px-3 py-2 flex items-center justify-between text-[11px] font-semibold"><span>颜色调整</span><span>{acc.sColor ? '▾' : '▸'}</span></button>
                            {acc.sColor && <div className="p-2.5 border-t" style={{ borderColor: 'var(--border-subtle)' }}>{renderColorSection(sc.color, (next) => updateSc({ color: next }))}</div>}
                          </div>
                          <button onClick={() => deleteScreenByIdx(selectedScreenIdx)} className="w-full py-1.5 rounded border text-[11px] font-semibold text-rose-400 hover:bg-rose-500/15" style={{ borderColor: 'rgba(244,63,94,0.35)' }}>删除当前屏幕</button>
                        </div>
                      );
                    })()}

                    {inspectorTarget === 'cue' && cues[selectedCueIdx] && (() => {
                      const cue = cues[selectedCueIdx];
                      const updateCue = (patch: Partial<CueConfig>) => setCues((prev) => prev.map((x, i) => (i === selectedCueIdx ? { ...x, ...patch } : x)));
                      return (
                        <div className="space-y-2.5">
                          <div className="flex items-center gap-2"><span className="w-16 text-[11px]" style={{ color: 'var(--text-secondary)' }}>Cue 名称</span><input value={cue.title} onChange={(e) => updateCue({ title: e.target.value })} className="flex-1 pro-input" /></div>
                          <div className="rounded border overflow-hidden" style={{ background: 'var(--bg-surface)', borderColor: 'var(--border-subtle)' }}>
                            <button onClick={() => toggleAcc('cuePalette')} className="w-full px-3 py-2 flex items-center justify-between text-[11px] font-semibold"><span>预设颜色</span><span>{acc.cuePalette ? '▾' : '▸'}</span></button>
                            {acc.cuePalette && <div className="p-2.5 grid grid-cols-6 gap-1.5 border-t" style={{ borderColor: 'var(--border-subtle)' }}>{CUE_PALETTE.map((hex) => <button key={hex} onClick={() => updateCue({ color: hex })} className="h-6 rounded" style={{ background: hex, outline: cue.color === hex ? '2px solid #fff' : 'none' }} />)}</div>}
                          </div>
                          <div className="p-2.5 rounded border space-y-2" style={{ background: 'var(--bg-surface)', borderColor: 'var(--border-subtle)' }}>
                            <label className="flex items-center justify-between text-[11px] font-semibold"><span>外部时间码触发</span><input type="checkbox" checked={cue.ltcEnabled} onChange={(e) => updateCue({ ltcEnabled: e.target.checked })} /></label>
                            <input value={cue.tc} onChange={(e) => updateCue({ tc: e.target.value })} placeholder="01:00:00:00" className="pro-input mono w-full text-center font-semibold" />
                            <div className="flex items-center justify-between text-[11px]">
                              <span style={{ color: 'var(--text-secondary)' }}>时码丢失/暂停时</span>
                              <select value={cue.tcLossAction || 'continue'} onChange={(e) => updateCue({ tcLossAction: e.target.value as 'continue' | 'pause' })} className="pro-select w-28">
                                <option value="continue">继续播放</option>
                                <option value="pause">跟随暂停</option>
                              </select>
                            </div>
                            <div className="pt-2 border-t space-y-1.5" style={{ borderColor: 'var(--border-subtle)' }}>
                              <label className="flex items-center justify-between text-[11px] font-semibold"><span>随 CUE 发送时间码</span><input type="checkbox" checked={!!cue.ltcTxEnabled} onChange={(e) => updateCue({ ltcTxEnabled: e.target.checked })} /></label>
                              <input value={cue.ltcTxStart ?? cue.tc ?? '01:00:00:00'} onChange={(e) => updateCue({ ltcTxStart: e.target.value })} placeholder="01:00:00:00" className="pro-input mono w-full text-center font-semibold" />
                            </div>
                          </div>
                          <div className="flex items-center gap-1.5">
                            <span className="w-16 text-[11px]" style={{ color: 'var(--text-secondary)' }}>淡入/淡出</span>
                            <input type="number" step={0.1} min={0} max={10} value={cue.fadeIn} onChange={(e) => updateCue({ fadeIn: Math.max(0, Number(e.target.value)) })} className="pro-num flex-1 py-1" />
                            <input type="number" step={0.1} min={0} max={10} value={cue.fadeOut} onChange={(e) => updateCue({ fadeOut: Math.max(0, Number(e.target.value)) })} className="pro-num flex-1 py-1" />
                            <span className="text-[11px]" style={{ color: 'var(--text-muted)' }}>秒</span>
                          </div>
                          <div className="flex items-center justify-between">
                            <span className="text-[11px]" style={{ color: 'var(--text-secondary)' }}>触发快捷键</span>
                            <input type="text" maxLength={1} value={cue.hotkey} onChange={(e) => updateCue({ hotkey: e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, '') })} className="pro-input mono w-14 text-center font-bold" />
                          </div>
                        </div>
                      );
                    })()}

                    {inspectorTarget === 'layer' && layers[selectedLayerIdx] && (() => {
                      const l = layers[selectedLayerIdx];
                      const updateL = (patch: Partial<LayerConfig>) => setLayers((prev) => prev.map((x, i) => (i === selectedLayerIdx ? { ...x, ...patch } : x)));
                      const layerAllFeather = Math.round((l.feather.top + l.feather.bottom + l.feather.left + l.feather.right) / 4);
                      return (
                        <div className="space-y-2.5">
                          <div className="flex items-center gap-2"><span className="w-12 text-[11px]" style={{ color: 'var(--text-secondary)' }}>名称</span><input value={l.name} onChange={(e) => updateL({ name: e.target.value })} className="flex-1 pro-input" /></div>
                          <div className="grid grid-cols-2 gap-1.5">
                            <label className="block"><span className="text-[10px]" style={{ color: 'var(--text-muted)' }}>缩放模式</span><select value={l.scaleMode} onChange={(e) => updateL({ scaleMode: e.target.value as ScaleMode })} className="mt-0.5 w-full pro-select">{SCALE_MODES.map((s) => <option key={s.id} value={s.id}>{s.label}</option>)}</select></label>
                            <label className="block"><span className="text-[10px]" style={{ color: 'var(--text-muted)' }}>叠加模式</span><select value={l.blendMode} onChange={(e) => updateL({ blendMode: e.target.value as BlendMode })} className="mt-0.5 w-full pro-select">{BLEND_MODES.map((b) => <option key={b.id} value={b.id}>{b.label}</option>)}</select></label>
                          </div>
                          <ParamRow label="音量" val={l.volume} min={0} max={100} defVal={100} onChange={(v) => updateL({ volume: v })} />
                          <ParamRow label="透明度" val={l.opacity} min={0} max={100} defVal={100} onChange={(v) => updateL({ opacity: v })} />
                          <ParamRow label="旋转" val={l.rotation} min={-180} max={180} unit="°" defVal={0} onChange={(v) => updateL({ rotation: v })} />
                          <div className="flex items-center justify-between text-[11px]">
                            <span style={{ color: 'var(--text-secondary)' }}>大小与位置</span>
                            <label className="flex items-center gap-1.5"><input type="checkbox" checked={l.lockAspect} onChange={(e) => updateL({ lockAspect: e.target.checked, lockedRatio: l.w / Math.max(1, l.h) })} /> 锁定等比</label>
                          </div>
                          <div className="grid grid-cols-2 gap-1.5">
                            <label className="flex justify-between px-2 py-1 rounded border" style={{ background: 'var(--bg-input)', borderColor: 'var(--border-subtle)' }}><span className="text-[10px]" style={{ color: 'var(--text-muted)' }}>W</span><NumericInput value={l.w} min={64} max={32768} step={10} onCommit={(v) => updateL({ w: v })} /></label>
                            <label className="flex justify-between px-2 py-1 rounded border" style={{ background: 'var(--bg-input)', borderColor: 'var(--border-subtle)' }}><span className="text-[10px]" style={{ color: 'var(--text-muted)' }}>H</span><NumericInput value={l.h} min={64} max={32768} step={10} onCommit={(v) => updateL({ h: v })} /></label>
                            <label className="flex justify-between px-2 py-1 rounded border" style={{ background: 'var(--bg-input)', borderColor: 'var(--border-subtle)' }}><span className="text-[10px]" style={{ color: 'var(--text-muted)' }}>X</span><NumericInput value={l.x} step={10} onCommit={(v) => updateL({ x: v })} /></label>
                            <label className="flex justify-between px-2 py-1 rounded border" style={{ background: 'var(--bg-input)', borderColor: 'var(--border-subtle)' }}><span className="text-[10px]" style={{ color: 'var(--text-muted)' }}>Y</span><NumericInput value={l.y} step={10} onCommit={(v) => updateL({ y: v })} /></label>
                          </div>
                          <div className="rounded border overflow-hidden" style={{ background: 'var(--bg-surface)', borderColor: 'var(--border-subtle)' }}>
                            <button onClick={() => toggleAcc('lFeather')} className="w-full px-3 py-2 flex items-center justify-between text-[11px] font-semibold"><span>羽化</span><span>{acc.lFeather ? '▾' : '▸'}</span></button>
                            {acc.lFeather && <div className="p-2.5 space-y-1.5 border-t" style={{ borderColor: 'var(--border-subtle)' }}>
                              <label className="flex items-center justify-between text-[11px] pb-1 border-b" style={{ borderColor: 'var(--border-subtle)' }}><span>边缘透明</span><input type="checkbox" checked={!!l.featherAlpha} onChange={(e) => updateL({ featherAlpha: e.target.checked })} /></label>
                              <ParamRow label="整体羽化" val={layerAllFeather} min={0} max={100} onChange={(v) => updateL({ feather: { top: v, bottom: v, left: v, right: v } })} />
                              <div className="pt-1 border-t space-y-1.5" style={{ borderColor: 'var(--border-subtle)' }}>
                                <ParamRow label="上羽化" val={l.feather.top} min={0} max={100} onChange={(v) => updateL({ feather: { ...l.feather, top: v } })} />
                                <ParamRow label="下羽化" val={l.feather.bottom} min={0} max={100} onChange={(v) => updateL({ feather: { ...l.feather, bottom: v } })} />
                                <ParamRow label="左羽化" val={l.feather.left} min={0} max={100} onChange={(v) => updateL({ feather: { ...l.feather, left: v } })} />
                                <ParamRow label="右羽化" val={l.feather.right} min={0} max={100} onChange={(v) => updateL({ feather: { ...l.feather, right: v } })} />
                              </div>
                            </div>}
                          </div>
                          {!isMac && (
                            <div className="rounded border overflow-hidden" style={{ background: 'var(--bg-surface)', borderColor: 'var(--border-subtle)' }}>
                              <button onClick={() => toggleAcc('lKeying')} className="w-full px-3 py-2 flex items-center justify-between text-[11px] font-semibold"><span>抠像</span><span>{acc.lKeying ? '▾' : '▸'}</span></button>
                              {acc.lKeying && <div className="p-2.5 space-y-1.5 border-t" style={{ borderColor: 'var(--border-subtle)' }}>
                                <label className="flex justify-between text-[11px]"><span>启用抠像</span><input type="checkbox" checked={l.keying.enabled} onChange={(e) => updateL({ keying: { ...l.keying, enabled: e.target.checked } })} /></label>
                                <select value={l.keying.mode} onChange={(e) => updateL({ keying: { ...l.keying, mode: e.target.value as 'chroma' | 'luma' } })} className="w-full pro-select"><option value="chroma">色键抠像</option><option value="luma">亮度抠像</option></select>
                                {l.keying.mode === 'chroma' ? (
                                  <div className="flex items-center justify-between"><span className="text-[11px]">抠像颜色</span><input type="color" value={l.keying.color} onChange={(e) => updateL({ keying: { ...l.keying, color: e.target.value } })} className="w-7 h-5 bg-transparent border-0" /></div>
                                ) : (
                                  <select value={l.keying.lumaMode || 'black'} onChange={(e) => updateL({ keying: { ...l.keying, lumaMode: e.target.value as 'black' | 'white' } })} className="w-full pro-select"><option value="black">抠除黑底</option><option value="white">抠除白底</option></select>
                                )}
                                <ParamRow label="容差" val={l.keying.tolerance} min={0} max={100} defVal={25} onChange={(v) => updateL({ keying: { ...l.keying, tolerance: v } })} />
                                <ParamRow label="柔和" val={l.keying.softness} min={0} max={100} defVal={10} onChange={(v) => updateL({ keying: { ...l.keying, softness: v } })} />
                              </div>}
                            </div>
                          )}
                        </div>
                      );
                    })()}

                    {inspectorTarget === 'cell' && (() => {
                      const k = cellKey(selectedCell.layerIdx, selectedCell.cueIdx);
                      const cell = cells[k];
                      const media = cell ? findMedia(cell.mediaId) : null;
                      if (!cell || !media) return null;
                      const updateCell = (patch: Partial<CellConfig>) => setCells((prev) => ({ ...prev, [k]: { ...prev[k], ...patch } }));
                      const selLayer = layers[selectedCell.layerIdx];
                      const nInfo = selLayer && nativePort > 0 ? nativeTelemetryRef.current.layers[selLayer.id] : null;
                      const mediaDur = Math.max(0.1, (nInfo?.hasMedia && nInfo.d > 0) ? nInfo.d : (media.duration || 60));
                      const curPlayT = (nInfo?.hasMedia ? nInfo.t : (selLayer?.elapsed || 0));
                      const effIn = Math.max(0, Math.min(mediaDur - 0.1, cell.inPoint || 0));
                      const effOut = (cell.outPoint && cell.outPoint > effIn + 0.05 && cell.outPoint <= mediaDur) ? cell.outPoint : mediaDur;
                      const effTotal = Math.max(0, effOut - effIn);
                      const cellAllFeather = Math.round((cell.feather.top + cell.feather.bottom + cell.feather.left + cell.feather.right) / 4);
                      return (
                        <div className="space-y-2.5">
                          <div className="pb-1.5 border-b text-xs font-bold truncate" style={{ borderColor: 'var(--border-subtle)' }}>{media.name}</div>
                          {renderTestPatternEditor(media)}
                          <div className="grid grid-cols-2 gap-1.5">
                            <label className="block"><span className="text-[10px]" style={{ color: 'var(--text-muted)' }}>完播动作</span><select value={cell.playMode} onChange={(e) => updateCell({ playMode: e.target.value as PlayMode })} className="mt-0.5 w-full pro-select">{PLAY_MODES.map((pm) => <option key={pm.id} value={pm.id}>{pm.label}</option>)}</select></label>
                            <label className="block"><span className="text-[10px]" style={{ color: 'var(--text-muted)' }}>缩放模式</span><select value={cell.scaleMode} onChange={(e) => updateCell({ scaleMode: e.target.value as ScaleMode })} className="mt-0.5 w-full pro-select">{SCALE_MODES.map((s) => <option key={s.id} value={s.id}>{s.label}</option>)}</select></label>
                          </div>
                          {cell.playMode === 'jump_cue' && <select value={cell.jumpTargetCueId} onChange={(e) => updateCell({ jumpTargetCueId: e.target.value })} className="w-full pro-select" style={{ borderColor: 'var(--accent)' }}>{cues.map((q) => <option key={q.id} value={q.id}>{q.title} · {q.name}</option>)}</select>}
                          {cell.playMode === 'jump_media' && <select value={cell.jumpTargetMediaId} onChange={(e) => updateCell({ jumpTargetMediaId: e.target.value })} className="w-full pro-select" style={{ borderColor: 'var(--accent)' }}>{userMedia.filter((m) => isMediaCompatibleWithLayer(layers[selectedCell.layerIdx], m)).map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}</select>}

                          {/* Mirror Controls (Horizontal / Vertical) */}
                          <div className="flex items-center justify-between px-2.5 py-1.5 rounded border text-[11px]" style={{ background: 'var(--bg-surface)', borderColor: 'var(--border-subtle)' }}>
                            <span style={{ color: 'var(--text-secondary)' }}>镜像</span>
                            <div className="flex items-center gap-4">
                              <label className="flex items-center gap-1.5 cursor-pointer"><input type="checkbox" checked={!!cell.flipH} onChange={(e) => updateCell({ flipH: e.target.checked })} /> 水平</label>
                              <label className="flex items-center gap-1.5 cursor-pointer"><input type="checkbox" checked={!!cell.flipV} onChange={(e) => updateCell({ flipV: e.target.checked })} /> 垂直</label>
                            </div>
                          </div>

                          <div className="grid grid-cols-2 gap-1.5">
                            <label className="block"><span className="text-[10px]" style={{ color: 'var(--text-muted)' }}>叠加模式</span><select value={cell.blendMode} onChange={(e) => updateCell({ blendMode: e.target.value as BlendMode })} className="mt-0.5 w-full pro-select">{BLEND_MODES.map((b) => <option key={b.id} value={b.id}>{b.label}</option>)}</select></label>
                            <label className="block"><span className="text-[10px]" style={{ color: 'var(--text-muted)' }}>倍速</span><select value={cell.speed} onChange={(e) => updateCell({ speed: Number(e.target.value) })} className="mt-0.5 w-full pro-select"><option value={0.5}>0.5×</option><option value={1}>1.0×</option><option value={1.5}>1.5×</option><option value={2}>2.0×</option></select></label>
                          </div>
                          <ParamRow label="音量" val={cell.volume} min={0} max={100} defVal={100} onChange={(v) => updateCell({ volume: v })} />

                          {/* Media Duration Trim Section (Matching Reference Screenshot 1) */}
                          <div className="rounded border p-2.5 space-y-1.5" style={{ background: 'var(--bg-surface)', borderColor: 'var(--border-subtle)' }}>
                            <div className="text-[11px] font-semibold pb-1 border-b flex items-center justify-between" style={{ borderColor: 'var(--border-subtle)' }}>
                              <span>时长裁剪</span>
                              <span className="mono text-[10px]" style={{ color: 'var(--text-muted)' }}>HH:MM:SS.mmm</span>
                            </div>
                            <div className="flex items-center gap-2 text-[11px]">
                              <span className="w-14 shrink-0" style={{ color: 'var(--text-muted)' }}>媒体时长</span>
                              <div className="flex-1 mono px-2 py-1 rounded border text-[11px]" style={{ background: 'var(--bg-input)', borderColor: 'var(--border-subtle)', color: 'var(--text-muted)' }}>{fmtHMSms(mediaDur)}</div>
                            </div>
                            <div className="flex items-center gap-1.5 text-[11px]">
                              <span className="w-14 shrink-0" style={{ color: 'var(--text-secondary)' }}>开始时间</span>
                              <input
                                key={`in_${k}_${effIn.toFixed(3)}`}
                                defaultValue={fmtHMSms(effIn)}
                                onBlur={(e) => {
                                  const v = parseHMSms(e.target.value);
                                  if (v !== null) updateCell({ inPoint: Math.max(0, Math.min(effOut - 0.1, v)) });
                                }}
                                onKeyDown={(e) => { if (e.key === 'Enter') (e.target as HTMLInputElement).blur(); }}
                                className="flex-1 pro-input mono text-[11px] py-1 min-w-0"
                              />
                              <button
                                title="将当前播放时间设为开始时间"
                                onClick={() => updateCell({ inPoint: Math.max(0, Math.min(effOut - 0.1, curPlayT)) })}
                                className="w-6 h-6 rounded pro-btn flex items-center justify-center text-[11px] shrink-0">✂</button>
                              <button
                                title="复位开始时间为 0"
                                onClick={() => updateCell({ inPoint: 0 })}
                                className="w-6 h-6 rounded pro-btn flex items-center justify-center text-[11px] shrink-0">↺</button>
                            </div>
                            <div className="flex items-center gap-1.5 text-[11px]">
                              <span className="w-14 shrink-0" style={{ color: 'var(--text-secondary)' }}>结束时间</span>
                              <input
                                key={`out_${k}_${effOut.toFixed(3)}`}
                                defaultValue={fmtHMSms(effOut)}
                                onBlur={(e) => {
                                  const v = parseHMSms(e.target.value);
                                  if (v !== null) updateCell({ outPoint: Math.max(effIn + 0.1, Math.min(mediaDur, v)) });
                                }}
                                onKeyDown={(e) => { if (e.key === 'Enter') (e.target as HTMLInputElement).blur(); }}
                                className="flex-1 pro-input mono text-[11px] py-1 min-w-0"
                              />
                              <button
                                title="将当前播放时间设为结束时间"
                                onClick={() => updateCell({ outPoint: Math.max(effIn + 0.1, Math.min(mediaDur, curPlayT)) })}
                                className="w-6 h-6 rounded pro-btn flex items-center justify-center text-[11px] shrink-0">✂</button>
                              <button
                                title="复位结束时间为完整时长"
                                onClick={() => updateCell({ outPoint: mediaDur })}
                                className="w-6 h-6 rounded pro-btn flex items-center justify-center text-[11px] shrink-0">↺</button>
                            </div>
                            <div className="flex items-center gap-2 text-[11px]">
                              <span className="w-14 shrink-0" style={{ color: 'var(--text-muted)' }}>有效总长</span>
                              <div className="flex-1 mono px-2 py-1 rounded border text-[11px] font-semibold" style={{ background: 'var(--bg-input)', borderColor: 'var(--border-subtle)', color: 'var(--accent)' }}>{fmtHMSms(effTotal)}</div>
                            </div>
                          </div>

                          <div className="rounded border overflow-hidden" style={{ background: 'var(--bg-surface)', borderColor: 'var(--border-subtle)' }}>
                            <button onClick={() => toggleAcc('color')} className="w-full px-3 py-2 flex items-center justify-between text-[11px] font-semibold"><span>颜色调整</span><span>{acc.color ? '▾' : '▸'}</span></button>
                            {acc.color && <div className="p-2.5 border-t" style={{ borderColor: 'var(--border-subtle)' }}>{renderColorSection(cell.color, (next) => updateCell({ color: next }))}</div>}
                          </div>
                          <div className="rounded border overflow-hidden" style={{ background: 'var(--bg-surface)', borderColor: 'var(--border-subtle)' }}>
                            <button onClick={() => toggleAcc('crop')} className="w-full px-3 py-2 flex items-center justify-between text-[11px] font-semibold"><span>裁剪</span><span>{acc.crop ? '▾' : '▸'}</span></button>
                            {acc.crop && <div className="p-2.5 space-y-1.5 border-t" style={{ borderColor: 'var(--border-subtle)' }}>
                              <ParamRow label="上裁剪" val={cell.crop.top} min={0} max={100} onChange={(v) => updateCell({ crop: { ...cell.crop, top: v } })} />
                              <ParamRow label="下裁剪" val={cell.crop.bottom} min={0} max={100} onChange={(v) => updateCell({ crop: { ...cell.crop, bottom: v } })} />
                              <ParamRow label="左裁剪" val={cell.crop.left} min={0} max={100} onChange={(v) => updateCell({ crop: { ...cell.crop, left: v } })} />
                              <ParamRow label="右裁剪" val={cell.crop.right} min={0} max={100} onChange={(v) => updateCell({ crop: { ...cell.crop, right: v } })} />
                            </div>}
                          </div>
                          <div className="rounded border overflow-hidden" style={{ background: 'var(--bg-surface)', borderColor: 'var(--border-subtle)' }}>
                            <button onClick={() => toggleAcc('feather')} className="w-full px-3 py-2 flex items-center justify-between text-[11px] font-semibold"><span>羽化</span><span>{acc.feather ? '▾' : '▸'}</span></button>
                            {acc.feather && <div className="p-2.5 space-y-1.5 border-t" style={{ borderColor: 'var(--border-subtle)' }}>
                              <label className="flex items-center justify-between text-[11px] pb-1 border-b" style={{ borderColor: 'var(--border-subtle)' }}><span>边缘透明</span><input type="checkbox" checked={!!cell.featherAlpha} onChange={(e) => updateCell({ featherAlpha: e.target.checked })} /></label>
                              <ParamRow label="整体羽化" val={cellAllFeather} min={0} max={100} onChange={(v) => updateCell({ feather: { top: v, bottom: v, left: v, right: v } })} />
                              <div className="pt-1 border-t space-y-1.5" style={{ borderColor: 'var(--border-subtle)' }}>
                                <ParamRow label="上羽化" val={cell.feather.top} min={0} max={100} onChange={(v) => updateCell({ feather: { ...cell.feather, top: v } })} />
                                <ParamRow label="下羽化" val={cell.feather.bottom} min={0} max={100} onChange={(v) => updateCell({ feather: { ...cell.feather, bottom: v } })} />
                                <ParamRow label="左羽化" val={cell.feather.left} min={0} max={100} onChange={(v) => updateCell({ feather: { ...cell.feather, left: v } })} />
                                <ParamRow label="右羽化" val={cell.feather.right} min={0} max={100} onChange={(v) => updateCell({ feather: { ...cell.feather, right: v } })} />
                              </div>
                            </div>}
                          </div>
                          {!isMac && (
                            <div className="rounded border overflow-hidden" style={{ background: 'var(--bg-surface)', borderColor: 'var(--border-subtle)' }}>
                              <button onClick={() => toggleAcc('keying')} className="w-full px-3 py-2 flex items-center justify-between text-[11px] font-semibold"><span>抠像</span><span>{acc.keying ? '▾' : '▸'}</span></button>
                              {acc.keying && <div className="p-2.5 space-y-1.5 border-t" style={{ borderColor: 'var(--border-subtle)' }}>
                                <label className="flex justify-between text-[11px]"><span>启用抠像</span><input type="checkbox" checked={cell.keying.enabled} onChange={(e) => updateCell({ keying: { ...cell.keying, enabled: e.target.checked } })} /></label>
                                <select value={cell.keying.mode} onChange={(e) => updateCell({ keying: { ...cell.keying, mode: e.target.value as 'chroma' | 'luma' } })} className="w-full pro-select"><option value="chroma">色键抠像</option><option value="luma">亮度抠像</option></select>
                                {cell.keying.mode === 'chroma' ? (
                                  <div className="flex items-center justify-between"><span className="text-[11px]">抠像颜色</span><input type="color" value={cell.keying.color} onChange={(e) => updateCell({ keying: { ...cell.keying, color: e.target.value } })} className="w-7 h-5 bg-transparent border-0" /></div>
                                ) : (
                                  <select value={cell.keying.lumaMode || 'black'} onChange={(e) => updateCell({ keying: { ...cell.keying, lumaMode: e.target.value as 'black' | 'white' } })} className="w-full pro-select"><option value="black">抠除黑底</option><option value="white">抠除白底</option></select>
                                )}
                                <ParamRow label="容差" val={cell.keying.tolerance} min={0} max={100} defVal={25} onChange={(v) => updateCell({ keying: { ...cell.keying, tolerance: v } })} />
                                <ParamRow label="柔和" val={cell.keying.softness} min={0} max={100} defVal={10} onChange={(v) => updateCell({ keying: { ...cell.keying, softness: v } })} />
                              </div>}
                            </div>
                          )}
                        </div>
                      );
                    })()}
                  </div>
          );

          const cuelistBody = (() => {
                  const nextIdx = cues.length > 0 ? (activeCueIdx + 1) % cues.length : 0;
                  const nextCue = cues[nextIdx];
                  // Compute live elapsed & duration from native telemetry (matches topbar countdown 1:1!)
                  let liveElapsed = playState === 'stopped' ? 0 : (activeCue?.elapsed || 0);
                  let liveDur = activeCue?.duration || 0;
                  if (activeCue && playState !== 'stopped' && nativePortRef.current > 0) {
                    let bestT = -1;
                    let bestD = 0;
                    for (const l of layers) {
                      if (l.kind === 'label') continue;
                      if (layerActiveCues[l.id] !== activeCue.id) continue;
                      const ni = nativeTelemetryRef.current.layers[l.id];
                      if (ni && ni.hasMedia) {
                        if (ni.t > bestT) bestT = ni.t;
                        if (ni.d > bestD) bestD = ni.d;
                      }
                    }
                    if (bestT >= 0) liveElapsed = bestT;
                    if (bestD > 0) liveDur = bestD;
                  }
                  const actPct = liveDur > 0 ? Math.min(100, (liveElapsed / liveDur) * 100) : 0;
                  const actRem = Math.max(0, liveDur - liveElapsed);
                  const filtered = cues
                    .map((c, idx) => ({ c, idx }))
                    .filter(({ c }) => !cuelistSearch || `${c.title} ${c.name} ${c.note}`.toLowerCase().includes(cuelistSearch.toLowerCase()));
                  return (
                    <div className="flex-1 flex flex-col min-h-0 overflow-hidden" style={{ background: '#0b0d12' }}>
                      {/* Top ON AIR + NEXT Dashboard */}
                      <div className="p-2.5 border-b space-y-2 shrink-0" style={{ borderColor: 'var(--border-subtle)', background: '#0f1219' }}>
                        <div className="p-2.5 rounded-lg border space-y-2" style={{ background: 'linear-gradient(135deg, rgba(30,41,59,0.72), rgba(15,23,42,0.92))', borderColor: playState === 'playing' ? '#38bdf8' : 'var(--border-strong)' }}>
                          <div className="flex items-start justify-between gap-2">
                            <div className="min-w-0">
                              <div className="flex items-center gap-1.5 text-[10px] font-semibold" style={{ color: playState === 'playing' ? '#34d399' : 'var(--text-muted)' }}>
                                <span className="w-1.5 h-1.5 rounded-full" style={{ background: playState === 'playing' ? '#22c55e' : '#64748b' }} />
                                <span>{playState === 'playing' ? 'ON AIR · 正在播放' : playState === 'paused' ? 'PAUSED · 已暂停' : 'STANDBY · 待机'}</span>
                              </div>
                              <div className="text-[13px] font-bold text-white truncate mt-0.5">
                                {activeCue ? `${activeCue.title}${activeCue.name ? ` · ${activeCue.name}` : ''}` : '无 Cue'}
                              </div>
                            </div>
                            <div className="px-2 py-1 rounded border text-right shrink-0" style={{ background: '#090b10', borderColor: 'var(--border-strong)' }}>
                              <div className="text-[8px] leading-none" style={{ color: 'var(--text-muted)' }}>剩余</div>
                              <div className="mono text-sm font-bold leading-tight mt-0.5" style={{ color: actRem <= 5 && playState === 'playing' ? '#ef4444' : '#34d399' }}>{fmtMS(actRem)}</div>
                            </div>
                          </div>
                          <div className="w-full h-1.5 rounded-full overflow-hidden" style={{ background: '#1e2430' }}>
                            <div className="h-full rounded-full transition-all" style={{ width: `${playState === 'stopped' ? 0 : actPct}%`, background: activeCue?.color || '#38bdf8' }} />
                          </div>
                          <div className="flex items-center justify-between mono text-[10px]" style={{ color: 'var(--text-secondary)' }}>
                            <span>已播 {fmtMS(liveElapsed)} / 总长 {fmtMS(liveDur)}</span>
                            <span style={{ color: 'var(--ok)' }}>{activeCue?.tc || '00:00:00:00'}</span>
                          </div>
                        </div>

                        {/* NEXT + Quick GO / Pause */}
                        <div className="flex items-center gap-2">
                          <div className="flex-1 min-w-0 px-2 py-1 rounded border" style={{ background: '#12151e', borderColor: 'var(--border-subtle)' }}>
                            <div className="text-[9px] text-amber-400 font-semibold leading-none">NEXT · 下一节点</div>
                            <div className="text-[11px] font-semibold truncate mt-0.5">{nextCue ? `${nextCue.title}${nextCue.name ? ` · ${nextCue.name}` : ''}` : '-'}</div>
                          </div>
                          <button onClick={() => triggerCue(nextIdx)} className="px-3.5 py-2 rounded-md text-xs font-bold text-white shrink-0 shadow" style={{ background: '#2563eb' }}>▶ Go</button>
                          <button onClick={() => triggerCue(activeCueIdx)} className="px-2.5 py-2 rounded-md text-xs pro-btn shrink-0">{playState === 'playing' ? '⏸' : '▶'}</button>
                        </div>

                        <input
                          type="text"
                          placeholder="搜索 Cue 编号、节目名或备注…"
                          value={cuelistSearch}
                          onChange={(e) => setCuelistSearch(e.target.value)}
                          className="w-full pro-input py-1"
                        />
                      </div>

                      {/* Cue Rows List (Compact + Keyboard Up/Down + Mouse Drag-Reorder synced with Run Show!) */}
                      <div
                        tabIndex={0}
                        onKeyDown={(e) => {
                          if (e.key === 'ArrowUp') {
                            e.preventDefault();
                            setSelectedCueIdx((s) => Math.max(0, s - 1));
                            setInspectorTarget('cue');
                          } else if (e.key === 'ArrowDown') {
                            e.preventDefault();
                            setSelectedCueIdx((s) => Math.min(cues.length - 1, s + 1));
                            setInspectorTarget('cue');
                          } else if (e.key === 'Enter') {
                            e.preventDefault();
                            triggerCue(selectedCueIdx);
                          }
                        }}
                        className="flex-1 overflow-y-auto p-1.5 space-y-1 outline-none">
                        {filtered.map(({ c, idx }) => {
                          const isAct = idx === activeCueIdx;
                          const isLive = isAct && playState === 'playing';
                          const isSel = selectedCueIdx === idx;
                          const numStr = String(idx + 1).padStart(2, '0');
                          return (
                            <div key={c.id}
                              draggable
                              onDragStart={(e) => { e.dataTransfer.setData('text/svp-cue-reorder', String(idx)); }}
                              onDragOver={(e) => e.preventDefault()}
                              onDrop={(e) => {
                                e.preventDefault();
                                const fromRaw = e.dataTransfer.getData('text/svp-cue-reorder');
                                if (fromRaw !== '') reorderCues(Number(fromRaw), idx);
                              }}
                              onClick={() => { setSelectedCueIdx(idx); setInspectorTarget('cue'); }}
                              onDoubleClick={() => triggerCue(idx)}
                              className="px-2 py-1 rounded border flex items-center gap-1.5 cursor-pointer transition-colors"
                              style={{
                                background: isAct ? 'rgba(139,92,246,0.16)' : isSel ? 'rgba(56,152,236,0.12)' : '#12151e',
                                borderColor: isSel ? '#38bdf8' : isAct ? '#e2e8f0' : `${c.color}77`,
                                boxShadow: isAct ? `0 0 0 1px ${c.color}55` : 'none'
                              }}>
                              <button
                                onClick={(e) => { e.stopPropagation(); triggerCue(idx); }}
                                className="px-2 py-0.5 rounded text-[10px] font-bold shrink-0"
                                style={{
                                  background: isLive ? c.color : 'rgba(15,18,26,0.9)',
                                  color: isLive ? '#000' : c.color,
                                  border: `1px solid ${c.color}`
                                }}>
                                {isLive ? '⏸' : 'Go'}
                              </button>
                              <span className="mono text-[10px] font-bold w-5 shrink-0" style={{ color: c.color }}>{isLive ? `▶${numStr}` : numStr}</span>
                              <div className="min-w-0 flex-1 flex items-center justify-between gap-1.5">
                                <span className="font-semibold truncate" style={{ color: c.nameColor || '#ffffff', fontSize: `${c.nameSize || 11}px` }}>{c.name || c.title}</span>
                                <span className="mono text-[9px] shrink-0" style={{ color: 'var(--text-muted)' }}>{c.tc}</span>
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  );
          })();

          const statusBody = (() => {
                  if (!activeCue) return <div className="p-3 text-xs" style={{ color: 'var(--text-muted)' }}>暂无活跃 Cue</div>;
                  const activeLayers = layers.map((l, i) => ({ l, i, cell: getCell(i, activeCueIdx) })).filter((x) => !!x.cell);
                  const seekLayerReal = (layerIndex: number, targetSec: number, fast = false) => {
                    const layer = layers[layerIndex];
                    if (nativePortRef.current > 0 && layer) {
                      if (fast) {
                        const nowMs = performance.now();
                        if (nowMs - lastSeekTsRef.current < 85) return;
                        lastSeekTsRef.current = nowMs;
                      }
                      window.svpApi?.engineCmd?.({ cmd: 'seek', layerId: layer.id, time: targetSec, fast });
                      return;
                    }
                    const cell = getCell(layerIndex, activeCueIdx);
                    const m = cell ? findMedia(cell.mediaId) : null;
                    if (m?.mediaUrl) seekMediaUrl(m.mediaUrl, targetSec, layer?.id);
                  };
                  const seekAllActiveReal = (targetSec: number, fast = false) => {
                    if (nativePortRef.current > 0) {
                      if (fast) {
                        const nowMs = performance.now();
                        if (nowMs - lastSeekTsRef.current >= 85) {
                          lastSeekTsRef.current = nowMs;
                          window.svpApi?.engineCmd?.({ cmd: 'seek', layerId: '*', time: targetSec, fast: true });
                        }
                      } else {
                        window.svpApi?.engineCmd?.({ cmd: 'seek', layerId: '*', time: targetSec, fast: false });
                      }
                    } else {
                      activeLayers.forEach(({ i }) => seekLayerReal(i, targetSec, fast));
                      if (!fast && outputsActive) window.setTimeout(() => window.svpApi?.syncOutputs(buildOutputPayload(true)), 20);
                    }
                    setCues((p) => p.map((c, idx) => (idx === activeCueIdx ? { ...c, elapsed: targetSec } : c)));
                    setLayers((p) => p.map((l) => ({ ...l, elapsed: targetSec })));
                  };
                  return (
                    <div className="flex-1 overflow-y-auto p-3 space-y-2.5">
                      <div className="flex justify-between pb-2 border-b" style={{ borderColor: 'var(--border-subtle)' }}>
                        <span className="font-bold">{activeCue.title} · {activeLayers.length} 活跃图层</span>
                        <label className="flex items-center gap-1.5"><input type="checkbox" checked={playbackSync} onChange={(e) => setPlaybackSync(e.target.checked)} /> 同步 {playbackSync ? '开' : '关'}</label>
                      </div>
                      <div className="p-2.5 rounded border space-y-1" style={{ background: 'var(--bg-surface)', borderColor: 'var(--accent)' }}>
                        <div className="flex justify-between text-[11px]"><span>总进度</span><span className="mono">{fmtMS(activeCue.elapsed)} / {fmtMS(activeCue.duration)}</span></div>
                        <input
                          type="range"
                          min={0}
                          max={Math.max(1, activeCue.duration)}
                          step={0.1}
                          value={Math.min(activeCue.duration, activeCue.elapsed)}
                          onChange={(e) => seekAllActiveReal(Number(e.target.value), true)}
                          onPointerUp={(e) => seekAllActiveReal(Number((e.target as HTMLInputElement).value), false)}
                          className="pro-slider w-full"
                        />
                      </div>
                      {activeLayers.map(({ l, i, cell }) => {
                        const m = cell ? findMedia(cell.mediaId) : null;
                        const nInfo = nativePortRef.current > 0 ? nativeTelemetryRef.current.layers[l.id] : null;
                        const realInfo = nInfo && nInfo.hasMedia
                          ? { currentTime: nInfo.t, duration: nInfo.d }
                          : (m?.mediaUrl ? getMediaPlaybackInfo(m.mediaUrl, l.id) : null);
                        const maxDur = Math.max(1, realInfo?.duration || m?.duration || activeCue.duration || 60);
                        const curPos = Math.min(maxDur, realInfo ? realInfo.currentTime : l.elapsed);
                        return (
                          <div key={l.id} className="p-2 rounded border space-y-1" style={{ background: 'var(--bg-surface)', borderColor: 'var(--border-subtle)' }}>
                            <div className="flex justify-between text-[11px] gap-2"><span className="truncate">{l.name} · {m?.name}</span><span className="mono">{fmtMS(curPos)} / {fmtMS(maxDur)}</span></div>
                            <input
                              type="range"
                              min={0}
                              max={maxDur}
                              step={0.1}
                              value={curPos}
                              onChange={(e) => {
                                const v = Number(e.target.value);
                                if (playbackSync) {
                                  seekAllActiveReal(v, true);
                                } else {
                                  seekLayerReal(i, v, true);
                                  setLayers((p) => p.map((x, idx) => (idx === i ? { ...x, elapsed: v } : x)));
                                }
                              }}
                              onPointerUp={(e) => {
                                const v = Number((e.target as HTMLInputElement).value);
                                if (playbackSync) {
                                  seekAllActiveReal(v, false);
                                } else {
                                  seekLayerReal(i, v, false);
                                  setLayers((p) => p.map((x, idx) => (idx === i ? { ...x, elapsed: v } : x)));
                                  if (nativePortRef.current <= 0 && outputsActive) window.setTimeout(() => window.svpApi?.syncOutputs(buildOutputPayload(true)), 20);
                                }
                              }}
                              className="pro-slider w-full"
                            />
                          </div>
                        );
                      })}
                    </div>
                  );
          })();

          const panelMeta: Record<DockPanelId, { label: string; body: React.ReactNode }> = {
            preview: { label: '预监', body: previewBody },
            inspector: { label: '属性', body: inspectorBody },
            cuelist: { label: 'CueList Pro', body: cuelistBody },
            status: { label: '播放状态', body: statusBody }
          };

          const moveDockPanel = (fromId: DockPanelId, targetId: DockPanelId, targetCol?: 0 | 1) => {
            if (fromId === targetId && targetCol === undefined) return;
            setRightDockPanels((prev) => {
              const src = prev.find((p) => p.id === fromId);
              if (!src) return prev;
              const without = prev.filter((p) => p.id !== fromId);
              const dstIdx = without.findIndex((p) => p.id === targetId);
              const nextCol = targetCol !== undefined ? targetCol : (dstIdx >= 0 ? without[dstIdx].col : src.col);
              const moved: DockPanelItem = { ...src, col: nextCol };
              if (dstIdx >= 0) {
                without.splice(dstIdx, 0, moved);
              } else {
                without.push(moved);
              }
              return without;
            });
          };

          const renderDockCard = (item: DockPanelItem) => {
            const meta = panelMeta[item.id];
            return (
              <section
                key={item.id}
                onDragOver={(e) => e.preventDefault()}
                onDrop={(e) => {
                  e.preventDefault();
                  if (dragDockId && dragDockId !== item.id) {
                    moveDockPanel(dragDockId, item.id, item.col);
                    setDragDockId(null);
                  }
                }}
                className={`${item.collapsed ? 'shrink-0' : item.id === 'preview' ? 'flex-[0.95_1_190px] min-h-[160px]' : 'flex-1 min-h-[140px]'} rounded border flex flex-col overflow-hidden ma3-panel-inspector`}>
                <div
                  draggable
                  onDragStart={() => setDragDockId(item.id)}
                  onDragEnd={() => setDragDockId(null)}
                  className="h-7 px-2 border-b flex items-center justify-between gap-1.5 relative shrink-0 cursor-grab active:cursor-grabbing select-none"
                  style={{ background: 'var(--inspector-header)', borderColor: 'var(--inspector-border)' }}>
                  <div className="absolute top-0 left-0 right-0 h-[2px] pointer-events-none" style={{ background: 'linear-gradient(90deg, #f59e0b, transparent 65%)' }} />
                  <div className="flex items-center gap-1.5 min-w-0">
                    <span className="text-[10px] opacity-60" title="拖拽调整顺序或跨列">⋮⋮</span>
                    <span className="text-[11px] font-semibold truncate">{meta.label}</span>
                    {item.id === 'preview' && (
                      <span className="mono text-[9px] px-1.5 py-0.5 rounded shrink-0" style={{ background: preview.mode === 'idle' ? 'var(--bg-surface)' : 'var(--accent-soft)', color: preview.mode === 'idle' ? 'var(--text-muted)' : 'var(--accent)' }}>
                        {preview.mode === 'idle' ? '待机' : preview.mode === 'cue' ? '整组 Cue' : '单媒体'}
                      </span>
                    )}
                  </div>
                  <div className="flex items-center gap-1 shrink-0">
                    {item.id === 'preview' && (
                      <>
                        <span className="text-[10px]" style={{ color: 'var(--text-muted)' }} title="预监静音">🔇</span>
                        {preview.mode !== 'idle' && (
                          <button onClick={() => setPreview((p) => ({ ...p, mode: 'idle', mediaId: '', cueIdx: -1, layerIdx: -1 }))} className="px-1 py-0.5 text-[9px] pro-btn">停止</button>
                        )}
                      </>
                    )}
                    {rightDockMode === 'dual' && (
                      <button
                        onClick={() => setRightDockPanels((prev) => prev.map((p) => (p.id === item.id ? { ...p, col: p.col === 0 ? 1 : 0 } : p)))}
                        className="w-5 h-5 flex items-center justify-center rounded hover:bg-white/10 text-[10px]"
                        style={{ color: 'var(--text-muted)' }}
                        title="移到另一列">⇄</button>
                    )}
                    <button
                      onClick={() => setRightDockPanels((prev) => prev.map((p) => (p.id === item.id ? { ...p, collapsed: !p.collapsed } : p)))}
                      className="w-5 h-5 flex items-center justify-center rounded hover:bg-white/10 text-[10px]"
                      style={{ color: 'var(--text-muted)' }}
                      title={item.collapsed ? '展开面板' : '折叠面板'}>{item.collapsed ? '▢' : '—'}</button>
                    <button
                      onClick={() => setPanels((p) => ({ ...p, [item.id]: false }))}
                      className="w-5 h-5 flex items-center justify-center rounded hover:bg-white/10 text-[10px]"
                      style={{ color: 'var(--text-muted)' }}
                      title="隐藏面板">✕</button>
                  </div>
                </div>
                {!item.collapsed && meta.body}
              </section>
            );
          };

          const allChips: Array<{ id: DockPanelId; label: string }> = [
            ...(!isMac ? [{ id: 'preview' as DockPanelId, label: '预监' }] : []),
            { id: 'inspector', label: '属性' },
            { id: 'cuelist', label: 'CueList Pro' },
            { id: 'status', label: '播放状态' }
          ];

          return (
            <aside style={{ width: asideWidth }} className="shrink-0 flex flex-col min-h-0 overflow-hidden gap-1.5">
              {/* Top Modular Dock Control Bar: Independent Toggle Chips + Single/Dual Layout Switcher */}
              <div className="h-8 px-1.5 rounded border flex items-center justify-between gap-1 shrink-0" style={{ background: 'var(--inspector-header)', borderColor: 'var(--inspector-border)' }}>
                <div className="flex items-center gap-1 min-w-0 overflow-x-auto">
                  {allChips.map((ch) => {
                    const active = panels[ch.id];
                    return (
                      <button
                        key={ch.id}
                        onClick={() => setPanels((p) => ({ ...p, [ch.id]: !p[ch.id] }))}
                        className="px-1.5 py-0.5 rounded text-[10px] font-semibold border whitespace-nowrap transition-colors"
                        style={active
                          ? { background: 'rgba(56,152,236,0.2)', borderColor: 'var(--accent)', color: '#e0f2fe' }
                          : { background: 'var(--bg-input)', borderColor: 'var(--border-subtle)', color: 'var(--text-muted)' }}>
                        {active ? '✓ ' : ''}{ch.label}
                      </button>
                    );
                  })}
                </div>
                <div className="flex items-center border rounded p-0.5 shrink-0" style={{ background: 'var(--bg-input)', borderColor: 'var(--border-subtle)' }}>
                  <button
                    onClick={() => setRightDockMode('single')}
                    className="px-1.5 py-0.5 rounded text-[10px] font-semibold"
                    style={rightDockMode === 'single' ? { background: 'var(--accent-solid)', color: '#fff' } : { color: 'var(--text-secondary)' }}>单列</button>
                  <button
                    onClick={() => setRightDockMode('dual')}
                    className="px-1.5 py-0.5 rounded text-[10px] font-semibold"
                    style={rightDockMode === 'dual' ? { background: 'var(--accent-solid)', color: '#fff' } : { color: 'var(--text-secondary)' }}>双列</button>
                </div>
              </div>

              {/* Modular Panel Columns (1-col stack OR 2-col side-by-side) */}
              {useDualCols ? (
                <div className="flex-1 flex gap-1.5 min-h-0 overflow-hidden">
                  <div
                    onDragOver={(e) => e.preventDefault()}
                    onDrop={(e) => {
                      e.preventDefault();
                      if (dragDockId) {
                        setRightDockPanels((prev) => prev.map((p) => (p.id === dragDockId ? { ...p, col: 0 } : p)));
                        setDragDockId(null);
                      }
                    }}
                    className="flex-1 min-w-0 flex flex-col gap-1.5 min-h-0 overflow-hidden">
                    {col0Panels.map(renderDockCard)}
                  </div>
                  <div
                    onDragOver={(e) => e.preventDefault()}
                    onDrop={(e) => {
                      e.preventDefault();
                      if (dragDockId) {
                        setRightDockPanels((prev) => prev.map((p) => (p.id === dragDockId ? { ...p, col: 1 } : p)));
                        setDragDockId(null);
                      }
                    }}
                    className="flex-1 min-w-0 flex flex-col gap-1.5 min-h-0 overflow-hidden">
                    {col1Panels.map(renderDockCard)}
                  </div>
                </div>
              ) : (
                <div className="flex-1 flex flex-col gap-1.5 min-h-0 overflow-hidden">
                  {visibleDockPanels.map(renderDockCard)}
                </div>
              )}
            </aside>
          );
        })()}
      </div>

      {/* CONTEXT MENUS */}
      {ctxMenu && (
        <div
          ref={ctxMenuRef}
          onClick={(e) => e.stopPropagation()}
          className={`fixed z-50 w-52 border rounded shadow-2xl py-1 text-xs ${(ctxMenu.kind === 'layer' || ctxMenu.kind === 'stageScreen' || ctxMenu.kind === 'stageLayer') ? 'overflow-visible' : 'max-h-[calc(100vh-16px)] overflow-y-auto'}`}
          style={{
            left: ctxMenuPos.left,
            top: ctxMenuPos.top,
            background: 'var(--bg-panel)',
            borderColor: 'var(--border-strong)'
          }}>
          {ctxMenu.kind === 'folder' && ctxMenu.id && (
            <>
              <button onClick={() => { handleImportMedia(ctxMenu.id); setCtxMenu(null); }} className="w-full px-3 py-1.5 text-left hover:bg-sky-500/20">导入素材到此文件夹</button>
              <button onClick={() => {
                const fl = mediaFolders.find((f) => f.id === ctxMenu.id);
                const fid = ctxMenu.id!;
                setInputModal({
                  title: '重命名文件夹',
                  value: fl?.name || '',
                  onConfirm: (val) => {
                    if (val.trim()) setMediaFolders((p) => p.map((x) => (x.id === fid ? { ...x, name: val.trim() } : x)));
                  }
                });
                setCtxMenu(null);
              }} className="w-full px-3 py-1.5 text-left hover:bg-sky-500/20">重命名文件夹</button>
              <button onClick={() => {
                const fid = ctxMenu.id!;
                setMediaFolders((p) => p.filter((x) => x.id !== fid));
                setUserMedia((p) => p.filter((m) => m.folderId !== fid));
                setCtxMenu(null);
                showToastMsg('已删除文件夹');
              }} className="w-full px-3 py-1.5 text-left text-rose-400 hover:bg-rose-500/20">删除文件夹</button>
            </>
          )}
          {ctxMenu.kind === 'media' && ctxMenu.id && (() => {
            const m = userMedia.find((x) => x.id === ctxMenu.id);
            if (!m) return null;
            return (
              <>
                <button onClick={() => { setPreview((p) => ({ ...p, mode: 'media', mediaId: m.id, layerIdx: -1, cueIdx: -1 })); setCtxMenu(null); }} className="w-full px-3 py-1.5 text-left hover:bg-sky-500/20">在预监中打开</button>
                <button onClick={() => { window.svpApi?.revealInFolder(m.path); setCtxMenu(null); }} className="w-full px-3 py-1.5 text-left hover:bg-sky-500/20">定位到磁盘路径</button>
                <button onClick={() => {
                  const mid = m.id;
                  setInputModal({
                    title: '重命名素材',
                    value: m.name,
                    onConfirm: (val) => {
                      if (val.trim()) setUserMedia((p) => p.map((x) => (x.id === mid ? { ...x, name: val.trim() } : x)));
                    }
                  });
                  setCtxMenu(null);
                }} className="w-full px-3 py-1.5 text-left hover:bg-sky-500/20">重命名素材</button>
                <button onClick={() => { handleReplaceMedia(m.id); setCtxMenu(null); }} className="w-full px-3 py-1.5 text-left hover:bg-sky-500/20">替换源文件…</button>
                <div className="my-1 border-t" style={{ borderColor: 'var(--border-subtle)' }} />
                <button onClick={() => { setUserMedia((p) => p.filter((x) => x.id !== m.id)); setCtxMenu(null); }} className="w-full px-3 py-1.5 text-left text-rose-400 hover:bg-rose-500/20">删除素材</button>
              </>
            );
          })()}
          {ctxMenu.kind === 'mediaBlank' && (
            <>
              <button onClick={() => { handleImportMedia(); setCtxMenu(null); }} className="w-full px-3 py-1.5 text-left hover:bg-sky-500/20">导入媒体文件</button>
              <button onClick={() => { handleImportFolder(); setCtxMenu(null); }} className="w-full px-3 py-1.5 text-left hover:bg-sky-500/20">导入文件夹</button>
              <button onClick={() => {
                setInputModal({
                  title: '新建文件夹',
                  value: `分组 ${mediaFolders.length + 1}`,
                  onConfirm: (val) => {
                    if (val.trim()) setMediaFolders((p) => [...p, { id: `f_${Date.now()}`, name: val.trim(), open: true }]);
                  }
                });
                setCtxMenu(null);
              }} className="w-full px-3 py-1.5 text-left hover:bg-sky-500/20">新建文件夹</button>
              <div className="my-1 border-t" style={{ borderColor: 'var(--border-subtle)' }} />
              <button onClick={() => {
                const unused = userMedia.filter((m) => !usedMediaIds.has(m.id));
                setSelectedMediaIds(new Set(unused.map((m) => m.id)));
                showToastMsg(unused.length ? `已选中 ${unused.length} 个未使用素材` : '所有素材均已使用');
                setCtxMenu(null);
              }} className="w-full px-3 py-1.5 text-left hover:bg-sky-500/20">选中未使用素材</button>
            </>
          )}
          {ctxMenu.kind === 'cue' && ctxMenu.cIdx !== undefined && (
            <>
              <button onClick={() => { insertCueAt(ctxMenu.cIdx!); setCtxMenu(null); }} className="w-full px-3 py-1.5 text-left hover:bg-sky-500/20">在前方插入 Cue</button>
              <button onClick={() => { insertCueAt(ctxMenu.cIdx! + 1); setCtxMenu(null); }} className="w-full px-3 py-1.5 text-left hover:bg-sky-500/20">在后方插入 Cue</button>
              <div className="my-1 border-t" style={{ borderColor: 'var(--border-subtle)' }} />
              <button onClick={() => { deleteCueAt(ctxMenu.cIdx!); setCtxMenu(null); }} className="w-full px-3 py-1.5 text-left text-rose-400 hover:bg-rose-500/20">删除 Cue</button>
            </>
          )}
          {ctxMenu.kind === 'cell' && ctxMenu.lIdx !== undefined && ctxMenu.cIdx !== undefined && (() => {
            const lIdx = ctxMenu.lIdx!;
            const cIdx = ctxMenu.cIdx!;
            const k = cellKey(lIdx, cIdx);
            const cell = getCell(lIdx, cIdx);
            const media = cell ? findMedia(cell.mediaId) : null;
            const setMode = (pm: PlayMode) => {
              if (!cell) return;
              setCells((prev) => ({ ...prev, [k]: { ...prev[k], playMode: pm } }));
              setCtxMenu(null);
            };
            const isPlayingThis = isCellPlaying(lIdx, cIdx);
            return (
              <>
                {cell && (
                  <>
                    <button onClick={() => { triggerSingleCell(lIdx, cIdx); setCtxMenu(null); }} className="w-full px-3 py-1.5 text-left hover:bg-sky-500/20 flex items-center gap-2">
                      <span className="w-3.5 text-center">▶</span><span>播放</span>
                    </button>
                    <button onClick={() => { if (isPlayingThis) { setPlayState('paused'); if (nativePortRef.current > 0) window.svpApi?.engineCmd?.({ cmd: 'pause' }); } setCtxMenu(null); }} className="w-full px-3 py-1.5 text-left hover:bg-sky-500/20 flex items-center gap-2">
                      <span className="w-3.5 text-center">⏸</span><span>暂停</span>
                    </button>
                    <div className="my-1 border-t" style={{ borderColor: 'var(--border-subtle)' }} />
                    {([
                      ['loop', '循环播放'],
                      ['stop_end', '停止播放'],
                      ['hold_last', '停在最后一帧'],
                      ['next_cue', '播放下一个节目'],
                      ['jump_cue', '跳转指定 Cue'],
                      ['jump_media', '跳转指定素材']
                    ] as const).map(([pm, lbl]) => (
                      <button key={pm} onClick={() => setMode(pm)} className="w-full px-3 py-1.5 text-left hover:bg-sky-500/20 flex items-center gap-2">
                        <span className="w-3.5 text-center font-bold" style={{ color: 'var(--accent)' }}>{cell.playMode === pm ? '✓' : ''}</span>
                        <span>{lbl}</span>
                      </button>
                    ))}
                    <div className="my-1 border-t" style={{ borderColor: 'var(--border-subtle)' }} />
                    <button onClick={() => {
                      if (media) {
                        setSelectedMediaId(media.id); setSelectedMediaIds(new Set([media.id]));
                        setFlashMediaId(media.id); window.setTimeout(() => setFlashMediaId(null), 1400);
                        document.getElementById(`media_card_${media.id}`)?.scrollIntoView({ behavior: 'smooth', block: 'center' });
                      }
                      setCtxMenu(null);
                    }} className="w-full px-3 py-1.5 text-left hover:bg-sky-500/20">定位媒体库素材</button>
                    {media?.path && (
                      <button onClick={() => { window.svpApi?.revealInFolder(media.path); setCtxMenu(null); }} className="w-full px-3 py-1.5 text-left hover:bg-sky-500/20">打开文件位置</button>
                    )}
                    <button onClick={() => {
                      focusStageOnLayer(lIdx);
                      setCtxMenu(null);
                    }} className="w-full px-3 py-1.5 text-left hover:bg-sky-500/20">舞台定位图层</button>
                    <div className="my-1 border-t" style={{ borderColor: 'var(--border-subtle)' }} />
                    <button onClick={() => {
                      clipboardCellPropsRef.current = {
                        playMode: cell.playMode, scaleMode: cell.scaleMode, blendMode: cell.blendMode,
                        speed: cell.speed, volume: cell.volume, muted: cell.muted,
                        flipH: !!cell.flipH, flipV: !!cell.flipV,
                        inPoint: cell.inPoint, outPoint: cell.outPoint,
                        color: { ...cell.color }, crop: { ...cell.crop }, feather: { ...cell.feather },
                        featherAlpha: !!cell.featherAlpha, keying: { ...cell.keying }
                      };
                      showToastMsg('已复制单元格属性');
                      setCtxMenu(null);
                    }} className="w-full px-3 py-1.5 text-left hover:bg-sky-500/20">复制属性</button>
                    <button
                      disabled={!clipboardCellPropsRef.current}
                      onClick={() => {
                        if (!clipboardCellPropsRef.current) return;
                        setCells((prev) => ({ ...prev, [k]: { ...prev[k], ...clipboardCellPropsRef.current } }));
                        showToastMsg('已粘贴单元格属性');
                        setCtxMenu(null);
                      }}
                      className="w-full px-3 py-1.5 text-left hover:bg-sky-500/20 disabled:opacity-40">粘贴属性</button>
                  </>
                )}
                {cell && (
                  <>
                    <div className="my-1 border-t" style={{ borderColor: 'var(--border-subtle)' }} />
                    <button onClick={() => { deleteCellAt(lIdx, cIdx); setCtxMenu(null); }} className="w-full px-3 py-1.5 text-left text-rose-400 hover:bg-rose-500/20 flex items-center justify-between"><span>删除</span><span className="mono text-[10px]">Del</span></button>
                  </>
                )}
              </>
            );
          })()}
          {ctxMenu.kind === 'layer' && ctxMenu.lIdx !== undefined && (() => {
            const lIdx = ctxMenu.lIdx!;
            const l = layers[lIdx];
            if (!l) return null;
            const vCount = layers.filter((x) => x.kind === 'video').length;
            const canDelete = !l.locked && (l.kind !== 'video' || vCount > 1);
            const hasCopiedLayer = !!clipboardLayerRef.current;
            return (
              <>
                <button
                  onMouseEnter={() => setLayerInsertSubOpen(false)}
                  onClick={() => { addVideoLayerSafe(); setCtxMenu(null); }}
                  className="w-full px-3 py-1.5 text-left hover:bg-sky-500/20">添加视频层</button>
                <button
                  onMouseEnter={() => setLayerInsertSubOpen(false)}
                  onClick={() => { addLabelLayerSafe(); setCtxMenu(null); }}
                  className="w-full px-3 py-1.5 text-left hover:bg-sky-500/20">添加标签层</button>
                <button
                  onMouseEnter={() => setLayerInsertSubOpen(false)}
                  onClick={() => { addAudioLayerSafe(); setCtxMenu(null); }}
                  className="w-full px-3 py-1.5 text-left hover:bg-sky-500/20">添加音频层</button>
                <div className="my-1 border-t" style={{ borderColor: 'var(--border-subtle)' }} />
                <div
                  className="relative"
                  onMouseEnter={() => setLayerInsertSubOpen(true)}
                  onMouseLeave={() => setLayerInsertSubOpen(false)}>
                  <button
                    onClick={() => setLayerInsertSubOpen((o) => !o)}
                    className="w-full px-3 py-1.5 text-left hover:bg-sky-500/20 flex items-center justify-between">
                    <span>插入图层</span>
                    <span className="text-[10px]" style={{ color: 'var(--text-muted)' }}>▸</span>
                  </button>
                  {layerInsertSubOpen && (
                    <div
                      className="absolute left-full top-0 ml-0.5 w-48 border rounded shadow-2xl py-1 text-xs z-50"
                      style={{ background: 'var(--bg-panel)', borderColor: 'var(--border-strong)' }}>
                      <button onClick={() => { insertLayerAt(lIdx, 'video'); setCtxMenu(null); }} className="w-full px-3 py-1.5 text-left hover:bg-sky-500/20">在上方插入视频层</button>
                      <button onClick={() => { insertLayerAt(lIdx, 'label'); setCtxMenu(null); }} className="w-full px-3 py-1.5 text-left hover:bg-sky-500/20">在上方插入标签层</button>
                      <button
                        disabled={!hasCopiedLayer}
                        onClick={() => { insertLayerAt(lIdx, 'copied'); setCtxMenu(null); }}
                        className="w-full px-3 py-1.5 text-left hover:bg-sky-500/20 disabled:opacity-40">上方插入已复制图层</button>
                      <div className="my-1 border-t" style={{ borderColor: 'var(--border-subtle)' }} />
                      <button onClick={() => { insertLayerAt(lIdx + 1, 'video'); setCtxMenu(null); }} className="w-full px-3 py-1.5 text-left hover:bg-sky-500/20">在下方插入视频层</button>
                      <button onClick={() => { insertLayerAt(lIdx + 1, 'label'); setCtxMenu(null); }} className="w-full px-3 py-1.5 text-left hover:bg-sky-500/20">在下方插入标签层</button>
                      <button
                        disabled={!hasCopiedLayer}
                        onClick={() => { insertLayerAt(lIdx + 1, 'copied'); setCtxMenu(null); }}
                        className="w-full px-3 py-1.5 text-left hover:bg-sky-500/20 disabled:opacity-40">在下方插入已复制图层</button>
                    </div>
                  )}
                </div>
                <div className="my-1 border-t" style={{ borderColor: 'var(--border-subtle)' }} />
                <button
                  onMouseEnter={() => setLayerInsertSubOpen(false)}
                  onClick={() => {
                    clipboardLayerRef.current = { ...l, feather: { ...l.feather }, keying: { ...l.keying } };
                    showToastMsg(`已复制图层：${l.name}`);
                    setCtxMenu(null);
                  }}
                  className="w-full px-3 py-1.5 text-left hover:bg-sky-500/20 flex items-center justify-between">
                  <span>复制</span>
                  <span className="mono text-[10px]" style={{ color: 'var(--text-muted)' }}>{isMac ? '⌘C' : 'Ctrl+C'}</span>
                </button>
                <button
                  disabled={!hasCopiedLayer}
                  onMouseEnter={() => setLayerInsertSubOpen(false)}
                  onClick={() => { insertLayerAt(lIdx, 'copied'); setCtxMenu(null); }}
                  className="w-full px-3 py-1.5 text-left hover:bg-sky-500/20 disabled:opacity-40 flex items-center justify-between">
                  <span>粘贴</span>
                  <span className="mono text-[10px]" style={{ color: 'var(--text-muted)' }}>{isMac ? '⌘V' : 'Ctrl+V'}</span>
                </button>
                <button
                  disabled={!canDelete}
                  onMouseEnter={() => setLayerInsertSubOpen(false)}
                  onClick={() => {
                    if (!canDelete) return;
                    setLayers((prev) => prev.filter((_, i) => i !== lIdx));
                    setSelectedLayerIdx(Math.max(0, lIdx - 1));
                    setCtxMenu(null);
                  }}
                  className="w-full px-3 py-1.5 text-left text-rose-400 hover:bg-rose-500/20 disabled:opacity-40 flex items-center justify-between">
                  <span>删除</span>
                  <span className="mono text-[10px]">Del</span>
                </button>
                <div className="my-1 border-t" style={{ borderColor: 'var(--border-subtle)' }} />
                <button
                  onMouseEnter={() => setLayerInsertSubOpen(false)}
                  onClick={() => { focusStageOnLayer(lIdx); setCtxMenu(null); }}
                  className="w-full px-3 py-1.5 text-left hover:bg-sky-500/20">舞台定位</button>
                <div className="my-1 border-t" style={{ borderColor: 'var(--border-subtle)' }} />
                <button
                  disabled={lIdx <= 0}
                  onMouseEnter={() => setLayerInsertSubOpen(false)}
                  onClick={() => {
                    if (lIdx > 0) { setSelectedLayerIdx(lIdx - 1); setInspectorTarget(layers[lIdx - 1]?.kind === 'label' ? 'labelCell' : 'layer'); }
                    setCtxMenu(null);
                  }}
                  className="w-full px-3 py-1.5 text-left hover:bg-sky-500/20 disabled:opacity-40">选择上方图层</button>
                <button
                  disabled={lIdx >= layers.length - 1}
                  onMouseEnter={() => setLayerInsertSubOpen(false)}
                  onClick={() => {
                    if (lIdx < layers.length - 1) { setSelectedLayerIdx(lIdx + 1); setInspectorTarget(layers[lIdx + 1]?.kind === 'label' ? 'labelCell' : 'layer'); }
                    setCtxMenu(null);
                  }}
                  className="w-full px-3 py-1.5 text-left hover:bg-sky-500/20 disabled:opacity-40">选择下方图层</button>
              </>
            );
          })()}
          {(ctxMenu.kind === 'stageScreen' || ctxMenu.kind === 'stageLayer') && (() => {
            const anyScLabel = screens.some((s) => s.showLabel);
            const anyScCoords = screens.some((s) => s.showCoords);
            const anyScGrid = screens.some((s) => s.showGrid);
            const anyLayLabel = layers.some((l) => l.kind === 'video' && l.showLabel);
            const anyLayCoords = layers.some((l) => l.kind === 'video' && l.showCoords);
            const curLayer = layers[selectedLayerIdx];
            return (
              <>
                <button onClick={() => { setScreens((p) => p.map((s) => ({ ...s, showLabel: !anyScLabel }))); setCtxMenu(null); }} className="w-full px-3 py-1.5 text-left hover:bg-sky-500/20 flex items-center gap-2">
                  <span className="w-3 text-center" style={{ color: 'var(--accent)' }}>{anyScLabel ? '✓' : ''}</span><span>显示屏幕标签</span>
                </button>
                <button onClick={() => { setScreens((p) => p.map((s) => ({ ...s, showCoords: !anyScCoords }))); setCtxMenu(null); }} className="w-full px-3 py-1.5 text-left hover:bg-sky-500/20 flex items-center gap-2">
                  <span className="w-3 text-center" style={{ color: 'var(--accent)' }}>{anyScCoords ? '✓' : ''}</span><span>显示屏幕坐标</span>
                </button>
                <button onClick={() => { setScreens((p) => p.map((s) => ({ ...s, showGrid: !anyScGrid }))); setCtxMenu(null); }} className="w-full px-3 py-1.5 text-left hover:bg-sky-500/20 flex items-center gap-2">
                  <span className="w-3 text-center" style={{ color: 'var(--accent)' }}>{anyScGrid ? '✓' : ''}</span><span>显示屏幕像素网格</span>
                </button>
                <div className="my-1 border-t" style={{ borderColor: 'var(--border-subtle)' }} />
                <button onClick={() => { setLayers((p) => p.map((l) => (l.kind === 'video' ? { ...l, showLabel: !anyLayLabel } : l))); setCtxMenu(null); }} className="w-full px-3 py-1.5 text-left hover:bg-sky-500/20 flex items-center gap-2">
                  <span className="w-3 text-center" style={{ color: 'var(--accent)' }}>{anyLayLabel ? '✓' : ''}</span><span>显示 Layer 标签</span>
                </button>
                <button onClick={() => { setLayers((p) => p.map((l) => (l.kind === 'video' ? { ...l, showCoords: !anyLayCoords } : l))); setCtxMenu(null); }} className="w-full px-3 py-1.5 text-left hover:bg-sky-500/20 flex items-center gap-2">
                  <span className="w-3 text-center" style={{ color: 'var(--accent)' }}>{anyLayCoords ? '✓' : ''}</span><span>显示 Layer 坐标</span>
                </button>
                {curLayer && curLayer.kind === 'video' && (
                  <button onClick={() => { setLayers((p) => p.map((l, i) => (i === selectedLayerIdx ? { ...l, locked: !l.locked } : l))); setCtxMenu(null); }} className="w-full px-3 py-1.5 text-left hover:bg-sky-500/20 flex items-center gap-2">
                    <span className="w-3 text-center" style={{ color: 'var(--warn)' }}>{curLayer.locked ? '✓' : ''}</span><span>锁定当前 {curLayer.name}</span>
                  </button>
                )}
                <div className="my-1 border-t" style={{ borderColor: 'var(--border-subtle)' }} />
                <div
                  className="relative"
                  onMouseEnter={() => setStageQualitySubOpen(true)}
                  onMouseLeave={() => setStageQualitySubOpen(false)}>
                  <button
                    onClick={() => setStageQualitySubOpen((o) => !o)}
                    className="w-full px-3 py-1.5 text-left hover:bg-sky-500/20 flex items-center justify-between">
                    <span>预览画质</span>
                    <span className="flex items-center gap-1 text-[10px]" style={{ color: 'var(--text-muted)' }}>
                      <span className="mono" style={{ color: 'var(--accent)' }}>
                        {stagePreviewQuality === 'full' ? 'Full' : stagePreviewQuality === 'quarter' ? '1/4' : '1/2'}
                      </span>
                      <span>▸</span>
                    </span>
                  </button>
                  {stageQualitySubOpen && (
                    <div
                      className="absolute left-full top-0 ml-0.5 w-48 border rounded shadow-2xl py-1 text-xs z-50"
                      style={{ background: 'var(--bg-panel)', borderColor: 'var(--border-strong)' }}>
                      <div className="px-3 py-1 text-[10px]" style={{ color: 'var(--text-muted)' }}>仅影响预览，不影响大屏输出</div>
                      {([
                        ['full', 'Full · 原画 1:1'],
                        ['half', '1/2 · 均衡高清'],
                        ['quarter', '1/4 · 性能流畅']
                      ] as const).map(([qVal, qLabel]) => (
                        <button
                          key={qVal}
                          onClick={() => { setStagePreviewQuality(qVal); showToastMsg(`舞台预览画质已切换：${qLabel}`); setCtxMenu(null); }}
                          className="w-full px-3 py-1.5 text-left hover:bg-sky-500/20 flex items-center gap-2">
                          <span className="w-3 text-center font-bold" style={{ color: 'var(--accent)' }}>{stagePreviewQuality === qVal ? '✓' : ''}</span>
                          <span>{qLabel}</span>
                        </button>
                      ))}
                    </div>
                  )}
                </div>
                {screens[selectedScreenIdx] && (
                  <>
                    <div className="my-1 border-t" style={{ borderColor: 'var(--border-subtle)' }} />
                    <button onClick={() => { deleteScreenByIdx(selectedScreenIdx); setCtxMenu(null); }} className="w-full px-3 py-1.5 text-left text-rose-400 hover:bg-rose-500/20">删除当前屏幕 ({screens[selectedScreenIdx].name})</button>
                  </>
                )}
              </>
            );
          })()}
        </div>
      )}

      {/* CUSTOM IN-APP INPUT DIALOG (Replaces window.prompt for Electron) */}
      {inputModal && (
        <div className="fixed inset-0 z-50 bg-black/70 flex items-center justify-center p-4" onClick={() => setInputModal(null)}>
          <div className="w-full max-w-sm border rounded shadow-2xl p-4 space-y-3" style={{ background: 'var(--bg-panel)', borderColor: 'var(--border-strong)' }} onClick={(e) => e.stopPropagation()}>
            <div className="flex justify-between text-xs font-semibold">
              <span>{inputModal.title}</span>
              <button onClick={() => setInputModal(null)}>✕</button>
            </div>
            <input
              autoFocus
              value={inputModal.value}
              onChange={(e) => setInputModal((p) => (p ? { ...p, value: e.target.value } : null))}
              onKeyDown={(e) => {
                if (e.key === 'Enter') { inputModal.onConfirm(inputModal.value); setInputModal(null); }
                else if (e.key === 'Escape') setInputModal(null);
              }}
              className="w-full pro-input text-xs py-1.5"
            />
            <div className="flex justify-end gap-2">
              <button onClick={() => setInputModal(null)} className="px-3 py-1 text-xs pro-btn">取消</button>
              <button onClick={() => { inputModal.onConfirm(inputModal.value); setInputModal(null); }} className="px-3 py-1 text-xs rounded text-white font-medium" style={{ background: 'var(--accent-solid)' }}>确定</button>
            </div>
          </div>
        </div>
      )}

      {/* CLOSE APP CONFIRMATION MODAL (保存 / 退出 / 取消) */}
      {quitModalOpen && (
        <div className="fixed inset-0 z-50 bg-black/75 flex items-center justify-center p-4" onClick={() => setQuitModalOpen(false)}>
          <div className="w-full max-w-sm border rounded shadow-2xl p-5 space-y-4" style={{ background: 'var(--bg-panel)', borderColor: 'var(--border-strong)' }} onClick={(e) => e.stopPropagation()}>
            <div className="text-sm font-semibold">退出 Stage Visual Player</div>
            <div className="text-xs" style={{ color: 'var(--text-secondary)' }}>是否先保存当前演出工程再退出软件？</div>
            <div className="flex items-center justify-end gap-2 pt-1">
              <button onClick={() => setQuitModalOpen(false)} className="px-3.5 py-1.5 text-xs pro-btn">取消</button>
              <button onClick={() => { pauseAllMediaPools(true); window.svpApi?.confirmQuit(); }} className="px-3.5 py-1.5 text-xs rounded bg-rose-600 hover:bg-rose-500 text-white font-medium">直接退出</button>
              <button onClick={async () => {
                const saved = await handleSaveProject(false);
                if (saved) { pauseAllMediaPools(true); window.svpApi?.confirmQuit(); }
              }} className="px-3.5 py-1.5 text-xs rounded text-white font-medium" style={{ background: 'var(--accent-solid)' }}>保存并退出</button>
            </div>
          </div>
        </div>
      )}

      {/* MODALS */}
      {modal === 'prefs' && (
        <div className="fixed inset-0 z-50 bg-black/70 flex items-center justify-center p-4" onClick={() => setModal('none')}>
          <div className="w-full max-w-xl border rounded shadow-2xl overflow-hidden" style={{ background: 'var(--bg-panel)', borderColor: 'var(--border-strong)' }} onClick={(e) => e.stopPropagation()}>
            <div className="px-4 py-2.5 border-b flex justify-between" style={{ background: 'var(--bg-header)', borderColor: 'var(--border-subtle)' }}>
              <span className="text-xs font-semibold">{tr(lang, 'prefs.title')}</span>
              <button onClick={() => setModal('none')}>✕</button>
            </div>
            <div className="flex min-h-[260px]">
              <div className="w-36 border-r p-2 space-y-1" style={{ background: 'var(--bg-header)', borderColor: 'var(--border-subtle)' }}>
                {(['general', 'audio', 'midi'] as const).map((t) => (
                  <button key={t} onClick={() => setPrefTab(t)} className="w-full text-left px-2.5 py-1.5 rounded text-xs"
                    style={prefTab === t ? { background: 'var(--accent-soft)', color: 'var(--accent)' } : { color: 'var(--text-secondary)' }}>
                    {t === 'general' ? tr(lang, 'prefs.general') : t === 'audio' ? tr(lang, 'prefs.audio') : tr(lang, 'prefs.midi')}
                  </button>
                ))}
              </div>
              <div className="flex-1 p-4 text-xs space-y-3">
                {prefTab === 'general' && (
                  <>
                    <div className="flex items-center justify-between"><span>{tr(lang, 'prefs.lang')}</span><select value={lang} onChange={(e) => setLang(e.target.value)} className="pro-select w-44"><option value="zh-CN">简体中文</option><option value="zh-TW">繁體中文</option><option value="en">English</option><option value="ko">한국어</option><option value="ja">日本語</option></select></div>
                    <div className="flex items-center justify-between"><span>{tr(lang, 'prefs.theme')}</span><select value={theme} onChange={(e) => setTheme(e.target.value as ThemeId)} className="pro-select w-44"><option value="studio">演播暗夜 (Studio Dark)</option><option value="obsidian">钛金灰蓝 (Titanium Slate)</option><option value="broadcast">剧场暖钨 (Theater Amber)</option></select></div>
                    <div className="flex items-center justify-between"><span>{tr(lang, 'prefs.autosave')}</span><select value={autosaveMin} onChange={(e) => setAutosaveMin(Number(e.target.value))} className="pro-select w-44"><option value={3}>每 3 分钟</option><option value={5}>每 5 分钟</option><option value={10}>每 10 分钟</option></select></div>
                    <label className="flex items-center justify-between"><span>{tr(lang, 'prefs.ending')}</span><input type="checkbox" checked={endingAlert} onChange={(e) => setEndingAlert(e.target.checked)} /></label>
                  </>
                )}
                {prefTab === 'audio' && (
                  <>
                    <label className="block">
                      <span>输出声卡 (WASAPI)</span>
                      <select
                        value={selectedAudioDevice}
                        onChange={(e) => {
                          setSelectedAudioDevice(e.target.value);
                          window.svpApi?.engineCmd?.({ cmd: 'set_audio_device', device: e.target.value });
                          showToastMsg(`已切换输出声卡`);
                        }}
                        className="mt-1 w-full pro-select"
                      >
                        <option value="auto">系统默认音频输出 (Auto)</option>
                        {nativeAudioDevices.filter((d) => d.name && d.name !== 'auto').map((d) => (
                          <option key={d.name} value={d.name}>{d.description || d.name}</option>
                        ))}
                      </select>
                    </label>
                    <label className="block"><span>采样率</span><select className="mt-1 w-full pro-select mono"><option>48000 Hz</option><option>44100 Hz</option></select></label>
                  </>
                )}
                {prefTab === 'midi' && (
                  <div className="space-y-2">
                    <div className="font-semibold">外置 MIDI 输入设备 (WinMM)</div>
                    <select
                      value={selectedMidiIdx}
                      onChange={(e) => {
                        const idx = Number(e.target.value);
                        setSelectedMidiIdx(idx);
                        window.svpApi?.engineCmd?.({ cmd: 'set_midi_device', index: idx });
                      }}
                      className="w-full pro-select"
                    >
                      <option value={-1}>未连接 / 断开 MIDI</option>
                      {midiDevices.map((d, idx) => (
                        <option key={`${d}_${idx}`} value={idx}>{d}</option>
                      ))}
                    </select>
                    {!midiDevices.length && <div style={{ color: 'var(--text-muted)' }}>未检测到外置 MIDI 设备</div>}
                  </div>
                )}
              </div>
            </div>
          </div>
        </div>
      )}

      {modal === 'backup' && (
        <div className="fixed inset-0 z-50 bg-black/70 flex items-center justify-center p-4" onClick={() => setModal('none')}>
          <div className="w-full max-w-md border rounded shadow-2xl p-4 space-y-3 text-xs" style={{ background: 'var(--bg-panel)', borderColor: 'var(--border-strong)' }} onClick={(e) => e.stopPropagation()}>
            <div className="flex justify-between font-semibold"><span>主备联机配置</span><button onClick={() => setModal('none')}>✕</button></div>
            <div className="grid grid-cols-3 gap-1.5">
              {(['master', 'backup', 'off'] as const).map((r) => (
                <button key={r} onClick={() => { setBackupRole(r); window.svpApi?.configureBackup({ role: r, targetIp: backupIp, port: backupPort }); }} className="py-1.5 rounded border"
                  style={backupRole === r ? { background: 'var(--accent-solid)', color: '#fff', borderColor: 'var(--accent-solid)' } : { borderColor: 'var(--border-subtle)' }}>
                  {r === 'master' ? '主机' : r === 'backup' ? '备机' : '关闭'}
                </button>
              ))}
            </div>
            <div className="grid grid-cols-2 gap-2">
              <input value={backupIp} onChange={(e) => setBackupIp(e.target.value)} className="pro-input mono" />
              <input type="number" value={backupPort} onChange={(e) => setBackupPort(Number(e.target.value))} className="pro-num" />
            </div>
          </div>
        </div>
      )}

      {/* Hidden Native C++ Engine MJPEG Preview Streams (decoded natively by Chromium <img>, drawn to stage/pvw canvas) */}
      {nativePort > 0 && (
        <div style={{ position: 'fixed', width: 1, height: 1, opacity: 0, pointerEvents: 'none', overflow: 'hidden' }}>
          <img ref={nativeStageImgRef} src={`http://127.0.0.1:${nativePort}/stage.mjpeg`} alt="" />
          {!isMac && panels.preview && preview.mode !== 'idle' && (
            <img ref={nativePvwImgRef} src={`http://127.0.0.1:${nativePort}/preview.mjpeg`} alt="" />
          )}
        </div>
      )}

      {/* TOAST */}
      {toast && (
        <div className="fixed bottom-7 left-1/2 -translate-x-1/2 z-50 pointer-events-none">
          <div className="px-3.5 py-1.5 rounded border text-[11px] shadow-xl" style={{ background: 'var(--bg-panel)', borderColor: 'var(--accent)' }}>{toast}</div>
        </div>
      )}
    </div>
  );
};

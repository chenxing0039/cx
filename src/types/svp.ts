export type ThemeId = 'studio' | 'obsidian' | 'broadcast';
export type ScaleMode = 'fit' | 'fill' | 'stretch';
export type BlendMode =
  | 'source-over'
  | 'screen'
  | 'lighter'
  | 'overlay'
  | 'multiply'
  | 'lighten'
  | 'soft-light'
  | 'difference';
export type PlayMode = 'loop' | 'hold_last' | 'next_cue' | 'jump_cue' | 'jump_media' | 'stop_end';
export type CueEndAction = 'hold' | 'black' | 'loop' | 'next' | 'jump';
export type InspectorTarget = 'cell' | 'layer' | 'screen' | 'cue' | 'testmedia' | 'labelCell';
export type TestPatternType = 'grid' | 'bars' | 'grayscale' | 'solid' | 'screenid' | 'strobe' | 'radar' | 'breathe' | 'audio';

export const LED_PITCH_PRESETS = [
  { id: 'manual', label: '手动输入像素', pxPerM: 0, cabPx: 128 },
  { id: 'p4.81', label: 'P4.81 (208 px/m · 104箱体)', pxPerM: 208, cabPx: 104 },
  { id: 'p3.91', label: 'P3.91 (256 px/m · 128箱体)', pxPerM: 256, cabPx: 128 },
  { id: 'p2.976', label: 'P2.976 (336 px/m · 168箱体)', pxPerM: 336, cabPx: 168 },
  { id: 'p2.604', label: 'P2.604 (384 px/m · 192箱体)', pxPerM: 384, cabPx: 192 },
  { id: 'p2.5', label: 'P2.5 (400 px/m · 200箱体)', pxPerM: 400, cabPx: 200 },
  { id: 'p2.0', label: 'P2.0 (500 px/m · 250箱体)', pxPerM: 500, cabPx: 250 },
  { id: 'p1.953', label: 'P1.953 (512 px/m · 256箱体)', pxPerM: 512, cabPx: 256 },
  { id: 'p1.86', label: 'P1.86 (538 px/m · 小间距)', pxPerM: 537.63, cabPx: 172 },
  { id: 'p1.56', label: 'P1.56 (640 px/m · 320箱体)', pxPerM: 640, cabPx: 320 },
  { id: 'p1.25', label: 'P1.25 (800 px/m · 400箱体)', pxPerM: 800, cabPx: 400 },
  { id: 'p0.94', label: 'P0.94 (1067 px/m · 微间距)', pxPerM: 1066.67, cabPx: 256 }
] as const;

export interface ColorAdjust {
  brightness: number; // 0..200 (%)
  contrast: number;   // 0..200 (%)
  saturation: number; // 0..200 (%)
  gamma: number;      // 0.10..4.00 (international standard, default 2.20)
  temp: number;       // 2000..10000 (K), default 6500
  r: number;          // 0..255 (8-bit standard, default 255)
  g: number;          // 0..255
  b: number;          // 0..255
  hue: number;        // -180..180 (deg)
}

export interface EdgeValues {
  top: number;
  bottom: number;
  left: number;
  right: number;
}

export interface KeyingSettings {
  enabled: boolean;
  mode: 'chroma' | 'luma';
  color: string;
  lumaMode?: 'black' | 'white';
  tolerance: number;
  softness: number;
}

export interface MediaFolder {
  id: string;
  name: string;
  open: boolean;
}

export interface MediaItem {
  id: string;
  folderId?: string;
  name: string;
  type: 'video' | 'image' | 'audio';
  codec: string;
  format?: string;
  sizeBytes?: number;
  videoBitrateKbps?: number;
  audioCodec?: string;
  audioBitrateKbps?: number;
  duration: number;
  res: string;
  path: string;
  mediaUrl?: string;
  thumbUrl?: string;
  hasAlpha?: boolean;
  needsDecode?: boolean;
  decoding?: boolean;
  hasAudio?: boolean;
  pattern?: TestPatternType;
  params?: Record<string, any>;
  colorA?: string;
  colorB?: string;
}

export interface ScreenConfig {
  id: string;
  name: string;
  x: number;
  y: number;
  w: number;
  h: number;
  rotation: number;
  ledPitch: string;
  widthM: number;
  heightM: number;
  showGrid: boolean;
  gridW: number;
  gridH: number;
  displayId: number | null;
  outputLabel: string;
  showLabel: boolean;
  showCoords: boolean;
  color: ColorAdjust;
}

export type TimecodeFpsMode = '23.976' | '24' | '25' | '29.97df' | '29.97ndf' | '30';
export type TimecodeWorkMode = 'cue_tx' | 'gen_tx' | 'rx';

export interface LayerConfig {
  id: string;
  name: string;
  kind: 'video' | 'audio' | 'label';
  color: string;
  x: number;
  y: number;
  w: number;
  h: number;
  rotation: number;
  opacity: number;
  blendMode: BlendMode;
  scaleMode: ScaleMode;
  visible: boolean;
  showLabel: boolean;
  showCoords: boolean;
  locked: boolean;
  muted: boolean;
  volume: number;
  screenId: string;
  lockAspect: boolean;
  lockedRatio: number;
  feather: EdgeValues;
  featherAlpha?: boolean;
  keying: KeyingSettings;
  elapsed: number;
}

export interface CueNote {
  t: number;
  text: string;
}

export interface CueConfig {
  id: string;
  title: string;
  name: string;
  nameColor?: string;
  nameSize?: number;
  section: string;
  tc: string;
  ltcEnabled: boolean;
  ltcTxEnabled?: boolean;
  ltcTxStart?: string;
  tcLossAction?: 'continue' | 'pause';
  fadeIn: number;
  fadeOut: number;
  endAction: CueEndAction;
  jumpTargetCueId?: string;
  hotkey: string;
  midi: string;
  duration: number;
  elapsed: number;
  mode: 'PLAY' | 'HOLD' | 'LOOP';
  color: string;
  note: string;
  notes: CueNote[];
}

export interface CellConfig {
  mediaId: string;
  labelText?: string;
  labelColor?: string;
  labelSize?: number;
  inPoint: number;
  outPoint: number;
  playMode: PlayMode;
  jumpTargetCueId: string;
  jumpTargetMediaId: string;
  speed: number;
  scaleMode: ScaleMode;
  blendMode: BlendMode;
  muted: boolean;
  volume: number;
  color: ColorAdjust;
  crop: EdgeValues;
  feather: EdgeValues;
  featherAlpha?: boolean;
  flipH?: boolean;
  flipV?: boolean;
  keying: KeyingSettings;
}

export interface DisplayInfo {
  id: number;
  label: string;
  width: number;
  height: number;
  primary: boolean;
}

export interface ProbedFileResult {
  name: string;
  path: string;
  mediaUrl: string;
  type: 'video' | 'image' | 'audio';
  codec: string;
  format?: string;
  sizeBytes?: number;
  hasAlpha: boolean;
  needsDecode?: boolean;
  pipeline: string;
  width: number;
  height: number;
  duration: number;
}

export interface RunShowPage {
  id: string;
  name: string;
  cues: CueConfig[];
  cells: Record<string, CellConfig>;
}

export interface SvpApiBridge {
  getEnv: () => Promise<{
    platform: string;
    displays: DisplayInfo[];
    engineInfo: { version: string; backend: string; hapSupported: boolean; dxv3Supported: boolean; maxOutputs: number };
    builtinAudio?: {
      lrTest: { path: string; mediaUrl: string; sizeBytes?: number } | null;
      soundcheck: { path: string; mediaUrl: string; sizeBytes?: number } | null;
      groove?: { path: string; mediaUrl: string; sizeBytes?: number } | null;
    };
  }>;
  importMediaFiles: () => Promise<ProbedFileResult[]>;
  importMediaFolder: () => Promise<{ folderName: string; files: ProbedFileResult[] }>;
  probeDroppedPaths: (paths: string[]) => Promise<{ files: ProbedFileResult[]; folders: Array<{ name: string; files: ProbedFileResult[] }> }>;
  prepareProMedia: (payload: { filePath: string; hasAlpha: boolean }) => Promise<{ ok: boolean; mediaUrl?: string; thumbUrl?: string; error?: string }>;
  getPathForFile: (file: File) => string;
  replaceMediaFile: () => Promise<ProbedFileResult | null>;
  revealInFolder: (filePath: string) => Promise<void>;
  saveProject: (payload: { filePath?: string | null; data: string; forceDialog?: boolean }) => Promise<{ canceled: boolean; filePath?: string }>;
  autosaveProject: (payload: { projectName: string; data: string }) => Promise<{ ok: boolean; filePath: string; time: string }>;
  openProject: () => Promise<{ canceled: boolean; filePath?: string; data?: string }>;
  openOutputs: (screens: Array<{ id: string; name: string; displayId: number | null; x: number; y: number; w: number; h: number }>) => Promise<{ count: number }>;
  closeOutputs: () => Promise<{ ok: boolean }>;
  syncOutputs: (sceneState: unknown) => void;
  onOutputState: (cb: (sceneState: unknown) => void) => () => void;
  savePng: (payload: { defaultName: string; dataUrl: string }) => Promise<{ canceled: boolean; filePath?: string }>;
  captureScreenOutput: (screenId: string) => Promise<{ ok: boolean; dataUrl?: string }>;
  configureBackup: (cfg: { role: 'master' | 'backup' | 'off'; targetIp: string; port: number }) => Promise<{ ok: boolean }>;
  sendBackupPacket: (packet: Record<string, unknown>) => void;
  onBackupPacket: (cb: (packet: unknown) => void) => () => void;
  winMinimize: () => Promise<void>;
  winMaximize: () => Promise<void>;
  winClose: () => Promise<void>;
  onRequestClose: (cb: () => void) => () => void;
  confirmQuit: () => Promise<void>;
  engineCmd: (cmd: Record<string, unknown>) => void;
  getEngineReady: () => Promise<Record<string, unknown> | null>;
  onEngineEvent: (cb: (ev: Record<string, unknown>) => void) => () => void;
  extractThumb: (filePath: string) => Promise<{
    ok: boolean;
    thumbUrl?: string;
    format?: string;
    sizeBytes?: number;
    duration?: number;
    width?: number;
    height?: number;
    videoCodec?: string;
    videoBitrateKbps?: number;
    hasAudio?: boolean;
    audioCodec?: string;
    audioBitrateKbps?: number;
  }>;
  onMenuAction?: (cb: (action: string) => void) => () => void;
  setBridgeEnabled?: (enabled: boolean) => Promise<{ ok: boolean; enabled: boolean; port: number }>;
  getBridgeStatus?: () => Promise<{ enabled: boolean; port: number }>;
  syncBridgeLayout?: (layout: unknown) => void;
  onBridgeImportMedia?: (cb: (item: { name: string; filePath: string }) => void) => () => void;
}

declare global {
  interface Window {
    svpApi?: SvpApiBridge;
  }
}

export function createDefaultColor(): ColorAdjust {
  return { brightness: 100, contrast: 100, saturation: 100, gamma: 2.20, temp: 6500, r: 255, g: 255, b: 255, hue: 0 };
}

export function createDefaultKeying(): KeyingSettings {
  return { enabled: false, mode: 'chroma', color: '#00ff00', lumaMode: 'black', tolerance: 25, softness: 10 };
}

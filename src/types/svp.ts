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
export type InspectorTarget = 'cell' | 'layer' | 'screen' | 'cue';

export interface ColorAdjust {
  brightness: number; // 0..200 (%)
  contrast: number;   // 0..200 (%)
  saturation: number; // 0..200 (%)
  gamma: number;      // 20..200 (%)
  temp: number;       // 2000..10000 (K), default 6500
  r: number;          // 0..200 (%)
  g: number;          // 0..200 (%)
  b: number;          // 0..200 (%)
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
  duration: number;
  res: string;
  path: string;
  mediaUrl?: string;
  hasAlpha?: boolean;
  pattern?: 'grid' | 'bars' | 'gray' | 'screenid' | 'audio';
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
  displayId: number | null;
  outputLabel: string;
  showLabel: boolean;
  color: ColorAdjust;
}

export interface LayerConfig {
  id: string;
  name: string;
  kind: 'video' | 'audio';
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
  locked: boolean;
  muted: boolean;
  volume: number;
  screenId: string;
  lockAspect: boolean;
  lockedRatio: number;
  feather: EdgeValues;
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
  section: string;
  tc: string;
  ltcEnabled: boolean;
  fadeIn: number;
  fadeOut: number;
  endAction: CueEndAction;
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
  keying: KeyingSettings;
}

export interface DisplayInfo {
  id: number;
  label: string;
  width: number;
  height: number;
  primary: boolean;
}

export interface SvpApiBridge {
  getEnv: () => Promise<{
    platform: string;
    displays: DisplayInfo[];
    engineInfo: { version: string; backend: string; hapSupported: boolean; dxv3Supported: boolean; maxOutputs: number };
  }>;
  importMediaFiles: () => Promise<Array<{
    name: string; path: string; mediaUrl: string; type: 'video' | 'image' | 'audio';
    codec: string; hasAlpha: boolean; pipeline: string; width: number; height: number; duration: number;
  }>>;
  importMediaFolder: () => Promise<Array<{
    name: string; path: string; mediaUrl: string; type: 'video' | 'image' | 'audio';
    codec: string; hasAlpha: boolean; pipeline: string; width: number; height: number; duration: number;
  }>>;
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
}

declare global {
  interface Window {
    svpApi?: SvpApiBridge;
  }
}

export function createDefaultColor(): ColorAdjust {
  return { brightness: 100, contrast: 100, saturation: 100, gamma: 100, temp: 6500, r: 100, g: 100, b: 100, hue: 0 };
}

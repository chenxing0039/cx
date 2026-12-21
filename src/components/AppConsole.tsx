import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  BlendMode, CellConfig, ColorAdjust, CueConfig, CueEndAction, DisplayInfo,
  InspectorTarget, LayerConfig, MediaFolder, MediaItem, PlayMode, ScaleMode,
  ScreenConfig, ThemeId, createDefaultColor
} from '../types/svp';
import { renderLayerContent, renderScreenToCanvas } from '../engine/stageRenderer';
import { LtcAudioGenerator } from '../engine/ltcGenerator';
import { MidiDeviceInfo, MidiManager } from '../engine/midiController';
import logoUrl from '../../assets/icon.png';

const SCALE_MODES: { id: ScaleMode; label: string }[] = [
  { id: 'fit', label: '自适应' },
  { id: 'fill', label: '等比裁切' },
  { id: 'stretch', label: '拉伸填满' }
];
const BLEND_MODES: { id: BlendMode; label: string }[] = [
  { id: 'source-over', label: '正常' },
  { id: 'screen', label: '滤色' },
  { id: 'lighter', label: '相加' },
  { id: 'overlay', label: '叠加' },
  { id: 'multiply', label: '正片叠底' },
  { id: 'lighten', label: '变亮' },
  { id: 'soft-light', label: '柔光' },
  { id: 'difference', label: '差值' }
];
const PLAY_MODES: { id: PlayMode; label: string }[] = [
  { id: 'loop', label: '循环播放' },
  { id: 'hold_last', label: '结尾暂停最后一帧' },
  { id: 'next_cue', label: '播放下一个Cue' },
  { id: 'jump_cue', label: '跳转指定Cue' },
  { id: 'jump_media', label: '跳转指定媒体' },
  { id: 'stop_end', label: '播放结束停止' }
];
const CUE_END_ACTIONS: { id: CueEndAction; label: string }[] = [
  { id: 'hold', label: '人工切换 / 保持' },
  { id: 'black', label: '结束后黑屏' },
  { id: 'loop', label: '循环Cue' },
  { id: 'next', label: '自动下一Cue' },
  { id: 'jump', label: '跳转指定Cue' }
];
const CUE_PALETTE = [
  '#3b82f6','#2dd4bf','#a855f7','#f59e0b','#f87171','#38bdf8',
  '#f472b6','#84cc16','#fb923c','#818cf8','#facc15','#22d3ee',
  '#2563eb','#10b981','#7c3aed','#d97706','#e11d48','#0891b2',
  '#1d4ed8','#047857','#5b21b6','#92400e','#9f1239','#155e75'
];

const TEST_MEDIA: MediaItem[] = [
  { id: 't1', name: '综合对位网格 · 十字线 + 安全框', type: 'image', codec: '内置', duration: 0, res: '3840×2160', path: '内置', pattern: 'grid' },
  { id: 't2', name: '标准色条 (SMPTE)', type: 'image', codec: '内置', duration: 0, res: '3840×2160', path: '内置', pattern: 'bars' },
  { id: 't3', name: '纯白 / 灰阶连续渐变', type: 'image', codec: '内置', duration: 0, res: '3840×2160', path: '内置', pattern: 'gray' },
  { id: 't4', name: '屏幕编号 · 方向校准', type: 'image', codec: '内置', duration: 0, res: '3840×2160', path: '内置', pattern: 'screenid' },
  { id: 't5', name: '左右声道 · 左440Hz / 右880Hz', type: 'audio', codec: 'PCM', duration: 60, res: '48kHz', path: '内置', pattern: 'audio' }
];

const fmtHMS = (sec: number) => {
  const s = Math.max(0, Math.floor(sec));
  return `${String(Math.floor(s / 3600)).padStart(2, '0')}:${String(Math.floor((s % 3600) / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;
};
const fmtMS = (sec: number) => {
  const s = Math.max(0, Math.floor(sec));
  return `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;
};

function makeCell(media: MediaItem, defaultCueId: string, defaultMediaId: string): CellConfig {
  return {
    mediaId: media.id,
    inPoint: 0,
    outPoint: media.duration || 60,
    playMode: 'hold_last',
    jumpTargetCueId: defaultCueId,
    jumpTargetMediaId: defaultMediaId,
    speed: 1,
    scaleMode: 'fit',
    blendMode: 'source-over',
    muted: false,
    volume: 100,
    color: createDefaultColor(),
    crop: { top: 0, bottom: 0, left: 0, right: 0 },
    feather: { top: 0, bottom: 0, left: 0, right: 0 },
    keying: { enabled: false, mode: 'chroma', color: '#00ff00', tolerance: 25, softness: 10 }
  };
}

// Smooth Param Row (Slider + Manual Number Input + Mouse Wheel + 1-Click Reset)
const ParamRow: React.FC<{
  label: string; value: number; min: number; max: number; step?: number; unit?: string; defVal: number;
  onChange: (v: number) => void;
}> = ({ label, value, min, max, step = 1, unit = '%', defVal, onChange }) => {
  const clamp = (v: number) => Math.max(min, Math.min(max, v));
  const onWheel = (e: React.WheelEvent) => {
    e.preventDefault();
    const next = Math.round((value + (e.deltaY < 0 ? step : -step)) * 100) / 100;
    onChange(clamp(next));
  };
  return (
    <div className="flex items-center gap-1.5">
      <span className="w-12 text-[11px] shrink-0 truncate" style={{ color: 'var(--text-secondary)' }}>{label}</span>
      <input
        type="range" min={min} max={max} step={step} value={value}
        onChange={(e) => onChange(clamp(Number(e.target.value)))}
        onWheel={onWheel}
        className="pro-slider flex-1"
      />
      <input
        type="number" min={min} max={max} step={step} value={value}
        onChange={(e) => { const n = Number(e.target.value); if (!Number.isNaN(n)) onChange(clamp(n)); }}
        onWheel={onWheel}
        className="pro-num w-14"
      />
      <span className="text-[10px] w-3" style={{ color: 'var(--text-muted)' }}>{unit}</span>
      <button onClick={() => onChange(defVal)} className="w-5 h-5 pro-btn text-[10px] flex items-center justify-center shrink-0">↺</button>
    </div>
  );
};

export const AppConsole: React.FC = () => {
  const [inWorkspace, setInWorkspace] = useState(false);
  const [platform, setPlatform] = useState<'win32' | 'darwin'>('win32');
  const [displays, setDisplays] = useState<DisplayInfo[]>([]);
  const [theme, setTheme] = useState<ThemeId>('studio');
  const [lang, setLang] = useState('zh-CN');
  const [projectName, setProjectName] = useState('未命名工程');
  const [projectPath, setProjectPath] = useState<string | null>(null);

  // Controls & Safety
  const [hotkeyArmed, setHotkeyArmed] = useState(false);
  const [showLock, setShowLock] = useState(false);
  const [hold, setHold] = useState(false);
  const [blackout, setBlackout] = useState(false);
  const [masterBrightness, setMasterBrightness] = useState(100);
  const [masterVolume, setMasterVolume] = useState(100);
  const [endingAlert, setEndingAlert] = useState(true);
  const [autoSaveMin, setAutoSaveMin] = useState(5);
  const [outputActive, setOutputActive] = useState(false);

  // Backup sync (Windows)
  const [backupRole, setBackupRole] = useState<'master' | 'backup' | 'off'>('off');
  const [backupIp, setBackupIp] = useState('192.168.10.22');
  const [backupPort, setBackupPort] = useState(9420);

  // Panels visibility (View menu)
  const [panels, setPanels] = useState({ inspector: true, cuelist: true, status: true });
  const [rightTab, setRightTab] = useState<'inspector' | 'cuelist' | 'status'>('inspector');
  const [inspectorTarget, setInspectorTarget] = useState<InspectorTarget>('cell');

  // Menus & Modals
  const [openMenu, setOpenMenu] = useState<string | null>(null);
  const [modal, setModal] = useState<null | 'prefs' | 'tc' | 'ltc' | 'backup'>(null);
  const [prefTab, setPrefTab] = useState<'general' | 'audio' | 'midi'>('general');
  const [cdPopover, setCdPopover] = useState(false);
  const [cdColors, setCdColors] = useState({ normal: '#34d399', warn: '#fbbf24', urgent: '#f97316', border: '#d92672' });
  const [cdLeft, setCdLeft] = useState(8);
  const [toast, setToast] = useState<string | null>(null);

  // Stage state
  const [stageMode, setStageMode] = useState<'layer' | 'screen'>('layer');
  const [screenLocked, setScreenLocked] = useState(false);
  const [snapEnabled, setSnapEnabled] = useState(true);
  const [stageScale, setStageScale] = useState(0.11);
  const [screens, setScreens] = useState<ScreenConfig[]>([
    { id: 's1', name: 'Screen 1', x: 0, y: 0, w: 3840, h: 2160, displayId: null, outputLabel: '未分配', showLabel: true, color: createDefaultColor() },
    { id: 's2', name: 'Screen 2', x: 3840, y: 0, w: 1920, h: 1080, displayId: null, outputLabel: '未分配', showLabel: true, color: createDefaultColor() }
  ]);
  const [selectedScreenIdx, setSelectedScreenIdx] = useState(0);

  // Media Library
  const [mediaFilter, setMediaFilter] = useState<'all' | 'video' | 'image' | 'audio'>('all');
  const [folders, setFolders] = useState<MediaFolder[]>([
    { id: 'f_main', name: '工程素材', open: true }
  ]);
  const [userMedia, setUserMedia] = useState<MediaItem[]>([
    { id: 'm1', folderId: 'f_main', name: '01_开场视觉_4K.mov', type: 'video', codec: 'HAP Q', duration: 60, res: '3840×2160', path: '', colorA: '#0284c7', colorB: '#0f172a' },
    { id: 'm2', folderId: 'f_main', name: '02_主视觉循环_4K.mp4', type: 'video', codec: 'HEVC', duration: 90, res: '3840×2160', path: '', colorA: '#6d28d9', colorB: '#120d24' },
    { id: 'm3', folderId: 'f_main', name: '03_前景粒子_Alpha.mov', type: 'video', codec: 'HAP Alpha', duration: 120, res: '1920×1080', path: '', colorA: '#be185d', colorB: '#1f0b18' }
  ]);
  const [selectedMediaId, setSelectedMediaId] = useState<string | null>('m1');

  // Layers & Cues & Cells
  const [layers, setLayers] = useState<LayerConfig[]>([
    { id: 'l1', name: 'Layer 1', kind: 'video', color: '#3b82f6', x: 0, y: 0, w: 3840, h: 2160, rotation: 0, opacity: 100, blendMode: 'source-over', scaleMode: 'fit', visible: true, locked: false, muted: false, volume: 100, screenId: 's1', lockAspect: false, lockedRatio: 16 / 9, feather: { top: 0, bottom: 0, left: 0, right: 0 }, keying: { enabled: false, mode: 'chroma', color: '#00ff00', tolerance: 25, softness: 10 }, elapsed: 0 },
    { id: 'l2', name: 'Layer 2', kind: 'video', color: '#10b981', x: 960, y: 540, w: 1920, h: 1080, rotation: 0, opacity: 90, blendMode: 'screen', scaleMode: 'fill', visible: true, locked: false, muted: false, volume: 100, screenId: 's1', lockAspect: false, lockedRatio: 16 / 9, feather: { top: 0, bottom: 0, left: 0, right: 0 }, keying: { enabled: false, mode: 'chroma', color: '#00ff00', tolerance: 25, softness: 10 }, elapsed: 0 },
    { id: 'a1', name: 'Audio 1', kind: 'audio', color: '#a855f7', x: 0, y: 0, w: 0, h: 0, rotation: 0, opacity: 100, blendMode: 'source-over', scaleMode: 'fit', visible: true, locked: false, muted: false, volume: 100, screenId: 'none', lockAspect: false, lockedRatio: 1, feather: { top: 0, bottom: 0, left: 0, right: 0 }, keying: { enabled: false, mode: 'chroma', color: '#00ff00', tolerance: 25, softness: 10 }, elapsed: 0 }
  ]);
  const [cues, setCues] = useState<CueConfig[]>([
    { id: 'c1', title: 'Cue 01', name: '开场视觉', section: '01_Opening', tc: '01:00:00:00', ltcEnabled: false, fadeIn: 0.5, fadeOut: 0.5, endAction: 'hold', hotkey: '1', midi: '未设置', duration: 60, elapsed: 0, mode: 'PLAY', color: '#38bdf8', note: '', notes: [{ t: 15, text: '主视觉切亮' }] },
    { id: 'c2', title: 'Cue 02', name: '主舞台演出', section: '02_Show', tc: '01:05:00:00', ltcEnabled: true, fadeIn: 0.5, fadeOut: 0.5, endAction: 'hold', hotkey: '2', midi: '未设置', duration: 90, elapsed: 0, mode: 'PLAY', color: '#a855f7', note: '', notes: [{ t: 30, text: '副歌灯光切蓝紫' }] },
    { id: 'c3', title: 'Cue 03', name: '谢幕循环', section: '03_Ending', tc: '01:15:00:00', ltcEnabled: false, fadeIn: 0.5, fadeOut: 0.5, endAction: 'loop', hotkey: '3', midi: '未设置', duration: 120, elapsed: 0, mode: 'LOOP', color: '#10b981', note: '', notes: [] }
  ]);
  const [cells, setCells] = useState<Record<string, CellConfig>>(() => ({
    l1_c1: makeCell({ id: 'm1', name: '01_开场视觉_4K.mov', type: 'video', codec: 'HAP Q', duration: 60, res: '3840×2160', path: '' }, 'c1', 'm1'),
    l1_c2: makeCell({ id: 'm2', name: '02_主视觉循环_4K.mp4', type: 'video', codec: 'HEVC', duration: 90, res: '3840×2160', path: '' }, 'c2', 'm2'),
    l2_c2: makeCell({ id: 'm3', name: '03_前景粒子_Alpha.mov', type: 'video', codec: 'HAP Alpha', duration: 120, res: '1920×1080', path: '' }, 'c2', 'm3')
  }));

  const [selectedLayerIdx, setSelectedLayerIdx] = useState(0);
  const [selectedCueIdx, setSelectedCueIdx] = useState(0);
  const [selectedCell, setSelectedCell] = useState({ layerIdx: 0, cueIdx: 0 });
  const [activeCueIdx, setActiveCueIdx] = useState(0);
  const [cuelistCursorIdx, setCuelistCursorIdx] = useState(0);
  const [isPlaying, setIsPlaying] = useState(false);
  const [playbackSync, setPlaybackSync] = useState(true);
  const [clipboard, setClipboard] = useState<{ kind: 'cell'; data: CellConfig } | { kind: 'cue'; cue: CueConfig; colCells: Record<string, CellConfig> } | null>(null);

  // Context Menus
  const [cueCtx, setCueCtx] = useState<{ x: number; y: number; cIdx: number } | null>(null);
  const [mediaCtx, setMediaCtx] = useState<{ x: number; y: number; mediaId: string | null; folderId: string | null } | null>(null);

  // Real LTC & MIDI
  const ltcRef = useRef<LtcAudioGenerator>(new LtcAudioGenerator());
  const midiRef = useRef<MidiManager>(new MidiManager());
  const [ltcRunning, setLtcRunning] = useState(false);
  const [ltcFps, setLtcFps] = useState(25);
  const [ltcDisplay, setLtcDisplay] = useState('01:00:00:00');
  const [extTcDisplay, setExtTcDisplay] = useState('10:04:18:00');
  const [midiDevices, setMidiDevices] = useState<MidiDeviceInfo[]>([]);

  const stageCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const trackRef = useRef<HTMLDivElement | null>(null);
  const snapLinesRef = useRef<Array<{ axis: 'x' | 'y'; pos: number; kind: 'edge' | 'center' }>>([]);
  const allMedia = useMemo(() => [...TEST_MEDIA, ...userMedia], [userMedia]);

  const showToast = (msg: string) => {
    setToast(msg);
    window.setTimeout(() => setToast((cur) => (cur === msg ? null : cur)), 2000);
  };

  // Init Electron env + Web MIDI
  useEffect(() => {
    document.documentElement.setAttribute('data-theme', theme);
  }, [theme]);

  useEffect(() => {
    window.svpApi?.getEnv().then((env) => {
      setPlatform(env.platform === 'darwin' ? 'darwin' : 'win32');
      setDisplays(env.displays);
    });
    midiRef.current.init((noteName) => {
      setCues((prev) => {
        const idx = prev.findIndex((c) => c.midi === noteName);
        if (idx !== -1) {
          setActiveCueIdx(idx);
          setIsPlaying(true);
        }
        return prev;
      });
    }).then(setMidiDevices);
    const unsubBackup = window.svpApi?.onBackupPacket((pkt: any) => {
      if (pkt?.type === 'triggerCue' && typeof pkt.cueIdx === 'number') {
        setActiveCueIdx(pkt.cueIdx);
        setIsPlaying(true);
      }
    });
    return () => {
      ltcRef.current.stop();
      unsubBackup?.();
    };
  }, []);

  // 5-Minute Automatic .svp Save
  useEffect(() => {
    if (!inWorkspace) return;
    const ms = Math.max(1, autoSaveMin) * 60 * 1000;
    const id = window.setInterval(() => {
      const payload = JSON.stringify({ version: '3.0.0', projectName, screens, layers, cues, cells, folders, userMedia }, null, 2);
      window.svpApi?.autosaveProject({ projectName, data: payload });
    }, ms);
    return () => clearInterval(id);
  }, [inWorkspace, autoSaveMin, projectName, screens, layers, cues, cells, folders, userMedia]);

  // Playback Tick & Sync to Fullscreen Physical Outputs
  useEffect(() => {
    const id = window.setInterval(() => {
      const now = new Date();
      setExtTcDisplay(`${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}:${String(now.getSeconds()).padStart(2, '0')}:${String(Math.floor(now.getMilliseconds() / 40)).padStart(2, '0')}`);
      if (ltcRef.current.isRunning()) setLtcDisplay(ltcRef.current.getTimecodeString());

      if (!inWorkspace || !isPlaying || hold) return;
      setCues((prev) => {
        const copy = [...prev];
        const cur = copy[activeCueIdx];
        if (!cur) return prev;
        const nextElapsed = cur.elapsed + 0.25;
        if (nextElapsed >= cur.duration) {
          if (cur.mode === 'LOOP') copy[activeCueIdx] = { ...cur, elapsed: 0 };
          else { copy[activeCueIdx] = { ...cur, elapsed: cur.duration }; setIsPlaying(false); }
        } else {
          copy[activeCueIdx] = { ...cur, elapsed: nextElapsed };
        }
        return copy;
      });
      setLayers((prev) => prev.map((l) => ({ ...l, elapsed: l.elapsed + 0.25 })));
    }, 250);
    return () => clearInterval(id);
  }, [inWorkspace, isPlaying, hold, activeCueIdx]);

  // Sync Scene State to Fullscreen Output Windows
  useEffect(() => {
    if (!outputActive || !cues[activeCueIdx]) return;
    window.svpApi?.syncOutputs({
      screens, layers, cells, activeCueId: cues[activeCueIdx].id, allMedia,
      isPlaying, hold, blackout, masterBrightness, masterVolume
    });
  }, [outputActive, screens, layers, cells, cues, activeCueIdx, allMedia, isPlaying, hold, blackout, masterBrightness, masterVolume]);

  // Stage Preview Canvas 60fps Loop
  useEffect(() => {
    if (!inWorkspace) return;
    let raf = 0;
    const draw = (ts: number) => {
      const canvas = stageCanvasRef.current;
      if (canvas) {
        const dpr = window.devicePixelRatio || 1;
        const rect = canvas.parentElement!.getBoundingClientRect();
        const cw = Math.max(1, Math.floor(rect.width * dpr));
        const ch = Math.max(1, Math.floor(rect.height * dpr));
        if (canvas.width !== cw || canvas.height !== ch) { canvas.width = cw; canvas.height = ch; }
        const ctx = canvas.getContext('2d');
        if (ctx) {
          ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
          ctx.clearRect(0, 0, rect.width, rect.height);
          const ox = 44, oy = 36, sc = stageScale;

          // Origin crosshair (0,0)
          ctx.save();
          ctx.strokeStyle = 'rgba(239,68,68,0.45)'; ctx.beginPath(); ctx.moveTo(0, oy); ctx.lineTo(rect.width, oy); ctx.stroke();
          ctx.strokeStyle = 'rgba(34,197,94,0.45)'; ctx.beginPath(); ctx.moveTo(ox, 0); ctx.lineTo(ox, rect.height); ctx.stroke();
          ctx.fillStyle = '#94a3b8'; ctx.font = '10px monospace'; ctx.fillText('(0,0)', ox + 4, oy - 4);
          ctx.restore();

          const activeCue = cues[activeCueIdx];
          layers.forEach((layer, lIdx) => {
            if (layer.kind === 'audio' || !layer.visible) return;
            const x = ox + layer.x * sc, y = oy + layer.y * sc, w = layer.w * sc, h = layer.h * sc;
            const cell = activeCue ? cells[`${layer.id}_${activeCue.id}`] : undefined;
            const media = cell ? allMedia.find((m) => m.id === cell.mediaId) || null : null;
            ctx.save();
            ctx.translate(x + w / 2, y + h / 2);
            ctx.rotate((layer.rotation * Math.PI) / 180);
            ctx.translate(-w / 2, -h / 2);
            if (cell && media) {
              renderLayerContent(ctx, layer, cell, media, w, h, { playing: isPlaying, hold, blackout, masterBrightness, masterVolume, ts });
            } else {
              ctx.fillStyle = 'rgba(25,30,38,0.5)'; ctx.fillRect(0, 0, w, h);
            }
            const isSel = stageMode === 'layer' && selectedLayerIdx === lIdx;
            ctx.strokeStyle = stageMode === 'layer' ? (isSel ? '#3b82f6' : 'rgba(148,163,184,0.4)') : 'rgba(148,163,184,0.18)';
            ctx.lineWidth = isSel ? 1.5 : 1; ctx.strokeRect(0, 0, w, h);
            if (isSel) { ctx.fillStyle = '#38bdf8'; [[0,0],[w,0],[0,h],[w,h]].forEach(([px,py]) => ctx.fillRect(px-3.5,py-3.5,7,7)); }
            ctx.restore();
          });

          const activeScreens = platform === 'darwin' ? screens.slice(0, 2) : screens;
          activeScreens.forEach((s, idx) => {
            const x = ox + s.x * sc, y = oy + s.y * sc, w = s.w * sc, h = s.h * sc;
            ctx.save();
            if (stageMode === 'layer') {
              ctx.setLineDash([4, 4]); ctx.strokeStyle = 'rgba(245,158,11,0.42)'; ctx.strokeRect(x, y, w, h);
              if (s.showLabel) { ctx.fillStyle = 'rgba(245,158,11,0.65)'; ctx.font = '10px monospace'; ctx.fillText(`${s.name} · ${s.w}×${s.h}`, x + 5, y + h - 5); }
            } else {
              const isSel = selectedScreenIdx === idx;
              ctx.strokeStyle = isSel ? '#f59e0b' : 'rgba(245,158,11,0.5)'; ctx.lineWidth = isSel ? 2 : 1; ctx.strokeRect(x, y, w, h);
              ctx.fillStyle = isSel ? 'rgba(245,158,11,0.1)' : 'rgba(245,158,11,0.03)'; ctx.fillRect(x, y, w, h);
              if (s.showLabel) { ctx.fillStyle = '#fde68a'; ctx.font = '600 10px monospace'; ctx.fillText(`${s.name} (${s.w}×${s.h})`, x + 6, y + 14); }
              if (isSel && !screenLocked) { ctx.fillStyle = '#f59e0b'; [[x,y],[x+w,y],[x,y+h],[x+w,y+h]].forEach(([px,py]) => ctx.fillRect(px-3.5,py-3.5,7,7)); }
            }
            ctx.restore();
          });

          snapLinesRef.current.forEach((line) => {
            ctx.save();
            ctx.strokeStyle = line.kind === 'center' ? '#ec4899' : '#38bdf8';
            ctx.lineWidth = 1.2;
            if (line.kind === 'center') ctx.setLineDash([6, 3]);
            ctx.beginPath();
            if (line.axis === 'x') { const sx = ox + line.pos * sc; ctx.moveTo(sx, 0); ctx.lineTo(sx, rect.height); }
            else { const sy = oy + line.pos * sc; ctx.moveTo(0, sy); ctx.lineTo(rect.width, sy); }
            ctx.stroke();
            ctx.restore();
          });
        }
      }
      raf = requestAnimationFrame(draw);
    };
    raf = requestAnimationFrame(draw);
    return () => cancelAnimationFrame(raf);
  }, [inWorkspace, stageScale, stageMode, screenLocked, screens, layers, cues, cells, activeCueIdx, allMedia, isPlaying, hold, blackout, masterBrightness, masterVolume, selectedLayerIdx, selectedScreenIdx, platform]);

  // Actions
  const triggerCue = (cIdx: number) => {
    if (activeCueIdx === cIdx) {
      setIsPlaying((p) => !p);
    } else {
      setActiveCueIdx(cIdx);
      setCuelistCursorIdx(cIdx);
      setCues((prev) => prev.map((c, i) => (i === cIdx ? { ...c, elapsed: 0 } : c)));
      setLayers((prev) => prev.map((l) => ({ ...l, elapsed: 0 })));
      setIsPlaying(true);
    }
    if (backupRole === 'master') window.svpApi?.sendBackupPacket({ type: 'triggerCue', cueIdx: cIdx });
  };

  const stopCue = (cIdx: number) => {
    if (cIdx === activeCueIdx) setIsPlaying(false);
    setCues((prev) => prev.map((c, i) => (i === cIdx ? { ...c, elapsed: 0 } : c)));
    if (cIdx === activeCueIdx) setLayers((prev) => prev.map((l) => ({ ...l, elapsed: 0 })));
  };

  const resetCue = (cIdx: number) => {
    setCues((prev) => prev.map((c, i) => (i === cIdx ? { ...c, elapsed: 0 } : c)));
    if (cIdx === activeCueIdx) setLayers((prev) => prev.map((l) => ({ ...l, elapsed: 0 })));
  };

  const fullscreenSelectedLayer = () => {
    setLayers((prev) => prev.map((l, idx) => {
      if (idx !== selectedLayerIdx || l.kind === 'audio') return l;
      const sc = screens.find((s) => s.id === l.screenId) || screens[0];
      return { ...l, x: sc.x, y: sc.y, w: sc.w, h: sc.h, lockedRatio: sc.w / sc.h };
    }));
  };

  const importFiles = async (targetFolderId?: string) => {
    const fid = targetFolderId || folders[0]?.id;
    const files = await window.svpApi?.importMediaFiles();
    if (!files || !files.length) return;
    const added: MediaItem[] = files.map((f, i) => ({
      id: `m_${Date.now()}_${i}`, folderId: fid, name: f.name, type: f.type, codec: f.codec,
      duration: f.duration, res: `${f.width}×${f.height}`, path: f.path, mediaUrl: f.mediaUrl, hasAlpha: f.hasAlpha,
      colorA: '#2563eb', colorB: '#0f172a'
    }));
    setUserMedia((prev) => [...added, ...prev]);
    setSelectedMediaId(added[0].id);
  };

  const saveProject = async (forceDialog = false) => {
    const data = JSON.stringify({ version: '3.0.0', projectName, screens, layers, cues, cells, folders, userMedia }, null, 2);
    const res = await window.svpApi?.saveProject({ filePath: projectPath, data, forceDialog });
    if (res && !res.canceled && res.filePath) {
      setProjectPath(res.filePath);
      showToast(`已保存 ${res.filePath}`);
    }
  };

  const openProject = async () => {
    const res = await window.svpApi?.openProject();
    if (!res || res.canceled || !res.data) return;
    try {
      const parsed = JSON.parse(res.data);
      if (parsed.screens) setScreens(parsed.screens);
      if (parsed.layers) setLayers(parsed.layers);
      if (parsed.cues) setCues(parsed.cues);
      if (parsed.cells) setCells(parsed.cells);
      if (parsed.folders) setFolders(parsed.folders);
      if (parsed.userMedia) setUserMedia(parsed.userMedia);
      setProjectName(parsed.projectName || '已加载工程');
      setProjectPath(res.filePath || null);
      setInWorkspace(true);
    } catch { showToast('工程文件格式无效'); }
  };

  const exportStagePNG = async () => {
    const canvas = stageCanvasRef.current; if (!canvas) return;
    const dataUrl = canvas.toDataURL('image/png');
    if (window.svpApi) await window.svpApi.savePng({ defaultName: `${projectName}_舞台截图.png`, dataUrl });
  };

  const exportScreenPNG = async () => {
    const sc = screens[selectedScreenIdx] || screens[0];
    if (outputActive && window.svpApi) {
      const cap = await window.svpApi.captureScreenOutput(sc.id);
      if (cap.ok && cap.dataUrl) {
        await window.svpApi.savePng({ defaultName: `${sc.name}_屏幕截图.png`, dataUrl: cap.dataUrl });
        return;
      }
    }
    const off = document.createElement('canvas');
    off.width = Math.min(3840, sc.w); off.height = Math.min(2160, sc.h);
    const ctx = off.getContext('2d');
    if (ctx && cues[activeCueIdx]) {
      renderScreenToCanvas(ctx, sc, layers, cells, cues[activeCueIdx].id, allMedia, off.width, off.height, {
        playing: isPlaying, hold, blackout, masterBrightness, masterVolume, ts: performance.now()
      });
      await window.svpApi?.savePng({ defaultName: `${sc.name}_屏幕截图.png`, dataUrl: off.toDataURL('image/png') });
    }
  };

  const toggleOutputs = async (enable: boolean) => {
    if (enable) {
      await window.svpApi?.openOutputs(screens.map((s) => ({ id: s.id, name: s.name, displayId: s.displayId, x: s.x, y: s.y, w: s.w, h: s.h })));
      setOutputActive(true);
    } else {
      await window.svpApi?.closeOutputs();
      setOutputActive(false);
    }
  };

  // Keyboard shortcuts
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!inWorkspace) return;
      if (['INPUT', 'TEXTAREA', 'SELECT'].includes((document.activeElement as HTMLElement)?.tagName)) return;

      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'c') {
        e.preventDefault();
        if (inspectorTarget === 'cue') {
          const cueCopy = JSON.parse(JSON.stringify(cues[selectedCueIdx]));
          const colCells: Record<string, CellConfig> = {};
          layers.forEach((l) => { const c = cells[`${l.id}_${cueCopy.id}`]; if (c) colCells[l.id] = JSON.parse(JSON.stringify(c)); });
          setClipboard({ kind: 'cue', cue: cueCopy, colCells });
        } else {
          const l = layers[selectedCell.layerIdx], q = cues[selectedCell.cueIdx];
          if (l && q && cells[`${l.id}_${q.id}`]) setClipboard({ kind: 'cell', data: JSON.parse(JSON.stringify(cells[`${l.id}_${q.id}`])) });
        }
        return;
      }
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'v' && clipboard) {
        e.preventDefault();
        if (clipboard.kind === 'cue') {
          const nc: CueConfig = { ...JSON.parse(JSON.stringify(clipboard.cue)), id: `c_${Date.now()}`, title: `${clipboard.cue.title} 副本`, elapsed: 0 };
          setCues((prev) => { const arr = [...prev]; arr.splice(selectedCueIdx + 1, 0, nc); return arr; });
          setCells((prev) => {
            const next = { ...prev };
            Object.entries(clipboard.colCells).forEach(([lId, d]) => { next[`${lId}_${nc.id}`] = JSON.parse(JSON.stringify(d)); });
            return next;
          });
        } else {
          const l = layers[selectedCell.layerIdx], q = cues[selectedCell.cueIdx];
          if (l && q && !(isPlaying && selectedCell.cueIdx === activeCueIdx)) {
            setCells((prev) => ({ ...prev, [`${l.id}_${q.id}`]: JSON.parse(JSON.stringify(clipboard.data)) }));
          }
        }
        return;
      }
      if (!e.ctrlKey && !e.metaKey && !e.altKey && e.key.toLowerCase() === 'f' && !hotkeyArmed) {
        e.preventDefault(); fullscreenSelectedLayer(); return;
      }
      const kUp = e.key.toUpperCase();
      if (/^[A-Z0-9]$/.test(kUp) && !e.ctrlKey && !e.metaKey && (hotkeyArmed || e.altKey)) {
        const idx = cues.findIndex((c) => c.hotkey === kUp);
        if (idx !== -1) { e.preventDefault(); triggerCue(idx); return; }
      }
      if (e.key === 'ArrowDown') { e.preventDefault(); setCuelistCursorIdx((i) => (i + 1) % cues.length); }
      else if (e.key === 'ArrowUp') { e.preventDefault(); setCuelistCursorIdx((i) => (i - 1 + cues.length) % cues.length); }
      else if (e.key === 'Enter') { e.preventDefault(); triggerCue(cuelistCursorIdx); }
      else if (e.code === 'Space') { e.preventDefault(); triggerCue((activeCueIdx + 1) % cues.length); }
      else if ((e.key === 'Delete' || e.key === 'Backspace') && selectedMediaId && !showLock) {
        e.preventDefault();
        setUserMedia((prev) => prev.filter((m) => m.id !== selectedMediaId));
        setSelectedMediaId(null);
      } else if (e.key === 'Escape') { setOpenMenu(null); setModal(null); setCueCtx(null); setMediaCtx(null); }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [inWorkspace, inspectorTarget, cues, layers, cells, selectedCueIdx, selectedCell, activeCueIdx, cuelistCursorIdx, isPlaying, clipboard, hotkeyArmed, selectedMediaId, showLock]);

  const anyRightPanel = panels.inspector || panels.cuelist || panels.status;
  const activeCue = cues[activeCueIdx] || cues[0];
  const activeRem = Math.max(0, (activeCue?.duration || 0) - (activeCue?.elapsed || 0));

  // ==================== LAUNCHER VIEW ====================
  if (!inWorkspace) {
    return (
      <div className="fixed inset-0 flex flex-col" style={{ background: 'var(--bg-app)', color: 'var(--text-primary)' }}>
        <div className="h-14 px-6 flex items-center justify-between border-b" style={{ background: 'var(--bg-header)', borderColor: 'var(--border-subtle)' }}>
          <div className="flex items-center gap-3">
            <img src={logoUrl} className="w-8 h-8 rounded-md object-contain" alt="SVP" />
            <span className="text-sm font-semibold tracking-wide">Stage Visual Player</span>
          </div>
          <button onClick={() => setModal('prefs')} className="px-2.5 py-1 text-[11px] pro-btn">偏好设置</button>
        </div>

        <div className="flex-1 overflow-y-auto p-8 flex items-center justify-center">
          <div className="w-full max-w-3xl space-y-5">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <button onClick={() => setInWorkspace(true)} className="p-5 rounded-sm border text-left flex items-center justify-between pro-btn">
                <span className="text-sm font-semibold">新建工程</span>
                <span style={{ color: 'var(--text-muted)' }}>→</span>
              </button>
              <button onClick={openProject} className="p-5 rounded-sm border text-left flex items-center justify-between pro-btn">
                <span className="text-sm font-semibold">打开工程 (.svp)</span>
                <span style={{ color: 'var(--text-muted)' }}>→</span>
              </button>
            </div>
            <div className="rounded-sm border p-4" style={{ background: 'var(--bg-panel)', borderColor: 'var(--border-subtle)' }}>
              <div className="flex items-center justify-between pb-2 border-b text-xs font-semibold" style={{ borderColor: 'var(--border-subtle)' }}>
                <span>最近工程</span><span className="mono text-[11px]" style={{ color: 'var(--text-muted)' }}>.svp</span>
              </div>
              <div onClick={() => setInWorkspace(true)} className="py-2.5 px-2 cursor-pointer flex items-center justify-between hover:opacity-85">
                <div>
                  <div className="text-xs font-semibold">默认演出工程</div>
                  <div className="mono text-[11px]" style={{ color: 'var(--text-muted)' }}>ShowProject.svp</div>
                </div>
                <span className="mono text-[11px]" style={{ color: 'var(--text-secondary)' }}>进入控台 →</span>
              </div>
            </div>
          </div>
        </div>

        <div className="h-7 px-6 border-t flex items-center justify-between text-[11px] mono" style={{ background: 'var(--bg-header)', borderColor: 'var(--border-subtle)', color: 'var(--text-muted)' }}>
          <span>STAGE VISUAL PLAYER · CHEN XING</span>
          <span>v3.0.0-beta.1</span>
        </div>
      </div>
    );
  }

  // ==================== MAIN WORKSPACE ====================
  const menuList = [
    {
      label: '文件',
      items: [
        { text: '新建工程', fn: () => { setProjectPath(null); setProjectName('新建工程'); } },
        { text: '打开工程', fn: openProject },
        { text: '保存工程', fn: () => saveProject(false) },
        { text: '导出工程', fn: () => saveProject(true) },
        { divider: true },
        { text: '备份工程快照', fn: () => saveProject(true) },
        { text: '打包工程与素材', fn: () => saveProject(true) },
        { divider: true },
        { text: '导入媒体文件', fn: () => importFiles() },
        { text: '添加 NDI 输入', fn: () => showToast('正在扫描局域网 NDI 输入…') },
        { divider: true },
        { text: '关闭工程并返回启动页', fn: () => setInWorkspace(false) }
      ]
    },
    {
      label: '编辑',
      items: [
        { text: '撤销', fn: () => showToast('撤销') },
        { text: '复制', fn: () => window.dispatchEvent(new KeyboardEvent('keydown', { key: 'c', ctrlKey: true })) },
        { text: '粘贴', fn: () => window.dispatchEvent(new KeyboardEvent('keydown', { key: 'v', ctrlKey: true })) }
      ]
    },
    {
      label: '视图',
      items: [
        { text: '属性', checked: panels.inspector, fn: () => setPanels((p) => ({ ...p, inspector: !p.inspector })) },
        { text: 'CueList Pro', checked: panels.cuelist, fn: () => setPanels((p) => ({ ...p, cuelist: !p.cuelist })) },
        { text: '播放状态', checked: panels.status, fn: () => setPanels((p) => ({ ...p, status: !p.status })) }
      ]
    },
    {
      label: '舞台',
      items: [
        { text: '添加视频 Layer', fn: () => setLayers((prev) => { const fa = prev.findIndex((l) => l.kind === 'audio'); const nl: LayerConfig = { ...prev[0], id: `l_${Date.now()}`, name: `Layer ${prev.filter((x) => x.kind === 'video').length + 1}`, x: 200, y: 120, w: 1920, h: 1080 }; const arr = [...prev]; if (fa === -1) arr.push(nl); else arr.splice(fa, 0, nl); return arr; }) },
        { text: '添加 Audio 图层', fn: () => setLayers((prev) => [...prev, { ...prev[0], id: `a_${Date.now()}`, kind: 'audio', name: `Audio ${prev.filter((x) => x.kind === 'audio').length + 1}`, color: '#a855f7' }]) },
        { text: '添加屏幕', fn: () => setScreens((prev) => [...prev, { id: `s_${Date.now()}`, name: `Screen ${prev.length + 1}`, x: prev.length * 1920, y: 0, w: 1920, h: 1080, displayId: null, outputLabel: '未分配', showLabel: true, color: createDefaultColor() }]) },
        { text: '添加 Cue', fn: () => setCues((prev) => [...prev, { id: `c_${Date.now()}`, title: `Cue ${String(prev.length + 1).padStart(2, '0')}`, name: '新节目', section: 'Section', tc: '01:00:00:00', ltcEnabled: false, fadeIn: 0.5, fadeOut: 0.5, endAction: 'hold', hotkey: '', midi: '未设置', duration: 60, elapsed: 0, mode: 'PLAY', color: '#3b82f6', note: '', notes: [] }]) }
      ]
    },
    {
      label: '播放',
      items: [
        { text: '播放 / 暂停', fn: () => setIsPlaying((p) => !p) },
        { text: '触发下一 Cue', fn: () => triggerCue((activeCueIdx + 1) % cues.length) },
        { text: '重置当前 Cue', fn: () => resetCue(activeCueIdx) },
        { text: '全部停止', fn: () => stopCue(activeCueIdx) }
      ]
    },
    {
      label: '时间码',
      items: [
        { text: '时间码监视与输入…', fn: () => setModal('tc') },
        { text: '内部 LTC 发生器…', fn: () => setModal('ltc') }
      ]
    },
    {
      label: '输出',
      items: [
        { text: '启用输出', checked: outputActive, fn: () => toggleOutputs(true) },
        { text: '关闭输出', checked: !outputActive, fn: () => toggleOutputs(false) },
        { divider: true },
        { text: '导出屏幕截图', fn: exportScreenPNG },
        { text: '导出舞台截图', fn: exportStagePNG }
      ]
    },
    {
      label: '帮助',
      items: [
        { text: '偏好设置…', fn: () => { setPrefTab('general'); setModal('prefs'); } },
        { divider: true },
        { text: '快捷键说明', fn: () => showToast('F: 全屏 · Space: GO · Ctrl+C/V: 复制粘贴') },
        { text: '关于 Stage Visual Player', fn: () => showToast('Stage Visual Player 3.0.0-beta.1') }
      ]
    }
  ];

  const videoLayers = layers.map((l, i) => (l.kind === 'video' ? i : -1)).filter((i) => i !== -1);
  const audioLayers = layers.map((l, i) => (l.kind === 'audio' ? i : -1)).filter((i) => i !== -1);
  const selCellObj = layers[selectedCell.layerIdx] && cues[selectedCell.cueIdx] ? cells[`${layers[selectedCell.layerIdx].id}_${cues[selectedCell.cueIdx].id}`] : undefined;
  const selCellMedia = selCellObj ? allMedia.find((m) => m.id === selCellObj.mediaId) || null : null;

  return (
    <div className="flex flex-col h-screen w-screen overflow-hidden" onClick={() => { setOpenMenu(null); setCdPopover(false); setCueCtx(null); setMediaCtx(null); }}>
      {/* TOP BAR */}
      <header className="h-[62px] shrink-0 border-b px-2.5 flex items-center justify-between relative z-30" style={{ background: 'var(--bg-header)', borderColor: 'var(--border-subtle)' }}>
        <div className="flex flex-col justify-between h-full py-1 shrink-0 z-10">
          <div className="flex items-center gap-2">
            <img src={logoUrl} className="w-5 h-5 rounded-sm object-contain" alt="SVP" />
            <span className="text-xs font-semibold tracking-wide">Stage Visual Player</span>
          </div>
          <nav className="flex items-center gap-0.5 text-xs relative" onClick={(e) => e.stopPropagation()}>
            {menuList.map((m) => (
              <div key={m.label} className="relative">
                <button
                  onClick={() => setOpenMenu((cur) => (cur === m.label ? null : m.label))}
                  onMouseEnter={() => { if (openMenu && openMenu !== m.label) setOpenMenu(m.label); }}
                  className="px-2 py-0.5 rounded-sm text-[11px]"
                  style={openMenu === m.label ? { background: 'var(--bg-surface-hover)', color: 'var(--text-primary)' } : { color: 'var(--text-secondary)' }}
                >
                  {m.label}
                </button>
                {openMenu === m.label && (
                  <div className="absolute left-0 top-6 w-52 border rounded-sm shadow-2xl py-1 z-50" style={{ background: 'var(--bg-panel)', borderColor: 'var(--border-strong)' }}>
                    {m.items.map((it: any, idx) =>
                      it.divider ? (
                        <div key={idx} className="my-1 border-t" style={{ borderColor: 'var(--border-subtle)' }} />
                      ) : (
                        <button
                          key={idx}
                          onClick={() => { setOpenMenu(null); it.fn(); }}
                          className="w-full px-2.5 py-1 text-left flex items-center gap-2 text-[11px] hover:bg-blue-600/25"
                          style={{ color: 'var(--text-primary)' }}
                        >
                          <span className="w-3 text-center" style={{ color: 'var(--accent)' }}>{it.checked ? '✓' : ''}</span>
                          <span>{it.text}</span>
                        </button>
                      )
                    )}
                  </div>
                )}
              </div>
            ))}
          </nav>
        </div>

        {/* Draggable Countdown Bar */}
        <div ref={trackRef} className="flex-1 h-full relative mx-2 overflow-visible min-w-[260px]">
          <div
            onMouseDown={(e) => {
              const startX = e.clientX, orig = cdLeft;
              const move = (ev: MouseEvent) => {
                const maxL = Math.max(0, (trackRef.current?.clientWidth || 300) - 310);
                setCdLeft(Math.max(0, Math.min(maxL, orig + (ev.clientX - startX))));
              };
              const up = () => { window.removeEventListener('mousemove', move); window.removeEventListener('mouseup', up); };
              window.addEventListener('mousemove', move); window.addEventListener('mouseup', up);
            }}
            className="absolute top-[5px] h-[50px] px-2.5 rounded-sm border flex items-center gap-2.5 cursor-grab active:cursor-grabbing shadow-md"
            style={{ left: cdLeft, background: 'var(--bg-input)', borderColor: cdColors.border, borderWidth: '1.5px' }}
          >
            <div className="w-[92px] min-w-0">
              <div className="text-[11px] font-semibold truncate">{activeCue?.name || '未播放'}</div>
              <div className="text-[10px] mono" style={{ color: 'var(--text-muted)' }}>{activeCue?.title}</div>
            </div>
            <div className="h-7 w-px" style={{ background: 'var(--border-subtle)' }} />
            <div>
              <div className="text-[9px] leading-none mb-0.5" style={{ color: 'var(--text-muted)' }}>倒计时</div>
              <div className="mono text-lg font-bold leading-none" style={{ color: activeRem <= 5 ? cdColors.urgent : activeRem <= 10 ? cdColors.warn : cdColors.normal }}>{fmtHMS(activeRem)}</div>
            </div>
            <div className="pl-0.5">
              <div className="text-[9px] leading-none mb-0.5" style={{ color: 'var(--text-muted)' }}>已播时长</div>
              <div className="mono text-xs font-semibold leading-none mt-1" style={{ color: 'var(--text-secondary)' }}>{fmtHMS(activeCue?.elapsed || 0)}</div>
            </div>
            <button onMouseDown={(e) => e.stopPropagation()} onClick={(e) => { e.stopPropagation(); setCdPopover((v) => !v); }} className="w-5 h-5 rounded-sm pro-btn text-[10px]">⚙</button>
            {cdPopover && (
              <div onMouseDown={(e) => e.stopPropagation()} onClick={(e) => e.stopPropagation()} className="absolute right-0 top-[54px] w-60 border rounded-sm shadow-2xl p-2.5 z-50 space-y-2 text-xs" style={{ background: 'var(--bg-panel)', borderColor: 'var(--border-strong)' }}>
                <div className="grid grid-cols-2 gap-1.5">
                  {(['normal', 'warn', 'urgent', 'border'] as const).map((k) => (
                    <label key={k} className="flex items-center justify-between px-2 py-1 border rounded-sm" style={{ background: 'var(--bg-input)', borderColor: 'var(--border-subtle)' }}>
                      <span>{k === 'normal' ? '正常' : k === 'warn' ? '提醒' : k === 'urgent' ? '紧急' : '描边'}</span>
                      <input type="color" value={cdColors[k]} onChange={(e) => setCdColors((c) => ({ ...c, [k]: e.target.value }))} className="w-5 h-4 bg-transparent border-0" />
                    </label>
                  ))}
                </div>
                <button onClick={() => setCdLeft(8)} className="w-full py-1 pro-btn text-[11px]">复位位置</button>
              </div>
            )}
          </div>
        </div>

        {/* Top Right Controls */}
        <div className="flex flex-col justify-between h-full py-1 items-end shrink-0 z-10">
          <div className="flex items-center gap-1.5">
            <button onClick={() => setHotkeyArmed((v) => !v)} className="px-2 py-0.5 text-[11px] pro-btn flex items-center gap-1" style={hotkeyArmed ? { borderColor: 'var(--ok)', color: 'var(--ok)' } : undefined}>
              <span className="w-1.5 h-1.5 rounded-full" style={{ background: hotkeyArmed ? 'var(--ok)' : 'var(--text-muted)' }} />
              <span>单键触发: {hotkeyArmed ? '开' : '关'}</span>
            </button>
            <button onClick={() => setShowLock((v) => !v)} className="px-2 py-0.5 text-[11px] pro-btn" style={showLock ? { borderColor: 'var(--warn)', color: 'var(--warn)' } : undefined}>
              {showLock ? '演出已锁' : '演出锁'}
            </button>
            {platform !== 'darwin' && (
              <button onClick={() => setModal('backup')} className="px-2 py-0.5 text-[11px] pro-btn flex items-center gap-1.5">
                <span className="w-1.5 h-1.5 rounded-full" style={{ background: backupRole === 'off' ? 'var(--text-muted)' : 'var(--ok)' }} />
                <span>主备联机</span>
              </button>
            )}
          </div>
          <div className="flex items-center gap-2">
            <span className="mono text-[10px] font-bold" style={{ color: 'var(--ok)' }}>MASTER</span>
            <input type="range" min={0} max={100} value={masterBrightness} onChange={(e) => setMasterBrightness(Number(e.target.value))} className="pro-slider w-16" />
            <span className="mono text-[10px] w-7 text-right">{masterBrightness}%</span>
            <input type="range" min={0} max={100} value={masterVolume} onChange={(e) => setMasterVolume(Number(e.target.value))} className="pro-slider w-16" />
            <span className="mono text-[10px] w-7 text-right">{masterVolume}%</span>
            <button onClick={() => setHold((v) => !v)} className="px-2 py-0.5 text-[10px] font-bold pro-btn" style={hold ? { background: 'var(--warn)', color: '#000' } : undefined}>HOLD</button>
            <button onClick={() => setBlackout((v) => !v)} className="px-2 py-0.5 text-[10px] font-bold pro-btn" style={blackout ? { background: 'var(--danger)', color: '#fff' } : undefined}>BLACKOUT</button>
          </div>
        </div>
      </header>

      {/* MAIN 3-COLUMN WORKSPACE */}
      <div className="flex-1 flex min-h-0 overflow-hidden">
        {/* LEFT: MEDIA LIBRARY */}
        <aside className="w-[244px] shrink-0 border-r flex flex-col min-h-0" style={{ background: 'var(--bg-panel)', borderColor: 'var(--border-subtle)' }}>
          <div className="h-7 px-2.5 border-b flex items-center justify-between" style={{ background: 'var(--bg-header)', borderColor: 'var(--border-subtle)' }}>
            <span className="text-[11px] font-semibold border-b-2 h-full flex items-center" style={{ borderColor: 'var(--accent)' }}>媒体库</span>
            <div className="flex items-center gap-1">
              <button onClick={() => { const n = prompt('新建文件夹名称：', `分组 ${folders.length + 1}`); if (n?.trim()) setFolders((f) => [...f, { id: `f_${Date.now()}`, name: n.trim(), open: true }]); }} className="text-[10px] px-1.5 py-0.5 pro-btn">+ 文件夹</button>
              <button onClick={() => importFiles()} className="text-[10px] px-1.5 py-0.5 pro-btn">+ 导入</button>
            </div>
          </div>
          <div className="p-2 border-b grid grid-cols-4 gap-1" style={{ borderColor: 'var(--border-subtle)' }}>
            {(['all', 'video', 'image', 'audio'] as const).map((f) => (
              <button key={f} onClick={() => setMediaFilter(f)} className="py-0.5 rounded-sm text-[11px]" style={mediaFilter === f ? { background: 'var(--accent)', color: '#fff' } : { background: 'var(--bg-surface)', color: 'var(--text-secondary)' }}>
                {f === 'all' ? '全部' : f === 'video' ? '视频' : f === 'image' ? '图片' : '音频'}
              </button>
            ))}
          </div>
          <div className="flex-1 overflow-y-auto p-1.5 space-y-2" onContextMenu={(e) => { e.preventDefault(); setMediaCtx({ x: e.clientX, y: e.clientY, mediaId: null, folderId: null }); }}>
            {/* Test Media (No reorder) */}
            <div className="rounded-sm border overflow-hidden" style={{ background: 'var(--bg-input)', borderColor: 'var(--border-subtle)' }}>
              <div className="px-2 py-1 border-b text-[11px] font-medium flex justify-between" style={{ background: 'var(--bg-surface)', borderColor: 'var(--border-subtle)', color: 'var(--text-secondary)' }}>
                <span>内置测试素材</span><span className="mono text-[10px]">{TEST_MEDIA.length}</span>
              </div>
              {TEST_MEDIA.filter((m) => mediaFilter === 'all' || m.type === mediaFilter).map((m) => (
                <div key={m.id} draggable onDragStart={(e) => e.dataTransfer.setData('text/svp-media-id', m.id)} onClick={() => setSelectedMediaId(m.id)}
                     className="px-2 py-1.5 flex items-center gap-2 cursor-grab border-t" style={{ borderColor: 'var(--border-subtle)', background: selectedMediaId === m.id ? 'var(--accent-soft)' : undefined }}>
                  <span className="text-[11px] truncate">{m.name}</span>
                </div>
              ))}
            </div>
            {/* User Folders */}
            {folders.map((folder) => {
              const list = userMedia.filter((m) => m.folderId === folder.id && (mediaFilter === 'all' || m.type === mediaFilter));
              return (
                <div key={folder.id} className="rounded-sm border overflow-hidden" style={{ background: 'var(--bg-input)', borderColor: 'var(--border-subtle)' }}>
                  <div
                    onClick={() => setFolders((fs) => fs.map((x) => (x.id === folder.id ? { ...x, open: !x.open } : x)))}
                    onContextMenu={(e) => { e.preventDefault(); e.stopPropagation(); setMediaCtx({ x: e.clientX, y: e.clientY, mediaId: null, folderId: folder.id }); }}
                    className="px-2 py-1 border-b text-[11px] font-medium flex justify-between cursor-pointer"
                    style={{ background: 'var(--bg-surface)', borderColor: 'var(--border-subtle)' }}
                  >
                    <span>{folder.open ? '▾' : '▸'} {folder.name}</span><span className="mono text-[10px]">{list.length}</span>
                  </div>
                  {folder.open && list.map((m) => (
                    <div
                      key={m.id} draggable
                      onDragStart={(e) => { e.dataTransfer.setData('text/svp-media-id', m.id); e.dataTransfer.setData('text/svp-media-reorder', m.id); }}
                      onDragOver={(e) => e.preventDefault()}
                      onDrop={(e) => {
                        const dragId = e.dataTransfer.getData('text/svp-media-reorder');
                        if (!dragId || dragId === m.id) return;
                        e.preventDefault();
                        setUserMedia((prev) => {
                          const from = prev.findIndex((x) => x.id === dragId);
                          const to = prev.findIndex((x) => x.id === m.id);
                          if (from === -1 || to === -1) return prev;
                          const arr = [...prev];
                          const [moved] = arr.splice(from, 1);
                          moved.folderId = m.folderId;
                          arr.splice(to, 0, moved);
                          return arr;
                        });
                      }}
                      onClick={() => setSelectedMediaId(m.id)}
                      onContextMenu={(e) => { e.preventDefault(); e.stopPropagation(); setSelectedMediaId(m.id); setMediaCtx({ x: e.clientX, y: e.clientY, mediaId: m.id, folderId: folder.id }); }}
                      className="px-2 py-1.5 flex items-center gap-2 cursor-grab border-t"
                      style={{ borderColor: 'var(--border-subtle)', background: selectedMediaId === m.id ? 'var(--accent-soft)' : undefined }}
                    >
                      <div className="min-w-0 flex-1">
                        <div className="text-[11px] truncate">{m.name}</div>
                        <div className="mono text-[9px] flex gap-1.5" style={{ color: 'var(--text-muted)' }}>
                          <span>{m.codec}</span><span>{m.res}</span><span>{fmtMS(m.duration)}</span>
                        </div>
                      </div>
                    </div>
                  ))}
                </div>
              );
            })}
          </div>
        </aside>

        {/* CENTER: STAGE PREVIEW + RUN SHOW */}
        <main className="flex-1 flex flex-col min-w-0 min-h-0" style={{ background: 'var(--bg-app)' }}>
          {/* Stage Preview */}
          <section className="flex-[1.12] min-h-[210px] flex flex-col border-b relative" style={{ borderColor: 'var(--border-subtle)' }}>
            <div className="h-7 px-2.5 border-b flex items-center justify-between gap-2" style={{ background: 'var(--bg-header)', borderColor: 'var(--border-subtle)' }}>
              <div className="flex items-center gap-2">
                <span className="text-[11px] font-semibold">舞台预览</span>
                <div className="flex items-center border rounded-sm p-0.5" style={{ background: 'var(--bg-input)', borderColor: 'var(--border-subtle)' }}>
                  <button onClick={() => { setStageMode('screen'); setInspectorTarget('screen'); }} className="px-2 py-0.5 rounded-sm text-[10px]" style={stageMode === 'screen' ? { background: 'var(--warn)', color: '#000' } : { color: 'var(--text-secondary)' }}>屏幕</button>
                  <button onClick={() => setStageMode('layer')} className="px-2 py-0.5 rounded-sm text-[10px]" style={stageMode === 'layer' ? { background: 'var(--accent)', color: '#fff' } : { color: 'var(--text-secondary)' }}>Layer</button>
                </div>
                <button onClick={() => setScreens((prev) => [...prev, { id: `s_${Date.now()}`, name: `Screen ${prev.length + 1}`, x: prev.length * 1920, y: 0, w: 1920, h: 1080, displayId: null, outputLabel: '未分配', showLabel: true, color: createDefaultColor() }])} className="px-2 py-0.5 text-[10px] pro-btn">+ 屏幕</button>
              </div>
              <div className="flex items-center gap-2">
                {stageMode === 'screen' && <button onClick={() => setScreenLocked((v) => !v)} className="px-2 py-0.5 text-[10px] pro-btn">{screenLocked ? '屏幕已锁定' : '屏幕可编辑'}</button>}
                <label className="flex items-center gap-1 text-[10px]" style={{ color: 'var(--text-secondary)' }}><input type="checkbox" checked={snapEnabled} onChange={(e) => setSnapEnabled(e.target.checked)} /> 吸附</label>
                <div className="flex items-center border rounded-sm text-[10px]" style={{ background: 'var(--bg-input)', borderColor: 'var(--border-subtle)' }}>
                  <span className="px-1.5 mono">{Math.round(stageScale * 100)}%</span>
                  <button onClick={() => setStageScale((s) => Math.max(0.04, s - 0.03))} className="px-1.5 py-0.5 border-l" style={{ borderColor: 'var(--border-subtle)' }}>-</button>
                  <button onClick={() => setStageScale((s) => Math.min(0.6, s + 0.03))} className="px-1.5 py-0.5 border-l" style={{ borderColor: 'var(--border-subtle)' }}>+</button>
                </div>
              </div>
            </div>
            <div className="flex-1 stage-grid relative overflow-hidden">
              <canvas ref={stageCanvasRef} className="w-full h-full block" />
            </div>
          </section>

          {/* Run Show Matrix */}
          <section className="flex-1 min-h-[210px] flex flex-col" style={{ background: 'var(--bg-panel)' }}>
            <div className="h-7 px-2 border-b flex items-center justify-between" style={{ background: 'var(--bg-header)', borderColor: 'var(--border-subtle)' }}>
              <span className="px-2 py-0.5 rounded-sm text-[11px] font-semibold text-white" style={{ background: 'var(--accent)' }}>Run Show 01</span>
              <button onClick={() => triggerCue((activeCueIdx + 1) % cues.length)} className="px-2.5 py-0.5 rounded-sm text-[11px] font-semibold text-white" style={{ background: 'var(--accent)' }}>GO</button>
            </div>
            <div className="flex-1 overflow-auto p-1.5">
              <table className="border-separate border-spacing-1 w-full">
                <thead>
                  <tr>
                    <th className="w-36 min-w-[144px] border rounded-sm p-1.5 text-left" style={{ background: 'var(--bg-surface)', borderColor: 'var(--border-subtle)' }}>
                      <div className="text-[11px] font-semibold" style={{ color: 'var(--text-secondary)' }}>Layer / Cue</div>
                      <div className="flex gap-1.5 mt-2">
                        <button onClick={() => setIsPlaying(true)} className="w-7 h-6 rounded-sm text-xs font-bold text-white" style={{ background: '#2563eb' }}>▶</button>
                        <button onClick={() => stopCue(activeCueIdx)} className="w-7 h-6 rounded-sm text-xs font-bold text-white" style={{ background: '#b91c1c' }}>■</button>
                        <button onClick={() => resetCue(activeCueIdx)} className="w-7 h-6 rounded-sm text-xs font-bold text-black" style={{ background: '#d97706' }}>↺</button>
                      </div>
                    </th>
                    {cues.map((cue, cIdx) => {
                      const isActive = cIdx === activeCueIdx;
                      return (
                        <th
                          key={cue.id}
                          onClick={() => { setSelectedCueIdx(cIdx); setInspectorTarget('cue'); }}
                          onDoubleClick={() => triggerCue(cIdx)}
                          onContextMenu={(e) => { e.preventDefault(); e.stopPropagation(); setSelectedCueIdx(cIdx); setCueCtx({ x: e.clientX, y: e.clientY, cIdx }); }}
                          className="min-w-[138px] rounded-sm p-1.5 text-left align-top cursor-pointer border"
                          style={{ background: isActive ? 'var(--bg-surface-hover)' : 'var(--bg-surface)', borderColor: inspectorTarget === 'cue' && selectedCueIdx === cIdx ? 'var(--accent)' : isActive ? '#e2e8f0' : 'var(--border-subtle)' }}
                        >
                          <div className="h-1 w-full rounded-sm mb-1" style={{ background: cue.color }} />
                          <div className="flex items-center justify-between gap-1">
                            <span className="text-[11px] font-bold truncate">{cue.title}</span>
                            {cue.hotkey && <span className="mono text-[9px] px-1 rounded-sm border" style={{ borderColor: 'var(--border-strong)' }}>{cue.hotkey}</span>}
                          </div>
                          <div className="text-[10px] truncate mt-0.5" style={{ color: 'var(--text-secondary)' }}>{cue.name}</div>
                          <div className="flex items-center gap-1.5 mt-1.5" onClick={(e) => e.stopPropagation()}>
                            <button onClick={() => triggerCue(cIdx)} className="flex-1 h-6 rounded-sm text-[11px] font-bold text-white" style={{ background: isActive && isPlaying ? '#16a34a' : '#2563eb' }}>{isActive && isPlaying ? '⏸' : '▶'}</button>
                            <button onClick={() => stopCue(cIdx)} className="flex-1 h-6 rounded-sm text-[11px] font-bold text-white" style={{ background: '#b91c1c' }}>■</button>
                            <button onClick={() => resetCue(cIdx)} className="flex-1 h-6 rounded-sm text-[11px] font-bold text-black" style={{ background: '#d97706' }}>↺</button>
                          </div>
                        </th>
                      );
                    })}
                  </tr>
                </thead>
                <tbody>
                  {[...videoLayers, ...(audioLayers.length ? [-1] : []), ...audioLayers].map((lIdx, rowKey) => {
                    if (lIdx === -1) {
                      return <tr key="audio-sep"><td colSpan={cues.length + 1} className="py-0.5"><div className="border-t" style={{ borderColor: 'var(--border-strong)' }} /></td></tr>;
                    }
                    const layer = layers[lIdx];
                    const isAudio = layer.kind === 'audio';
                    return (
                      <tr key={layer.id}>
                        <td
                          draggable={!isAudio}
                          onDragStart={(e) => e.dataTransfer.setData('text/svp-layer-idx', String(lIdx))}
                          onDragOver={(e) => { if (!isAudio) e.preventDefault(); }}
                          onDrop={(e) => {
                            const from = Number(e.dataTransfer.getData('text/svp-layer-idx'));
                            if (Number.isNaN(from) || from === lIdx || isAudio) return;
                            setLayers((prev) => { const arr = [...prev]; const [m] = arr.splice(from, 1); arr.splice(lIdx, 0, m); return arr; });
                          }}
                          onClick={() => { setSelectedLayerIdx(lIdx); setInspectorTarget('layer'); }}
                          className="border rounded-sm p-1.5 cursor-pointer"
                          style={{ background: inspectorTarget === 'layer' && selectedLayerIdx === lIdx ? 'var(--accent-soft)' : 'var(--bg-surface)', borderColor: inspectorTarget === 'layer' && selectedLayerIdx === lIdx ? 'var(--accent)' : 'var(--border-subtle)' }}
                        >
                          <div className="flex items-center gap-1.5">
                            <span className="w-1 h-3.5 rounded-sm shrink-0" style={{ background: layer.color }} />
                            <span className="text-[11px] font-semibold truncate">{layer.name}</span>
                          </div>
                          <div className="flex items-center gap-2 mt-1.5" onClick={(e) => e.stopPropagation()}>
                            <button onClick={() => setLayers((p) => p.map((x, i) => (i === lIdx ? { ...x, locked: !x.locked } : x)))} style={{ color: layer.locked ? 'var(--warn)' : 'var(--text-muted)' }}>
                              <svg className="w-3.5 h-3.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><rect x="3" y="11" width="18" height="11" rx="2" /><path d="M7 11V7a5 5 0 0110 0v4" /></svg>
                            </button>
                            {!isAudio && (
                              <button onClick={() => setLayers((p) => p.map((x, i) => (i === lIdx ? { ...x, visible: !x.visible } : x)))} style={{ color: layer.visible ? 'var(--accent)' : 'var(--text-muted)' }}>
                                <svg className="w-3.5 h-3.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z" /><circle cx="12" cy="12" r="3" /></svg>
                              </button>
                            )}
                            <button onClick={() => setLayers((p) => p.map((x, i) => (i === lIdx ? { ...x, muted: !x.muted } : x)))} style={{ color: layer.muted ? 'var(--danger)' : 'var(--text-secondary)' }}>
                              <svg className="w-3.5 h-3.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5" /></svg>
                            </button>
                          </div>
                        </td>
                        {cues.map((cue, cIdx) => {
                          const key = `${layer.id}_${cue.id}`;
                          const cell = cells[key];
                          const media = cell ? allMedia.find((m) => m.id === cell.mediaId) : null;
                          const isPlayingCell = cIdx === activeCueIdx && !!media;
                          const rem = Math.max(0, cue.duration - layer.elapsed);
                          const pct = cue.duration > 0 ? Math.min(100, (layer.elapsed / cue.duration) * 100) : 0;
                          const barColor = isPlayingCell && endingAlert ? (rem <= 5 ? '#ef4444' : rem <= 10 ? '#f59e0b' : '#38bdf8') : '#38bdf8';
                          return (
                            <td
                              key={`${rowKey}_${cue.id}`}
                              draggable={!!media}
                              onDragStart={(e) => {
                                if (isPlaying && cIdx === activeCueIdx) { e.preventDefault(); return; }
                                e.dataTransfer.setData('text/svp-cell-key', key);
                              }}
                              onDragOver={(e) => e.preventDefault()}
                              onDrop={(e) => {
                                e.preventDefault();
                                if (isPlaying && cIdx === activeCueIdx) return;
                                const srcKey = e.dataTransfer.getData('text/svp-cell-key');
                                if (srcKey && srcKey !== key && cells[srcKey]) {
                                  setCells((prev) => { const n = { ...prev, [key]: prev[srcKey] }; delete n[srcKey]; return n; });
                                  return;
                                }
                                const mid = e.dataTransfer.getData('text/svp-media-id');
                                const m = allMedia.find((x) => x.id === mid);
                                if (m) setCells((prev) => ({ ...prev, [key]: makeCell(m, cues[0]?.id || '', userMedia[0]?.id || '') }));
                              }}
                              onClick={() => { setSelectedCell({ layerIdx: lIdx, cueIdx: cIdx }); setSelectedLayerIdx(lIdx); setInspectorTarget('cell'); }}
                              onDoubleClick={() => triggerCue(cIdx)}
                              className="h-[60px] rounded-sm p-1.5 align-top cursor-pointer border"
                              style={{ background: inspectorTarget === 'cell' && selectedCell.layerIdx === lIdx && selectedCell.cueIdx === cIdx ? 'var(--accent-soft)' : 'var(--bg-input)', borderColor: isPlayingCell ? 'var(--ok)' : 'var(--border-subtle)' }}
                            >
                              {media && (
                                <div className="h-full flex flex-col justify-between">
                                  <div className="text-[11px] font-medium truncate">{media.name}</div>
                                  <div className="flex justify-between mono text-[10px] font-semibold">
                                    <span className="text-[9px]" style={{ color: 'var(--text-secondary)' }}>{media.codec}</span>
                                    <span>{isPlayingCell ? `${fmtMS(layer.elapsed)} / -${fmtMS(rem)}` : fmtMS(cell.outPoint - cell.inPoint)}</span>
                                  </div>
                                  <div className="w-full h-[4px] rounded-sm overflow-hidden" style={{ background: 'var(--bg-surface)' }}>
                                    <div className="h-full" style={{ width: `${isPlayingCell ? pct : 0}%`, background: barColor }} />
                                  </div>
                                </div>
                              )}
                            </td>
                          );
                        })}
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </section>
        </main>

        {/* RIGHT SIDEBAR (Toggleable via View Menu!) */}
        {anyRightPanel && (
          <aside className="w-[344px] shrink-0 border-l flex flex-col min-h-0" style={{ background: 'var(--bg-panel)', borderColor: 'var(--border-subtle)' }}>
            <div className="h-7 px-2 border-b flex items-center gap-1" style={{ background: 'var(--bg-header)', borderColor: 'var(--border-subtle)' }}>
              {panels.inspector && <button onClick={() => setRightTab('inspector')} className="px-2.5 h-full text-[11px] font-semibold border-b-2" style={{ borderColor: rightTab === 'inspector' ? 'var(--accent)' : 'transparent' }}>属性</button>}
              {panels.cuelist && <button onClick={() => setRightTab('cuelist')} className="px-2.5 h-full text-[11px] font-semibold border-b-2" style={{ borderColor: rightTab === 'cuelist' ? 'var(--accent)' : 'transparent' }}>CueList Pro</button>}
              {panels.status && <button onClick={() => setRightTab('status')} className="px-2.5 h-full text-[11px] font-semibold border-b-2" style={{ borderColor: rightTab === 'status' ? 'var(--accent)' : 'transparent' }}>播放状态</button>}
            </div>

            <div className="flex-1 overflow-y-auto p-2.5 space-y-2.5">
              {/* INSPECTOR TAB */}
              {rightTab === 'inspector' && inspectorTarget === 'layer' && layers[selectedLayerIdx] && (() => {
                const l = layers[selectedLayerIdx];
                const patchLayer = (fn: (x: LayerConfig) => LayerConfig) => setLayers((p) => p.map((x, i) => (i === selectedLayerIdx ? fn(x) : x)));
                return (
                  <div className="space-y-2.5">
                    <div className="flex items-center gap-2">
                      <span className="w-12 text-[11px]" style={{ color: 'var(--text-secondary)' }}>名称</span>
                      <input value={l.name} onChange={(e) => patchLayer((x) => ({ ...x, name: e.target.value }))} className="flex-1 pro-select" />
                    </div>
                    <div className="grid grid-cols-2 gap-1.5">
                      <label className="block"><span className="text-[10px]" style={{ color: 'var(--text-muted)' }}>缩放模式</span>
                        <select value={l.scaleMode} onChange={(e) => patchLayer((x) => ({ ...x, scaleMode: e.target.value as ScaleMode }))} className="mt-0.5 w-full pro-select">
                          {SCALE_MODES.map((s) => <option key={s.id} value={s.id}>{s.label}</option>)}
                        </select>
                      </label>
                      <label className="block"><span className="text-[10px]" style={{ color: 'var(--text-muted)' }}>叠加模式</span>
                        <select value={l.blendMode} onChange={(e) => patchLayer((x) => ({ ...x, blendMode: e.target.value as BlendMode }))} className="mt-0.5 w-full pro-select">
                          {BLEND_MODES.map((b) => <option key={b.id} value={b.id}>{b.label}</option>)}
                        </select>
                      </label>
                    </div>
                    <ParamRow label="音量" value={l.volume} min={0} max={100} defVal={100} onChange={(v) => patchLayer((x) => ({ ...x, volume: v }))} />
                    <ParamRow label="透明度" value={l.opacity} min={0} max={100} defVal={100} onChange={(v) => patchLayer((x) => ({ ...x, opacity: v }))} />
                    <ParamRow label="旋转角度" value={l.rotation} min={-180} max={180} unit="°" defVal={0} onChange={(v) => patchLayer((x) => ({ ...x, rotation: v }))} />
                    <div className="grid grid-cols-2 gap-1.5">
                      <label className="flex justify-between px-2 py-1 border rounded-sm" style={{ background: 'var(--bg-input)', borderColor: 'var(--border-subtle)' }}><span>W</span><input type="number" value={l.w} onChange={(e) => patchLayer((x) => ({ ...x, w: Number(e.target.value) }))} className="pro-num w-14 border-0" /></label>
                      <label className="flex justify-between px-2 py-1 border rounded-sm" style={{ background: 'var(--bg-input)', borderColor: 'var(--border-subtle)' }}><span>H</span><input type="number" value={l.h} onChange={(e) => patchLayer((x) => ({ ...x, h: Number(e.target.value) }))} className="pro-num w-14 border-0" /></label>
                      <label className="flex justify-between px-2 py-1 border rounded-sm" style={{ background: 'var(--bg-input)', borderColor: 'var(--border-subtle)' }}><span>X</span><input type="number" value={l.x} onChange={(e) => patchLayer((x) => ({ ...x, x: Number(e.target.value) }))} className="pro-num w-14 border-0" /></label>
                      <label className="flex justify-between px-2 py-1 border rounded-sm" style={{ background: 'var(--bg-input)', borderColor: 'var(--border-subtle)' }}><span>Y</span><input type="number" value={l.y} onChange={(e) => patchLayer((x) => ({ ...x, y: Number(e.target.value) }))} className="pro-num w-14 border-0" /></label>
                    </div>
                    <label className="flex items-center gap-2 text-[11px]"><input type="checkbox" checked={l.lockAspect} onChange={(e) => patchLayer((x) => ({ ...x, lockAspect: e.target.checked, lockedRatio: x.w / Math.max(1, x.h) }))} /> 锁定等比</label>
                    <div className="p-2 rounded-sm border space-y-1.5" style={{ background: 'var(--bg-surface)', borderColor: 'var(--border-subtle)' }}>
                      <div className="text-[11px] font-semibold">羽化</div>
                      <ParamRow label="上羽化" value={l.feather.top} min={0} max={50} defVal={0} onChange={(v) => patchLayer((x) => ({ ...x, feather: { ...x.feather, top: v } }))} />
                      <ParamRow label="下羽化" value={l.feather.bottom} min={0} max={50} defVal={0} onChange={(v) => patchLayer((x) => ({ ...x, feather: { ...x.feather, bottom: v } }))} />
                      <ParamRow label="左羽化" value={l.feather.left} min={0} max={50} defVal={0} onChange={(v) => patchLayer((x) => ({ ...x, feather: { ...x.feather, left: v } }))} />
                      <ParamRow label="右羽化" value={l.feather.right} min={0} max={50} defVal={0} onChange={(v) => patchLayer((x) => ({ ...x, feather: { ...x.feather, right: v } }))} />
                    </div>
                  </div>
                );
              })()}

              {rightTab === 'inspector' && inspectorTarget === 'screen' && screens[selectedScreenIdx] && (() => {
                const sc = screens[selectedScreenIdx];
                const patchSc = (fn: (s: ScreenConfig) => ScreenConfig) => setScreens((p) => p.map((s, i) => (i === selectedScreenIdx ? fn(s) : s)));
                const patchCol = (k: keyof ColorAdjust, v: number) => patchSc((s) => ({ ...s, color: { ...s.color, [k]: v } }));
                return (
                  <div className="space-y-2.5">
                    <input value={sc.name} onChange={(e) => patchSc((s) => ({ ...s, name: e.target.value }))} className="w-full pro-select" />
                    <label className="block"><span className="text-[10px]" style={{ color: 'var(--text-muted)' }}>指认物理输出</span>
                      <select value={sc.displayId ?? ''} onChange={(e) => patchSc((s) => ({ ...s, displayId: e.target.value ? Number(e.target.value) : null }))} className="mt-0.5 w-full pro-select">
                        <option value="">未分配</option>
                        {displays.map((d) => <option key={d.id} value={d.id}>{d.label}</option>)}
                      </select>
                    </label>
                    <label className="flex items-center justify-between text-[11px]"><span>显示屏幕标注文字</span><input type="checkbox" checked={sc.showLabel} onChange={(e) => patchSc((s) => ({ ...s, showLabel: e.target.checked }))} /></label>
                    <div className="grid grid-cols-2 gap-1.5">
                      <label className="flex justify-between px-2 py-1 border rounded-sm" style={{ background: 'var(--bg-input)', borderColor: 'var(--border-subtle)' }}><span>W</span><input type="number" value={sc.w} onChange={(e) => patchSc((s) => ({ ...s, w: Math.max(320, Number(e.target.value)) }))} className="pro-num w-14 border-0" /></label>
                      <label className="flex justify-between px-2 py-1 border rounded-sm" style={{ background: 'var(--bg-input)', borderColor: 'var(--border-subtle)' }}><span>H</span><input type="number" value={sc.h} onChange={(e) => patchSc((s) => ({ ...s, h: Math.max(240, Number(e.target.value)) }))} className="pro-num w-14 border-0" /></label>
                      <label className="flex justify-between px-2 py-1 border rounded-sm" style={{ background: 'var(--bg-input)', borderColor: 'var(--border-subtle)' }}><span>X</span><input type="number" value={sc.x} onChange={(e) => patchSc((s) => ({ ...s, x: Number(e.target.value) }))} className="pro-num w-14 border-0" /></label>
                      <label className="flex justify-between px-2 py-1 border rounded-sm" style={{ background: 'var(--bg-input)', borderColor: 'var(--border-subtle)' }}><span>Y</span><input type="number" value={sc.y} onChange={(e) => patchSc((s) => ({ ...s, y: Number(e.target.value) }))} className="pro-num w-14 border-0" /></label>
                    </div>
                    <div className="p-2 rounded-sm border space-y-1.5" style={{ background: 'var(--bg-surface)', borderColor: 'var(--border-subtle)' }}>
                      <div className="text-[11px] font-semibold">颜色调整</div>
                      <ParamRow label="亮度" value={sc.color.brightness} min={0} max={200} defVal={100} onChange={(v) => patchCol('brightness', v)} />
                      <ParamRow label="对比度" value={sc.color.contrast} min={0} max={200} defVal={100} onChange={(v) => patchCol('contrast', v)} />
                      <ParamRow label="饱和度" value={sc.color.saturation} min={0} max={200} defVal={100} onChange={(v) => patchCol('saturation', v)} />
                      <ParamRow label="伽马值" value={sc.color.gamma} min={20} max={200} defVal={100} onChange={(v) => patchCol('gamma', v)} />
                      <ParamRow label="色温" value={sc.color.temp} min={2000} max={10000} step={50} unit="K" defVal={6500} onChange={(v) => patchCol('temp', v)} />
                      <ParamRow label="R 红" value={sc.color.r} min={0} max={200} defVal={100} onChange={(v) => patchCol('r', v)} />
                      <ParamRow label="G 绿" value={sc.color.g} min={0} max={200} defVal={100} onChange={(v) => patchCol('g', v)} />
                      <ParamRow label="B 蓝" value={sc.color.b} min={0} max={200} defVal={100} onChange={(v) => patchCol('b', v)} />
                      <ParamRow label="色相" value={sc.color.hue} min={-180} max={180} unit="°" defVal={0} onChange={(v) => patchCol('hue', v)} />
                    </div>
                  </div>
                );
              })()}

              {rightTab === 'inspector' && inspectorTarget === 'cue' && cues[selectedCueIdx] && (() => {
                const q = cues[selectedCueIdx];
                const patchCue = (fn: (c: CueConfig) => CueConfig) => setCues((p) => p.map((c, i) => (i === selectedCueIdx ? fn(c) : c)));
                return (
                  <div className="space-y-2.5">
                    <div className="flex items-center gap-2"><span className="w-16 text-[11px]">Cue 名称</span><input value={q.title} onChange={(e) => patchCue((c) => ({ ...c, title: e.target.value }))} className="flex-1 pro-select" /></div>
                    <div className="flex items-center gap-2"><span className="w-16 text-[11px]">节目名</span><input value={q.name} onChange={(e) => patchCue((c) => ({ ...c, name: e.target.value }))} className="flex-1 pro-select" /></div>
                    <div className="grid grid-cols-6 gap-1">{CUE_PALETTE.map((hex) => <button key={hex} onClick={() => patchCue((c) => ({ ...c, color: hex }))} className="h-5 rounded-sm" style={{ background: hex, outline: q.color === hex ? '2px solid #fff' : 'none' }} />)}</div>
                    <div className="flex items-center gap-1.5">
                      <span className="w-16 text-[11px]">淡入/淡出</span>
                      <input type="number" step={0.1} value={q.fadeIn} onChange={(e) => patchCue((c) => ({ ...c, fadeIn: Number(e.target.value) }))} className="pro-num flex-1 py-1" />
                      <input type="number" step={0.1} value={q.fadeOut} onChange={(e) => patchCue((c) => ({ ...c, fadeOut: Number(e.target.value) }))} className="pro-num flex-1 py-1" />
                      <span>秒</span>
                    </div>
                    <div className="flex items-center gap-2"><span className="w-16 text-[11px]">结束行为</span><select value={q.endAction} onChange={(e) => patchCue((c) => ({ ...c, endAction: e.target.value as CueEndAction }))} className="flex-1 pro-select">{CUE_END_ACTIONS.map((a) => <option key={a.id} value={a.id}>{a.label}</option>)}</select></div>
                    <div className="flex items-center justify-between"><span className="text-[11px]">触发快捷键</span><input value={q.hotkey} maxLength={1} onChange={(e) => patchCue((c) => ({ ...c, hotkey: e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, '') }))} className="pro-num w-14 text-center py-0.5" /></div>
                  </div>
                );
              })()}

              {rightTab === 'inspector' && inspectorTarget === 'cell' && selCellObj && selCellMedia && (() => {
                const key = `${layers[selectedCell.layerIdx].id}_${cues[selectedCell.cueIdx].id}`;
                const patchCell = (fn: (c: CellConfig) => CellConfig) => setCells((p) => ({ ...p, [key]: fn(p[key]) }));
                const patchCol = (k: keyof ColorAdjust, v: number) => patchCell((c) => ({ ...c, color: { ...c.color, [k]: v } }));
                return (
                  <div className="space-y-2">
                    <div className="text-xs font-bold truncate pb-1 border-b" style={{ borderColor: 'var(--border-subtle)' }}>{selCellMedia.name}</div>
                    <div className="grid grid-cols-2 gap-1.5">
                      <label className="block"><span className="text-[10px]" style={{ color: 'var(--text-muted)' }}>播放模式</span>
                        <select value={selCellObj.playMode} onChange={(e) => patchCell((c) => ({ ...c, playMode: e.target.value as PlayMode }))} className="mt-0.5 w-full pro-select">{PLAY_MODES.map((pm) => <option key={pm.id} value={pm.id}>{pm.label}</option>)}</select>
                      </label>
                      <label className="block"><span className="text-[10px]" style={{ color: 'var(--text-muted)' }}>缩放模式</span>
                        <select value={selCellObj.scaleMode} onChange={(e) => patchCell((c) => ({ ...c, scaleMode: e.target.value as ScaleMode }))} className="mt-0.5 w-full pro-select">{SCALE_MODES.map((s) => <option key={s.id} value={s.id}>{s.label}</option>)}</select>
                      </label>
                    </div>
                    {selCellObj.playMode === 'jump_cue' && (
                      <select value={selCellObj.jumpTargetCueId} onChange={(e) => patchCell((c) => ({ ...c, jumpTargetCueId: e.target.value }))} className="w-full pro-select">
                        {cues.map((q) => <option key={q.id} value={q.id}>{q.title} · {q.name}</option>)}
                      </select>
                    )}
                    {selCellObj.playMode === 'jump_media' && (
                      <select value={selCellObj.jumpTargetMediaId} onChange={(e) => patchCell((c) => ({ ...c, jumpTargetMediaId: e.target.value }))} className="w-full pro-select">
                        {userMedia.map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}
                      </select>
                    )}
                    <div className="grid grid-cols-2 gap-1.5">
                      <label className="block"><span className="text-[10px]" style={{ color: 'var(--text-muted)' }}>叠加模式</span>
                        <select value={selCellObj.blendMode} onChange={(e) => patchCell((c) => ({ ...c, blendMode: e.target.value as BlendMode }))} className="mt-0.5 w-full pro-select">{BLEND_MODES.map((b) => <option key={b.id} value={b.id}>{b.label}</option>)}</select>
                      </label>
                      <label className="block"><span className="text-[10px]" style={{ color: 'var(--text-muted)' }}>倍速</span>
                        <select value={selCellObj.speed} onChange={(e) => patchCell((c) => ({ ...c, speed: Number(e.target.value) }))} className="mt-0.5 w-full pro-select"><option value={0.5}>0.5×</option><option value={1}>1.0×</option><option value={1.5}>1.5×</option><option value={2}>2.0×</option></select>
                      </label>
                    </div>
                    <ParamRow label="音量" value={selCellObj.volume} min={0} max={100} defVal={100} onChange={(v) => patchCell((c) => ({ ...c, volume: v }))} />

                    <div className="p-2 rounded-sm border space-y-1.5" style={{ background: 'var(--bg-surface)', borderColor: 'var(--border-subtle)' }}>
                      <div className="text-[11px] font-semibold">颜色调整</div>
                      <ParamRow label="亮度" value={selCellObj.color.brightness} min={0} max={200} defVal={100} onChange={(v) => patchCol('brightness', v)} />
                      <ParamRow label="对比度" value={selCellObj.color.contrast} min={0} max={200} defVal={100} onChange={(v) => patchCol('contrast', v)} />
                      <ParamRow label="饱和度" value={selCellObj.color.saturation} min={0} max={200} defVal={100} onChange={(v) => patchCol('saturation', v)} />
                      <ParamRow label="伽马值" value={selCellObj.color.gamma} min={20} max={200} defVal={100} onChange={(v) => patchCol('gamma', v)} />
                      <ParamRow label="色温" value={selCellObj.color.temp} min={2000} max={10000} step={50} unit="K" defVal={6500} onChange={(v) => patchCol('temp', v)} />
                      <ParamRow label="R 红" value={selCellObj.color.r} min={0} max={200} defVal={100} onChange={(v) => patchCol('r', v)} />
                      <ParamRow label="G 绿" value={selCellObj.color.g} min={0} max={200} defVal={100} onChange={(v) => patchCol('g', v)} />
                      <ParamRow label="B 蓝" value={selCellObj.color.b} min={0} max={200} defVal={100} onChange={(v) => patchCol('b', v)} />
                      <ParamRow label="色相" value={selCellObj.color.hue} min={-180} max={180} unit="°" defVal={0} onChange={(v) => patchCol('hue', v)} />
                    </div>
                    <div className="p-2 rounded-sm border space-y-1.5" style={{ background: 'var(--bg-surface)', borderColor: 'var(--border-subtle)' }}>
                      <div className="text-[11px] font-semibold">裁剪</div>
                      <ParamRow label="上裁剪" value={selCellObj.crop.top} min={0} max={45} defVal={0} onChange={(v) => patchCell((c) => ({ ...c, crop: { ...c.crop, top: v } }))} />
                      <ParamRow label="下裁剪" value={selCellObj.crop.bottom} min={0} max={45} defVal={0} onChange={(v) => patchCell((c) => ({ ...c, crop: { ...c.crop, bottom: v } }))} />
                      <ParamRow label="左裁剪" value={selCellObj.crop.left} min={0} max={45} defVal={0} onChange={(v) => patchCell((c) => ({ ...c, crop: { ...c.crop, left: v } }))} />
                      <ParamRow label="右裁剪" value={selCellObj.crop.right} min={0} max={45} defVal={0} onChange={(v) => patchCell((c) => ({ ...c, crop: { ...c.crop, right: v } }))} />
                    </div>
                    <div className="p-2 rounded-sm border space-y-1.5" style={{ background: 'var(--bg-surface)', borderColor: 'var(--border-subtle)' }}>
                      <div className="text-[11px] font-semibold">羽化</div>
                      <ParamRow label="上羽化" value={selCellObj.feather.top} min={0} max={50} defVal={0} onChange={(v) => patchCell((c) => ({ ...c, feather: { ...c.feather, top: v } }))} />
                      <ParamRow label="下羽化" value={selCellObj.feather.bottom} min={0} max={50} defVal={0} onChange={(v) => patchCell((c) => ({ ...c, feather: { ...c.feather, bottom: v } }))} />
                      <ParamRow label="左羽化" value={selCellObj.feather.left} min={0} max={50} defVal={0} onChange={(v) => patchCell((c) => ({ ...c, feather: { ...c.feather, left: v } }))} />
                      <ParamRow label="右羽化" value={selCellObj.feather.right} min={0} max={50} defVal={0} onChange={(v) => patchCell((c) => ({ ...c, feather: { ...c.feather, right: v } }))} />
                    </div>
                    <div className="p-2 rounded-sm border space-y-1.5" style={{ background: 'var(--bg-surface)', borderColor: 'var(--border-subtle)' }}>
                      <div className="text-[11px] font-semibold">抠像</div>
                      <label className="flex items-center gap-1.5 text-[11px]"><input type="checkbox" checked={selCellObj.keying.enabled} onChange={(e) => patchCell((c) => ({ ...c, keying: { ...c.keying, enabled: e.target.checked } }))} /> 启用</label>
                      <ParamRow label="容差" value={selCellObj.keying.tolerance} min={0} max={100} defVal={25} onChange={(v) => patchCell((c) => ({ ...c, keying: { ...c.keying, tolerance: v } }))} />
                      <ParamRow label="柔和" value={selCellObj.keying.softness} min={0} max={100} defVal={10} onChange={(v) => patchCell((c) => ({ ...c, keying: { ...c.keying, softness: v } }))} />
                    </div>
                  </div>
                );
              })()}

              {/* CUELIST PRO TAB */}
              {rightTab === 'cuelist' && (
                <div className="space-y-2">
                  <div className="p-2.5 rounded-sm border space-y-1" style={{ background: 'var(--bg-surface)', borderColor: 'var(--accent)' }}>
                    <div className="text-[10px] font-semibold" style={{ color: 'var(--ok)' }}>● ON AIR · {activeCue?.title}</div>
                    <div className="text-xs font-bold">{activeCue?.name}</div>
                    <div className="mono text-sm font-bold" style={{ color: 'var(--ok)' }}>{fmtMS(activeRem)}</div>
                  </div>
                  <div className="space-y-1">
                    {cues.map((c, idx) => (
                      <div key={c.id} onClick={() => setCuelistCursorIdx(idx)} onDoubleClick={() => triggerCue(idx)}
                           className="px-2 py-1 rounded-sm border flex items-center gap-2 cursor-pointer"
                           style={{ background: idx === activeCueIdx ? 'var(--bg-surface-hover)' : 'var(--bg-input)', borderColor: idx === activeCueIdx ? '#fff' : idx === cuelistCursorIdx ? 'var(--accent)' : `${c.color}66` }}>
                        <button onClick={(e) => { e.stopPropagation(); triggerCue(idx); }} className="px-2.5 py-0.5 rounded-sm text-[11px] font-bold" style={{ background: idx === activeCueIdx ? c.color : 'var(--bg-app)', color: idx === activeCueIdx ? '#000' : c.color, border: `1px solid ${c.color}` }}>Go</button>
                        <span className="mono font-bold text-[11px]" style={{ color: c.color }}>{c.title}</span>
                        <span className="text-[11px] truncate flex-1">{c.name}</span>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {/* PLAYBACK STATUS TAB */}
              {rightTab === 'status' && activeCue && (
                <div className="space-y-2.5">
                  <div className="flex items-center justify-between pb-2 border-b" style={{ borderColor: 'var(--border-subtle)' }}>
                    <span className="text-xs font-bold">{activeCue.title}</span>
                    <label className="flex items-center gap-1.5 text-[11px] px-2 py-0.5 border rounded-sm" style={{ borderColor: playbackSync ? 'var(--accent)' : 'var(--border-subtle)' }}>
                      <input type="checkbox" checked={playbackSync} onChange={(e) => setPlaybackSync(e.target.checked)} /> 同步 {playbackSync ? '开' : '关'}
                    </label>
                  </div>
                  <div className="p-2 rounded-sm border space-y-1" style={{ background: 'var(--bg-surface)', borderColor: 'var(--accent)' }}>
                    <div className="flex justify-between text-[11px]"><span>总进度</span><span className="mono">{fmtMS(activeCue.elapsed)} / {fmtMS(activeCue.duration)}</span></div>
                    <input type="range" min={0} max={activeCue.duration} step={0.25} value={activeCue.elapsed} onChange={(e) => { const v = Number(e.target.value); setCues((p) => p.map((c, i) => (i === activeCueIdx ? { ...c, elapsed: v } : c))); setLayers((p) => p.map((l) => ({ ...l, elapsed: v }))); }} className="pro-slider w-full" />
                  </div>
                  {layers.map((l, idx) => (
                    <div key={l.id} className="p-2 rounded-sm border space-y-1" style={{ background: 'var(--bg-surface)', borderColor: 'var(--border-subtle)' }}>
                      <div className="flex justify-between text-[11px]"><span>{l.name}</span><span className="mono">{fmtMS(l.elapsed)}</span></div>
                      <input type="range" min={0} max={activeCue.duration} step={0.25} value={l.elapsed} onChange={(e) => { const v = Number(e.target.value); if (playbackSync) { setCues((p) => p.map((c, i) => (i === activeCueIdx ? { ...c, elapsed: v } : c))); setLayers((p) => p.map((x) => ({ ...x, elapsed: v }))); } else { setLayers((p) => p.map((x, i) => (i === idx ? { ...x, elapsed: v } : x))); } }} className="pro-slider w-full" />
                    </div>
                  ))}
                </div>
              )}
            </div>
          </aside>
        )}
      </div>

      {/* CLEAN BOTTOM BAR (NO "C++渲染引擎", NO "就绪", NO "输出待机"!) */}
      <footer className="h-5 shrink-0 border-t px-2.5 flex items-center justify-end gap-4 text-[10px] mono" style={{ background: 'var(--bg-header)', borderColor: 'var(--border-subtle)', color: 'var(--text-muted)' }}>
        <span>EXT TC {extTcDisplay}</span>
        <span>60.0 fps</span>
      </footer>

      {/* CUE CONTEXT MENU (Insert Before / Insert After / Delete ONLY) */}
      {cueCtx && (
        <div className="fixed z-50 w-44 border rounded-sm shadow-2xl py-1 text-xs" style={{ left: cueCtx.x, top: cueCtx.y, background: 'var(--bg-panel)', borderColor: 'var(--border-strong)' }}>
          <button onClick={() => { setCues((p) => { const a = [...p]; a.splice(cueCtx.cIdx, 0, { id: `c_${Date.now()}`, title: `Cue ${p.length + 1}`, name: '新节目', section: 'Sec', tc: '01:00:00:00', ltcEnabled: false, fadeIn: 0.5, fadeOut: 0.5, endAction: 'hold', hotkey: '', midi: '未设置', duration: 60, elapsed: 0, mode: 'PLAY', color: '#3b82f6', note: '', notes: [] }); return a; }); setCueCtx(null); }} className="w-full px-3 py-1.5 text-left hover:bg-blue-600/25">在前方插入 Cue</button>
          <button onClick={() => { setCues((p) => { const a = [...p]; a.splice(cueCtx.cIdx + 1, 0, { id: `c_${Date.now()}`, title: `Cue ${p.length + 1}`, name: '新节目', section: 'Sec', tc: '01:00:00:00', ltcEnabled: false, fadeIn: 0.5, fadeOut: 0.5, endAction: 'hold', hotkey: '', midi: '未设置', duration: 60, elapsed: 0, mode: 'PLAY', color: '#3b82f6', note: '', notes: [] }); return a; }); setCueCtx(null); }} className="w-full px-3 py-1.5 text-left hover:bg-blue-600/25">在后方插入 Cue</button>
          <div className="my-1 border-t" style={{ borderColor: 'var(--border-subtle)' }} />
          <button onClick={() => { if (!(isPlaying && cueCtx.cIdx === activeCueIdx) && cues.length > 1) setCues((p) => p.filter((_, i) => i !== cueCtx.cIdx)); setCueCtx(null); }} className="w-full px-3 py-1.5 text-left hover:bg-blue-600/25" style={{ color: 'var(--danger)' }}>删除 Cue</button>
        </div>
      )}

      {/* MEDIA / FOLDER CONTEXT MENU */}
      {mediaCtx && (
        <div className="fixed z-50 w-48 border rounded-sm shadow-2xl py-1 text-xs" style={{ left: mediaCtx.x, top: mediaCtx.y, background: 'var(--bg-panel)', borderColor: 'var(--border-strong)' }}>
          {mediaCtx.mediaId ? (
            <>
              <button onClick={() => { const m = userMedia.find((x) => x.id === mediaCtx.mediaId); if (m?.path) window.svpApi?.revealInFolder(m.path); setMediaCtx(null); }} className="w-full px-3 py-1.5 text-left hover:bg-blue-600/25">在资源管理器中显示</button>
              <button onClick={() => { setUserMedia((p) => p.filter((x) => x.id !== mediaCtx.mediaId)); setMediaCtx(null); }} className="w-full px-3 py-1.5 text-left hover:bg-blue-600/25" style={{ color: 'var(--danger)' }}>删除媒体</button>
            </>
          ) : mediaCtx.folderId ? (
            <>
              <button onClick={() => { importFiles(mediaCtx.folderId!); setMediaCtx(null); }} className="w-full px-3 py-1.5 text-left hover:bg-blue-600/25">导入媒体到此文件夹…</button>
              <button onClick={() => { const f = folders.find((x) => x.id === mediaCtx.folderId); const nn = prompt('重命名文件夹：', f?.name); if (nn) setFolders((p) => p.map((x) => (x.id === mediaCtx.folderId ? { ...x, name: nn } : x))); setMediaCtx(null); }} className="w-full px-3 py-1.5 text-left hover:bg-blue-600/25">重命名文件夹…</button>
              <button onClick={() => { if (folders.length > 1) { setFolders((p) => p.filter((x) => x.id !== mediaCtx.folderId)); setUserMedia((p) => p.filter((m) => m.folderId !== mediaCtx.folderId)); } setMediaCtx(null); }} className="w-full px-3 py-1.5 text-left hover:bg-blue-600/25" style={{ color: 'var(--danger)' }}>删除文件夹</button>
            </>
          ) : (
            <>
              <button onClick={() => { importFiles(); setMediaCtx(null); }} className="w-full px-3 py-1.5 text-left hover:bg-blue-600/25">导入媒体文件…</button>
              <button onClick={() => { const n = prompt('新建文件夹：', `分组 ${folders.length + 1}`); if (n) setFolders((p) => [...p, { id: `f_${Date.now()}`, name: n, open: true }]); setMediaCtx(null); }} className="w-full px-3 py-1.5 text-left hover:bg-blue-600/25">新建文件夹…</button>
            </>
          )}
        </div>
      )}

      {/* PREFERENCES MODAL */}
      {modal === 'prefs' && (
        <div className="fixed inset-0 z-50 bg-black/70 flex items-center justify-center p-4" onClick={() => setModal(null)}>
          <div className="w-full max-w-xl border rounded-sm shadow-2xl overflow-hidden" style={{ background: 'var(--bg-panel)', borderColor: 'var(--border-strong)' }} onClick={(e) => e.stopPropagation()}>
            <div className="px-4 py-2.5 border-b flex justify-between" style={{ background: 'var(--bg-header)', borderColor: 'var(--border-subtle)' }}>
              <span className="text-xs font-semibold">偏好设置</span>
              <button onClick={() => setModal(null)}>✕</button>
            </div>
            <div className="flex min-h-[260px]">
              <div className="w-32 border-r p-2 space-y-1" style={{ background: 'var(--bg-header)', borderColor: 'var(--border-subtle)' }}>
                {(['general', 'audio', 'midi'] as const).map((t) => (
                  <button key={t} onClick={() => setPrefTab(t)} className="w-full text-left px-2.5 py-1.5 rounded-sm text-xs" style={prefTab === t ? { background: 'var(--accent-soft)', color: 'var(--accent)' } : undefined}>
                    {t === 'general' ? '常规与外观' : t === 'audio' ? '声音与声卡' : 'MIDI 设备'}
                  </button>
                ))}
              </div>
              <div className="flex-1 p-4 space-y-3 text-xs">
                {prefTab === 'general' && (
                  <>
                    <div className="flex items-center justify-between"><span>语言</span><select value={lang} onChange={(e) => setLang(e.target.value)} className="pro-select w-40"><option value="zh-CN">简体中文</option><option value="zh-TW">繁體中文</option><option value="en">English</option><option value="ko">한국어</option><option value="ja">日本語</option></select></div>
                    <div className="flex items-center justify-between"><span>主题</span><select value={theme} onChange={(e) => setTheme(e.target.value as ThemeId)} className="pro-select w-40"><option value="studio">炭黑</option><option value="obsidian">暗夜</option><option value="broadcast">钛灰</option></select></div>
                    <div className="flex items-center justify-between"><span>自动保存 (.svp)</span><select value={autoSaveMin} onChange={(e) => setAutoSaveMin(Number(e.target.value))} className="pro-select w-40"><option value={3}>每 3 分钟</option><option value={5}>每 5 分钟</option><option value={10}>每 10 分钟</option></select></div>
                    <label className="flex items-center justify-between"><span>最后 10 秒预警变色</span><input type="checkbox" checked={endingAlert} onChange={(e) => setEndingAlert(e.target.checked)} /></label>
                  </>
                )}
                {prefTab === 'audio' && (
                  <>
                    <label className="block"><span>输出声卡</span><select className="mt-1 w-full pro-select"><option>系统默认输出设备</option><option>ASIO 专业多通道声卡</option></select></label>
                    <label className="block"><span>采样率</span><select className="mt-1 w-full pro-select mono"><option>48000 Hz</option><option>44100 Hz</option></select></label>
                  </>
                )}
                {prefTab === 'midi' && (
                  <div className="space-y-2">
                    <div className="font-semibold">外置 MIDI 输入设备</div>
                    {midiDevices.length === 0 ? <div style={{ color: 'var(--text-muted)' }}>未检测到外置 MIDI 控制器</div> : midiDevices.map((d) => (
                      <div key={d.id} className="p-2 border rounded-sm flex justify-between" style={{ borderColor: 'var(--border-subtle)' }}><span>{d.name}</span><span style={{ color: 'var(--ok)' }}>已连接</span></div>
                    ))}
                  </div>
                )}
              </div>
            </div>
          </div>
        </div>
      )}

      {/* TIMECODE MONITOR MODAL */}
      {modal === 'tc' && (
        <div className="fixed inset-0 z-50 bg-black/70 flex items-center justify-center p-4" onClick={() => setModal(null)}>
          <div className="w-full max-w-md border rounded-sm shadow-2xl p-4 space-y-3" style={{ background: 'var(--bg-panel)', borderColor: 'var(--border-strong)' }} onClick={(e) => e.stopPropagation()}>
            <div className="flex justify-between font-semibold text-xs"><span>时间码监视与输入</span><button onClick={() => setModal(null)}>✕</button></div>
            <div className="p-4 border rounded-sm text-center mono text-3xl font-bold" style={{ background: 'var(--bg-input)', borderColor: 'var(--border-subtle)', color: 'var(--ok)' }}>{extTcDisplay}</div>
            <div className="grid grid-cols-2 gap-2">
              <select className="pro-select"><option>LTC 音频输入</option><option>MTC MIDI 输入</option></select>
              <select className="pro-select mono"><option>25 fps</option><option>24 fps</option><option>29.97 fps</option><option>30 fps</option></select>
            </div>
          </div>
        </div>
      )}

      {/* INTERNAL LTC GENERATOR MODAL (REAL WEB AUDIO LTC!) */}
      {modal === 'ltc' && (
        <div className="fixed inset-0 z-50 bg-black/70 flex items-center justify-center p-4" onClick={() => setModal(null)}>
          <div className="w-full max-w-md border rounded-sm shadow-2xl p-4 space-y-3" style={{ background: 'var(--bg-panel)', borderColor: 'var(--border-strong)' }} onClick={(e) => e.stopPropagation()}>
            <div className="flex justify-between font-semibold text-xs"><span>内部 LTC 时码发生器</span><button onClick={() => setModal(null)}>✕</button></div>
            <div className="p-4 border rounded-sm text-center space-y-2" style={{ background: 'var(--bg-input)', borderColor: 'var(--border-subtle)' }}>
              <div className="mono text-3xl font-bold" style={{ color: 'var(--accent)' }}>{ltcDisplay}</div>
              <div className="flex justify-center gap-2">
                <button
                  onClick={() => {
                    if (ltcRunning) { ltcRef.current.stop(); setLtcRunning(false); }
                    else { ltcRef.current.start(ltcFps, 3600, -6); setLtcRunning(true); }
                  }}
                  className="px-4 py-1.5 rounded-sm text-white text-xs font-semibold"
                  style={{ background: ltcRunning ? 'var(--danger)' : 'var(--accent)' }}
                >
                  {ltcRunning ? '■ 停止外发 LTC' : '▶ 开始外发 LTC'}
                </button>
              </div>
            </div>
            <div className="grid grid-cols-2 gap-2">
              <select value={ltcFps} onChange={(e) => setLtcFps(Number(e.target.value))} className="pro-select mono"><option value={24}>24 fps</option><option value={25}>25 fps</option><option value={30}>30 fps</option></select>
              <select className="pro-select"><option>独立音频通道输出</option></select>
            </div>
          </div>
        </div>
      )}

      {/* BACKUP SYNC MODAL */}
      {modal === 'backup' && (
        <div className="fixed inset-0 z-50 bg-black/70 flex items-center justify-center p-4" onClick={() => setModal(null)}>
          <div className="w-full max-w-md border rounded-sm shadow-2xl p-4 space-y-3 text-xs" style={{ background: 'var(--bg-panel)', borderColor: 'var(--border-strong)' }} onClick={(e) => e.stopPropagation()}>
            <div className="flex justify-between font-semibold"><span>主备联机配置</span><button onClick={() => setModal(null)}>✕</button></div>
            <div className="grid grid-cols-3 gap-1.5">
              {(['master', 'backup', 'off'] as const).map((r) => (
                <button key={r} onClick={() => { setBackupRole(r); window.svpApi?.configureBackup({ role: r, targetIp: backupIp, port: backupPort }); }} className="py-1.5 rounded-sm border" style={backupRole === r ? { background: 'var(--accent)', color: '#fff', borderColor: 'var(--accent)' } : { borderColor: 'var(--border-subtle)' }}>
                  {r === 'master' ? '主机' : r === 'backup' ? '备机' : '关闭'}
                </button>
              ))}
            </div>
            <div className="grid grid-cols-2 gap-2">
              <input value={backupIp} onChange={(e) => setBackupIp(e.target.value)} className="pro-select mono" placeholder="对端 IP" />
              <input type="number" value={backupPort} onChange={(e) => setBackupPort(Number(e.target.value))} className="pro-select mono" />
            </div>
          </div>
        </div>
      )}

      {toast && (
        <div className="fixed bottom-7 left-1/2 -translate-x-1/2 z-50 px-3.5 py-1.5 rounded-sm border text-[11px] shadow-xl" style={{ background: 'var(--bg-panel)', borderColor: 'var(--accent)' }}>
          {toast}
        </div>
      )}
    </div>
  );
};

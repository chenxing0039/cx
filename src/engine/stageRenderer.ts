import { CellConfig, LayerConfig, MediaItem, ScreenConfig, ScaleMode } from '../types/svp';

const videoPool = new Map<string, HTMLVideoElement>();
const audioPool = new Map<string, HTMLAudioElement>();
const imagePool = new Map<string, HTMLImageElement>();

// Web Audio API real-time stereo L/R RMS dBFS analyzer
let audioCtx: AudioContext | null = null;
let splitterNode: ChannelSplitterNode | null = null;
let analyserL: AnalyserNode | null = null;
let analyserR: AnalyserNode | null = null;
const connectedMediaEls = new WeakSet<HTMLMediaElement>();
const bufL = new Float32Array(256);
const bufR = new Float32Array(256);

function ensureAudioGraph() {
  if (audioCtx) return;
  const Ctor = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
  if (!Ctor) return;
  audioCtx = new Ctor();
  splitterNode = audioCtx.createChannelSplitter(2);
  analyserL = audioCtx.createAnalyser();
  analyserR = audioCtx.createAnalyser();
  analyserL.fftSize = 256;
  analyserR.fftSize = 256;
  splitterNode.connect(analyserL, 0);
  splitterNode.connect(analyserR, 1);
}

function attachMediaToAnalyser(el: HTMLMediaElement) {
  if (connectedMediaEls.has(el)) return;
  try {
    ensureAudioGraph();
    if (!audioCtx || !splitterNode) return;
    const src = audioCtx.createMediaElementSource(el);
    src.connect(splitterNode);
    src.connect(audioCtx.destination);
    connectedMediaEls.add(el);
  } catch {
    // Ignore if media element cannot be attached
  }
}

export function getRealStereoDb(): { dbL: number; dbR: number; hasSignal: boolean } {
  if (!analyserL || !analyserR || !audioCtx || audioCtx.state !== 'running') {
    return { dbL: -Infinity, dbR: -Infinity, hasSignal: false };
  }
  analyserL.getFloatTimeDomainData(bufL);
  analyserR.getFloatTimeDomainData(bufR);
  let sumL = 0, sumR = 0;
  for (let i = 0; i < bufL.length; i++) {
    sumL += bufL[i] * bufL[i];
    sumR += bufR[i] * bufR[i];
  }
  const rmsL = Math.sqrt(sumL / bufL.length);
  const rmsR = Math.sqrt(sumR / bufR.length);
  if (rmsL < 0.0002 && rmsR < 0.0002) return { dbL: -Infinity, dbR: -Infinity, hasSignal: false };
  return {
    dbL: Math.max(-60, 20 * Math.log10(Math.max(0.0001, rmsL))),
    dbR: Math.max(-60, 20 * Math.log10(Math.max(0.0001, rmsR))),
    hasSignal: true
  };
}

const lastSeekAt = new Map<string, number>();
const rateOverrides = new Map<string, number>();

export function getMediaElement(
  media: MediaItem,
  playing: boolean,
  muted: boolean,
  volume: number,
  speed: number,
  silentPreview = false,
  forceMutedOutput = false,
  layerKey = '',
  loop = false
): HTMLVideoElement | HTMLImageElement | null {
  if (!media.mediaUrl) return null;
  if (media.type === 'image') {
    let img = imagePool.get(media.mediaUrl);
    if (!img) {
      img = new Image();
      img.src = media.mediaUrl;
      imagePool.set(media.mediaUrl, img);
    }
    return img.complete && img.naturalWidth > 0 ? img : null;
  }
  if (media.type === 'video') {
    const key = silentPreview
      ? `pvw::${media.mediaUrl}`
      : (layerKey ? `${layerKey}::${media.mediaUrl}` : media.mediaUrl);
    let vid = videoPool.get(key);
    if (!vid) {
      vid = document.createElement('video');
      vid.src = media.mediaUrl;
      vid.loop = silentPreview ? true : loop;
      vid.playsInline = true;
      vid.preload = 'auto';
      if (!silentPreview && !forceMutedOutput) attachMediaToAnalyser(vid);
      videoPool.set(key, vid);
    }
    const wantLoop = silentPreview ? true : loop;
    if (vid.loop !== wantLoop) vid.loop = wantLoop;
    const isSilent = silentPreview || forceMutedOutput;
    const wantMuted = isSilent ? true : muted;
    if (vid.muted !== wantMuted) vid.muted = wantMuted;
    const wantVol = isSilent ? 0 : Math.max(0, Math.min(1, volume));
    if (Math.abs(vid.volume - wantVol) > 0.005) vid.volume = wantVol;
    const baseSpeed = speed || 1;
    const override = forceMutedOutput ? rateOverrides.get(key) : undefined;
    const targetRate = override ? baseSpeed * override : baseSpeed;
    if (Math.abs(vid.playbackRate - targetRate) > 0.005) {
      vid.playbackRate = targetRate;
    }
    if (playing && vid.paused && (wantLoop || !vid.ended)) {
      if (!isSilent && audioCtx && audioCtx.state === 'suspended') audioCtx.resume().catch(() => {});
      vid.play().catch(() => {});
    }
    if (!playing && !vid.paused) vid.pause();
    return (vid.readyState >= 2 || (vid.videoWidth > 0 && vid.readyState >= 1)) ? vid : null;
  }
  if (media.type === 'audio' && !silentPreview && !forceMutedOutput) {
    const aKey = layerKey ? `${layerKey}::${media.mediaUrl}` : media.mediaUrl;
    let aud = audioPool.get(aKey);
    if (!aud) {
      aud = document.createElement('audio');
      aud.src = media.mediaUrl;
      aud.loop = loop;
      aud.preload = 'auto';
      attachMediaToAnalyser(aud);
      audioPool.set(aKey, aud);
    }
    if (aud.loop !== loop) aud.loop = loop;
    if (aud.muted !== muted) aud.muted = muted;
    const wantVol = Math.max(0, Math.min(1, volume));
    if (Math.abs(aud.volume - wantVol) > 0.005) aud.volume = wantVol;
    if (Math.abs(aud.playbackRate - (speed || 1)) > 0.005) aud.playbackRate = speed || 1;
    if (playing && aud.paused && (loop || !aud.ended)) {
      if (audioCtx && audioCtx.state === 'suspended') audioCtx.resume().catch(() => {});
      aud.play().catch(() => {});
    }
    if (!playing && !aud.paused) aud.pause();
  }
  return null;
}

export function pauseAllMediaPools(resetTime = false) {
  videoPool.forEach((v, k) => {
    if (k.startsWith('pvw::')) return;
    if (!v.paused) v.pause();
    if (resetTime && !v.seeking && v.currentTime > 0.01) {
      try { v.currentTime = 0; } catch { /* ignore */ }
    }
  });
  audioPool.forEach((a) => {
    if (!a.paused) a.pause();
    if (resetTime && a.currentTime > 0.01) {
      try { a.currentTime = 0; } catch { /* ignore */ }
    }
  });
}

export function pausePreviewMediaPool() {
  videoPool.forEach((v, k) => {
    if (!k.startsWith('pvw::')) return;
    if (!v.paused) v.pause();
  });
}

export function syncActiveMediaUrls(activeUrls: Set<string>, resetUnused = true) {
  const isKeyActive = (k: string) => {
    if (activeUrls.has(k)) return true;
    const sep = k.indexOf('::');
    if (sep !== -1 && activeUrls.has(k.slice(sep + 2))) return true;
    return false;
  };
  videoPool.forEach((v, k) => {
    if (k.startsWith('pvw::')) return;
    if (!isKeyActive(k)) {
      if (!v.paused) v.pause();
      if (resetUnused && !v.seeking && v.currentTime > 0.01) {
        try { v.currentTime = 0; } catch { /* ignore */ }
      }
      rateOverrides.delete(k);
    }
  });
  audioPool.forEach((a, k) => {
    if (!isKeyActive(k)) {
      if (!a.paused) a.pause();
      if (resetUnused && a.currentTime > 0.01) {
        try { a.currentTime = 0; } catch { /* ignore */ }
      }
    }
  });
}

let lastMultiSyncMs = 0;
export function syncMultiLayerPlayback(activeKeys: string[]) {
  if (activeKeys.length < 2) return;
  const now = performance.now();
  if (now - lastMultiSyncMs < 320) return;
  lastMultiSyncMs = now;

  // Pick first actively playing, non-ended ready video as reference clock
  let refVideo: HTMLVideoElement | null = null;
  let refKey = '';
  for (const k of activeKeys) {
    const v = videoPool.get(k);
    if (v && !v.paused && !v.ended && !v.seeking && v.readyState >= 2 && Number.isFinite(v.duration) && v.duration > 1) {
      refVideo = v;
      refKey = k;
      break;
    }
  }
  if (!refVideo || refVideo.currentTime < 0.15) return;
  const refTime = refVideo.currentTime;

  for (const k of activeKeys) {
    if (k === refKey) continue;
    const v = videoPool.get(k);
    if (!v || v.paused || v.ended || v.seeking || v.readyState < 2 || !Number.isFinite(v.duration) || v.duration <= 1) continue;
    const target = v.loop ? (refTime % v.duration) : refTime;
    if (!v.loop && refTime >= v.duration - 0.25) {
      rateOverrides.delete(k);
      continue;
    }
    if (target >= v.duration - 0.25 || v.currentTime >= v.duration - 0.25) {
      rateOverrides.delete(k);
      continue;
    }
    const drift = target - v.currentTime;
    const absDrift = Math.abs(drift);
    if (absDrift > 0.45 && absDrift < v.duration - 0.35) {
      try { v.currentTime = target; } catch { /* ignore */ }
      rateOverrides.delete(k);
    } else if (absDrift > 0.06 && absDrift <= 0.45) {
      const nudge = Math.max(0.95, Math.min(1.05, 1 + drift * 0.25));
      rateOverrides.set(k, nudge);
      if (Math.abs(v.playbackRate - nudge) > 0.005) v.playbackRate = nudge;
    } else if (rateOverrides.has(k)) {
      rateOverrides.delete(k);
      if (Math.abs(v.playbackRate - 1) > 0.005) v.playbackRate = 1;
    }
  }
}

export function getActiveMediaTimes(): Record<string, number> {
  const times: Record<string, number> = {};
  videoPool.forEach((v, k) => {
    if (!k.startsWith('pvw::') && !Number.isNaN(v.currentTime)) {
      times[k] = v.currentTime;
    }
  });
  return times;
}

export function getMediaPlaybackInfo(mediaUrl?: string, layerKey?: string): { currentTime: number; duration: number } | null {
  if (!mediaUrl) return null;
  let el: HTMLMediaElement | undefined =
    (layerKey ? (videoPool.get(`${layerKey}::${mediaUrl}`) || audioPool.get(`${layerKey}::${mediaUrl}`)) : undefined)
    || videoPool.get(mediaUrl)
    || audioPool.get(mediaUrl);
  if (!el) {
    const suffix = `::${mediaUrl}`;
    for (const [k, v] of videoPool.entries()) {
      if (!k.startsWith('pvw::') && k.endsWith(suffix)) { el = v; break; }
    }
  }
  if (!el) {
    const suffix = `::${mediaUrl}`;
    for (const [k, a] of audioPool.entries()) {
      if (k.endsWith(suffix)) { el = a; break; }
    }
  }
  if (!el || Number.isNaN(el.currentTime)) return null;
  return {
    currentTime: el.currentTime,
    duration: Number.isFinite(el.duration) && el.duration > 0 ? el.duration : 0
  };
}

export function seekMediaUrl(mediaUrl: string | undefined, timeSec: number, layerKey?: string) {
  if (!mediaUrl) return;
  const t = Math.max(0, timeSec);
  const suffix = `::${mediaUrl}`;
  videoPool.forEach((vid, k) => {
    if (k.startsWith('pvw::')) return;
    if (layerKey ? k === `${layerKey}::${mediaUrl}` : (k === mediaUrl || k.endsWith(suffix))) {
      if (vid.readyState >= 1) {
        try { vid.currentTime = Math.min(t, Number.isFinite(vid.duration) && vid.duration > 0 ? Math.max(0, vid.duration - 0.05) : t); } catch { /* ignore */ }
      }
    }
  });
  audioPool.forEach((aud, k) => {
    if (layerKey ? k === `${layerKey}::${mediaUrl}` : (k === mediaUrl || k.endsWith(suffix))) {
      if (aud.readyState >= 1) {
        try { aud.currentTime = Math.min(t, Number.isFinite(aud.duration) && aud.duration > 0 ? Math.max(0, aud.duration - 0.05) : t); } catch { /* ignore */ }
      }
    }
  });
}

export function syncVideoPoolTimes(times?: Record<string, number>, hold = false, forceSeek = false) {
  if (!times || hold) return;
  const now = performance.now();
  Object.entries(times).forEach(([url, targetSec]) => {
    const vid = videoPool.get(url);
    if (!vid || vid.readyState < 1 || vid.seeking) return;
    const drift = targetSec - vid.currentTime;
    const absDrift = Math.abs(drift);
    const lastSeek = lastSeekAt.get(url) || 0;
    if ((forceSeek && absDrift > 0.08) || (absDrift > 0.45 && now - lastSeek > 900)) {
      lastSeekAt.set(url, now);
      rateOverrides.delete(url);
      try { vid.currentTime = targetSec; } catch { /* ignore */ }
    } else if (absDrift > 0.06) {
      rateOverrides.set(url, drift > 0 ? 1.04 : 0.96);
    } else {
      rateOverrides.delete(url);
    }
  });
}

let _patOffscreen: HTMLCanvasElement | null = null;
function getPatternOffscreen(w: number, h: number): HTMLCanvasElement {
  if (!_patOffscreen) _patOffscreen = document.createElement('canvas');
  if (_patOffscreen.width !== w) _patOffscreen.width = w;
  if (_patOffscreen.height !== h) _patOffscreen.height = h;
  return _patOffscreen;
}

export function drawScaledSource(
  ctx: CanvasRenderingContext2D,
  source: HTMLVideoElement | HTMLImageElement | HTMLCanvasElement,
  dx: number, dy: number, dw: number, dh: number,
  scaleMode: ScaleMode
) {
  const sw = source instanceof HTMLVideoElement ? source.videoWidth : source instanceof HTMLCanvasElement ? source.width : source.naturalWidth;
  const sh = source instanceof HTMLVideoElement ? source.videoHeight : source instanceof HTMLCanvasElement ? source.height : source.naturalHeight;
  if (!sw || !sh) return;

  if (scaleMode === 'stretch') {
    ctx.drawImage(source, 0, 0, sw, sh, dx, dy, dw, dh);
    return;
  }
  const srcRatio = sw / sh;
  const dstRatio = dw / dh;
  if (scaleMode === 'fit') {
    let rw = dw, rh = dh;
    if (srcRatio > dstRatio) rh = dw / srcRatio;
    else rw = dh * srcRatio;
    ctx.drawImage(source, 0, 0, sw, sh, dx + (dw - rw) / 2, dy + (dh - rh) / 2, rw, rh);
  } else {
    let sx = 0, sy = 0, cw = sw, ch = sh;
    if (srcRatio > dstRatio) { cw = sh * dstRatio; sx = (sw - cw) / 2; }
    else { ch = sw / dstRatio; sy = (sh - ch) / 2; }
    ctx.drawImage(source, sx, sy, cw, ch, dx, dy, dw, dh);
  }
}

function hexToRgb(hex: string) {
  const m = /^#?([a-f\d]{2})([a-f\d]{2})([a-f\d]{2})$/i.exec(hex || '#ffffff');
  return m ? { r: parseInt(m[1], 16), g: parseInt(m[2], 16), b: parseInt(m[3], 16) } : { r: 255, g: 255, b: 255 };
}

export function drawTestPattern(
  ctx: CanvasRenderingContext2D,
  media: MediaItem,
  w: number,
  h: number,
  phaseSec: number
) {
  const pattern = media.pattern;
  const p = media.params || {};

  if (pattern === 'solid') {
    ctx.fillStyle = p.color || '#ffffff';
    ctx.fillRect(0, 0, w, h);
  } else if (pattern === 'grayscale') {
    const grad = ctx.createLinearGradient(0, 0, w, 0);
    grad.addColorStop(0, '#000000'); grad.addColorStop(1, '#ffffff');
    ctx.fillStyle = grad; ctx.fillRect(0, 0, w, h * 0.55);
    const steps = Math.max(4, Math.min(32, p.steps || 16));
    const sw = w / steps;
    for (let i = 0; i < steps; i++) {
      const v = Math.round((i / (steps - 1)) * 255);
      ctx.fillStyle = `rgb(${v},${v},${v})`;
      ctx.fillRect(i * sw, h * 0.55, sw + 0.5, h * 0.45);
    }
  } else if (pattern === 'bars') {
    const colors = ['#c0c0c0', '#c0c000', '#00c0c0', '#00c000', '#c000c0', '#c00000', '#0000c0'];
    const bw = w / colors.length;
    colors.forEach((c, i) => { ctx.fillStyle = c; ctx.fillRect(i * bw, 0, bw + 0.5, h * 0.72); });
    const sub = ['#0000c0', '#131313', '#c000c0', '#131313', '#00c0c0', '#131313', '#c0c0c0'];
    sub.forEach((c, i) => { ctx.fillStyle = c; ctx.fillRect(i * bw, h * 0.72, bw + 0.5, h * 0.1); });
    ctx.fillStyle = '#090909'; ctx.fillRect(0, h * 0.82, w, h * 0.18);
    ctx.fillStyle = '#ffffff'; ctx.fillRect(w * 0.2, h * 0.82, w * 0.18, h * 0.18);
  } else if (pattern === 'grid') {
    ctx.fillStyle = '#0b0d11'; ctx.fillRect(0, 0, w, h);
    const stepPx = Math.max(8, ((p.gridStep || 128) / 1920) * w);
    const lw = p.lineWidth || 2;
    ctx.strokeStyle = 'rgba(255,255,255,0.14)'; ctx.lineWidth = Math.max(0.5, lw * 0.45);
    for (let gx = 0; gx <= w; gx += stepPx) { ctx.beginPath(); ctx.moveTo(gx, 0); ctx.lineTo(gx, h); ctx.stroke(); }
    for (let gy = 0; gy <= h; gy += stepPx) { ctx.beginPath(); ctx.moveTo(0, gy); ctx.lineTo(w, gy); ctx.stroke(); }
    ctx.strokeStyle = p.lineColor || '#38bdf8'; ctx.lineWidth = Math.max(1, lw * 0.7);
    ctx.beginPath(); ctx.moveTo(w / 2, 0); ctx.lineTo(w / 2, h); ctx.moveTo(0, h / 2); ctx.lineTo(w, h / 2); ctx.stroke();
    ctx.beginPath(); ctx.arc(w / 2, h / 2, Math.min(w, h) * 0.28, 0, Math.PI * 2); ctx.stroke();
    const sf = Math.max(0.4, Math.min(0.98, (p.safePct || 86) / 100));
    const sw = w * sf, sh = h * sf;
    ctx.strokeStyle = '#f59e0b'; ctx.lineWidth = Math.max(1, lw * 0.7);
    ctx.strokeRect((w - sw) / 2, (h - sh) / 2, sw, sh);
    ctx.strokeStyle = '#ef4444'; ctx.strokeRect(1, 1, w - 2, h - 2);
  } else if (pattern === 'screenid') {
    ctx.fillStyle = '#111827'; ctx.fillRect(0, 0, w, h);
    ctx.strokeStyle = '#38bdf8'; ctx.lineWidth = 2; ctx.strokeRect(3, 3, w - 6, h - 6);
    const fs = Math.max(10, Math.min(w, h) * 0.24 * ((p.fontScale || 100) / 100));
    ctx.fillStyle = '#ffffff'; ctx.font = `bold ${fs}px monospace`; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.fillText(`${p.prefix || 'SCREEN'} ${String(p.screenNum ?? 1).padStart(2, '0')}`, w / 2, h / 2);
    ctx.fillStyle = '#34d399'; ctx.font = `bold ${Math.max(9, fs * 0.42)}px sans-serif`;
    ctx.fillText('▲ TOP', w / 2, Math.max(14, h * 0.14));
    ctx.fillText('▼ BOTTOM', w / 2, Math.min(h - 10, h * 0.86));
    ctx.textAlign = 'left'; ctx.textBaseline = 'alphabetic';
  } else if (pattern === 'strobe') {
    const cycle = (phaseSec * Math.max(0.5, p.freq || 4)) % 1;
    const on = cycle < ((p.duty || 50) / 100);
    ctx.fillStyle = on ? (p.color || '#ffffff') : (p.bgColor || '#000000');
    ctx.fillRect(0, 0, w, h);
  } else if (pattern === 'radar') {
    const rgb = hexToRgb(p.color || '#22d3ee');
    const speed = Math.max(0.05, p.speed || 0.45);
    const trailFrac = Math.max(0.12, Math.min(0.92, (p.trail || 58) / 100));
    ctx.fillStyle = '#07090d'; ctx.fillRect(0, 0, w, h);

    const drawSweepH = (hx: number, trailW: number) => {
      const g = ctx.createLinearGradient(hx - trailW, 0, hx, 0);
      g.addColorStop(0, `rgba(${rgb.r},${rgb.g},${rgb.b},0)`);
      g.addColorStop(0.55, `rgba(${rgb.r},${rgb.g},${rgb.b},0.16)`);
      g.addColorStop(0.88, `rgba(${rgb.r},${rgb.g},${rgb.b},0.55)`);
      g.addColorStop(1, `rgba(${rgb.r},${rgb.g},${rgb.b},0.94)`);
      ctx.fillStyle = g; ctx.fillRect(hx - trailW, 0, trailW, h);
      ctx.fillStyle = 'rgba(255,255,255,0.88)'; ctx.fillRect(hx - 1.2, 0, 1.8, h);
    };
    const drawSweepV = (hy: number, trailH: number) => {
      const g = ctx.createLinearGradient(0, hy - trailH, 0, hy);
      g.addColorStop(0, `rgba(${rgb.r},${rgb.g},${rgb.b},0)`);
      g.addColorStop(0.55, `rgba(${rgb.r},${rgb.g},${rgb.b},0.16)`);
      g.addColorStop(0.88, `rgba(${rgb.r},${rgb.g},${rgb.b},0.55)`);
      g.addColorStop(1, `rgba(${rgb.r},${rgb.g},${rgb.b},0.94)`);
      ctx.fillStyle = g; ctx.fillRect(0, hy - trailH, w, trailH);
      ctx.fillStyle = 'rgba(255,255,255,0.88)'; ctx.fillRect(0, hy - 1.2, w, 1.8);
    };

    if (p.direction === 'horizontal') {
      const headX = ((phaseSec * speed) % 1) * w, trailW = w * trailFrac;
      drawSweepH(headX, trailW); if (headX - trailW < 0) drawSweepH(headX + w, trailW);
    } else if (p.direction === 'vertical') {
      const headY = ((phaseSec * speed) % 1) * h, trailH = h * trailFrac;
      drawSweepV(headY, trailH); if (headY - trailH < 0) drawSweepV(headY + h, trailH);
    } else if (p.direction === 'both') {
      ctx.save(); ctx.globalCompositeOperation = 'lighter';
      const headX = ((phaseSec * speed) % 1) * w, trailW = w * trailFrac;
      drawSweepH(headX, trailW); if (headX - trailW < 0) drawSweepH(headX + w, trailW);
      const headY = ((phaseSec * speed) % 1) * h, trailH = h * trailFrac;
      drawSweepV(headY, trailH); if (headY - trailH < 0) drawSweepV(headY + h, trailH);
      ctx.restore();
    } else {
      const cx = w / 2, cy = h / 2;
      const angle = (phaseSec * speed * Math.PI * 2) % (Math.PI * 2);
      if (typeof ctx.createConicGradient === 'function') {
        const cg = ctx.createConicGradient(angle, cx, cy);
        const tailStart = Math.max(0.05, 1 - trailFrac);
        cg.addColorStop(0, `rgba(${rgb.r},${rgb.g},${rgb.b},0)`);
        cg.addColorStop(tailStart, `rgba(${rgb.r},${rgb.g},${rgb.b},0)`);
        cg.addColorStop(tailStart + trailFrac * 0.55, `rgba(${rgb.r},${rgb.g},${rgb.b},0.18)`);
        cg.addColorStop(tailStart + trailFrac * 0.88, `rgba(${rgb.r},${rgb.g},${rgb.b},0.58)`);
        cg.addColorStop(0.996, `rgba(${rgb.r},${rgb.g},${rgb.b},0.94)`);
        cg.addColorStop(1, 'rgba(255,255,255,0.92)');
        ctx.fillStyle = cg; ctx.fillRect(0, 0, w, h);
      }
    }
  } else if (pattern === 'breathe') {
    const cols: string[] = (p.colors && p.colors.length >= 3) ? p.colors : ['#0ea5e9', '#6366f1', '#ec4899'];
    const n = cols.length;
    const speed = Math.max(0.05, p.speed || 0.35);
    const pos = (phaseSec * speed) % n;
    const idxA = Math.floor(pos) % n, idxB = (idxA + 1) % n;
    const smoothT = 0.5 - 0.5 * Math.cos(Math.PI * (pos - Math.floor(pos)));
    const cA = hexToRgb(cols[idxA]), cB = hexToRgb(cols[idxB]);
    const depthFrac = Math.max(0, Math.min(0.85, (p.depth || 22) / 100));
    const breath = 1 - depthFrac * (0.5 - 0.5 * Math.cos(phaseSec * speed * Math.PI * 2));
    const r = Math.max(0, Math.min(255, Math.round((cA.r + (cB.r - cA.r) * smoothT) * breath)));
    const g = Math.max(0, Math.min(255, Math.round((cA.g + (cB.g - cA.g) * smoothT) * breath)));
    const b = Math.max(0, Math.min(255, Math.round((cA.b + (cB.b - cA.b) * smoothT) * breath)));
    ctx.fillStyle = `rgb(${r},${g},${b})`;
    ctx.fillRect(0, 0, w, h);
  } else if (pattern === 'audio') {
    ctx.fillStyle = '#14110b'; ctx.fillRect(0, 0, w, h);
    ctx.strokeStyle = '#f59e0b'; ctx.lineWidth = 1.5;
    ctx.beginPath();
    for (let px = 0; px <= w; px += 4) {
      const py = h / 2 + Math.sin(px * 0.12 + phaseSec * 8) * (h * 0.28);
      if (px === 0) ctx.moveTo(px, py); else ctx.lineTo(px, py);
    }
    ctx.stroke();
  }
}

export function kelvinTint(k: number): string | null {
  const d = (k - 6500) / 3500;
  if (Math.abs(d) < 0.03) return null;
  return d < 0
    ? `rgba(255, 145, 50, ${Math.min(0.32, Math.abs(d) * 0.25)})`
    : `rgba(80, 170, 255, ${Math.min(0.32, d * 0.25)})`;
}

let featherScratch: HTMLCanvasElement | null = null;
function getFeatherScratch(w: number, h: number): { canvas: HTMLCanvasElement; ctx: CanvasRenderingContext2D } | null {
  const cw = Math.max(2, Math.min(3840, Math.ceil(w)));
  const ch = Math.max(2, Math.min(2160, Math.ceil(h)));
  if (!featherScratch) featherScratch = document.createElement('canvas');
  if (featherScratch.width !== cw || featherScratch.height !== ch) {
    featherScratch.width = cw;
    featherScratch.height = ch;
  }
  const sctx = featherScratch.getContext('2d');
  return sctx ? { canvas: featherScratch, ctx: sctx } : null;
}

export function renderLayerContent(
  ctx: CanvasRenderingContext2D,
  layer: LayerConfig,
  cell: CellConfig | undefined,
  media: MediaItem | null,
  w: number,
  h: number,
  opts: {
    playing: boolean;
    hold: boolean;
    blackout: boolean;
    masterBrightness: number;
    masterVolume: number;
    phaseSec: number;
    alphaMul?: number;
    silentPreview?: boolean;
    forceMutedOutput?: boolean;
  }
) {
  const bf = opts.blackout ? 0 : opts.masterBrightness / 100;
  const alphaMul = opts.alphaMul ?? 1;
  if (!cell || !media || bf <= 0 || alphaMul <= 0.001) return;

  const fTop = Math.min(100, Math.max(0, (cell.feather.top || 0) + (layer.feather.top || 0)));
  const fBot = Math.min(100, Math.max(0, (cell.feather.bottom || 0) + (layer.feather.bottom || 0)));
  const fLeft = Math.min(100, Math.max(0, (cell.feather.left || 0) + (layer.feather.left || 0)));
  const fRight = Math.min(100, Math.max(0, (cell.feather.right || 0) + (layer.feather.right || 0)));
  const hasFeather = fTop > 0.1 || fBot > 0.1 || fLeft > 0.1 || fRight > 0.1;
  const useAlphaFeather = !!(layer.featherAlpha || cell.featherAlpha) && hasFeather;

  const domMedia = getMediaElement(
    media,
    opts.playing && !opts.hold,
    layer.muted || cell.muted,
    (opts.masterVolume / 100) * (layer.volume / 100) * (cell.volume / 100) * alphaMul,
    cell.speed,
    opts.silentPreview,
    opts.forceMutedOutput,
    layer.id,
    cell.playMode === 'loop'
  );

  const drawCoreContent = (targetCtx: CanvasRenderingContext2D, tw: number, th: number) => {
    const cT = (Math.min(100, Math.max(0, cell.crop.top)) / 100) * th;
    const cB = (Math.min(100, Math.max(0, cell.crop.bottom)) / 100) * th;
    const cL = (Math.min(100, Math.max(0, cell.crop.left)) / 100) * tw;
    const cR = (Math.min(100, Math.max(0, cell.crop.right)) / 100) * tw;
    const visW = tw - cL - cR;
    const visH = th - cT - cB;
    if (visW <= 0.5 || visH <= 0.5) return;

    targetCtx.save();
    targetCtx.beginPath();
    targetCtx.rect(cL, cT, visW, visH);
    targetCtx.clip();

    const gammaBright = Math.round(cell.color.brightness * ((cell.color.gamma || 2.2) / 2.2));
    targetCtx.filter = `brightness(${gammaBright}%) contrast(${cell.color.contrast}%) saturate(${cell.color.saturation}%) hue-rotate(${cell.color.hue}deg)`;

    const mode = cell.scaleMode !== 'fit' ? cell.scaleMode : layer.scaleMode;
    if (cell.flipH || cell.flipV) {
      targetCtx.translate(cell.flipH ? tw : 0, cell.flipV ? th : 0);
      targetCtx.scale(cell.flipH ? -1 : 1, cell.flipV ? -1 : 1);
    }
    if (domMedia) {
      drawScaledSource(targetCtx, domMedia, 0, 0, tw, th, mode);
    } else if (media.pattern) {
      // Canonical 16:9 source canvas so built-in test patterns respect Fit / Fill / Stretch in 1:2 side wings
      const patW = 1280, patH = 720;
      const patCanvas = getPatternOffscreen(patW, patH);
      const pCtx = patCanvas.getContext('2d');
      if (pCtx) {
        pCtx.clearRect(0, 0, patW, patH);
        drawTestPattern(pCtx, media, patW, patH, opts.phaseSec);
        drawScaledSource(targetCtx, patCanvas, 0, 0, tw, th, mode);
      } else {
        drawTestPattern(targetCtx, media, tw, th, opts.phaseSec);
      }
    } else if (!media.mediaUrl) {
      const grad = targetCtx.createLinearGradient(0, 0, tw, th);
      grad.addColorStop(0, media.colorA || '#0284c7');
      grad.addColorStop(1, media.colorB || '#0b1829');
      targetCtx.fillStyle = grad;
      targetCtx.fillRect(0, 0, tw, th);
    }
    targetCtx.filter = 'none';

    const kt = kelvinTint(cell.color.temp);
    if (kt) { targetCtx.fillStyle = kt; targetCtx.fillRect(cL, cT, visW, visH); }

    if (hasFeather) {
      const smoother = (u: number) => u * u * u * (u * (u * 6 - 15) + 10);
      const STEPS = 12;
      if (useAlphaFeather) {
        // Full-span destination-in mask with 5th-order Smootherstep: zero Mach-band seam, opposite edge 100% opaque!
        targetCtx.globalCompositeOperation = 'destination-in';
        if (fTop > 0.1) {
          const frac = Math.min(1, fTop / 100);
          const g = targetCtx.createLinearGradient(0, cT, 0, cT + visH);
          for (let i = 0; i <= STEPS; i++) {
            const u = i / STEPS;
            g.addColorStop(u * frac, `rgba(0,0,0,${smoother(u).toFixed(4)})`);
          }
          if (frac < 1) g.addColorStop(1, 'rgba(0,0,0,1)');
          targetCtx.fillStyle = g;
          targetCtx.fillRect(cL, cT, visW, visH);
        }
        if (fBot > 0.1) {
          const frac = Math.min(1, fBot / 100);
          const g = targetCtx.createLinearGradient(0, cT + visH, 0, cT);
          for (let i = 0; i <= STEPS; i++) {
            const u = i / STEPS;
            g.addColorStop(u * frac, `rgba(0,0,0,${smoother(u).toFixed(4)})`);
          }
          if (frac < 1) g.addColorStop(1, 'rgba(0,0,0,1)');
          targetCtx.fillStyle = g;
          targetCtx.fillRect(cL, cT, visW, visH);
        }
        if (fLeft > 0.1) {
          const frac = Math.min(1, fLeft / 100);
          const g = targetCtx.createLinearGradient(cL, 0, cL + visW, 0);
          for (let i = 0; i <= STEPS; i++) {
            const u = i / STEPS;
            g.addColorStop(u * frac, `rgba(0,0,0,${smoother(u).toFixed(4)})`);
          }
          if (frac < 1) g.addColorStop(1, 'rgba(0,0,0,1)');
          targetCtx.fillStyle = g;
          targetCtx.fillRect(cL, cT, visW, visH);
        }
        if (fRight > 0.1) {
          const frac = Math.min(1, fRight / 100);
          const g = targetCtx.createLinearGradient(cL + visW, 0, cL, 0);
          for (let i = 0; i <= STEPS; i++) {
            const u = i / STEPS;
            g.addColorStop(u * frac, `rgba(0,0,0,${smoother(u).toFixed(4)})`);
          }
          if (frac < 1) g.addColorStop(1, 'rgba(0,0,0,1)');
          targetCtx.fillStyle = g;
          targetCtx.fillRect(cL, cT, visW, visH);
        }
      } else {
        // Default black feathering with 5th-order Smootherstep starting from the CROPPED edges inward (0..100%)
        if (fTop > 0.1) {
          const fh = (fTop / 100) * visH;
          const g = targetCtx.createLinearGradient(0, cT, 0, cT + fh);
          for (let i = 0; i <= STEPS; i++) {
            const u = i / STEPS;
            g.addColorStop(u, `rgba(0,0,0,${(1 - smoother(u)).toFixed(4)})`);
          }
          targetCtx.fillStyle = g;
          targetCtx.fillRect(cL, cT, visW, fh);
        }
        if (fBot > 0.1) {
          const fh = (fBot / 100) * visH;
          const yBot = cT + visH;
          const g = targetCtx.createLinearGradient(0, yBot, 0, yBot - fh);
          for (let i = 0; i <= STEPS; i++) {
            const u = i / STEPS;
            g.addColorStop(u, `rgba(0,0,0,${(1 - smoother(u)).toFixed(4)})`);
          }
          targetCtx.fillStyle = g;
          targetCtx.fillRect(cL, yBot - fh, visW, fh);
        }
        if (fLeft > 0.1) {
          const fw = (fLeft / 100) * visW;
          const g = targetCtx.createLinearGradient(cL, 0, cL + fw, 0);
          for (let i = 0; i <= STEPS; i++) {
            const u = i / STEPS;
            g.addColorStop(u, `rgba(0,0,0,${(1 - smoother(u)).toFixed(4)})`);
          }
          targetCtx.fillStyle = g;
          targetCtx.fillRect(cL, cT, fw, visH);
        }
        if (fRight > 0.1) {
          const fw = (fRight / 100) * visW;
          const xRight = cL + visW;
          const g = targetCtx.createLinearGradient(xRight, 0, xRight - fw, 0);
          for (let i = 0; i <= STEPS; i++) {
            const u = i / STEPS;
            g.addColorStop(u, `rgba(0,0,0,${(1 - smoother(u)).toFixed(4)})`);
          }
          targetCtx.fillStyle = g;
          targetCtx.fillRect(xRight - fw, cT, fw, visH);
        }
      }
    }
    targetCtx.restore();
  };

  ctx.save();
  ctx.globalCompositeOperation = cell.blendMode !== 'source-over' ? cell.blendMode : layer.blendMode;
  ctx.globalAlpha = Math.max(0, Math.min(1, bf * (layer.opacity / 100) * alphaMul));

  if (useAlphaFeather) {
    const sc = getFeatherScratch(w, h);
    if (sc) {
      sc.ctx.clearRect(0, 0, sc.canvas.width, sc.canvas.height);
      drawCoreContent(sc.ctx, sc.canvas.width, sc.canvas.height);
      ctx.drawImage(sc.canvas, 0, 0, sc.canvas.width, sc.canvas.height, 0, 0, w, h);
    } else {
      drawCoreContent(ctx, w, h);
    }
  } else {
    drawCoreContent(ctx, w, h);
  }

  ctx.restore();
}

export function renderScreenToCanvas(
  ctx: CanvasRenderingContext2D,
  screen: ScreenConfig,
  layers: LayerConfig[],
  cells: Record<string, CellConfig>,
  activeCueId: string,
  allMedia: MediaItem[],
  outW: number,
  outH: number,
  opts: {
    playing: boolean;
    playState?: 'playing' | 'paused' | 'stopped';
    hold: boolean;
    blackout: boolean;
    masterBrightness: number;
    masterVolume: number;
    ts: number;
    phaseSec?: number;
    soloLayerId?: string | null;
    playbackSync?: boolean;
    transition?: { fromCueId: string; toCueId: string; startEpochMs: number; durationMs: number } | null;
  }
) {
  const effectivePlayState = opts.playState ?? (opts.playing ? 'playing' : 'stopped');

  // HOLD: freeze the current frame on the extended output screen without clearing or advancing video!
  if (opts.hold && !opts.blackout) {
    pauseAllMediaPools(false);
    return;
  }

  if (opts.blackout || effectivePlayState === 'stopped') {
    ctx.save();
    ctx.globalCompositeOperation = 'source-over';
    ctx.globalAlpha = 1;
    ctx.filter = 'none';
    ctx.fillStyle = '#000000';
    ctx.fillRect(0, 0, outW, outH);
    ctx.restore();
    if (effectivePlayState === 'stopped') pauseAllMediaPools(true);
    return;
  }

  // Compute crossfade progress if active
  let fadeFromCueId: string | null = null;
  let fadeP = 1;
  if (opts.transition && opts.transition.durationMs > 0) {
    const p = Math.max(0, Math.min(1, (Date.now() - opts.transition.startEpochMs) / opts.transition.durationMs));
    if (p < 1) {
      fadeFromCueId = opts.transition.fromCueId;
      fadeP = p;
    }
  }

  // Keep active URLs alive for BOTH 'playing' AND 'paused' (including hidden Eye layers so re-showing never resets!)
  const activeUrls = new Set<string>();
  const collectUrls = (cid: string) => {
    layers.forEach((layer) => {
      if (layer.kind === 'audio' || layer.kind === 'label') return;
      if (opts.soloLayerId && layer.id !== opts.soloLayerId) return;
      const cell = cells[`${layer.id}_${cid}`];
      const media = cell ? allMedia.find((m) => m.id === cell.mediaId) : null;
      if (media?.mediaUrl) activeUrls.add(`${layer.id}::${media.mediaUrl}`);
    });
  };
  collectUrls(activeCueId);
  if (fadeFromCueId) collectUrls(fadeFromCueId);
  syncActiveMediaUrls(activeUrls, effectivePlayState === 'playing');
  if (effectivePlayState === 'playing' && opts.playbackSync !== false) syncMultiLayerPlayback(Array.from(activeUrls));

  // If any active video is mid-seek with no frame ready yet, keep the previous frame on canvas instead of flashing black!
  let anyMidSeekNotReady = false;
  activeUrls.forEach((u) => {
    const v = videoPool.get(u);
    if (v && v.seeking && v.readyState < 2) anyMidSeekNotReady = true;
  });
  if (anyMidSeekNotReady) return;

  ctx.save();
  ctx.globalCompositeOperation = 'source-over';
  ctx.globalAlpha = 1;
  ctx.filter = 'none';
  ctx.fillStyle = '#000000';
  ctx.fillRect(0, 0, outW, outH);
  ctx.restore();

  const scaleX = outW / Math.max(1, screen.w);
  const scaleY = outH / Math.max(1, screen.h);

  const drawCueOnOutput = (cid: string, alphaMul: number) => {
    ctx.save();
    // Apply screen->output stretch ONCE at the canvas transform level so renderLayerContent
    // evaluates fit/fill/stretch in TRUE stage pixels without double-cropping left/right edges!
    ctx.scale(scaleX, scaleY);
    for (let i = layers.length - 1; i >= 0; i--) {
      const layer = layers[i];
      if (layer.kind === 'audio' || layer.kind === 'label' || !layer.visible) continue;
      if (opts.soloLayerId && layer.id !== opts.soloLayerId) continue;
      const cell = cells[`${layer.id}_${cid}`];
      const media = cell ? allMedia.find((m) => m.id === cell.mediaId) || null : null;
      if (!cell || !media) continue;
      const lx = layer.x - screen.x;
      const ly = layer.y - screen.y;
      const lw = layer.w;
      const lh = layer.h;

      ctx.save();
      ctx.translate(lx + lw / 2, ly + lh / 2);
      ctx.rotate((layer.rotation * Math.PI) / 180);
      ctx.translate(-lw / 2, -lh / 2);
      renderLayerContent(ctx, layer, cell, media, lw, lh, {
        ...opts,
        playing: effectivePlayState === 'playing',
        alphaMul,
        phaseSec: opts.phaseSec ?? (opts.ts / 1000),
        forceMutedOutput: true
      });
      ctx.restore();
    }
    ctx.restore();
  };

  ctx.save();
  const sGamma = Math.round(screen.color.brightness * ((screen.color.gamma || 2.2) / 2.2));
  ctx.filter = `brightness(${sGamma}%) contrast(${screen.color.contrast}%) saturate(${screen.color.saturation}%) hue-rotate(${screen.color.hue}deg)`;

  if (fadeFromCueId && fadeP < 1) {
    drawCueOnOutput(fadeFromCueId, 1 - fadeP);
    drawCueOnOutput(activeCueId, fadeP);
  } else {
    drawCueOnOutput(activeCueId, 1);
  }

  ctx.filter = 'none';
  const sk = kelvinTint(screen.color.temp);
  if (sk) { ctx.fillStyle = sk; ctx.fillRect(0, 0, outW, outH); }
  ctx.restore();
}

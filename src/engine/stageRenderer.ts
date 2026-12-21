import { CellConfig, LayerConfig, MediaItem, ScreenConfig, ScaleMode } from '../types/svp';

// Persistent DOM media pool so 60fps rendering never recreates decoders
const videoPool = new Map<string, HTMLVideoElement>();
const imagePool = new Map<string, HTMLImageElement>();

export function getMediaElement(media: MediaItem, playing: boolean, muted: boolean, volume: number, speed: number): HTMLVideoElement | HTMLImageElement | null {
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
    let vid = videoPool.get(media.mediaUrl);
    if (!vid) {
      vid = document.createElement('video');
      vid.src = media.mediaUrl;
      vid.loop = true;
      vid.playsInline = true;
      vid.preload = 'auto';
      videoPool.set(media.mediaUrl, vid);
    }
    vid.muted = muted;
    vid.volume = Math.max(0, Math.min(1, volume));
    vid.playbackRate = speed || 1;
    if (playing && vid.paused) vid.play().catch(() => {});
    if (!playing && !vid.paused) vid.pause();
    return vid.readyState >= 2 ? vid : null;
  }
  return null;
}

export function drawScaledSource(
  ctx: CanvasRenderingContext2D,
  source: HTMLVideoElement | HTMLImageElement,
  dx: number, dy: number, dw: number, dh: number,
  scaleMode: ScaleMode
) {
  const sw = source instanceof HTMLVideoElement ? source.videoWidth : source.naturalWidth;
  const sh = source instanceof HTMLVideoElement ? source.videoHeight : source.naturalHeight;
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
    // fill (等比裁切)
    let sx = 0, sy = 0, cw = sw, ch = sh;
    if (srcRatio > dstRatio) {
      cw = sh * dstRatio;
      sx = (sw - cw) / 2;
    } else {
      ch = sw / dstRatio;
      sy = (sh - ch) / 2;
    }
    ctx.drawImage(source, sx, sy, cw, ch, dx, dy, dw, dh);
  }
}

export function drawTestPattern(ctx: CanvasRenderingContext2D, pattern: string, w: number, h: number, label: string) {
  if (pattern === 'bars') {
    const cols = ['#ffffff', '#ffff00', '#00ffff', '#00ff00', '#ff00ff', '#ff0000', '#0000ff'];
    const bw = w / cols.length;
    cols.forEach((c, i) => { ctx.fillStyle = c; ctx.fillRect(i * bw, 0, bw + 1, h); });
  } else if (pattern === 'gray') {
    const g = ctx.createLinearGradient(0, 0, w, 0);
    g.addColorStop(0, '#000'); g.addColorStop(1, '#fff');
    ctx.fillStyle = g; ctx.fillRect(0, 0, w, h);
  } else if (pattern === 'grid') {
    ctx.fillStyle = '#0a0d12'; ctx.fillRect(0, 0, w, h);
    ctx.strokeStyle = 'rgba(56,189,248,0.35)'; ctx.lineWidth = 1;
    const step = Math.max(20, w / 16);
    for (let x = 0; x <= w; x += step) { ctx.beginPath(); ctx.moveTo(x, 0); ctx.lineTo(x, h); ctx.stroke(); }
    for (let y = 0; y <= h; y += step) { ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(w, y); ctx.stroke(); }
    ctx.strokeStyle = '#ef4444'; ctx.beginPath(); ctx.moveTo(w / 2, 0); ctx.lineTo(w / 2, h); ctx.moveTo(0, h / 2); ctx.lineTo(w, h / 2); ctx.stroke();
    ctx.strokeStyle = '#22c55e'; ctx.beginPath(); ctx.arc(w / 2, h / 2, Math.min(w, h) * 0.35, 0, Math.PI * 2); ctx.stroke();
    ctx.strokeStyle = '#eab308'; ctx.strokeRect(w * 0.05, h * 0.05, w * 0.9, h * 0.9);
  } else if (pattern === 'screenid') {
    ctx.fillStyle = '#0c1118'; ctx.fillRect(0, 0, w, h);
    ctx.strokeStyle = '#38bdf8'; ctx.lineWidth = 2; ctx.strokeRect(4, 4, w - 8, h - 8);
    ctx.fillStyle = '#ffffff'; ctx.font = `bold ${Math.max(14, Math.floor(h * 0.14))}px monospace`;
    ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.fillText(label || 'SCREEN 01', w / 2, h / 2);
    ctx.textAlign = 'start'; ctx.textBaseline = 'alphabetic';
  }
}

export function kelvinTint(k: number): string | null {
  const d = (k - 6500) / 3500;
  if (Math.abs(d) < 0.03) return null;
  return d < 0
    ? `rgba(255, 145, 50, ${Math.min(0.32, Math.abs(d) * 0.25)})`
    : `rgba(80, 170, 255, ${Math.min(0.32, d * 0.25)})`;
}

export function renderLayerContent(
  ctx: CanvasRenderingContext2D,
  layer: LayerConfig,
  cell: CellConfig | undefined,
  media: MediaItem | null,
  w: number,
  h: number,
  opts: { playing: boolean; hold: boolean; blackout: boolean; masterBrightness: number; masterVolume: number; ts: number }
) {
  const bf = opts.blackout ? 0 : opts.masterBrightness / 100;
  if (!cell || !media || bf <= 0) return;

  ctx.save();
  ctx.globalCompositeOperation = cell.blendMode !== 'source-over' ? cell.blendMode : layer.blendMode;
  ctx.globalAlpha = Math.max(0, Math.min(1, bf * (layer.opacity / 100)));

  const cT = (cell.crop.top / 100) * h;
  const cB = (cell.crop.bottom / 100) * h;
  const cL = (cell.crop.left / 100) * w;
  const cR = (cell.crop.right / 100) * w;
  ctx.beginPath();
  ctx.rect(cL, cT, Math.max(2, w - cL - cR), Math.max(2, h - cT - cB));
  ctx.clip();

  ctx.filter = `brightness(${cell.color.brightness}%) contrast(${cell.color.contrast}%) saturate(${cell.color.saturation}%) hue-rotate(${cell.color.hue}deg)`;

  const domMedia = getMediaElement(
    media,
    opts.playing && !opts.hold,
    layer.muted || cell.muted,
    (opts.masterVolume / 100) * (layer.volume / 100) * (cell.volume / 100),
    cell.speed
  );

  if (domMedia) {
    const mode = cell.scaleMode !== 'fit' ? cell.scaleMode : layer.scaleMode;
    drawScaledSource(ctx, domMedia, 0, 0, w, h, mode);
  } else if (media.pattern) {
    drawTestPattern(ctx, media.pattern, w, h, layer.name);
  } else {
    const grad = ctx.createLinearGradient(0, 0, w, h);
    grad.addColorStop(0, media.colorA || '#2563eb');
    grad.addColorStop(1, media.colorB || '#0f172a');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, w, h);
    const t = opts.hold ? 0 : opts.ts * 0.0012;
    ctx.strokeStyle = 'rgba(255,255,255,0.22)';
    ctx.lineWidth = 1.2;
    for (let i = 0; i < 3; i++) {
      ctx.beginPath();
      for (let px = 0; px <= w; px += 16) {
        const py = h * (0.28 + i * 0.22) + Math.sin(px * 0.03 + t * 2 + i) * 8;
        if (px === 0) ctx.moveTo(px, py); else ctx.lineTo(px, py);
      }
      ctx.stroke();
    }
  }
  ctx.filter = 'none';

  const kt = kelvinTint(cell.color.temp);
  if (kt) {
    ctx.fillStyle = kt;
    ctx.fillRect(0, 0, w, h);
  }

  const fMax = Math.max(
    cell.feather.top, cell.feather.bottom, cell.feather.left, cell.feather.right,
    layer.feather.top, layer.feather.bottom, layer.feather.left, layer.feather.right
  );
  if (fMax > 0) {
    const fg = ctx.createRadialGradient(w / 2, h / 2, Math.min(w, h) * (0.5 - fMax / 130), w / 2, h / 2, Math.max(w, h) * 0.56);
    fg.addColorStop(0, 'rgba(0,0,0,0)');
    fg.addColorStop(1, 'rgba(0,0,0,0.95)');
    ctx.fillStyle = fg;
    ctx.fillRect(0, 0, w, h);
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
  opts: { playing: boolean; hold: boolean; blackout: boolean; masterBrightness: number; masterVolume: number; ts: number }
) {
  ctx.fillStyle = '#000000';
  ctx.fillRect(0, 0, outW, outH);

  // Regardless of stage preview screen size, scale the screen's stage region to FILL the physical LED output display!
  const scaleX = outW / Math.max(1, screen.w);
  const scaleY = outH / Math.max(1, screen.h);

  ctx.save();
  ctx.filter = `brightness(${screen.color.brightness}%) contrast(${screen.color.contrast}%) saturate(${screen.color.saturation}%) hue-rotate(${screen.color.hue}deg)`;

  layers.forEach((layer) => {
    if (layer.kind === 'audio' || !layer.visible) return;
    const cell = cells[`${layer.id}_${activeCueId}`];
    const media = cell ? allMedia.find((m) => m.id === cell.mediaId) || null : null;
    const lx = (layer.x - screen.x) * scaleX;
    const ly = (layer.y - screen.y) * scaleY;
    const lw = layer.w * scaleX;
    const lh = layer.h * scaleY;

    ctx.save();
    ctx.translate(lx + lw / 2, ly + lh / 2);
    ctx.rotate((layer.rotation * Math.PI) / 180);
    ctx.translate(-lw / 2, -lh / 2);
    renderLayerContent(ctx, layer, cell, media, lw, lh, opts);
    ctx.restore();
  });

  ctx.filter = 'none';
  const sk = kelvinTint(screen.color.temp);
  if (sk) {
    ctx.fillStyle = sk;
    ctx.fillRect(0, 0, outW, outH);
  }
  ctx.restore();
}

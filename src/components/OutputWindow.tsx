import React, { useEffect, useRef } from 'react';
import { CellConfig, LayerConfig, MediaItem, ScreenConfig } from '../types/svp';
import { pauseAllMediaPools, renderScreenToCanvas, syncVideoPoolTimes } from '../engine/stageRenderer';

interface OutputPayload {
  screens: ScreenConfig[];
  layers: LayerConfig[];
  cells: Record<string, CellConfig>;
  activeCueId: string;
  allMedia: MediaItem[];
  isPlaying: boolean;
  playState?: 'playing' | 'paused' | 'stopped';
  hold: boolean;
  blackout: boolean;
  masterBrightness: number;
  masterVolume: number;
  soloLayerId?: string | null;
  playbackSync?: boolean;
  mediaTimes?: Record<string, number>;
  forceSeek?: boolean;
  transition?: { fromCueId: string; toCueId: string; startEpochMs: number; durationMs: number } | null;
}

export const OutputWindow: React.FC<{ screenId: string }> = ({ screenId }) => {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const stateRef = useRef<OutputPayload | null>(null);

  useEffect(() => {
    const unsub = window.svpApi?.onOutputState((data) => {
      const payload = data as OutputPayload;
      stateRef.current = payload;
      // Only sync video timestamps when a fresh IPC packet arrives — NEVER 60 times/sec in rAF!
      if (payload.mediaTimes && payload.playState !== 'stopped') {
        syncVideoPoolTimes(payload.mediaTimes, payload.hold, !!payload.forceSeek);
      }
    });
    let raf = 0;
    let lastTs = performance.now();
    let patternPhaseSec = 0;
    const loop = (ts: number) => {
      const dt = Math.min(0.1, Math.max(0, (ts - lastTs) / 1000));
      lastTs = ts;
      const canvas = canvasRef.current;
      const st = stateRef.current;
      if (st) {
        const effState = st.playState ?? (st.isPlaying ? 'playing' : 'stopped');
        if (effState === 'playing' && !st.hold) patternPhaseSec += dt;
        else if (effState === 'stopped') patternPhaseSec = 0;
      }
      if (canvas && st) {
        const w = Math.max(1, Math.round(window.innerWidth));
        const h = Math.max(1, Math.round(window.innerHeight));
        if (canvas.width !== w || canvas.height !== h) {
          canvas.width = w;
          canvas.height = h;
        }
        const ctx = canvas.getContext('2d', { alpha: false });
        const screen = st.screens.find((s) => s.id === screenId) || st.screens[0];
        if (ctx && screen) {
          ctx.imageSmoothingEnabled = true;
          ctx.imageSmoothingQuality = 'high';
          renderScreenToCanvas(ctx, screen, st.layers, st.cells, st.activeCueId, st.allMedia, w, h, {
            playing: st.isPlaying,
            playState: st.playState,
            hold: st.hold,
            blackout: st.blackout,
            masterBrightness: st.masterBrightness,
            masterVolume: st.masterVolume,
            ts,
            phaseSec: patternPhaseSec,
            soloLayerId: st.soloLayerId,
            playbackSync: st.playbackSync,
            transition: st.transition
          });
        }
      }
      raf = requestAnimationFrame(loop);
    };
    raf = requestAnimationFrame(loop);
    return () => {
      cancelAnimationFrame(raf);
      pauseAllMediaPools(true);
      unsub?.();
    };
  }, [screenId]);

  return (
    <div className="w-screen h-screen bg-black overflow-hidden select-none border-0 m-0 p-0 outline-none">
      <canvas ref={canvasRef} className="w-full h-full block border-0 m-0 p-0 outline-none" />
    </div>
  );
};

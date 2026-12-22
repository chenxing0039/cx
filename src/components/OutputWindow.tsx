import React, { useEffect, useRef } from 'react';
import { CellConfig, LayerConfig, MediaItem, ScreenConfig } from '../types/svp';
import { pauseAllMediaPools, renderScreenToCanvas } from '../engine/stageRenderer';

interface OutputPayload {
  screens: ScreenConfig[];
  layers: LayerConfig[];
  cells: Record<string, CellConfig>;
  activeCueId: string;
  allMedia: MediaItem[];
  isPlaying: boolean;
  hold: boolean;
  blackout: boolean;
  masterBrightness: number;
  masterVolume: number;
  mediaTimes?: Record<string, number>;
  transition?: { fromCueId: string; toCueId: string; startEpochMs: number; durationMs: number } | null;
}

export const OutputWindow: React.FC<{ screenId: string }> = ({ screenId }) => {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const stateRef = useRef<OutputPayload | null>(null);

  useEffect(() => {
    const unsub = window.svpApi?.onOutputState((data) => {
      stateRef.current = data as OutputPayload;
    });
    let raf = 0;
    const startTs = performance.now();
    const loop = (ts: number) => {
      const canvas = canvasRef.current;
      const st = stateRef.current;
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
            hold: st.hold,
            blackout: st.blackout,
            masterBrightness: st.masterBrightness,
            masterVolume: st.masterVolume,
            ts,
            mediaTimes: st.mediaTimes,
            phaseSec: (ts - startTs) / 1000,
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

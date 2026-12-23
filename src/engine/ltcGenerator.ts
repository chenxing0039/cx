// Real SMPTE LTC (Linear Timecode) Bi-Phase Mark Audio Synthesizer & Live Audio Receiver
// Supports international SMPTE standards: 23.976, 24, 25, 29.97 DF, 29.97 NDF, 30 fps.

import type { TimecodeFpsMode } from '../types/svp';

export interface FpsSpec {
  mode: TimecodeFpsMode;
  exactFps: number;
  nominalFps: number;
  dropFrame: boolean;
}

export function getFpsSpec(mode: TimecodeFpsMode): FpsSpec {
  switch (mode) {
    case '23.976': return { mode, exactFps: 24000 / 1001, nominalFps: 24, dropFrame: false };
    case '24': return { mode, exactFps: 24, nominalFps: 24, dropFrame: false };
    case '25': return { mode, exactFps: 25, nominalFps: 25, dropFrame: false };
    case '29.97df': return { mode, exactFps: 30000 / 1001, nominalFps: 30, dropFrame: true };
    case '29.97ndf': return { mode, exactFps: 30000 / 1001, nominalFps: 30, dropFrame: false };
    case '30': return { mode, exactFps: 30, nominalFps: 30, dropFrame: false };
    default: return { mode: '25', exactFps: 25, nominalFps: 25, dropFrame: false };
  }
}

export function parseTimecodeToSeconds(tc: string, mode: TimecodeFpsMode = '25'): number {
  const m = (tc || '').trim().match(/^(\d{1,2}):(\d{1,2}):(\d{1,2})[:;](\d{1,2})$/);
  if (!m) return 0;
  const spec = getFpsSpec(mode);
  const hh = parseInt(m[1], 10) % 24;
  const mm = parseInt(m[2], 10) % 60;
  const ss = parseInt(m[3], 10) % 60;
  const ff = Math.min(spec.nominalFps - 1, parseInt(m[4], 10));
  return hh * 3600 + mm * 60 + ss + ff / spec.nominalFps;
}

export function formatSecondsToTimecode(totalSec: number, mode: TimecodeFpsMode = '25'): string {
  const spec = getFpsSpec(mode);
  const s = Math.max(0, totalSec);
  const hh = Math.floor(s / 3600) % 24;
  const mm = Math.floor((s % 3600) / 60);
  const ss = Math.floor(s % 60);
  let ff = Math.floor((s - Math.floor(s)) * spec.nominalFps) % spec.nominalFps;
  if (spec.dropFrame && ss === 0 && (mm % 10) !== 0 && ff < 2) ff = 2;
  const sep = spec.dropFrame ? ';' : ':';
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${pad(hh)}:${pad(mm)}:${pad(ss)}${sep}${pad(ff)}`;
}

export class LtcAudioGenerator {
  private ctx: AudioContext | null = null;
  private gainNode: GainNode | null = null;
  private timer: number | null = null;
  private running = false;
  private fpsMode: TimecodeFpsMode = '25';
  private currentSec = 3600;
  private currentFrame = 0;
  private polarity = 1;
  private nextFrameTime = 0;
  private sinkId = '';

  public async setSinkDevice(deviceId: string) {
    this.sinkId = deviceId;
    if (this.ctx && typeof (this.ctx as any).setSinkId === 'function') {
      try { await (this.ctx as any).setSinkId(deviceId || ''); } catch { /* ignore */ }
    }
  }

  public start(mode: TimecodeFpsMode = '25', startSec = 3600, gainDb = -12, sinkDeviceId?: string) {
    this.stop();
    this.fpsMode = mode;
    if (sinkDeviceId !== undefined) this.sinkId = sinkDeviceId;
    this.setTimecodeSeconds(startSec);

    this.ctx = new AudioContext({ sampleRate: 48000 });
    if (this.sinkId && typeof (this.ctx as any).setSinkId === 'function') {
      (this.ctx as any).setSinkId(this.sinkId).catch(() => {});
    }
    this.gainNode = this.ctx.createGain();
    this.gainNode.gain.value = Math.pow(10, gainDb / 20);
    this.gainNode.connect(this.ctx.destination);
    this.running = true;
    this.nextFrameTime = this.ctx.currentTime + 0.02;

    this.scheduleAhead();
    this.timer = window.setInterval(() => this.scheduleAhead(), 18);
  }

  public setFpsMode(mode: TimecodeFpsMode) {
    this.fpsMode = mode;
    const spec = getFpsSpec(mode);
    if (this.currentFrame >= spec.nominalFps) this.currentFrame = 0;
  }

  public setTimecodeSeconds(sec: number) {
    const spec = getFpsSpec(this.fpsMode);
    const s = Math.max(0, sec);
    this.currentSec = Math.floor(s);
    this.currentFrame = Math.floor((s - this.currentSec) * spec.nominalFps) % spec.nominalFps;
    if (spec.dropFrame) {
      const m = Math.floor((this.currentSec % 3600) / 60);
      const ss = this.currentSec % 60;
      if (ss === 0 && (m % 10) !== 0 && this.currentFrame < 2) this.currentFrame = 2;
    }
  }

  public getCurrentSeconds(): number {
    const spec = getFpsSpec(this.fpsMode);
    return this.currentSec + this.currentFrame / spec.nominalFps;
  }

  public setGainDb(db: number) {
    if (this.gainNode) this.gainNode.gain.value = Math.pow(10, db / 20);
  }

  public stop() {
    this.running = false;
    if (this.timer !== null) {
      clearInterval(this.timer);
      this.timer = null;
    }
    if (this.ctx) {
      this.ctx.close().catch(() => {});
      this.ctx = null;
    }
    this.gainNode = null;
  }

  public isRunning() {
    return this.running;
  }

  public getTimecodeString(): string {
    const spec = getFpsSpec(this.fpsMode);
    const s = Math.floor(this.currentSec);
    const h = String(Math.floor(s / 3600) % 24).padStart(2, '0');
    const m = String(Math.floor((s % 3600) / 60)).padStart(2, '0');
    const sec = String(s % 60).padStart(2, '0');
    const f = String(this.currentFrame).padStart(2, '0');
    return `${h}:${m}:${sec}${spec.dropFrame ? ';' : ':'}${f}`;
  }

  private encodeFrameBits(h: number, m: number, s: number, f: number, dropFrame: boolean): number[] {
    const bits = new Array<number>(80).fill(0);
    const setBCD = (offset: number, val: number, count: number) => {
      for (let i = 0; i < count; i++) bits[offset + i] = (val >> i) & 1;
    };
    setBCD(0, f % 10, 4);
    setBCD(8, Math.floor(f / 10), 2);
    bits[10] = dropFrame ? 1 : 0; // SMPTE Drop-Frame flag
    setBCD(16, s % 10, 4);
    setBCD(24, Math.floor(s / 10), 3);
    setBCD(32, m % 10, 4);
    setBCD(40, Math.floor(m / 10), 3);
    setBCD(48, h % 10, 4);
    setBCD(56, Math.floor(h / 10), 2);
    // Sync word (bits 64..79): 0011 1111 1111 1101
    const sync = [0, 0, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 0, 1];
    for (let i = 0; i < 16; i++) bits[64 + i] = sync[i];
    // Bi-phase mark polarity correction bit (bit 27 for 25fps, bit 59 for 24/30fps) so frame has even 1s
    let ones = 0;
    for (let i = 0; i < 80; i++) ones += bits[i];
    const corrBit = this.fpsMode === '25' ? 59 : 27;
    if (ones % 2 !== 0) bits[corrBit] = 1;
    return bits;
  }

  private scheduleAhead() {
    if (!this.running || !this.ctx || !this.gainNode) return;
    const spec = getFpsSpec(this.fpsMode);
    const frameDur = 1 / spec.exactFps;
    // Schedule up to 80ms ahead for jitter-free SMPTE lock
    if (this.nextFrameTime < this.ctx.currentTime - 0.1) {
      this.nextFrameTime = this.ctx.currentTime + 0.01;
    }
    while (this.nextFrameTime < this.ctx.currentTime + 0.08) {
      this.emitFrameAt(this.nextFrameTime, spec);
      this.nextFrameTime += frameDur;
    }
  }

  private emitFrameAt(when: number, spec: FpsSpec) {
    if (!this.ctx || !this.gainNode) return;
    const totalSec = Math.floor(this.currentSec);
    const h = Math.floor(totalSec / 3600) % 24;
    const m = Math.floor((totalSec % 3600) / 60);
    const s = totalSec % 60;
    const bits = this.encodeFrameBits(h, m, s, this.currentFrame, spec.dropFrame);

    const sampleRate = this.ctx.sampleRate;
    const samplesPerFrame = Math.max(800, Math.round(sampleRate / spec.exactFps));
    const buffer = this.ctx.createBuffer(1, samplesPerFrame, sampleRate);
    const ch = buffer.getChannelData(0);
    const samplesPerBit = samplesPerFrame / 80;

    for (let b = 0; b < 80; b++) {
      this.polarity = -this.polarity;
      const start = Math.floor(b * samplesPerBit);
      const mid = Math.floor((b + 0.5) * samplesPerBit);
      const end = Math.min(samplesPerFrame, Math.floor((b + 1) * samplesPerBit));
      for (let i = start; i < mid; i++) ch[i] = this.polarity * 0.72;
      if (bits[b] === 1) this.polarity = -this.polarity;
      for (let i = mid; i < end; i++) ch[i] = this.polarity * 0.72;
    }

    const src = this.ctx.createBufferSource();
    src.buffer = buffer;
    src.connect(this.gainNode);
    src.start(when);

    this.currentFrame++;
    if (this.currentFrame >= spec.nominalFps) {
      this.currentFrame = 0;
      this.currentSec++;
      if (spec.dropFrame) {
        const nm = Math.floor((this.currentSec % 3600) / 60);
        const ns = this.currentSec % 60;
        if (ns === 0 && (nm % 10) !== 0) this.currentFrame = 2;
      }
    }
  }
}

// Real SMPTE LTC Audio Input Decoder (captures Line-In / Audio Interface via WebAudio)
export class LtcAudioReceiver {
  private ctx: AudioContext | null = null;
  private stream: MediaStream | null = null;
  private proc: ScriptProcessorNode | null = null;
  private running = false;
  private lastSign = 1;
  private samplesSinceEdge = 0;
  private halfBitFlag = false;
  private bitBuf: number[] = [];
  private avgBitSamples = 24;
  private lastFrameMs = 0;
  private lastTc = '00:00:00:00';
  private onFrameCb: ((tc: string, sec: number) => void) | null = null;

  public async start(fpsMode: TimecodeFpsMode, deviceId: string, onFrame: (tc: string, sec: number) => void): Promise<boolean> {
    this.stop();
    this.onFrameCb = onFrame;
    const spec = getFpsSpec(fpsMode);
    try {
      const constraints: MediaStreamConstraints = {
        audio: deviceId
          ? { deviceId: { exact: deviceId }, echoCancellation: false, noiseSuppression: false, autoGainControl: false }
          : { echoCancellation: false, noiseSuppression: false, autoGainControl: false }
      };
      this.stream = await navigator.mediaDevices.getUserMedia(constraints);
      this.ctx = new AudioContext({ sampleRate: 48000 });
      this.avgBitSamples = this.ctx.sampleRate / (spec.exactFps * 80);
      const source = this.ctx.createMediaStreamSource(this.stream);
      this.proc = this.ctx.createScriptProcessor(2048, 1, 1);
      this.bitBuf = [];
      this.samplesSinceEdge = 0;
      this.halfBitFlag = false;
      this.running = true;

      this.proc.onaudioprocess = (ev) => {
        if (!this.running) return;
        const data = ev.inputBuffer.getChannelData(0);
        const halfThresh = this.avgBitSamples * 0.72;
        const maxBit = this.avgBitSamples * 1.65;
        for (let i = 0; i < data.length; i++) {
          this.samplesSinceEdge++;
          const sign = data[i] >= 0 ? 1 : -1;
          if (sign !== this.lastSign && Math.abs(data[i]) > 0.015) {
            const dt = this.samplesSinceEdge;
            this.samplesSinceEdge = 0;
            this.lastSign = sign;
            if (dt > maxBit) {
              this.halfBitFlag = false;
              continue;
            }
            if (dt < halfThresh) {
              if (this.halfBitFlag) {
                this.pushBit(1, spec);
                this.halfBitFlag = false;
              } else {
                this.halfBitFlag = true;
              }
            } else {
              this.halfBitFlag = false;
              this.pushBit(0, spec);
            }
          }
        }
      };

      const silentGain = this.ctx.createGain();
      silentGain.gain.value = 0;
      source.connect(this.proc);
      this.proc.connect(silentGain);
      silentGain.connect(this.ctx.destination);
      return true;
    } catch {
      this.stop();
      return false;
    }
  }

  private pushBit(bit: number, spec: FpsSpec) {
    this.bitBuf.push(bit);
    if (this.bitBuf.length > 80) this.bitBuf.shift();
    if (this.bitBuf.length === 80) {
      // Check SMPTE forward sync word at bits 64..79: 0011 1111 1111 1101
      const sync = [0, 0, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 0, 1];
      let match = true;
      for (let i = 0; i < 16; i++) {
        if (this.bitBuf[64 + i] !== sync[i]) { match = false; break; }
      }
      if (match) {
        const readBCD = (off: number, cnt: number) => {
          let v = 0;
          for (let i = 0; i < cnt; i++) v |= (this.bitBuf[off + i] << i);
          return v;
        };
        const ff = readBCD(0, 4) + readBCD(8, 2) * 10;
        const ss = readBCD(16, 4) + readBCD(24, 3) * 10;
        const mm = readBCD(32, 4) + readBCD(40, 3) * 10;
        const hh = readBCD(48, 4) + readBCD(56, 2) * 10;
        const df = this.bitBuf[10] === 1;
        if (hh < 24 && mm < 60 && ss < 60 && ff < 30) {
          const pad = (n: number) => String(n).padStart(2, '0');
          this.lastTc = `${pad(hh)}:${pad(mm)}:${pad(ss)}${df ? ';' : ':'}${pad(ff)}`;
          this.lastFrameMs = performance.now();
          const sec = hh * 3600 + mm * 60 + ss + ff / spec.nominalFps;
          this.onFrameCb?.(this.lastTc, sec);
        }
      }
    }
  }

  public isLocked(): boolean {
    return this.running && (performance.now() - this.lastFrameMs) < 600;
  }

  public getLastTimecode(): string {
    return this.lastTc;
  }

  public stop() {
    this.running = false;
    if (this.proc) { try { this.proc.disconnect(); } catch { /* ignore */ } this.proc = null; }
    if (this.stream) { this.stream.getTracks().forEach((t) => t.stop()); this.stream = null; }
    if (this.ctx) { this.ctx.close().catch(() => {}); this.ctx = null; }
  }
}

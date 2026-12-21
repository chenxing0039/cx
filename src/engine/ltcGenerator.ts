// Real SMPTE LTC (Linear Timecode) Bi-Phase Mark Audio Synthesizer
// Outputs real 80-bit/frame LTC audio signal via Web Audio API for external lighting/audio desks.

export class LtcAudioGenerator {
  private ctx: AudioContext | null = null;
  private gainNode: GainNode | null = null;
  private timer: number | null = null;
  private running = false;
  private fps = 25;
  private currentSec = 3600;
  private currentFrame = 0;
  private polarity = 1;

  public start(fps = 25, startSec = 3600, gainDb = -6) {
    this.stop();
    this.fps = fps;
    this.currentSec = startSec;
    this.currentFrame = 0;
    this.ctx = new AudioContext({ sampleRate: 48000 });
    this.gainNode = this.ctx.createGain();
    this.gainNode.gain.value = Math.pow(10, gainDb / 20);
    this.gainNode.connect(this.ctx.destination);
    this.running = true;

    const frameMs = 1000 / this.fps;
    this.emitFrame();
    this.timer = window.setInterval(() => this.emitFrame(), frameMs);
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
  }

  public isRunning() {
    return this.running;
  }

  public getTimecodeString(): string {
    const s = Math.floor(this.currentSec);
    const h = String(Math.floor(s / 3600) % 24).padStart(2, '0');
    const m = String(Math.floor((s % 3600) / 60)).padStart(2, '0');
    const sec = String(s % 60).padStart(2, '0');
    const f = String(this.currentFrame).padStart(2, '0');
    return `${h}:${m}:${sec}:${f}`;
  }

  private encodeFrameBits(h: number, m: number, s: number, f: number): number[] {
    const bits = new Array<number>(80).fill(0);
    const setBCD = (offset: number, val: number, count: number) => {
      for (let i = 0; i < count; i++) bits[offset + i] = (val >> i) & 1;
    };
    setBCD(0, f % 10, 4);
    setBCD(8, Math.floor(f / 10), 2);
    setBCD(16, s % 10, 4);
    setBCD(24, Math.floor(s / 10), 3);
    setBCD(32, m % 10, 4);
    setBCD(40, Math.floor(m / 10), 3);
    setBCD(48, h % 10, 4);
    setBCD(56, Math.floor(h / 10), 2);
    // Sync word (bits 64..79): 0011 1111 1111 1101
    const sync = [0, 0, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 0, 1];
    for (let i = 0; i < 16; i++) bits[64 + i] = sync[i];
    return bits;
  }

  private emitFrame() {
    if (!this.running || !this.ctx || !this.gainNode) return;
    const totalSec = Math.floor(this.currentSec);
    const h = Math.floor(totalSec / 3600) % 24;
    const m = Math.floor((totalSec % 3600) / 60);
    const s = totalSec % 60;
    const bits = this.encodeFrameBits(h, m, s, this.currentFrame);

    const sampleRate = this.ctx.sampleRate;
    const samplesPerFrame = Math.floor(sampleRate / this.fps);
    const buffer = this.ctx.createBuffer(1, samplesPerFrame, sampleRate);
    const ch = buffer.getChannelData(0);
    const samplesPerBit = samplesPerFrame / 80;

    for (let b = 0; b < 80; b++) {
      this.polarity = -this.polarity;
      const start = Math.floor(b * samplesPerBit);
      const mid = Math.floor((b + 0.5) * samplesPerBit);
      const end = Math.min(samplesPerFrame, Math.floor((b + 1) * samplesPerBit));
      for (let i = start; i < mid; i++) ch[i] = this.polarity * 0.7;
      if (bits[b] === 1) this.polarity = -this.polarity;
      for (let i = mid; i < end; i++) ch[i] = this.polarity * 0.7;
    }

    const src = this.ctx.createBufferSource();
    src.buffer = buffer;
    src.connect(this.gainNode);
    src.start();

    this.currentFrame++;
    if (this.currentFrame >= Math.round(this.fps)) {
      this.currentFrame = 0;
      this.currentSec++;
    }
  }
}

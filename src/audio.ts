import type { OrinSoundType } from "./types";

interface OvertoneSpec {
  ratio: number;
  gain: number;
}

interface OrinVoiceSpec {
  baseFreq: number;
  detuneFreq: number | null;
  overtones: OvertoneSpec[];
  baseDecay: number;
  overtoneDecay: number;
  level: number;
}

type SpecKey = "inhale" | "exhale" | "hold" | "complete";

const ORIN_SPECS: Record<SpecKey, OrinVoiceSpec> = {
  inhale: {
    baseFreq: 528,
    detuneFreq: 529.5,
    overtones: [
      { ratio: 2.76, gain: 0.22 },
      { ratio: 5.4, gain: 0.06 },
    ],
    baseDecay: 4.2,
    overtoneDecay: 0.6,
    level: 1.0,
  },
  exhale: {
    baseFreq: 396,
    detuneFreq: 397.2,
    overtones: [
      { ratio: 2.76, gain: 0.22 },
      { ratio: 5.4, gain: 0.06 },
    ],
    baseDecay: 4.8,
    overtoneDecay: 0.8,
    level: 1.0,
  },
  hold: {
    baseFreq: 792,
    detuneFreq: null,
    overtones: [{ ratio: 2.76, gain: 0.22 }],
    baseDecay: 1.4,
    overtoneDecay: 0.15,
    level: 0.35,
  },
  complete: {
    baseFreq: 528,
    detuneFreq: 529.5,
    overtones: [
      { ratio: 2.76, gain: 0.22 },
      { ratio: 5.4, gain: 0.06 },
    ],
    baseDecay: 5.5,
    overtoneDecay: 0.7,
    level: 1.0,
  },
};

type WebkitWindow = Window & { webkitAudioContext?: typeof AudioContext };
type AudioSessionNavigator = Navigator & { audioSession?: { type: string } };

function createSilentWavUrl(): string {
  const sampleRate = 8000;
  const numSamples = 400; // 50ms silence (8-bit unsigned PCM)
  const buffer = new ArrayBuffer(44 + numSamples);
  const view = new DataView(buffer);

  const writeStr = (offset: number, s: string) => {
    for (let i = 0; i < s.length; i++) {
      view.setUint8(offset + i, s.charCodeAt(i));
    }
  };

  writeStr(0, "RIFF");
  view.setUint32(4, 36 + numSamples, true);
  writeStr(8, "WAVE");
  writeStr(12, "fmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true); // PCM
  view.setUint16(22, 1, true); // mono
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate, true);
  view.setUint16(32, 1, true);
  view.setUint16(34, 8, true); // 8-bit
  writeStr(36, "data");
  view.setUint32(40, numSamples, true);
  new Uint8Array(buffer, 44).fill(128); // 0x80 = silence in unsigned 8-bit PCM

  return URL.createObjectURL(new Blob([buffer], { type: "audio/wav" }));
}

export class OrinSynthesizer {
  private ctx: AudioContext | null = null;
  private masterGain: GainNode | null = null;
  private compressor: DynamicsCompressorNode | null = null;
  private silentAudio: HTMLAudioElement | null = null;
  private playbackUnlocked = false;

  public unlockPlaybackSession(): void {
    // iOS 17+ Safari: Web Audio を playback カテゴリへ切り替え（マナーモード中でも再生）
    try {
      const nav = navigator as AudioSessionNavigator;
      if (nav.audioSession && nav.audioSession.type !== "playback") {
        nav.audioSession.type = "playback";
      }
    } catch {
      // 非対応ブラウザでは無視
    }

    // フォールバック: ユーザー操作内で無音 <audio> を再生して iOS のオーディオセッションを昇格
    if (!this.playbackUnlocked) {
      try {
        if (!this.silentAudio) {
          this.silentAudio = new Audio(createSilentWavUrl());
          this.silentAudio.setAttribute("playsinline", "");
          this.silentAudio.preload = "auto";
        }
        const p = this.silentAudio.play();
        if (p) {
          p.then(() => {
            this.playbackUnlocked = true;
          }).catch(() => {
            // 自動再生ブロック時は次回のユーザー操作で再試行
          });
        }
      } catch {
        // 無視
      }
    }
  }

  public ensureContext(): AudioContext | null {
    this.unlockPlaybackSession();
    if (!this.ctx) {
      const AudioCtx = window.AudioContext || (window as WebkitWindow).webkitAudioContext;
      if (!AudioCtx) return null;

      this.ctx = new AudioCtx();
      this.masterGain = this.ctx.createGain();
      this.masterGain.gain.value = 0.35;

      this.compressor = this.ctx.createDynamicsCompressor();
      this.compressor.threshold.value = -12;
      this.compressor.knee.value = 12;
      this.compressor.ratio.value = 8;
      this.compressor.attack.value = 0.005;
      this.compressor.release.value = 0.25;

      this.masterGain.connect(this.compressor);
      this.compressor.connect(this.ctx.destination);
    }
    return this.ctx;
  }

  public async resumeIfNeeded(): Promise<AudioContext | null> {
    const ctx = this.ensureContext();
    if (!ctx) return null;
    if (ctx.state !== "running") {
      try {
        await ctx.resume();
      } catch {
        return null;
      }
    }
    return ctx;
  }

  public resumeOnVisibilityReturn(): void {
    this.playbackUnlocked = false;
    if (this.ctx && this.ctx.state !== "running") {
      this.ctx.resume().catch(() => {
        // ユーザー操作前の自動再開失敗は無視
      });
    }
  }

  public async play(type: OrinSoundType): Promise<void> {
    const ctx = await this.resumeIfNeeded();
    if (!ctx || !this.masterGain) return;

    const now = ctx.currentTime + 0.005;
    if (type === "complete") {
      this.scheduleStrike(ctx, this.masterGain, now, ORIN_SPECS.complete);
      this.scheduleStrike(ctx, this.masterGain, now + 1.4, ORIN_SPECS.complete);
      return;
    }

    const specKey: SpecKey = type === "holdIn" || type === "holdOut" ? "hold" : type;
    this.scheduleStrike(ctx, this.masterGain, now, ORIN_SPECS[specKey]);
  }

  private scheduleStrike(
    ctx: AudioContext,
    destination: AudioNode,
    startTime: number,
    spec: OrinVoiceSpec,
  ): void {
    const attackSec = 0.012;
    const partials: Array<{ freq: number; gain: number; decay: number }> = [];

    if (spec.detuneFreq !== null) {
      partials.push({ freq: spec.baseFreq, gain: 0.52 * spec.level, decay: spec.baseDecay });
      partials.push({ freq: spec.detuneFreq, gain: 0.48 * spec.level, decay: spec.baseDecay });
    } else {
      partials.push({ freq: spec.baseFreq, gain: 1.0 * spec.level, decay: spec.baseDecay });
    }

    for (const ot of spec.overtones) {
      partials.push({
        freq: spec.baseFreq * ot.ratio,
        gain: ot.gain * spec.level,
        decay: spec.overtoneDecay,
      });
    }

    for (const p of partials) {
      const osc = ctx.createOscillator();
      const gainNode = ctx.createGain();

      osc.type = "sine";
      osc.frequency.setValueAtTime(p.freq, startTime);

      const peak = Math.max(0.0002, p.gain);
      gainNode.gain.setValueAtTime(0.0001, startTime);
      gainNode.gain.linearRampToValueAtTime(peak, startTime + attackSec);
      gainNode.gain.exponentialRampToValueAtTime(0.0001, startTime + p.decay);

      osc.connect(gainNode);
      gainNode.connect(destination);

      osc.start(startTime);
      osc.stop(startTime + p.decay + 0.1);

      osc.onended = () => {
        try {
          osc.disconnect();
          gainNode.disconnect();
        } catch {
          // 既に切断済みなら無視
        }
      };
    }
  }
}

export type PhaseKey = "inhale" | "holdIn" | "exhale" | "holdOut";

export type TimerState = "idle" | "running" | "paused" | "completed";

export type PresetKey = "coherent" | "box" | "478";

export type OrinSoundType = PhaseKey | "complete";

export interface BreathPhase {
  key: PhaseKey;
  label: string;
  duration: number;
}

export interface CycleSettings {
  inhaleSec: number;
  holdInSec: number;
  exhaleSec: number;
  holdOutSec: number;
}

export interface SessionSettings {
  totalSec: number;
  finishCurrentCycle: boolean;
}

export interface FeedbackSettings {
  soundEnabled: boolean;
  vibrationEnabled: boolean;
  showRemainingSeconds: boolean;
}

export interface AppSettings {
  cycle: CycleSettings;
  session: SessionSettings;
  feedback: FeedbackSettings;
}

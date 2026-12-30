import type { AppSettings, BreathPhase, CycleSettings, PresetKey } from "./types";

export const STORAGE_KEY = "coherent_breath_settings_v1";

export const DEFAULT_SETTINGS: AppSettings = {
  cycle: {
    inhaleSec: 5,
    holdInSec: 0,
    exhaleSec: 5,
    holdOutSec: 0,
  },
  session: {
    totalSec: 300,
    finishCurrentCycle: true,
  },
  feedback: {
    soundEnabled: true,
    vibrationEnabled: false,
    showRemainingSeconds: true,
  },
};

export const PRESETS: Record<PresetKey, CycleSettings> = {
  coherent: { inhaleSec: 5, holdInSec: 0, exhaleSec: 5, holdOutSec: 0 },
  box: { inhaleSec: 5, holdInSec: 5, exhaleSec: 5, holdOutSec: 5 },
  478: { inhaleSec: 4, holdInSec: 7, exhaleSec: 8, holdOutSec: 0 },
};

export function clampInt(
  val: string | number | unknown,
  min: number,
  max: number,
  fallback: number,
): number {
  const n = typeof val === "number" ? Math.trunc(val) : Number.parseInt(String(val), 10);
  if (Number.isNaN(n)) return fallback;
  return Math.min(max, Math.max(min, n));
}

export function clampTotalSec(val: string | number | unknown, fallback: number): number {
  const n = typeof val === "number" ? Math.trunc(val) : Number.parseInt(String(val), 10);
  if (Number.isNaN(n)) return fallback;
  if (n <= 0) return 0;
  return Math.min(3600, Math.max(10, n));
}

function cloneDefaultSettings(): AppSettings {
  return {
    cycle: { ...DEFAULT_SETTINGS.cycle },
    session: { ...DEFAULT_SETTINGS.session },
    feedback: { ...DEFAULT_SETTINGS.feedback },
  };
}

export function loadSettings(): AppSettings {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return cloneDefaultSettings();
    const parsed = JSON.parse(raw) as Partial<{
      cycle: Partial<CycleSettings>;
      session: { totalSec?: unknown };
      feedback: Partial<AppSettings["feedback"]>;
    }>;

    return {
      cycle: {
        inhaleSec: clampInt(parsed?.cycle?.inhaleSec, 1, 60, DEFAULT_SETTINGS.cycle.inhaleSec),
        holdInSec: clampInt(parsed?.cycle?.holdInSec, 0, 60, DEFAULT_SETTINGS.cycle.holdInSec),
        exhaleSec: clampInt(parsed?.cycle?.exhaleSec, 1, 60, DEFAULT_SETTINGS.cycle.exhaleSec),
        holdOutSec: clampInt(parsed?.cycle?.holdOutSec, 0, 60, DEFAULT_SETTINGS.cycle.holdOutSec),
      },
      session: {
        totalSec: clampTotalSec(parsed?.session?.totalSec, DEFAULT_SETTINGS.session.totalSec),
        finishCurrentCycle: true,
      },
      feedback: {
        soundEnabled:
          typeof parsed?.feedback?.soundEnabled === "boolean"
            ? parsed.feedback.soundEnabled
            : DEFAULT_SETTINGS.feedback.soundEnabled,
        vibrationEnabled:
          typeof parsed?.feedback?.vibrationEnabled === "boolean"
            ? parsed.feedback.vibrationEnabled
            : DEFAULT_SETTINGS.feedback.vibrationEnabled,
        showRemainingSeconds:
          typeof parsed?.feedback?.showRemainingSeconds === "boolean"
            ? parsed.feedback.showRemainingSeconds
            : DEFAULT_SETTINGS.feedback.showRemainingSeconds,
      },
    };
  } catch {
    return cloneDefaultSettings();
  }
}

export function saveSettings(settings: AppSettings): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(settings));
  } catch {
    // プライベートブラウジング等の容量制限時は無視
  }
}

export function buildActivePhases(cycle: CycleSettings): BreathPhase[] {
  const list: BreathPhase[] = [{ key: "inhale", label: "吸う", duration: cycle.inhaleSec }];
  if (cycle.holdInSec > 0) {
    list.push({ key: "holdIn", label: "止める", duration: cycle.holdInSec });
  }
  list.push({ key: "exhale", label: "吐く", duration: cycle.exhaleSec });
  if (cycle.holdOutSec > 0) {
    list.push({ key: "holdOut", label: "止める", duration: cycle.holdOutSec });
  }
  return list;
}

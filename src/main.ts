import "./style.css";
import { OrinSynthesizer } from "./audio";
import {
  PRESETS,
  buildActivePhases,
  clampInt,
  clampTotalSec,
  loadSettings,
  saveSettings,
} from "./storage";
import type {
  AppSettings,
  BreathPhase,
  CycleSettings,
  OrinSoundType,
  PhaseKey,
  PresetKey,
  TimerState,
} from "./types";

const SCALE_MIN = 0.62;
const SCALE_MAX = 1.0;
const SCALE_IDLE = 0.68;

function getRequiredElement<T extends Element>(id: string): T {
  const el = document.getElementById(id);
  if (!el) {
    throw new Error(`Required DOM element not found: #${id}`);
  }
  return el as unknown as T;
}

// DOM 要素
const elSummaryText = getRequiredElement<HTMLSpanElement>("summary-text");
const elBreathHalo = getRequiredElement<HTMLDivElement>("breath-halo");
const elPhaseLabel = getRequiredElement<HTMLDivElement>("phase-label");
const elPhaseSeconds = getRequiredElement<HTMLDivElement>("phase-seconds");
const elSessionTime = getRequiredElement<HTMLDivElement>("session-time");

const btnOpenSettings = getRequiredElement<HTMLButtonElement>("btn-open-settings");
const btnOpenGuide = getRequiredElement<HTMLButtonElement>("btn-open-guide");
const btnMute = getRequiredElement<HTMLButtonElement>("btn-mute");
const iconSoundOn = getRequiredElement<SVGSVGElement>("icon-sound-on");
const iconSoundOff = getRequiredElement<SVGSVGElement>("icon-sound-off");
const btnMain = getRequiredElement<HTMLButtonElement>("btn-main");
const btnReset = getRequiredElement<HTMLButtonElement>("btn-reset");

const sheetSettings = getRequiredElement<HTMLDivElement>("sheet-settings");
const sheetGuide = getRequiredElement<HTMLDivElement>("sheet-guide");
const btnSettingsToGuide = getRequiredElement<HTMLButtonElement>("btn-settings-to-guide");
const btnTestOrin = getRequiredElement<HTMLButtonElement>("btn-test-orin");

const inputInhale = getRequiredElement<HTMLInputElement>("input-inhale");
const inputHoldIn = getRequiredElement<HTMLInputElement>("input-hold-in");
const inputExhale = getRequiredElement<HTMLInputElement>("input-exhale");
const inputHoldOut = getRequiredElement<HTMLInputElement>("input-hold-out");
const inputTotal = getRequiredElement<HTMLInputElement>("input-total");

const toggleSound = getRequiredElement<HTMLInputElement>("toggle-sound");
const toggleVibration = getRequiredElement<HTMLInputElement>("toggle-vibration");
const toggleRemaining = getRequiredElement<HTMLInputElement>("toggle-remaining");

const presetButtons = Array.from(document.querySelectorAll<HTMLButtonElement>("[data-preset]"));
const durationButtons = Array.from(document.querySelectorAll<HTMLButtonElement>("[data-duration]"));
const stepButtons = Array.from(document.querySelectorAll<HTMLButtonElement>("[data-step-target]"));
const closeSheetButtons = Array.from(
  document.querySelectorAll<HTMLButtonElement>("[data-close-sheet]"),
);

// アプリ状態
const orin = new OrinSynthesizer();
let settings: AppSettings = loadSettings();
let state: TimerState = "idle";
let phases: BreathPhase[] = buildActivePhases(settings.cycle);
let phaseIndex = 0;

// 絶対時刻ベース計測用
let sessionStartMs = 0;
let totalPausedMs = 0;
let phaseStartMs = 0;
let phasePausedMs = 0;
let pauseStartedMs: number | null = null;
let isFinishingLastCycle = false;
let rafId: number | null = null;

// Screen Wake Lock
let wakeLockSentinel: WakeLockSentinel | null = null;

// =========================================================
// サウンド・バイブレーション・Wake Lock
// =========================================================
function playOrin(type: OrinSoundType, force = false): void {
  if (!force && !settings.feedback.soundEnabled) return;
  void orin.play(type);
}

function triggerVibration(pattern: VibratePattern): void {
  if (!settings.feedback.vibrationEnabled) return;
  if (typeof navigator.vibrate === "function") {
    try {
      navigator.vibrate(pattern);
    } catch {
      // 非対応環境では無視
    }
  }
}

async function requestWakeLock(): Promise<void> {
  if (!("wakeLock" in navigator) || wakeLockSentinel) return;
  try {
    wakeLockSentinel = await navigator.wakeLock.request("screen");
    wakeLockSentinel.addEventListener("release", () => {
      wakeLockSentinel = null;
    });
  } catch {
    wakeLockSentinel = null;
  }
}

async function releaseWakeLock(): Promise<void> {
  if (!wakeLockSentinel) return;
  const sentinel = wakeLockSentinel;
  wakeLockSentinel = null;
  try {
    await sentinel.release();
  } catch {
    // 既に解放済みなら無視
  }
}

// =========================================================
// UI レンダリング
// =========================================================
function formatDurationMMSS(sec: number): string {
  const clamped = Math.max(0, Math.ceil(sec));
  const m = Math.floor(clamped / 60);
  const s = clamped % 60;
  return `${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
}

function setHaloScale(scale: number): void {
  elBreathHalo.style.transform = `scale(${scale.toFixed(4)})`;
}

function computeHaloScale(phaseKey: PhaseKey, progress: number): number {
  const p = Math.min(1, Math.max(0, progress));
  const eased = (1 - Math.cos(Math.PI * p)) / 2;
  switch (phaseKey) {
    case "inhale":
      return SCALE_MIN + (SCALE_MAX - SCALE_MIN) * eased;
    case "holdIn":
      return SCALE_MAX;
    case "exhale":
      return SCALE_MAX - (SCALE_MAX - SCALE_MIN) * eased;
    case "holdOut":
      return SCALE_MIN;
  }
}

function updateSummaryBadge(): void {
  const { inhaleSec, holdInSec, exhaleSec, holdOutSec } = settings.cycle;
  const parts = [`吸${inhaleSec}s`];
  if (holdInSec > 0) parts.push(`止${holdInSec}s`);
  parts.push(`吐${exhaleSec}s`);
  if (holdOutSec > 0) parts.push(`止${holdOutSec}s`);

  const totalLabel = settings.session.totalSec > 0 ? `全${settings.session.totalSec}s` : "無制限";
  elSummaryText.textContent = `${parts.join(" / ")} ・ ${totalLabel}`;
}

function updateMuteButtonUI(): void {
  const enabled = settings.feedback.soundEnabled;
  iconSoundOn.classList.toggle("hidden", !enabled);
  iconSoundOff.classList.toggle("hidden", enabled);
  btnMute.setAttribute("aria-pressed", String(!enabled));
  btnMute.setAttribute("aria-label", enabled ? "サウンドをミュートする" : "サウンドをオンにする");
}

function updateControlsUI(): void {
  if (state === "idle") {
    btnMain.textContent = "開始";
    btnReset.disabled = true;
    btnReset.classList.add("is-hidden-control");
  } else if (state === "running") {
    btnMain.textContent = "一時停止";
    btnReset.disabled = false;
    btnReset.classList.remove("is-hidden-control");
  } else if (state === "paused") {
    btnMain.textContent = "再開";
    btnReset.disabled = false;
    btnReset.classList.remove("is-hidden-control");
  } else {
    btnMain.textContent = "もう一度";
    btnReset.disabled = false;
    btnReset.classList.remove("is-hidden-control");
  }
}

function updateIdleDisplay(): void {
  setHaloScale(SCALE_IDLE);
  elPhaseLabel.textContent = "準備完了";
  elPhaseSeconds.textContent = "\u00A0";
  elPhaseSeconds.classList.add("is-muted");
  elSessionTime.textContent =
    settings.session.totalSec > 0
      ? `残り ${formatDurationMMSS(settings.session.totalSec)}`
      : "無制限モード";
}

function updateRunningDisplay(sessionElapsedSec: number, phaseElapsedSec: number): void {
  const currentPhase = phases[phaseIndex];
  const progress = phaseElapsedSec / currentPhase.duration;

  setHaloScale(computeHaloScale(currentPhase.key, progress));
  elPhaseLabel.textContent = currentPhase.label;

  if (settings.feedback.showRemainingSeconds) {
    const rem = Math.max(1, Math.ceil(currentPhase.duration - phaseElapsedSec));
    elPhaseSeconds.textContent = String(rem);
    elPhaseSeconds.classList.remove("is-muted");
  } else {
    elPhaseSeconds.textContent = "\u00A0";
    elPhaseSeconds.classList.add("is-muted");
  }

  if (settings.session.totalSec > 0) {
    if (isFinishingLastCycle) {
      elSessionTime.textContent = "最後の呼吸";
    } else {
      const remaining = Math.max(0, settings.session.totalSec - sessionElapsedSec);
      elSessionTime.textContent = `残り ${formatDurationMMSS(remaining)}`;
    }
  } else {
    elSessionTime.textContent = `経過 ${Math.floor(sessionElapsedSec)}秒`;
  }
}

function updatePausedDisplay(): void {
  elPhaseLabel.textContent = "一時停止中";
  if (!settings.feedback.showRemainingSeconds) {
    elPhaseSeconds.textContent = "\u00A0";
    elPhaseSeconds.classList.add("is-muted");
  } else {
    const now = pauseStartedMs ?? performance.now();
    const phaseElapsedSec = Math.max(0, (now - phaseStartMs - phasePausedMs) / 1000);
    const currentPhase = phases[phaseIndex];
    const rem = Math.max(1, Math.ceil(currentPhase.duration - phaseElapsedSec));
    elPhaseSeconds.textContent = String(rem);
    elPhaseSeconds.classList.remove("is-muted");
  }
}

function updateCompletedDisplay(): void {
  setHaloScale(SCALE_IDLE);
  elPhaseLabel.textContent = "完了";
  elPhaseSeconds.textContent = "\u00A0";
  elPhaseSeconds.classList.add("is-muted");
  elSessionTime.textContent =
    settings.session.totalSec > 0
      ? `完了 (${formatDurationMMSS(settings.session.totalSec)})`
      : "セッション完了";
}

function syncSettingsUI(): void {
  inputInhale.value = String(settings.cycle.inhaleSec);
  inputHoldIn.value = String(settings.cycle.holdInSec);
  inputExhale.value = String(settings.cycle.exhaleSec);
  inputHoldOut.value = String(settings.cycle.holdOutSec);
  inputTotal.value = String(settings.session.totalSec);

  toggleSound.checked = settings.feedback.soundEnabled;
  toggleVibration.checked = settings.feedback.vibrationEnabled;
  toggleRemaining.checked = settings.feedback.showRemainingSeconds;

  for (const btn of presetButtons) {
    const key = btn.dataset.preset as PresetKey | undefined;
    const p = key ? PRESETS[key] : undefined;
    const match =
      p !== undefined &&
      p.inhaleSec === settings.cycle.inhaleSec &&
      p.holdInSec === settings.cycle.holdInSec &&
      p.exhaleSec === settings.cycle.exhaleSec &&
      p.holdOutSec === settings.cycle.holdOutSec;
    btn.classList.toggle("is-active", match);
  }

  for (const btn of durationButtons) {
    const d = Number.parseInt(btn.dataset.duration ?? "", 10);
    btn.classList.toggle("is-active", d === settings.session.totalSec);
  }

  updateSummaryBadge();
  updateMuteButtonUI();
}

// =========================================================
// タイマー制御
// =========================================================
function cancelTick(): void {
  if (rafId !== null) {
    cancelAnimationFrame(rafId);
    rafId = null;
  }
}

function scheduleTick(): void {
  cancelTick();
  rafId = requestAnimationFrame(onTick);
}

function startSession(): void {
  orin.ensureContext();
  phases = buildActivePhases(settings.cycle);
  phaseIndex = 0;
  isFinishingLastCycle = false;

  const now = performance.now();
  sessionStartMs = now;
  totalPausedMs = 0;
  phaseStartMs = now;
  phasePausedMs = 0;
  pauseStartedMs = null;

  state = "running";
  updateControlsUI();
  void requestWakeLock();

  const firstPhase = phases[0];
  playOrin(firstPhase.key);
  triggerVibration(40);
  updateRunningDisplay(0, 0);

  scheduleTick();
}

function pauseSession(): void {
  if (state !== "running") return;
  cancelTick();
  pauseStartedMs = performance.now();
  state = "paused";
  void releaseWakeLock();
  updateControlsUI();
  updatePausedDisplay();
}

function resumeSession(): void {
  if (state !== "paused") return;
  orin.ensureContext();
  const now = performance.now();
  if (pauseStartedMs !== null) {
    const pausedDelta = now - pauseStartedMs;
    totalPausedMs += pausedDelta;
    phasePausedMs += pausedDelta;
    pauseStartedMs = null;
  }

  state = "running";
  updateControlsUI();
  void requestWakeLock();
  scheduleTick();
}

function resetSession(): void {
  cancelTick();
  pauseStartedMs = null;
  isFinishingLastCycle = false;
  phaseIndex = 0;
  phases = buildActivePhases(settings.cycle);
  state = "idle";
  void releaseWakeLock();
  updateControlsUI();
  updateIdleDisplay();
}

function completeSession(): void {
  cancelTick();
  pauseStartedMs = null;
  state = "completed";
  void releaseWakeLock();
  updateControlsUI();
  updateCompletedDisplay();
  playOrin("complete");
  triggerVibration([60, 80, 120]);
}

function onTick(): void {
  if (state !== "running") return;

  const now = performance.now();
  const sessionElapsedSec = Math.max(0, (now - sessionStartMs - totalPausedMs) / 1000);
  let phaseElapsedSec = Math.max(0, (now - phaseStartMs - phasePausedMs) / 1000);

  if (settings.session.totalSec > 0 && sessionElapsedSec >= settings.session.totalSec) {
    isFinishingLastCycle = true;
  }

  const currentPhase = phases[phaseIndex];
  if (phaseElapsedSec >= currentPhase.duration) {
    const nextIndex = (phaseIndex + 1) % phases.length;

    if (nextIndex === 0 && isFinishingLastCycle) {
      completeSession();
      return;
    }

    const idealNextStart = phaseStartMs + currentPhase.duration * 1000 + phasePausedMs;
    const nextPhase = phases[nextIndex];
    phaseIndex = nextIndex;
    phasePausedMs = 0;
    phaseStartMs = now - idealNextStart < nextPhase.duration * 1000 ? idealNextStart : now;

    phaseElapsedSec = Math.max(0, (now - phaseStartMs) / 1000);
    playOrin(nextPhase.key);
    triggerVibration(40);
  }

  updateRunningDisplay(sessionElapsedSec, phaseElapsedSec);
  rafId = requestAnimationFrame(onTick);
}

// =========================================================
// 設定変更ハンドラ（構造変更 vs フィードバック変更の分離）
// =========================================================
function applyStructuralChange(): void {
  phases = buildActivePhases(settings.cycle);
  saveSettings(settings);
  syncSettingsUI();

  if (state === "paused" || state === "completed") {
    resetSession();
  } else if (state === "idle") {
    updateIdleDisplay();
  }
}

function applyFeedbackChange(): void {
  saveSettings(settings);
  syncSettingsUI();

  if (state === "paused") {
    updatePausedDisplay();
  }
}

// =========================================================
// ボトムシート制御
// =========================================================
function openSheet(sheetEl: HTMLElement): void {
  if (sheetEl === sheetSettings && state === "running") {
    pauseSession();
  }
  sheetEl.classList.add("is-open");
  sheetEl.setAttribute("aria-hidden", "false");
}

function closeSheet(sheetEl: HTMLElement): void {
  sheetEl.classList.remove("is-open");
  sheetEl.setAttribute("aria-hidden", "true");
}

// =========================================================
// イベントリスナー登録
// =========================================================
btnMain.addEventListener("click", () => {
  if (state === "idle" || state === "completed") {
    startSession();
  } else if (state === "running") {
    pauseSession();
  } else {
    resumeSession();
  }
});

btnReset.addEventListener("click", () => {
  if (state !== "idle") {
    resetSession();
  }
});

btnMute.addEventListener("click", () => {
  settings.feedback.soundEnabled = !settings.feedback.soundEnabled;
  applyFeedbackChange();
});

btnOpenSettings.addEventListener("click", () => {
  syncSettingsUI();
  openSheet(sheetSettings);
});

btnOpenGuide.addEventListener("click", () => {
  openSheet(sheetGuide);
});

btnSettingsToGuide.addEventListener("click", () => {
  closeSheet(sheetSettings);
  openSheet(sheetGuide);
});

for (const btn of closeSheetButtons) {
  btn.addEventListener("click", () => {
    const targetId = btn.dataset.closeSheet;
    if (!targetId) return;
    const target = document.getElementById(targetId);
    if (target) closeSheet(target);
  });
}

for (const backdrop of [sheetSettings, sheetGuide]) {
  backdrop.addEventListener("click", (e: MouseEvent) => {
    if (e.target === backdrop) {
      closeSheet(backdrop);
    }
  });
}

document.addEventListener("keydown", (e: KeyboardEvent) => {
  if (e.key === "Escape") {
    closeSheet(sheetSettings);
    closeSheet(sheetGuide);
  }
});

for (const btn of presetButtons) {
  btn.addEventListener("click", () => {
    const key = btn.dataset.preset as PresetKey | undefined;
    if (!key || !(key in PRESETS)) return;
    settings.cycle = { ...PRESETS[key] };
    applyStructuralChange();
  });
}

function bindCycleInput(
  inputEl: HTMLInputElement,
  key: keyof CycleSettings,
  min: number,
  max: number,
): void {
  inputEl.addEventListener("change", () => {
    settings.cycle[key] = clampInt(inputEl.value, min, max, settings.cycle[key]);
    applyStructuralChange();
  });
}

bindCycleInput(inputInhale, "inhaleSec", 1, 60);
bindCycleInput(inputHoldIn, "holdInSec", 0, 60);
bindCycleInput(inputExhale, "exhaleSec", 1, 60);
bindCycleInput(inputHoldOut, "holdOutSec", 0, 60);

inputTotal.addEventListener("change", () => {
  settings.session.totalSec = clampTotalSec(inputTotal.value, settings.session.totalSec);
  applyStructuralChange();
});

for (const btn of stepButtons) {
  btn.addEventListener("click", () => {
    const targetId = btn.dataset.stepTarget;
    const delta = Number.parseInt(btn.dataset.stepDelta ?? "0", 10);

    if (targetId === "input-inhale") {
      settings.cycle.inhaleSec = clampInt(settings.cycle.inhaleSec + delta, 1, 60, 5);
    } else if (targetId === "input-hold-in") {
      settings.cycle.holdInSec = clampInt(settings.cycle.holdInSec + delta, 0, 60, 0);
    } else if (targetId === "input-exhale") {
      settings.cycle.exhaleSec = clampInt(settings.cycle.exhaleSec + delta, 1, 60, 5);
    } else if (targetId === "input-hold-out") {
      settings.cycle.holdOutSec = clampInt(settings.cycle.holdOutSec + delta, 0, 60, 0);
    } else if (targetId === "input-total") {
      const current = settings.session.totalSec;
      if (current === 0 && delta > 0) {
        settings.session.totalSec = 10;
      } else if (current <= 10 && delta < 0) {
        settings.session.totalSec = 0;
      } else {
        settings.session.totalSec = clampTotalSec(current + delta, 300);
      }
    }
    applyStructuralChange();
  });
}

for (const btn of durationButtons) {
  btn.addEventListener("click", () => {
    const sec = Number.parseInt(btn.dataset.duration ?? "", 10);
    settings.session.totalSec = clampTotalSec(sec, 300);
    applyStructuralChange();
  });
}

toggleSound.addEventListener("change", () => {
  settings.feedback.soundEnabled = toggleSound.checked;
  applyFeedbackChange();
});

toggleVibration.addEventListener("change", () => {
  settings.feedback.vibrationEnabled = toggleVibration.checked;
  applyFeedbackChange();
});

toggleRemaining.addEventListener("change", () => {
  settings.feedback.showRemainingSeconds = toggleRemaining.checked;
  applyFeedbackChange();
});

btnTestOrin.addEventListener("click", () => {
  playOrin("inhale", true);
});

document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "hidden") {
    if (state === "running") {
      pauseSession();
    }
  } else if (document.visibilityState === "visible") {
    orin.resumeOnVisibilityReturn();
  }
});

window.addEventListener("load", () => {
  if ("serviceWorker" in navigator) {
    navigator.serviceWorker.register("./sw.js").catch(() => {
      // file:// や非対応環境では無視
    });
  }
});

// 初期描画
syncSettingsUI();
updateControlsUI();
updateIdleDisplay();

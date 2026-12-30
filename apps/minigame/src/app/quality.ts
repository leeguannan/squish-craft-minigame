/** Two explicit runtime tiers from the M1 architect adjudication. */
export type QualityTier = 'high' | 'medium';

export interface QualityProfile {
  readonly tier: QualityTier;
  readonly columns: number;
  readonly rows: number;
  /** Preallocated instanced capacity. Active count still comes from the manifest, capped here. */
  readonly particleCapacity: number;
  readonly maxRenderDpr: number;
}

export const QUALITY_PROFILES: Readonly<Record<QualityTier, QualityProfile>> = Object.freeze({
  high: Object.freeze({ tier: 'high', columns: 48, rows: 48, particleCapacity: 180, maxRenderDpr: 1.5 }),
  medium: Object.freeze({ tier: 'medium', columns: 36, rows: 36, particleCapacity: 90, maxRenderDpr: 1.5 }),
});

export const AUTO_DOWNGRADE_FPS = 48;
export const AUTO_DOWNGRADE_WINDOW_MS = 3000;

export function renderDprFor(devicePixelRatio: number, profile: QualityProfile = QUALITY_PROFILES.high): number {
  const finite = Number.isFinite(devicePixelRatio) && devicePixelRatio > 0 ? devicePixelRatio : 1;
  return Math.max(1, Math.min(finite, profile.maxRenderDpr));
}

export function activeParticleCount(declaredCount: number, profile: QualityProfile): number {
  return Math.max(0, Math.min(Math.floor(declaredCount), profile.particleCapacity));
}

/** Wall-clock hysteresis: only an uninterrupted three seconds below 48 FPS downgrades. */
export class SlowFrameGovernor {
  private accumulatedSlowMs = 0;
  readonly thresholdFps: number;
  readonly requiredMs: number;

  constructor(thresholdFps: number = AUTO_DOWNGRADE_FPS, requiredMs: number = AUTO_DOWNGRADE_WINDOW_MS) {
    this.thresholdFps = thresholdFps;
    this.requiredMs = requiredMs;
  }

  pushWindow(measuredFps: number, windowMs: number): boolean {
    if (!Number.isFinite(measuredFps) || measuredFps >= this.thresholdFps) {
      this.accumulatedSlowMs = 0;
      return false;
    }
    if (Number.isFinite(windowMs) && windowMs > 0) this.accumulatedSlowMs += windowMs;
    if (this.accumulatedSlowMs >= this.requiredMs) {
      this.accumulatedSlowMs = 0;
      return true;
    }
    return false;
  }

  reset(): void {
    this.accumulatedSlowMs = 0;
  }
}

/* --------------------------- M4 adaptive render DPR ----------------------- */

/** Discrete render-scale ladder. Only downward steps are ever allowed. */
export const RENDER_SCALE_STEPS = Object.freeze([1, 0.85, 0.7] as const);

/** Minimum number of FPS statistics windows between two render-scale steps. */
export const RENDER_SCALE_COOLDOWN_WINDOWS = 2;

/** Hard floor for the effective DPR, independent of scale and device. */
export const MIN_EFFECTIVE_DPR = 0.7;

export interface AdaptiveRenderScaleConfig {
  /** Stage 2 is opt-in only; production keeps it off until device data justifies enabling. */
  readonly enabled: boolean;
  /** Number of FPS statistics windows that must pass between two scale steps. */
  readonly cooldownWindows: number;
}

export const DEFAULT_ADAPTIVE_RENDER_SCALE_CONFIG: Readonly<AdaptiveRenderScaleConfig> = Object.freeze({
  enabled: false,
  cooldownWindows: RENDER_SCALE_COOLDOWN_WINDOWS,
});

export function clampRenderScale(renderScale: number): number {
  if (!Number.isFinite(renderScale)) return 1;
  const floor = RENDER_SCALE_STEPS[RENDER_SCALE_STEPS.length - 1]!;
  return Math.min(1, Math.max(floor, renderScale));
}

/**
 * Pure effective-DPR decision: base DPR is clamped to [1, profile.maxRenderDpr]
 * exactly as before; the optional render scale is clamped to [0.7, 1] and the
 * product is clamped again to [0.7, profile.maxRenderDpr] so no caller can
 * push the drawing buffer below the floor or above the tier ceiling.
 */
export function effectiveDpr(
  devicePixelRatio: number,
  renderScale = 1,
  profile: QualityProfile = QUALITY_PROFILES.high,
): number {
  const finite = Number.isFinite(devicePixelRatio) && devicePixelRatio > 0 ? devicePixelRatio : 1;
  const base = Math.max(1, Math.min(finite, profile.maxRenderDpr));
  const scale = clampRenderScale(renderScale);
  return Math.max(MIN_EFFECTIVE_DPR, Math.min(profile.maxRenderDpr, base * scale));
}

export interface RenderScaleStepInput {
  readonly currentIndex: number;
  readonly slowTriggered: boolean;
  readonly windowsSinceLastStep: number;
  readonly cooldownWindows?: number;
}

export interface RenderScaleStepDecision {
  readonly index: number;
  readonly stepped: boolean;
  readonly atMinimum: boolean;
}

/**
 * Pure downward-only render-scale step. A step requires a slow-window trigger,
 * a remaining lower rung, and at least `cooldownWindows` (clamped >= 2)
 * statistics windows since the previous step. There is deliberately no upward
 * branch: noisy FPS recovery never raises resolution mid-session.
 */
export function nextRenderScaleIndex(input: RenderScaleStepInput): RenderScaleStepDecision {
  const last = RENDER_SCALE_STEPS.length - 1;
  const current = Number.isFinite(input.currentIndex)
    ? Math.max(0, Math.min(last, Math.floor(input.currentIndex)))
    : 0;
  const cooldown = Math.max(2, Math.floor(input.cooldownWindows ?? RENDER_SCALE_COOLDOWN_WINDOWS));
  const windows = Number.isFinite(input.windowsSinceLastStep) ? input.windowsSinceLastStep : 0;
  const atMinimum = current >= last;
  if (!input.slowTriggered || atMinimum || windows < cooldown) {
    return { index: current, stepped: false, atMinimum };
  }
  return { index: current + 1, stepped: true, atMinimum: current + 1 >= last };
}

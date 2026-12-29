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

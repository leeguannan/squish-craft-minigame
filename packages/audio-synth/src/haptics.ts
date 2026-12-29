/**
 * Pure haptic routing and per-strength cooldown gate.
 *
 * Gameplay events map to a strength; the gate protects the motor and the
 * calibrated cooldown budget so a shard burst cannot turn vibration into a
 * constant buzz. The backend calls IPlatformBridge.vibrateShort only when
 * admit() returns true.
 */

import { hapticCooldownMs, type HapticStrength } from './index';

export type HapticEventKind = 'crustCrack' | 'repinchReset' | 'strongPress';

export const HAPTIC_STRENGTH_BY_EVENT: Readonly<Record<HapticEventKind, HapticStrength>> = Object.freeze({
  crustCrack: 'light',
  repinchReset: 'medium',
  strongPress: 'heavy',
});

export const HAPTIC_EVENT_KINDS: readonly HapticEventKind[] = Object.freeze([
  'crustCrack',
  'repinchReset',
  'strongPress',
]);

/** Cooldown table keeps one timestamp per strength; no allocation per call. */
export class HapticGate {
  private readonly lastMs: { light: number; medium: number; heavy: number } = {
    light: -Infinity,
    medium: -Infinity,
    heavy: -Infinity,
  };
  totalAdmitted = 0;
  totalSuppressed = 0;

  admit(strength: HapticStrength, nowMs: number): boolean {
    if (!Number.isFinite(nowMs)) return false;
    const last = this.lastMs[strength];
    if (nowMs - last < hapticCooldownMs(strength)) {
      this.totalSuppressed++;
      return false;
    }
    this.lastMs[strength] = nowMs;
    this.totalAdmitted++;
    return true;
  }

  lastTriggerMs(strength: HapticStrength): number {
    return this.lastMs[strength];
  }

  reset(): void {
    this.lastMs.light = -Infinity;
    this.lastMs.medium = -Infinity;
    this.lastMs.heavy = -Infinity;
    this.totalAdmitted = 0;
    this.totalSuppressed = 0;
  }
}

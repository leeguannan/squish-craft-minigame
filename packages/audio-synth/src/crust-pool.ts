/**
 * Pure admission + voice-description pool for the crust fracture sounds.
 *
 * One pool owns at most six reserved voices and enforces the calibrated 35 ms
 * minimum re-trigger interval. Each admitted request fills a single reused
 * CrustVoiceSpec so the audio backend can copy frequencies/gains to its graph
 * without allocating. The small seeded variation per voice keeps repeated
 * shard fractures from sounding like a machine-gun click.
 */

import { AUDIO_SYNTH_CALIBRATION, canAdmitCrustVoice, type CrustVoiceRequest } from './index';
import type { CrustSynthProfile } from './profiles';

export interface CrustVoiceSpec {
  slot: number;
  centerHz: number;
  q: number;
  decayMs: number;
  bodyHz: number;
  bodyGain: number;
  gain: number;
  /** Stereo pan in [-1, 1]. */
  pan: number;
  /** Reservation length of this voice in ms. */
  holdMs: number;
}

const PAN_WIDTH = 0.65;

function clamp(value: number, min: number, max: number): number {
  return value < min ? min : value > max ? max : value;
}

function clamp01(value: number): number {
  return clamp(value, 0, 1);
}

function finite(value: number, fallback: number): number {
  return Number.isFinite(value) ? value : fallback;
}

/** Small deterministic PRNG (mulberry32); no Math.random so tests are repeatable. */
function mulberry32(state: number): number {
  let t = (state + 0x6d2b79f5) | 0;
  t = Math.imul(t ^ (t >>> 15), t | 1);
  t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
}

export class CrustVoicePool {
  readonly maxVoices: number;
  readonly activeLimitMs: number = AUDIO_SYNTH_CALIBRATION.crustPoolMinIntervalMs;
  /** Reused spec for the most recently admitted voice. */
  readonly spec: CrustVoiceSpec = {
    slot: -1,
    centerHz: 2400,
    q: 1.2,
    decayMs: 54,
    bodyHz: 340,
    bodyGain: 0.46,
    gain: 0,
    pan: 0,
    holdMs: 240,
  };
  totalAdmitted = 0;
  totalRejected = 0;

  private readonly busyUntil: Float64Array;
  private rngState: number;
  private lastTriggerMsValue = -Infinity;

  constructor(maxVoices: number = AUDIO_SYNTH_CALIBRATION.crustPoolMaxVoices, seed = 0x51c7c0de) {
    this.maxVoices = clamp(Math.floor(maxVoices), 1, 32);
    this.busyUntil = new Float64Array(this.maxVoices);
    this.busyUntil.fill(-Infinity);
    this.rngState = seed | 0;
  }

  get lastTriggerMs(): number {
    return this.lastTriggerMsValue;
  }

  /** Voices whose reservation still covers nowMs. */
  activeVoicesAt(nowMs: number): number {
    let active = 0;
    for (let i = 0; i < this.maxVoices; i++) {
      if (this.busyUntil[i]! > nowMs) active++;
    }
    return active;
  }

  /**
   * Try to admit one fracture voice. On success the spec is filled and the
   * reserved slot is held until trigger + holdMs; on failure the pool and the
   * request diagnostics increment and spec stays untouched.
   */
  tryAdmit(request: CrustVoiceRequest, profile: CrustSynthProfile): boolean {
    const nowMs = finite(request.timeMs, 0);
    const active = this.activeVoicesAt(nowMs);
    if (!canAdmitCrustVoice(active, this.lastTriggerMsValue, nowMs)) {
      this.totalRejected++;
      return false;
    }
    // Last-interval check already bounds the interval; guard a non-monotonic clock
    // so a host that restarts time cannot fire a burst at most six times in a row.
    let slot = -1;
    for (let i = 0; i < this.maxVoices; i++) {
      if (this.busyUntil[i]! <= nowMs) {
        slot = i;
        break;
      }
    }
    if (slot < 0) {
      this.totalRejected++;
      return false;
    }
    const intensity = clamp01(finite(request.intensity, 0.6));
    const pitchVariation = 1 + (mulberry32(this.rngState++) - 0.5) * 0.16;
    const decayVariation = 0.85 + 0.3 * mulberry32(this.rngState++);
    const gainVariation = 0.85 + 0.3 * mulberry32(this.rngState++);
    const bodyVariation = 0.9 + 0.2 * mulberry32(this.rngState++);
    const panVariation = (mulberry32(this.rngState++) - 0.5) * 0.08;
    const decayMs = Math.max(12, profile.decayMs * decayVariation);
    const holdMs = Math.max(
      profile.holdMs,
      AUDIO_SYNTH_CALIBRATION.crustVoiceAttackMs + decayMs + AUDIO_SYNTH_CALIBRATION.crustVoiceReleaseMs + 40,
    );
    const spec = this.spec;
    spec.slot = slot;
    spec.centerHz = profile.centerHz * pitchVariation;
    spec.q = profile.q;
    spec.decayMs = decayMs;
    spec.bodyHz = profile.bodyHz * pitchVariation;
    spec.bodyGain = profile.bodyGain * bodyVariation;
    spec.gain = profile.gain * (0.45 + 0.55 * intensity) * gainVariation;
    spec.pan = clamp((clamp01(finite(request.pan, 0.5)) * 2 - 1) * PAN_WIDTH + panVariation, -1, 1);
    spec.holdMs = holdMs;
    this.busyUntil[slot] = nowMs + holdMs;
    this.lastTriggerMsValue = nowMs;
    this.totalAdmitted++;
    return true;
  }

  reset(): void {
    this.busyUntil.fill(-Infinity);
    this.lastTriggerMsValue = -Infinity;
    this.spec.slot = -1;
    this.spec.gain = 0;
    this.totalAdmitted = 0;
    this.totalRejected = 0;
  }
}

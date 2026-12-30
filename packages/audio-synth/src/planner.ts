/**
 * Pure per-tick synthesis planner. It turns physical-rate inputs and the
 * manifest's acoustic tokens into a stable, preallocated SynthPlan; the
 * platform backend only copies those numbers onto its audio graph. Keeping
 * this logic pure makes the "audio is driven by physics" rule testable in
 * Node without any host object.
 */

import type { AudioCalibration, AudioRateFrame } from './index';
import {
  AUDIO_SYNTH_CALIBRATION,
  AUDIO_SYNTH_CALIBRATION_SILKY,
  bagFilterCutoffHzWith,
  bagGainForSpeedWith,
  bagPlaybackRateForSpeedWith,
  bagStillEnvelopeWith,
} from './index';
import {
  resolveBagProfile,
  resolveCoreProfile,
  resolveCrustProfile,
  softenBagProfile,
  softenCoreProfile,
  softenCrustProfile,
  type BagSynthProfile,
  type CoreSynthProfile,
  type CrustSynthProfile,
  type SkuFeelLike,
} from './profiles';

/** Physical-rate frame with the extra feel channels the core channel needs. */
export interface AcousticFrame extends AudioRateFrame {
  /** Core mix degree in [0, 1] (colorMixRate-weighted fill homogenisation). */
  readonly coreMix: number;
  /** Normalised squeeze / knead rate in [0, 1] (finger speed and core shear). */
  readonly squeezeRate: number;
  /** Normalised pinch distance velocity in [0, 1]. */
  readonly pinchSpeed: number;
  /** Normalised pinch stretch amount in [0, 1]. */
  readonly pinchAmount: number;
  /** Normalised overall crush / pressure in [0, 1]. */
  readonly crush: number;
}

/** Mutable plan owned by the planner; never reallocated per frame. */
export interface SynthPlan {
  bagGain: number;
  bagCutoffHz: number;
  bagQ: number;
  bagRate: number;
  bagAirGain: number;
  coreGain: number;
  coreLowpassHz: number;
  coreResonanceHz: number;
  coreQ: number;
  coreWetGain: number;
  coreBubbleHz: number;
  /** Normalized motion energy written by the planner each update. */
  motion: number;
  coreMix: number;
  squeeze: number;
  pinch: number;
  bubblesPending: number;
}

function clamp(value: number, min: number, max: number): number {
  return value < min ? min : value > max ? max : value;
}

function clamp01(value: number): number {
  return clamp(value, 0, 1);
}

function smoothstep(edge0: number, edge1: number, value: number): number {
  const t = clamp((value - edge0) / (edge1 - edge0), 0, 1);
  return t * t * (3 - 2 * t);
}

function finite(value: number, fallback: number): number {
  return Number.isFinite(value) ? value : fallback;
}

/** Core gain response: silent under a low squeeze, smooth rise to the calibrated max. */
export function coreGainForDrive(drive: number): number {
  return smoothstep(0.03, 0.62, clamp01(drive)) * AUDIO_SYNTH_CALIBRATION.coreGain.maxGain;
}

/** Core channel fades out over 240 ms once the bag has been still for 260 ms. */
export function coreStillFade(stillMs: number): number {
  if (stillMs <= 260) return 1;
  if (stillMs >= 500) return 0;
  return 1 - (stillMs - 260) / 240;
}

const CORE_MIX_SMOOTHING_SEC = 0.18;
const PINCH_SMOOTHING_SEC = 0.06;
const MAX_BUBBLES_PER_TICK = 4;

export class SynthesisPlanner {
  readonly calibration: AudioCalibration;
  readonly bagProfile: BagSynthProfile;
  readonly crustProfile: CrustSynthProfile;
  readonly coreProfile: CoreSynthProfile;
  readonly plan: SynthPlan = {
    bagGain: 0,
    bagCutoffHz: 1800,
    bagQ: 1,
    bagRate: 0.88,
    bagAirGain: 0,
    coreGain: 0,
    coreLowpassHz: 420,
    coreResonanceHz: 240,
    coreQ: 2,
    coreWetGain: 0,
    coreBubbleHz: 0,
    motion: 0,
    coreMix: 0,
    squeeze: 0,
    pinch: 0,
    bubblesPending: 0,
  };

  private coreMixSmooth = 0;
  private squeezeSmooth = 0;
  private pinchSmooth = 0;
  private bubblePhase = 0;

  constructor(
    bagToken: string | undefined,
    crustToken: string | null | undefined,
    coreToken: string | undefined,
    feel?: SkuFeelLike,
    calibration: AudioCalibration = AUDIO_SYNTH_CALIBRATION_SILKY,
  ) {
    this.calibration = calibration;
    const silky = calibration === AUDIO_SYNTH_CALIBRATION_SILKY;
    const bag = resolveBagProfile(bagToken, feel);
    const crust = resolveCrustProfile(crustToken, feel);
    const core = resolveCoreProfile(coreToken, feel);
    this.bagProfile = silky ? softenBagProfile(bag) : bag;
    this.crustProfile = silky ? softenCrustProfile(crust) : crust;
    this.coreProfile = silky ? softenCoreProfile(core) : core;
  }

  reset(): void {
    this.coreMixSmooth = 0;
    this.squeezeSmooth = 0;
    this.pinchSmooth = 0;
    this.bubblePhase = 0;
    this.plan.bagGain = 0;
    this.plan.bagAirGain = 0;
    this.plan.coreGain = 0;
    this.plan.coreWetGain = 0;
    this.plan.motion = 0;
    this.plan.coreMix = 0;
    this.plan.squeeze = 0;
    this.plan.pinch = 0;
    this.plan.bubblesPending = 0;
  }

  /**
   * Advance the acoustic state by dtMs and return the same plan object every
   * call. No allocation happens here, so it is safe inside the frame loop.
   */
  update(frame: AcousticFrame, dtMs: number): SynthPlan {
    const plan = this.plan;
    const dt = clamp(finite(dtMs, 0), 0, 100) / 1000;
    const silent = frame.silent === true;

    // ---- Bag film: touch speed + film strain drive band-pass noise ----------
    const speed = clamp01(Math.max(finite(frame.pointerSpeed, 0), finite(frame.bagStrainRate, 0)));
    plan.motion = speed;
    const stillEnvelope = bagStillEnvelopeWith(finite(frame.stillMs, 0), this.calibration);
    const bagActive = silent ? 0 : stillEnvelope;
    const silky = this.calibration === AUDIO_SYNTH_CALIBRATION_SILKY;
    plan.bagGain = bagGainForSpeedWith(speed, this.calibration) * bagActive * this.bagProfile.gainScale;
    const cutoffMin = silky ? this.calibration.bagFilterHz.min : 900;
    const cutoffMax = silky ? this.calibration.bagFilterHz.max : 7200;
    plan.bagCutoffHz = clamp(bagFilterCutoffHzWith(speed, this.calibration) * this.bagProfile.brightness, cutoffMin, cutoffMax);
    plan.bagQ = this.bagProfile.q;
    plan.bagRate = bagPlaybackRateForSpeedWith(speed, this.calibration) * this.bagProfile.rateScale;
    plan.bagAirGain = plan.bagGain * this.bagProfile.air;

    // ---- Core: mix degree, squeeze rate, pinch and rebound ------------------
    if (dt > 0) {
      const mixAlpha = 1 - Math.exp(-dt / CORE_MIX_SMOOTHING_SEC);
      this.coreMixSmooth += (clamp01(finite(frame.coreMix, 0)) - this.coreMixSmooth) * mixAlpha;
      const pinchAlpha = 1 - Math.exp(-dt / PINCH_SMOOTHING_SEC);
      this.pinchSmooth += (clamp01(finite(frame.pinchSpeed, 0) + finite(frame.pinchAmount, 0) * 0.5) - this.pinchSmooth) * pinchAlpha;
    }
    const driveRaw = clamp01(
      Math.max(
        finite(frame.coreShearEnergy, 0) * 1.35,
        finite(frame.squeezeRate, 0),
        finite(frame.pinchSpeed, 0) * 0.9,
        finite(frame.pinchAmount, 0) * 0.5,
        finite(frame.crush, 0) * 0.45,
      ) + clamp01(finite(frame.reboundVelocity, 0)) * 0.8,
    );
    if (dt > 0) {
      const tau = driveRaw > this.squeezeSmooth
        ? this.calibration.coreGain.smoothingMs / 1000
        : this.coreProfile.releaseMs / 1000;
      const alpha = 1 - Math.exp(-dt / Math.max(tau, 0.001));
      this.squeezeSmooth += (driveRaw - this.squeezeSmooth) * alpha;
    }
    const stillFade = coreStillFade(finite(frame.stillMs, 0));
    const coreActive = silent ? 0 : stillFade;
    const mixTone = 0.62 + 0.38 * smoothstep(0, 0.85, this.coreMixSmooth);
    const core = this.coreProfile;
    const coreDrive = smoothstep(0.03, 0.62, clamp01(this.squeezeSmooth)) * this.calibration.coreGain.maxGain;
    plan.coreGain = coreDrive * core.gainScale * mixTone * (1 + 0.22 * this.pinchSmooth) * coreActive;
    plan.coreLowpassHz = clamp(core.lowpassHz * (0.72 + 0.55 * this.squeezeSmooth), 160, 3600);
    plan.coreResonanceHz = clamp(
      core.resonanceHz * (0.78 + 0.42 * this.coreMixSmooth) * (0.86 + 0.3 * this.squeezeSmooth),
      160,
      2400,
    );
    plan.coreQ = core.q * (0.8 + 0.4 * this.squeezeSmooth);
    plan.coreWetGain = plan.coreGain * core.wet;
    plan.coreMix = this.coreMixSmooth;
    plan.squeeze = this.squeezeSmooth;
    plan.pinch = this.pinchSmooth;

    // ---- Squelch bubbles: low-rate pulses that only fire under real squeeze -
    const bubbleActive = !silent && stillFade > 0 && this.squeezeSmooth > 0.12;
    const bubbleHzRaw = core.bubbleRateHz * (0.3 + 0.9 * this.squeezeSmooth) * (0.7 + 0.5 * this.coreMixSmooth) * (1 + 0.4 * this.pinchSmooth);
    // Silky keeps squelch bubbles in a gentle 2–6 Hz bed even at full squeeze,
    // mix and pinch; the legacy A/B branch keeps the original faster roll.
    const bubbleHz = silky ? clamp(bubbleHzRaw, 2, 6) : bubbleHzRaw;
    plan.coreBubbleHz = bubbleActive ? bubbleHz : 0;
    let pending = 0;
    if (bubbleActive && dt > 0) {
      this.bubblePhase += bubbleHz * dt;
      while (this.bubblePhase >= 1 && pending < MAX_BUBBLES_PER_TICK) {
        this.bubblePhase -= 1;
        pending++;
      }
      if (this.bubblePhase > 4) this.bubblePhase = 4;
    } else if (!bubbleActive) {
      this.bubblePhase = 0;
    }
    plan.bubblesPending = pending;
    return plan;
  }
}

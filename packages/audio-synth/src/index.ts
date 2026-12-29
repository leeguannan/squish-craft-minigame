/**
 * Pure audio-synthesis contract for SquishCraft.
 *
 * M0 fixes the four-channel graph and its red-line calibration only. Concrete
 * AudioWorklet / WebAudio / WeChat WebAudio / fast-game fallback backends are
 * implemented in M2 behind AudioSynthContract. No platform global is touched
 * here, so this package is safe to import in pure Node unit tests.
 */

export const AUDIO_CHANNELS = ['bagCrinkle', 'crustPool', 'coreSquelch', 'haptic'] as const;
export type AudioChannel = (typeof AUDIO_CHANNELS)[number];

export type HapticStrength = 'light' | 'medium' | 'heavy';

export const AUDIO_SYNTH_CALIBRATION = Object.freeze({
  version: 'm0-contract-1',
  sampleRateHz: 22050,
  bagStillFadeMs: 80,
  bagIdleRampMs: 12,
  crustPoolMinIntervalMs: 35,
  crustPoolMaxVoices: 6,
  crustVoiceAttackMs: 4,
  crustVoiceReleaseMs: 42,
  bagGain: Object.freeze({ speedMin: 0.02, speedMax: 0.45, maxGain: 0.75 }),
  bagPlaybackRate: Object.freeze({ base: 0.88, speedPerUnit: 0.35, min: 0.85, max: 1.22 }),
  bagFilterHz: Object.freeze({ min: 1800, max: 5200 }),
  coreGain: Object.freeze({ maxGain: 0.62, smoothingMs: 28 }),
  hapticCooldownMs: Object.freeze({ light: 140, medium: 90, heavy: 75 } as const),
});

/** Physical-rate inputs sampled once per audio update tick; never audio playback position. */
export interface AudioRateFrame {
  /** Normalised finger speed across the bag surface, 0 at rest. */
  readonly pointerSpeed: number;
  /** Bag strain rate (film stretch velocity), 0 at rest. */
  readonly bagStrainRate: number;
  /** Viscous core shear energy driving squelch brightness. */
  readonly coreShearEnergy: number;
  /** Elastic rebound speed after release. */
  readonly reboundVelocity: number;
  /** Milliseconds since the last non-zero touch or strain input. */
  readonly stillMs: number;
  /** True while the app is hidden or muted by lifecycle. */
  readonly silent: boolean;
}

export interface CrustVoiceRequest {
  readonly pool: string;
  readonly intensity: number;
  /** Normalised x position on [0, 1] for stereo panning. */
  readonly pan: number;
  readonly timeMs: number;
}

/**
 * M2 backend boundary. Implementations must synthesise from AudioRateFrame
 * and CrustVoiceRequest; a pre-baked clip played on pointer-down violates the
 * ASMR red line.
 */
export interface AudioSynthContract {
  readonly channels: readonly AudioChannel[];
  unlock(): Promise<boolean>;
  update(frame: AudioRateFrame): void;
  requestCrustVoice(request: CrustVoiceRequest): boolean;
  setMasterMuted(muted: boolean): void;
  dispose(): void;
}

function clamp(value: number, min: number, max: number): number {
  return value < min ? min : value > max ? max : value;
}

function smoothstep(edge0: number, edge1: number, value: number): number {
  const t = clamp((value - edge0) / (edge1 - edge0), 0, 1);
  return t * t * (3 - 2 * t);
}

/** Bag crinkle gain follows touch/strain speed and is zero at rest. */
export function bagGainForSpeed(speed: number): number {
  const { speedMin, speedMax, maxGain } = AUDIO_SYNTH_CALIBRATION.bagGain;
  return smoothstep(speedMin, speedMax, speed) * maxGain;
}

export function bagPlaybackRateForSpeed(speed: number): number {
  const { base, speedPerUnit, min, max } = AUDIO_SYNTH_CALIBRATION.bagPlaybackRate;
  return clamp(base + clamp(speed, 0, 1) * speedPerUnit, min, max);
}

export function bagFilterCutoffHz(speed: number): number {
  const { min, max } = AUDIO_SYNTH_CALIBRATION.bagFilterHz;
  return min + (max - min) * smoothstep(0.02, 0.6, speed);
}

/**
 * Envelope for the still-fade rule: once stillMs reaches the 80 ms budget the
 * bag channel has reached exactly zero and stays there until motion resumes.
 */
export function bagStillEnvelope(stillMs: number): number {
  if (stillMs <= 0) return 1;
  const fadeStart = AUDIO_SYNTH_CALIBRATION.bagStillFadeMs - AUDIO_SYNTH_CALIBRATION.bagIdleRampMs;
  if (stillMs >= AUDIO_SYNTH_CALIBRATION.bagStillFadeMs) return 0;
  if (stillMs <= fadeStart) return 1;
  const t = (stillMs - fadeStart) / (AUDIO_SYNTH_CALIBRATION.bagStillFadeMs - fadeStart);
  return 1 - t;
}

export function hapticCooldownMs(strength: HapticStrength): number {
  return AUDIO_SYNTH_CALIBRATION.hapticCooldownMs[strength];
}

/**
 * Pure admission check for the crust voice pool: 35 ms minimum interval and
 * six simultaneous voices. Kept here so every backend shares one rule.
 */
export function canAdmitCrustVoice(activeVoices: number, lastTriggerMs: number, nowMs: number): boolean {
  return (
    activeVoices < AUDIO_SYNTH_CALIBRATION.crustPoolMaxVoices &&
    (lastTriggerMs < 0 || nowMs - lastTriggerMs >= AUDIO_SYNTH_CALIBRATION.crustPoolMinIntervalMs)
  );
}

// M2 procedural synthesis building blocks. They are pure functions/classes and
// remain free of any host audio object so this package stays Node-testable.
export * from './profiles';
export * from './planner';
export * from './crust-pool';
export * from './haptics';
export * from './lifecycle';

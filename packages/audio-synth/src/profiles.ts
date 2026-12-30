/**
 * Data-driven synthesis profiles for the three procedural sound families.
 *
 * A manifest names a profile token; the backend reads these tables. Adding a
 * new SKU therefore only needs new data, never an SKU-id branch in code.
 * Unknown tokens (for example in a manifest drafted by a designer) fall back
 * to a profile derived from the SKU's physical feel parameters, so synthesis
 * never silently mutes a valid manifest.
 */

export interface BagSynthProfile {
  /** Multiplier on the touch-speed-driven band-pass cutoff. */
  readonly brightness: number;
  /** Multiplier on the touch-speed-driven gain. */
  readonly gainScale: number;
  /** Band-pass resonance (Q) of the bag-film noise. */
  readonly q: number;
  /** Amount of the parallel high-pass "air" layer at full motion. */
  readonly air: number;
  /** Multiplier on the playback-rate curve (film stiffness). */
  readonly rateScale: number;
}

export interface CrustSynthProfile {
  /** Band-pass centre of the fracture transient in Hz. */
  readonly centerHz: number;
  /** Band-pass Q of the fracture transient. */
  readonly q: number;
  /** Exponential decay time of the fracture transient in ms. */
  readonly decayMs: number;
  /** Low-pass centre of the softer "body" thock in Hz. */
  readonly bodyHz: number;
  /** Relative gain of the low body layer. */
  readonly bodyGain: number;
  /** Peak gain at full fracture intensity. */
  readonly gain: number;
  /** Total voice reservation in ms (envelope + short tail). */
  readonly holdMs: number;
}

export interface CoreSynthProfile {
  /** Low-pass cutoff at zero squeeze in Hz. */
  readonly lowpassHz: number;
  /** Resonant band-pass formant at zero squeeze in Hz. */
  readonly resonanceHz: number;
  /** Resonant band-pass Q. */
  readonly q: number;
  /** Multiplier on the squeeze-driven core gain. */
  readonly gainScale: number;
  /** Multiplier on the resonant layer gain (stickier fillings are more "wet"). */
  readonly wet: number;
  /** Bubble / squelch pulse rate at full squeeze in Hz. */
  readonly bubbleRateHz: number;
  /** Decay of one bubble pulse in ms. */
  readonly bubbleDecayMs: number;
  /** Low-pass cutoff of a bubble pulse in Hz. */
  readonly bubbleHz: number;
  /** Smoothed release time of the core channel in ms. */
  readonly releaseMs: number;
}

export interface SkuFeelLike {
  readonly viscosity: number;
  readonly elasticity: number;
  readonly stretchCohesion: number;
  readonly colorMixRate: number;
}

export const BAG_SYNTH_PROFILES: Readonly<Record<string, BagSynthProfile>> = Object.freeze({
  /** Thin, taut crisp-film wrapper: bright, fast crinkle. */
  opp_crisp_v1: Object.freeze({ brightness: 1.06, gainScale: 1.0, q: 1.05, air: 0.24, rateScale: 1.0 }),
  /** Soft pillow film: darker, rounder, slightly quieter. */
  opp_soft_v1: Object.freeze({ brightness: 0.8, gainScale: 0.84, q: 0.82, air: 0.1, rateScale: 0.95 }),
});

export const CRUST_SYNTH_PROFILES: Readonly<Record<string, CrustSynthProfile>> = Object.freeze({
  eggshell_crack: Object.freeze({ centerHz: 3100, q: 0.95, decayMs: 58, bodyHz: 440, bodyGain: 0.55, gain: 0.62, holdMs: 240 }),
  pastry_crumble: Object.freeze({ centerHz: 1750, q: 0.72, decayMs: 74, bodyHz: 210, bodyGain: 0.42, gain: 0.5, holdMs: 245 }),
  thin_membrane_pop: Object.freeze({ centerHz: 1350, q: 2.1, decayMs: 48, bodyHz: 320, bodyGain: 0.5, gain: 0.56, holdMs: 240 }),
  roast_skin_peel: Object.freeze({ centerHz: 2300, q: 1.2, decayMs: 66, bodyHz: 280, bodyGain: 0.38, gain: 0.52, holdMs: 250 }),
  choco_snap: Object.freeze({ centerHz: 2500, q: 1.5, decayMs: 40, bodyHz: 255, bodyGain: 0.52, gain: 0.66, holdMs: 238 }),
  glaze_crack: Object.freeze({ centerHz: 3650, q: 1.35, decayMs: 44, bodyHz: 520, bodyGain: 0.34, gain: 0.58, holdMs: 236 }),
  chestnut_pop: Object.freeze({ centerHz: 1950, q: 1.7, decayMs: 52, bodyHz: 360, bodyGain: 0.6, gain: 0.6, holdMs: 240 }),
});

export const CORE_SYNTH_PROFILES: Readonly<Record<string, CoreSynthProfile>> = Object.freeze({
  lava_squelch: Object.freeze({ lowpassHz: 760, resonanceHz: 620, q: 3.6, gainScale: 0.92, wet: 0.72, bubbleRateHz: 21, bubbleDecayMs: 86, bubbleHz: 520, releaseMs: 190 }),
  boba_roll: Object.freeze({ lowpassHz: 620, resonanceHz: 340, q: 2.4, gainScale: 0.72, wet: 0.6, bubbleRateHz: 9, bubbleDecayMs: 110, bubbleHz: 300, releaseMs: 230 }),
  sponge_rebound: Object.freeze({ lowpassHz: 520, resonanceHz: 290, q: 1.6, gainScale: 0.58, wet: 0.32, bubbleRateHz: 6, bubbleDecayMs: 70, bubbleHz: 240, releaseMs: 210 }),
  jam_squelch: Object.freeze({ lowpassHz: 980, resonanceHz: 840, q: 4.4, gainScale: 0.9, wet: 0.8, bubbleRateHz: 18, bubbleDecayMs: 74, bubbleHz: 640, releaseMs: 170 }),
  yolk_ooze: Object.freeze({ lowpassHz: 700, resonanceHz: 560, q: 2.9, gainScale: 0.86, wet: 0.66, bubbleRateHz: 12, bubbleDecayMs: 96, bubbleHz: 430, releaseMs: 200 }),
  honey_stretch: Object.freeze({ lowpassHz: 880, resonanceHz: 720, q: 5.2, gainScale: 0.9, wet: 0.78, bubbleRateHz: 14, bubbleDecayMs: 120, bubbleHz: 380, releaseMs: 260 }),
  silky_paste: Object.freeze({ lowpassHz: 1080, resonanceHz: 940, q: 5.6, gainScale: 0.86, wet: 0.84, bubbleRateHz: 22, bubbleDecayMs: 62, bubbleHz: 760, releaseMs: 160 }),
  soft_dough: Object.freeze({ lowpassHz: 420, resonanceHz: 250, q: 1.4, gainScale: 0.7, wet: 0.28, bubbleRateHz: 5, bubbleDecayMs: 82, bubbleHz: 210, releaseMs: 240 }),
  memory_foam_puff: Object.freeze({ lowpassHz: 360, resonanceHz: 220, q: 1.1, gainScale: 0.48, wet: 0.18, bubbleRateHz: 4, bubbleDecayMs: 90, bubbleHz: 170, releaseMs: 250 }),
  mochi_stretch: Object.freeze({ lowpassHz: 640, resonanceHz: 480, q: 4.1, gainScale: 0.82, wet: 0.62, bubbleRateHz: 8, bubbleDecayMs: 130, bubbleHz: 320, releaseMs: 280 }),
  paste_knead: Object.freeze({ lowpassHz: 560, resonanceHz: 390, q: 2.8, gainScale: 0.72, wet: 0.5, bubbleRateHz: 11, bubbleDecayMs: 104, bubbleHz: 280, releaseMs: 230 }),
  dense_cream: Object.freeze({ lowpassHz: 920, resonanceHz: 700, q: 4.6, gainScale: 0.84, wet: 0.76, bubbleRateHz: 16, bubbleDecayMs: 80, bubbleHz: 600, releaseMs: 180 }),
});

function clamp(value: number, min: number, max: number): number {
  return value < min ? min : value > max ? max : value;
}

function finiteOr(value: number, fallback: number): number {
  return Number.isFinite(value) ? value : fallback;
}

const DEFAULT_BAG_PROFILE: BagSynthProfile = Object.freeze({
  brightness: 0.96,
  gainScale: 0.94,
  q: 0.95,
  air: 0.18,
  rateScale: 1.0,
});

const DEFAULT_CRUST_PROFILE: CrustSynthProfile = Object.freeze({
  centerHz: 2400,
  q: 1.2,
  decayMs: 54,
  bodyHz: 340,
  bodyGain: 0.46,
  gain: 0.56,
  holdMs: 244,
});

const DEFAULT_CORE_PROFILE: CoreSynthProfile = Object.freeze({
  lowpassHz: 720,
  resonanceHz: 520,
  q: 3.2,
  gainScale: 0.78,
  wet: 0.6,
  bubbleRateHz: 12,
  bubbleDecayMs: 92,
  bubbleHz: 420,
  releaseMs: 210,
});

/** Resolve a bag token; unknown tokens derive a film profile from elasticity. */
export function resolveBagProfile(token: string | undefined, feel?: SkuFeelLike): BagSynthProfile {
  const known = token !== undefined ? BAG_SYNTH_PROFILES[token] : undefined;
  if (known) return known;
  if (!feel) return DEFAULT_BAG_PROFILE;
  const elasticity = clamp(finiteOr(feel.elasticity, 0.42), 0, 1);
  const brightness = 0.84 + elasticity * 0.42;
  return {
    brightness,
    gainScale: 0.84 + elasticity * 0.28,
    q: 0.82 + elasticity * 0.48,
    air: 0.08 + elasticity * 0.3,
    rateScale: 0.94 + elasticity * 0.12,
  };
}

/** Resolve a crust pool token; unknown pools derive a firmer/softer crack from feel. */
export function resolveCrustProfile(pool: string | null | undefined, feel?: SkuFeelLike): CrustSynthProfile {
  const known = pool !== undefined && pool !== null ? CRUST_SYNTH_PROFILES[pool] : undefined;
  if (known) return known;
  if (!feel) return DEFAULT_CRUST_PROFILE;
  const elasticity = clamp(finiteOr(feel.elasticity, 0.4), 0, 1);
  const viscosity = clamp(finiteOr(feel.viscosity, 0.35), 0, 1);
  return {
    centerHz: 1700 + elasticity * 1900,
    q: 0.85 + (1 - viscosity) * 0.9,
    decayMs: 72 - elasticity * 30,
    bodyHz: 220 + elasticity * 240,
    bodyGain: 0.36 + viscosity * 0.2,
    gain: 0.5 + elasticity * 0.14,
    holdMs: 240,
  };
}

/** Resolve a core token; unknown cores derive stickiness from viscosity and cohesion. */
export function resolveCoreProfile(token: string | undefined, feel?: SkuFeelLike): CoreSynthProfile {
  const known = token !== undefined ? CORE_SYNTH_PROFILES[token] : undefined;
  if (known) return known;
  if (!feel) return DEFAULT_CORE_PROFILE;
  const viscosity = clamp(finiteOr(feel.viscosity, 0.45), 0, 1);
  const cohesion = clamp(finiteOr(feel.stretchCohesion, 0.5), 0, 1);
  return {
    lowpassHz: 380 + viscosity * 680,
    resonanceHz: 240 + viscosity * 660,
    q: 1.3 + viscosity * 4.0,
    gainScale: 0.5 + viscosity * 0.42,
    wet: 0.2 + viscosity * 0.62,
    bubbleRateHz: 5 + viscosity * 16,
    bubbleDecayMs: 130 - viscosity * 60,
    bubbleHz: 200 + viscosity * 560,
    releaseMs: 160 + cohesion * 100,
  };
}

/* ---------------------- M4.1 silky perceptual overlays -------------------- */
/* The tables above remain the exact legacy branch; these pure transforms give
 * the default M4.1 branch a softer, darker, more body-weighted balance.     */

export function softenBagProfile(profile: BagSynthProfile): BagSynthProfile {
  return Object.freeze({
    brightness: profile.brightness * 0.94,
    gainScale: profile.gainScale * 0.8,
    q: profile.q * 0.92,
    // The airy high-pass band is almost closed in silky mode so white-noise
    // hiss never floats above the bed; legacy keeps the original air amount.
    air: profile.air * 0.1,
    rateScale: profile.rateScale * 0.97,
  });
}

export function softenCrustProfile(profile: CrustSynthProfile): CrustSynthProfile {
  return Object.freeze({
    centerHz: profile.centerHz * 0.82,
    q: profile.q * 0.72,
    decayMs: profile.decayMs * 1.12,
    bodyHz: clamp(profile.bodyHz * 0.62, 70, 420),
    bodyGain: Math.min(0.95, profile.bodyGain * 1.35 + 0.08),
    gain: profile.gain * 0.72,
    holdMs: profile.holdMs + 24,
  });
}

export function softenCoreProfile(profile: CoreSynthProfile): CoreSynthProfile {
  return Object.freeze({
    lowpassHz: Math.max(150, profile.lowpassHz * 0.78),
    resonanceHz: Math.max(120, profile.resonanceHz * 0.86),
    q: profile.q * 0.68,
    gainScale: profile.gainScale * 0.82,
    wet: profile.wet * 0.86,
    bubbleRateHz: clamp(profile.bubbleRateHz * 0.35, 2, 6),
    bubbleDecayMs: profile.bubbleDecayMs * 1.1,
    bubbleHz: Math.max(90, profile.bubbleHz * 0.78),
    releaseMs: profile.releaseMs * 1.18,
  });
}

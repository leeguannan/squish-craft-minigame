import test from 'node:test';
import assert from 'node:assert/strict';
import {
  AUDIO_SYNTH_CALIBRATION,
  AUDIO_SYNTH_CALIBRATION_SILKY,
  CORE_SYNTH_PROFILES,
  SynthesisPlanner,
  softenBagProfile,
  softenCrustProfile,
  softenCoreProfile,
  resolveBagProfile,
  resolveCrustProfile,
  resolveCoreProfile,
  bagFilterCutoffHzWith,
  bagGainForSpeedWith,
  bagStillEnvelopeWith,
  type AudioRateFrame,
} from '../packages/audio-synth/src/index';
import { createDefaultProgress, parseProgress, serializeProgress, setPreferences } from '../packages/game-state/src/index';

const FEEL = { viscosity: 0.4, elasticity: 0.4, stretchCohesion: 0.5, colorMixRate: 0.6 };
const FRAME = { pointerSpeed: 0.8, bagStrainRate: 0.4, coreShearEnergy: 0.7, reboundVelocity: 0.2, stillMs: 0, silent: false, coreMix: 0.8, squeezeRate: 0.8, pinchSpeed: 0.6, pinchAmount: 0.5, crush: 0.6 } as const;

function run(planner: SynthesisPlanner, frames = 80): void {
  for (let i = 0; i < frames; i++) planner.update(FRAME, 16);
}

test('silky calibration softens speed, brightness and core ceiling while preserving the 80 ms fade budget', () => {
  assert.equal(AUDIO_SYNTH_CALIBRATION.version, 'm0-contract-1');
  assert.equal(AUDIO_SYNTH_CALIBRATION_SILKY.version, 'm41-silky-2');
  assert.equal(AUDIO_SYNTH_CALIBRATION_SILKY.bagFilterHz.min, 650);
  assert.equal(AUDIO_SYNTH_CALIBRATION_SILKY.bagFilterHz.max, 2200);
  for (const calibration of [AUDIO_SYNTH_CALIBRATION, AUDIO_SYNTH_CALIBRATION_SILKY]) {
    assert.equal(calibration.bagStillFadeMs, 80);
    assert.equal(calibration.bagStillFadeMs - calibration.bagIdleRampMs, 68);
    assert.equal(calibration.crustPoolMinIntervalMs, 35);
    assert.equal(calibration.crustPoolMaxVoices, 6);
    assert.ok(bagStillEnvelopeWith(79.999, calibration) < 1e-4);
    assert.ok(Math.abs(bagStillEnvelopeWith(74, calibration) - 0.5) < 1e-9);
    assert.equal(bagStillEnvelopeWith(68, calibration), 1);
  }
  assert.ok(AUDIO_SYNTH_CALIBRATION_SILKY.bagGain.maxGain < AUDIO_SYNTH_CALIBRATION.bagGain.maxGain);
  assert.ok(AUDIO_SYNTH_CALIBRATION_SILKY.bagGain.speedMax > AUDIO_SYNTH_CALIBRATION.bagGain.speedMax);
  assert.ok(bagGainForSpeedWith(0.3, AUDIO_SYNTH_CALIBRATION_SILKY) < bagGainForSpeedWith(0.3, AUDIO_SYNTH_CALIBRATION));
  assert.ok(bagFilterCutoffHzWith(0.5, AUDIO_SYNTH_CALIBRATION_SILKY) < bagFilterCutoffHzWith(0.5, AUDIO_SYNTH_CALIBRATION));
  assert.ok(AUDIO_SYNTH_CALIBRATION_SILKY.coreGain.maxGain < AUDIO_SYNTH_CALIBRATION.coreGain.maxGain);
  assert.ok(AUDIO_SYNTH_CALIBRATION_SILKY.coreGain.smoothingMs > AUDIO_SYNTH_CALIBRATION.coreGain.smoothingMs);
});

test('silky derived profiles lower peak, darken high partials and fatten the crust body', () => {
  for (const token of Object.keys({ opp_crisp_v1: 1, opp_soft_v1: 1 })) {
    const base = resolveBagProfile(token, FEEL);
    const soft = softenBagProfile(base);
    assert.ok(soft.gainScale < base.gainScale && soft.brightness < base.brightness);
    assert.ok(soft.air < base.air && soft.q < base.q && soft.rateScale < base.rateScale);
    assert.ok(Math.abs(soft.air - base.air * 0.1) < 1e-12, 'silky air layer is cut to a tenth');
    assert.equal(Object.isFrozen(soft), true);
  }
  const crust = softenCrustProfile(resolveCrustProfile('eggshell_crack', FEEL));
  const crustBase = resolveCrustProfile('eggshell_crack', FEEL);
  assert.ok(crust.centerHz < crustBase.centerHz && crust.q < crustBase.q && crust.gain < crustBase.gain);
  assert.ok(crust.bodyHz < crustBase.bodyHz && crust.bodyGain > crustBase.bodyGain);
  assert.ok(crust.decayMs > crustBase.decayMs);
  const core = softenCoreProfile(resolveCoreProfile('lava_squelch', FEEL));
  const coreBase = resolveCoreProfile('lava_squelch', FEEL);
  assert.ok(core.lowpassHz < coreBase.lowpassHz && core.resonanceHz < coreBase.resonanceHz);
  assert.ok(core.q < coreBase.q && core.gainScale < coreBase.gainScale && core.wet < coreBase.wet);
  assert.ok(core.bubbleRateHz < coreBase.bubbleRateHz && core.bubbleHz < coreBase.bubbleHz);
  assert.ok(core.bubbleDecayMs > coreBase.bubbleDecayMs && core.releaseMs > coreBase.releaseMs);
  for (const baseCore of Object.values(CORE_SYNTH_PROFILES)) {
    const softCore = softenCoreProfile(baseCore);
    assert.ok(softCore.bubbleRateHz >= 2 && softCore.bubbleRateHz <= 6, 'silky bubble rate stays in the 2–6 Hz range');
  }
});

test('planner exposes a reproducible legacy branch and a strictly softer default silky branch', () => {
  const silky = new SynthesisPlanner('opp_crisp_v1', 'eggshell_crack', 'lava_squelch', FEEL);
  const legacy = new SynthesisPlanner('opp_crisp_v1', 'eggshell_crack', 'lava_squelch', FEEL, AUDIO_SYNTH_CALIBRATION);
  assert.equal(silky.calibration.version, 'm41-silky-2');
  assert.equal(legacy.calibration.version, 'm0-contract-1');
  assert.equal(legacy.bagProfile, resolveBagProfile('opp_crisp_v1', FEEL), 'legacy uses untouched table profiles');
  assert.equal(legacy.coreProfile, resolveCoreProfile('lava_squelch', FEEL));
  run(silky, 120);
  run(legacy, 120);
  assert.ok(silky.plan.bagGain < legacy.plan.bagGain, 'silky bag peak is lower');
  assert.ok(silky.plan.bagCutoffHz < legacy.plan.bagCutoffHz, 'silky bag cutoff is lower');
  assert.ok(silky.plan.bagAirGain < legacy.plan.bagAirGain, 'silky air layer is quieter');
  assert.ok(silky.plan.bagRate < legacy.plan.bagRate, 'silky film pitch is lower and narrower');
  assert.ok(silky.plan.coreGain < legacy.plan.coreGain, 'silky core peak is lower');
  assert.ok(silky.plan.coreWetGain < legacy.plan.coreWetGain, 'silky resonant wet layer is quieter');
  assert.ok(silky.plan.coreLowpassHz < legacy.plan.coreLowpassHz, 'silky core is darker');
  assert.ok(silky.plan.coreResonanceHz < legacy.plan.coreResonanceHz);
  assert.ok(silky.plan.coreQ < legacy.plan.coreQ, 'silky core resonance is less sharp');
  assert.ok(silky.plan.coreBubbleHz < legacy.plan.coreBubbleHz, 'fewer bubble pulses per second');
  assert.ok(silky.plan.bagCutoffHz >= 650 && silky.plan.bagCutoffHz <= 2200, 'silky bag cutoff stays in 650–2200 Hz');
  assert.ok(silky.plan.bagAirGain <= silky.plan.bagGain * 0.05, 'silky air layer is at most 5% of the bag gain');
  assert.ok(silky.plan.coreBubbleHz >= 2 && silky.plan.coreBubbleHz <= 6, 'active silky bubbles pulse at 2–6 Hz');
  assert.ok(silky.plan.coreGain > 0 && silky.plan.bagGain > 0);
  for (const speed of [0, 0.1, 0.4, 0.8, 1.5]) {
    const sweep = new SynthesisPlanner('opp_crisp_v1', 'eggshell_crack', 'lava_squelch', FEEL);
    sweep.update({ ...FRAME, pointerSpeed: speed, bagStrainRate: speed }, 16);
    assert.ok(sweep.plan.bagCutoffHz >= 650 && sweep.plan.bagCutoffHz <= 2200, `cutoff at speed ${speed}`);
  }
  // Stillness fade budget is unchanged on both branches.
  for (const planner of [silky, legacy]) {
    planner.update({ ...FRAME, pointerSpeed: 0, bagStrainRate: 0, coreShearEnergy: 0, squeezeRate: 0, pinchSpeed: 0, pinchAmount: 0, crush: 0, reboundVelocity: 0, stillMs: 80, silent: true }, 16);
    assert.equal(planner.plan.bagGain, 0);
    assert.equal(planner.plan.coreGain, 0);
  }
});

test('game-state persists the sound-style A/B preference and rejects corrupt values', () => {
  const FREE = ['salted_egg_lava', 'pure_milk_brick'];
  const options = { nowMs: 1_000_000, validSkuIds: FREE, freeSkuIds: FREE };
  let progress = createDefaultProgress(options.nowMs, FREE);
  assert.equal(progress.audioStyle, 'silky');
  progress = setPreferences(progress, { audioStyle: 'legacy' });
  assert.equal(progress.audioStyle, 'legacy');
  const restored = parseProgress(serializeProgress(progress), options);
  assert.equal(restored.audioStyle, 'legacy');
  const unknown = parseProgress(JSON.stringify({ ...progress, audioStyle: 'loud' }), options);
  assert.equal(unknown.audioStyle, 'silky');
  const legacySave = { ...progress } as Record<string, unknown>;
  delete legacySave.audioStyle;
  assert.equal(parseProgress(JSON.stringify(legacySave), options).audioStyle, 'silky');
});

import test from 'node:test';
import assert from 'node:assert/strict';
import {
  AUDIO_CHANNELS,
  AUDIO_SYNTH_CALIBRATION,
  bagFilterCutoffHz,
  bagGainForSpeed,
  bagPlaybackRateForSpeed,
  bagStillEnvelope,
  canAdmitCrustVoice,
  hapticCooldownMs,
} from '../packages/audio-synth/src/index';

function near(actual: number, expected: number, epsilon = 1e-12): void {
  assert.ok(Math.abs(actual - expected) <= epsilon, `${actual} is not within ${epsilon} of ${expected}`);
}

test('M0 audio contract fixes four channels and the frozen calibration budget', () => {
  assert.deepEqual(AUDIO_CHANNELS, ['bagCrinkle', 'crustPool', 'coreSquelch', 'haptic']);
  const c = AUDIO_SYNTH_CALIBRATION;
  assert.equal(c.version, 'm0-contract-1');
  assert.equal(c.sampleRateHz, 22050);
  assert.equal(c.bagStillFadeMs, 80);
  assert.equal(c.bagIdleRampMs, 12);
  assert.equal(c.crustPoolMinIntervalMs, 35);
  assert.equal(c.crustPoolMaxVoices, 6);
  assert.equal(c.crustVoiceAttackMs, 4);
  assert.equal(c.crustVoiceReleaseMs, 42);
  assert.deepEqual({ ...c.bagGain }, { speedMin: 0.02, speedMax: 0.45, maxGain: 0.75 });
  assert.deepEqual({ ...c.bagPlaybackRate }, { base: 0.88, speedPerUnit: 0.35, min: 0.85, max: 1.22 });
  assert.deepEqual({ ...c.bagFilterHz }, { min: 1800, max: 5200 });
  assert.deepEqual({ ...c.coreGain }, { maxGain: 0.62, smoothingMs: 28 });
  assert.deepEqual({ ...c.hapticCooldownMs }, { light: 140, medium: 90, heavy: 75 });
  assert.equal(Object.isFrozen(c), true);
  assert.equal(Object.isFrozen(c.bagGain), true);
  assert.equal(Object.isFrozen(c.bagPlaybackRate), true);
  assert.equal(Object.isFrozen(c.bagFilterHz), true);
  assert.equal(Object.isFrozen(c.coreGain), true);
  assert.equal(Object.isFrozen(c.hapticCooldownMs), true);
});

test('bag crinkle gain and brightness rise with touch or strain speed and are zero at rest', () => {
  assert.equal(bagGainForSpeed(-1), 0);
  assert.equal(bagGainForSpeed(0), 0);
  assert.equal(bagGainForSpeed(0.02), 0);
  near(bagGainForSpeed(0.235), 0.375, 1e-12);
  near(bagGainForSpeed(0.45), 0.75, 1e-12);
  assert.equal(bagGainForSpeed(10), 0.75);
  let previousGain = -1;
  let previousCutoff = -1;
  let previousRate = -1;
  for (let i = 0; i <= 100; i++) {
    const speed = i / 100;
    const gain = bagGainForSpeed(speed);
    const cutoff = bagFilterCutoffHz(speed);
    const rate = bagPlaybackRateForSpeed(speed);
    assert.ok(Number.isFinite(gain) && gain >= 0 && gain <= 0.75);
    assert.ok(gain >= previousGain);
    assert.ok(cutoff >= previousCutoff && cutoff >= 1800 && cutoff <= 5200);
    assert.ok(rate >= previousRate && rate >= 0.85 && rate <= 1.22);
    previousGain = gain;
    previousCutoff = cutoff;
    previousRate = rate;
  }
});

test('bag playback rate and low-pass cutoff follow the calibrated response curve', () => {
  assert.equal(bagPlaybackRateForSpeed(0), 0.88);
  near(bagPlaybackRateForSpeed(0.2), 0.95, 1e-12);
  assert.equal(bagPlaybackRateForSpeed(1), 1.22);
  assert.equal(bagPlaybackRateForSpeed(100), 1.22);
  assert.equal(bagPlaybackRateForSpeed(-1), 0.88);
  assert.equal(bagFilterCutoffHz(-1), 1800);
  assert.equal(bagFilterCutoffHz(0.02), 1800);
  near(bagFilterCutoffHz(0.31), 3500, 1e-9);
  assert.equal(bagFilterCutoffHz(0.6), 5200);
  assert.equal(bagFilterCutoffHz(1), 5200);
});

test('bag noise is silent within 80 ms of stillness with a smooth 12 ms release', () => {
  assert.equal(bagStillEnvelope(-5), 1);
  assert.equal(bagStillEnvelope(0), 1);
  assert.equal(bagStillEnvelope(67.999), 1);
  assert.equal(bagStillEnvelope(68), 1);
  near(bagStillEnvelope(74), 0.5, 1e-12);
  assert.equal(bagStillEnvelope(79.999) > 0, true);
  assert.equal(bagStillEnvelope(80), 0);
  assert.equal(bagStillEnvelope(200), 0);
  let previous = 1;
  for (let ms = 0; ms <= 100; ms += 0.5) {
    const value = bagStillEnvelope(ms);
    assert.ok(value <= previous + 1e-12 && value >= 0 && value <= 1);
    previous = value;
  }
});

test('haptic cooldowns are data-driven per strength', () => {
  assert.equal(hapticCooldownMs('light'), 140);
  assert.equal(hapticCooldownMs('medium'), 90);
  assert.equal(hapticCooldownMs('heavy'), 75);
});

test('crust pool admits at most six voices no more often than every 35 ms', () => {
  assert.equal(canAdmitCrustVoice(0, -1, 0), true);
  assert.equal(canAdmitCrustVoice(5, 1000, 1034.999), false);
  assert.equal(canAdmitCrustVoice(5, 1000, 1035), true);
  assert.equal(canAdmitCrustVoice(0, 1000, 1001), false);
  assert.equal(canAdmitCrustVoice(0, 1000, 999), false);
  assert.equal(canAdmitCrustVoice(6, -1, 99999), false);
  assert.equal(canAdmitCrustVoice(6, 0, 1000), false);
  assert.equal(canAdmitCrustVoice(2, -1, 0), true);
  for (let active = 0; active <= 6; active++) {
    assert.equal(canAdmitCrustVoice(active, 500, 535), active < 6);
    assert.equal(canAdmitCrustVoice(active, 500, 534), false);
  }
});

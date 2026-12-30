import test from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  AUDIO_SYNTH_CALIBRATION,
  AudioLifecycle,
  BAG_SYNTH_PROFILES,
  CORE_SYNTH_PROFILES,
  CRUST_SYNTH_PROFILES,
  CrustVoicePool,
  HAPTIC_EVENT_KINDS,
  HAPTIC_STRENGTH_BY_EVENT,
  HapticGate,
  SynthesisPlanner,
  canAdmitCrustVoice,
  hapticCooldownMs,
  resolveBagProfile,
  resolveCoreProfile,
  resolveCrustProfile,
} from '../packages/audio-synth/src/index';

const root = fileURLToPath(new URL('../', import.meta.url));
const skuDir = path.join(root, 'apps/minigame/assets/skus');

interface Frame {
  pointerSpeed: number;
  bagStrainRate: number;
  coreShearEnergy: number;
  reboundVelocity: number;
  stillMs: number;
  silent?: boolean;
  coreMix?: number;
  squeezeRate?: number;
  pinchSpeed?: number;
  pinchAmount?: number;
  crush?: number;
}

function frame(partial: Partial<Frame> = {}): Frame {
  return {
    pointerSpeed: 0,
    bagStrainRate: 0,
    coreShearEnergy: 0,
    reboundVelocity: 0,
    stillMs: 0,
    silent: false,
    coreMix: 0,
    squeezeRate: 0,
    pinchSpeed: 0,
    pinchAmount: 0,
    crush: 0,
    ...partial,
  };
}

function run(planner: SynthesisPlanner, f: Frame, ms: number, stepMs = 16): ReturnType<SynthesisPlanner['update']> {
  let plan = planner.plan;
  const steps = Math.max(1, Math.ceil(ms / stepMs));
  for (let i = 0; i < steps; i++) plan = planner.update(f, stepMs);
  return plan;
}

test('every shipped SKU audio token resolves to a dedicated acoustic profile', () => {
  const ids = readdirSync(skuDir, { withFileTypes: true }).filter((entry) => entry.isDirectory());
  assert.equal(ids.length, 12, '12 SKU manifests are present');
  for (const dir of ids) {
    const manifest = JSON.parse(readFileSync(path.join(skuDir, dir.name, 'manifest.json'), 'utf8')) as {
      schemaVersion: string;
      audio: { bagProfile: string; crustPool: string | null; coreProfile: string };
    };
    assert.equal(manifest.schemaVersion, '1.1.0');
    assert.ok(manifest.audio.bagProfile in BAG_SYNTH_PROFILES, `${dir.name} bag profile ${manifest.audio.bagProfile}`);
    assert.ok(manifest.audio.coreProfile in CORE_SYNTH_PROFILES, `${dir.name} core profile ${manifest.audio.coreProfile}`);
    if (manifest.audio.crustPool !== null) {
      assert.ok(manifest.audio.crustPool in CRUST_SYNTH_PROFILES, `${dir.name} crust pool ${manifest.audio.crustPool}`);
    }
  }
  for (const profiles of [BAG_SYNTH_PROFILES, CRUST_SYNTH_PROFILES, CORE_SYNTH_PROFILES]) {
    for (const profile of Object.values(profiles)) {
      assert.ok(Object.isFrozen(profile), 'profiles are immutable');
    }
  }
});

test('unknown audio tokens fall back to deterministic feel-derived profiles', () => {
  const feel = { viscosity: 0.9, elasticity: 0.4, stretchCohesion: 0.8, colorMixRate: 0.7 };
  const a = resolveCoreProfile('no_such_core', feel);
  const b = resolveCoreProfile('another_missing_core', feel);
  assert.deepEqual({ ...a }, { ...b }, 'fallback depends only on feel, never on the unknown name');
  assert.equal(resolveBagProfile('no_such_bag', feel).brightness, resolveBagProfile(undefined, feel).brightness);
  const crust = resolveCrustProfile(null, feel);
  assert.ok(crust.centerHz > 1000 && crust.decayMs > 30 && crust.gain > 0.3);
  const known = resolveCoreProfile('lava_squelch', feel);
  assert.equal(known, CORE_SYNTH_PROFILES.lava_squelch);
});

test('bag film sound follows touch speed and strain, and fades to zero within 80 ms of stillness', () => {
  const planner = new SynthesisPlanner('opp_crisp_v1', 'eggshell_crack', 'lava_squelch');
  // The planner returns one reused plan object; capture numbers before reusing it.
  const slow = planner.update(frame({ pointerSpeed: 0.1 }), 16);
  const slowGain = slow.bagGain;
  const slowCutoff = slow.bagCutoffHz;
  const fast = planner.update(frame({ pointerSpeed: 0.9 }), 16);
  const fastGain = fast.bagGain;
  const fastCutoff = fast.bagCutoffHz;
  assert.ok(fastGain > slowGain, 'faster touch is louder');
  assert.ok(fastCutoff > slowCutoff, 'faster touch is brighter');
  assert.ok(fastGain > 0 && fastGain <= 0.75 * planner.bagProfile.gainScale + 1e-9, 'gain stays within the frozen budget');

  assert.ok(planner.update(frame({ bagStrainRate: 0.8 }), 16).bagGain > 0, 'pure film strain also excites the film channel');
  assert.equal(planner.update(frame({ stillMs: 0 }), 16).bagGain, 0, 'zero speed and strain is silent');
  assert.equal(planner.update(frame({ pointerSpeed: 0.9, silent: true }), 16).bagGain, 0);

  const stillPartial = run(planner, frame({ pointerSpeed: 0.2, stillMs: 74 }), 32);
  assert.ok(stillPartial.bagGain > 0 && stillPartial.bagGain < fastGain, 'fade is partially through at 74 ms');
  const stillZero = run(planner, frame({ pointerSpeed: 0.2, stillMs: 80 }), 32);
  assert.equal(stillZero.bagGain, 0, 'zero by 80 ms of stillness');
  assert.equal(stillZero.bagAirGain, 0);
  const silent = run(planner, frame({ pointerSpeed: 0.9, silent: true }), 32);
  assert.equal(silent.bagGain, 0, 'muted/silent frame is fully quiet');
  assert.equal(silent.coreGain, 0);
});

test('core squelch rises with mix, squeeze speed, pinch and rebound without allocating a new plan', () => {
  const planner = new SynthesisPlanner('opp_soft_v1', 'eggshell_crack', 'lava_squelch');
  const planRef = planner.plan;
  const rest = run(planner, frame({ stillMs: 600 }), 320);
  assert.equal(rest.coreGain, 0);
  assert.equal(rest.bubblesPending, 0);

  const pinchOnly = run(
    planner,
    frame({ pinchAmount: 0.7, pinchSpeed: 0.6, coreMix: 0.4, squeezeRate: 0.2 }),
    240,
  );
  assert.equal(pinchOnly.bubblesPending >= 0, true);
  const low = planner.plan.coreGain;
  assert.ok(low > 0, 'pinch / mix produces core sound');

  const squeezeFrame = frame({ coreShearEnergy: 0.7, squeezeRate: 0.9, coreMix: 0.8, pinchSpeed: 0.9, pinchAmount: 0.8, crush: 0.9 });
  let squeeze = planner.plan;
  let emitted = 0;
  for (let i = 0; i < 15; i++) {
    squeeze = planner.update(squeezeFrame, 16);
    emitted += squeeze.bubblesPending;
  }
  assert.ok(squeeze.coreGain > low, 'faster squeeze and higher mix are louder');
  assert.ok(squeeze.coreWetGain < squeeze.coreGain, 'wet resonant layer stays below the summed core budget');
  assert.ok(squeeze.coreGain <= AUDIO_SYNTH_CALIBRATION.coreGain.maxGain * planner.coreProfile.gainScale * 1.9, 'core gain is bounded');
  assert.ok(emitted > 0, 'sustained squeeze emits squelch pulses over time');
  assert.ok(squeeze.bubblesPending <= 4, 'pulses per tick are capped');
  assert.equal(planner.update(frame({ coreShearEnergy: 0.7, squeezeRate: 0.9, coreMix: 0.8 }), 16), planRef, 'same reusable plan object');

  const rebound = run(
    new SynthesisPlanner('opp_soft_v1', null, 'lava_squelch'),
    frame({ reboundVelocity: 0.9, coreMix: 0.4 }),
    120,
  );
  assert.ok(rebound.coreGain > 0, 'post-release rebound feeds the core channel');
  const released = run(planner, frame({ stillMs: 520, coreMix: 0.8 }), 400);
  assert.equal(released.coreGain, 0, 'core fades out after stillness');
  // Zero-allocation contract: update returns the exact same object every tick.
  assert.equal(planner.plan, planRef);
  assert.equal(planRef.motion, 0);
});

test('crust voice pool enforces the 35 ms interval and the six-channel ceiling', () => {
  const pool = new CrustVoicePool(AUDIO_SYNTH_CALIBRATION.crustPoolMaxVoices, 1234);
  const profile = CRUST_SYNTH_PROFILES.eggshell_crack!;
  const request = (timeMs: number, intensity = 0.8) => ({
    pool: 'eggshell_crack',
    intensity,
    pan: 0.25,
    timeMs,
  });
  assert.equal(pool.tryAdmit(request(0), profile), true);
  assert.equal(pool.tryAdmit(request(34.9), profile), false, 'below 35 ms is rejected');
  assert.equal(pool.tryAdmit(request(35), profile), true, 'exactly 35 ms is admitted');
  assert.ok(pool.spec.holdMs >= profile.holdMs, 'reservation covers the profile hold time');
  assert.equal(pool.totalAdmitted, 2);
  assert.equal(pool.totalRejected, 1);
  assert.ok(pool.activeVoicesAt(40) === 2 && pool.activeVoicesAt(40) <= 6);

  let admitted = pool.totalAdmitted;
  let rejected = pool.totalRejected;
  let maxActive = 0;
  let t = 35;
  for (let i = 0; i < 40; i++) {
    t += 40;
    const ok = pool.tryAdmit(request(t), profile);
    if (ok) admitted++;
    else rejected++;
    maxActive = Math.max(maxActive, pool.activeVoicesAt(t + 0.001));
    assert.ok(ok || t - pool.lastTriggerMs < 100, 'rejections happen because every reserved voice is still busy');
  }
  assert.equal(rejected + admitted, 43);
  assert.equal(pool.totalAdmitted, admitted);
  assert.equal(pool.totalRejected, rejected);
  assert.ok(maxActive >= 5 && maxActive <= 6, `active voices ${maxActive} stay within the six-channel ceiling`);
  assert.ok(admitted > 6 && rejected > 0, 'bursts are back-pressured but keep flowing as voices free up');
  for (const value of Object.values({ ...pool.spec })) {
    if (typeof value === 'number') assert.ok(Number.isFinite(value), 'admitted spec is fully populated');
  }

  // A fresh pool: fast bursts hit the 35 ms interval while a voice is free.
  const tight = new CrustVoicePool(6, 5);
  assert.equal(tight.tryAdmit(request(1000), profile), true);
  assert.equal(tight.tryAdmit(request(1010), profile), false);
  assert.equal(tight.tryAdmit(request(1035), profile), true);
  assert.equal(tight.totalRejected, 1);

  // canAdmitCrustVoice: (activeVoices, lastTriggerMs, nowMs).
  assert.equal(canAdmitCrustVoice(0, -1, 0), true);
  assert.equal(canAdmitCrustVoice(6, 0, 100), false, 'no voice may exceed six');
  assert.equal(canAdmitCrustVoice(2, 100, 120), false, 'too soon');
  assert.equal(canAdmitCrustVoice(2, 100, 135), true, 'exactly at the interval');
  assert.equal(canAdmitCrustVoice(6, 0, 200), false, 'all voices busy even long after');

  // Seeded variation: same seed => identical sequence, different seed => different.
  const collect = (seed: number): number[] => {
    const p = new CrustVoicePool(6, seed);
    const out: number[] = [];
    for (let i = 0; i < 6; i++) {
      assert.equal(p.tryAdmit(request(i * 300), profile), true, 'spaced requests fit six voices');
      out.push(p.spec.centerHz, p.spec.gain, p.spec.decayMs, p.spec.pan);
    }
    return out;
  };
  const a1 = collect(7);
  assert.deepEqual(a1, collect(7));
  assert.notDeepEqual(a1, collect(8));
  for (let i = 0; i < a1.length; i += 4) {
    const center = a1[i]!, gain = a1[i + 1]!, decay = a1[i + 2]!, pan = a1[i + 3]!;
    assert.ok(Math.abs(center - profile.centerHz) / profile.centerHz <= 0.0801, 'pitch jitter within ±8%');
    assert.ok(gain >= profile.gain * 0.45 * 0.85 - 1e-9 && gain <= profile.gain * 1.15 + 1e-9, 'gain follows intensity with bounded seeded jitter');
    assert.ok(decay >= 12, 'decay never collapses to zero');
    assert.ok(pan >= -1 && pan <= 1, 'pan stays in range');
  }
});

test('haptic routing maps events to tiered strengths with per-strength cooldowns', () => {
  assert.deepEqual(HAPTIC_STRENGTH_BY_EVENT, { crustCrack: 'light', repinchReset: 'medium', strongPress: 'heavy' });
  assert.deepEqual([...HAPTIC_EVENT_KINDS].sort(), ['crustCrack', 'repinchReset', 'strongPress']);
  const gate = new HapticGate();
  assert.equal(gate.admit('light', 1000), true);
  assert.equal(gate.admit('light', 1000 + hapticCooldownMs('light') - 0.01), false);
  assert.equal(gate.admit('light', 1000 + hapticCooldownMs('light')), true);
  assert.equal(gate.admit('medium', 1000), true, 'cooldowns are independent per strength');
  assert.equal(gate.admit('heavy', 1000), true);
  assert.equal(gate.admit('heavy', 1000 + hapticCooldownMs('heavy') - 1), false);
  assert.equal(gate.admit('heavy', 1000 + hapticCooldownMs('heavy')), true);
  assert.equal(gate.admit('heavy', Number.NaN), false, 'non-finite clock is rejected');
  assert.equal(gate.totalAdmitted, 5);
  assert.equal(gate.totalSuppressed, 2, 'NaN is rejected without consuming the cooldown slot');
  gate.reset();
  assert.equal(gate.lastTriggerMs('light'), -Infinity);
  assert.equal(gate.admit('light', 0), true);
});

test('audio lifecycle gates autoplay unlock, mute, background and interruption', () => {
  const lifecycle = new AudioLifecycle();
  assert.equal(lifecycle.phase, 'locked');
  assert.equal(lifecycle.silent, false);
  assert.equal(lifecycle.onUserGesture(), 'unlock');
  lifecycle.markRunning(true);
  assert.equal(lifecycle.phase, 'running');
  assert.equal(lifecycle.shouldSound, true);
  assert.equal(lifecycle.onUserGesture(), 'none', 'running unlocked context needs no retry');

  lifecycle.setMuted(true);
  assert.equal(lifecycle.silent, true);
  assert.equal(lifecycle.shouldSound, false);
  lifecycle.setMuted(false);
  assert.equal(lifecycle.shouldSound, true);

  assert.equal(lifecycle.setHidden(true), 'suspend');
  assert.equal(lifecycle.silent, true);
  assert.equal(lifecycle.shouldSound, false);
  // The engine calls markRunning(false) once the host context is suspended.
  lifecycle.markRunning(false);
  assert.equal(lifecycle.phase, 'suspended');
  assert.equal(lifecycle.onUserGesture(), 'resume');
  assert.equal(lifecycle.setHidden(false), 'resume', 'returning to foreground asks the host to resume');
  lifecycle.markRunning(true);
  assert.equal(lifecycle.phase, 'running');
  assert.equal(lifecycle.silent, false);

  assert.equal(lifecycle.setInterrupted(true), 'suspend');
  assert.equal(lifecycle.silent, true);
  lifecycle.markRunning(false);
  assert.equal(lifecycle.setInterrupted(false), 'resume');
  lifecycle.markRunning(true);
  assert.equal(lifecycle.silent, false);
  assert.equal(lifecycle.shouldSound, true);

  // A hidden context never auto-resumes just because the gesture handler ran.
  lifecycle.setHidden(true);
  assert.equal(lifecycle.silent, true);
  assert.equal(lifecycle.shouldSound, false);

  // A rejected first unlock keeps the context locked until another gesture.
  const locked = new AudioLifecycle();
  locked.markRunning(false);
  assert.equal(locked.phase, 'locked');
  assert.equal(locked.onUserGesture(), 'unlock');
  locked.markRunning(true);
  assert.equal(locked.phase, 'running');
  locked.reset();
  assert.equal(locked.phase, 'locked');
  assert.equal(locked.isMuted, false);
});

import test from 'node:test';
import assert from 'node:assert/strict';
import { AudioEngine } from '../apps/minigame/src/audio/AudioEngine';
import type { IPlatformBridge } from '../packages/platform-adapters/src/index';
import { AUDIO_SYNTH_CALIBRATION, type HapticStrength } from '../packages/audio-synth/src/index';
import type { AudioManifestSlice } from '../apps/minigame/src/audio/AudioEngine';

/* ----------------------------- fake Web Audio ----------------------------- */

type ParamOp = { op: string; value: number; time: number; extra?: number };

class FakeParam {
  value: number;
  history: ParamOp[] = [];

  constructor(value = 0) {
    this.value = value;
  }

  setValueAtTime(value: number, startTime: number): this {
    this.value = value;
    this.history.push({ op: 'set', value, time: startTime });
    return this;
  }

  linearRampToValueAtTime(value: number, endTime: number): this {
    this.value = value;
    this.history.push({ op: 'linear', value, time: endTime });
    return this;
  }

  exponentialRampToValueAtTime(value: number, endTime: number): this {
    if (!(value > 0)) throw new Error(`exponentialRampToValueAtTime requires a positive target, got ${value}`);
    this.value = value;
    this.history.push({ op: 'exp', value, time: endTime });
    return this;
  }

  setTargetAtTime(target: number, startTime: number, timeConstant: number): this {
    this.value = target;
    this.history.push({ op: 'target', value: target, time: startTime, extra: timeConstant });
    return this;
  }

  cancelScheduledValues(startTime: number): this {
    this.history.push({ op: 'cancel', value: 0, time: startTime });
    return this;
  }

  last(op?: string): ParamOp | undefined {
    for (let i = this.history.length - 1; i >= 0; i--) {
      if (!op || this.history[i]!.op === op) return this.history[i];
    }
    return undefined;
  }
}

class FakeNode {
  destinations: unknown[] = [];
  disconnected = false;

  connect<T>(destination: T): T {
    this.destinations.push(destination);
    return destination;
  }

  disconnect(): void {
    this.disconnected = true;
    this.destinations = [];
  }
}

class FakeGain extends FakeNode {
  gain = new FakeParam(1);
}

class FakeFilter extends FakeNode {
  type = 'lowpass';
  frequency = new FakeParam(350);
  Q = new FakeParam(1);
}

class FakeSource extends FakeNode {
  buffer: FakeBuffer | null = null;
  loop = false;
  playbackRate = new FakeParam(1);
  starts: number[] = [];
  stopped = false;

  start(when = 0): void {
    this.starts.push(when);
  }

  stop(): void {
    this.stopped = true;
  }
}

class FakeBuffer {
  readonly channels: Float32Array[];

  constructor(
    readonly numberOfChannels: number,
    readonly length: number,
    readonly sampleRate: number,
  ) {
    this.channels = Array.from({ length: Math.max(1, numberOfChannels) }, () => new Float32Array(length));
  }

  getChannelData(channel: number): Float32Array {
    return this.channels[channel]!;
  }
}

class FakePanner extends FakeNode {
  pan = new FakeParam(0);
}

class FakeCompressor extends FakeNode {
  threshold = new FakeParam(-24);
  knee = new FakeParam(30);
  ratio = new FakeParam(12);
  attack = new FakeParam(0.003);
  release = new FakeParam(0.25);
}

class FakeAudioContext {
  state: 'suspended' | 'running' | 'closed' = 'suspended';
  currentTime = 0;
  sampleRate = 22050;
  destination = new FakeNode();
  onstatechange: (() => void) | null = null;
  gains: FakeGain[] = [];
  filters: FakeFilter[] = [];
  sources: FakeSource[] = [];
  buffers: FakeBuffer[] = [];
  panners: FakePanner[] = [];
  compressors: FakeCompressor[] = [];
  resumeCalls = 0;
  suspendCalls = 0;
  closeCalls = 0;
  resumeMode: 'resolve' | 'reject' | 'sync' = 'resolve';
  suspendMode: 'resolve' | 'reject' = 'resolve';

  createGain(): FakeGain {
    const node = new FakeGain();
    this.gains.push(node);
    return node;
  }

  createBiquadFilter(): FakeFilter {
    const node = new FakeFilter();
    this.filters.push(node);
    return node;
  }

  createBufferSource(): FakeSource {
    const node = new FakeSource();
    this.sources.push(node);
    return node;
  }

  createBuffer(channels: number, length: number, sampleRate: number): FakeBuffer {
    const buffer = new FakeBuffer(channels, length, sampleRate);
    this.buffers.push(buffer);
    return buffer;
  }

  createStereoPanner(): FakePanner {
    const node = new FakePanner();
    this.panners.push(node);
    return node;
  }

  createDynamicsCompressor(): FakeCompressor {
    const node = new FakeCompressor();
    this.compressors.push(node);
    return node;
  }

  resume(): Promise<void> | undefined {
    this.resumeCalls++;
    if (this.resumeMode === 'reject') return Promise.reject(new Error('autoplay blocked'));
    this.state = 'running';
    this.onstatechange?.();
    return this.resumeMode === 'sync' ? undefined : Promise.resolve();
  }

  suspend(): Promise<void> {
    this.suspendCalls++;
    if (this.suspendMode === 'reject') return Promise.reject(new Error('already suspended'));
    this.state = 'suspended';
    this.onstatechange?.();
    return Promise.resolve();
  }

  close(): Promise<void> {
    this.closeCalls++;
    this.state = 'closed';
    return Promise.resolve();
  }
}

interface MockBridge {
  bridge: IPlatformBridge;
  vibrateCalls: HapticStrength[];
  fireInterruption(active: boolean): void;
  unsubscribeCalls(): number;
  listenerCount(): number;
}

function createBridge(
  ctx: FakeAudioContext | null,
  options: { webaudio?: boolean; vibrate?: boolean | ((strength: HapticStrength) => boolean) } = {},
): MockBridge {
  const vibrateCalls: HapticStrength[] = [];
  const listeners = new Set<(active: boolean) => void>();
  let unsubscribed = 0;
  const bridge = {
    capabilities: { webaudio: options.webaudio ?? ctx !== null },
    createAudioContext: () => {
      if (!ctx) throw new Error('audio context unavailable');
      return ctx;
    },
    onAudioInterruption(callback: (active: boolean) => void): () => void {
      listeners.add(callback);
      return () => {
        unsubscribed++;
        listeners.delete(callback);
      };
    },
    vibrateShort(strength: HapticStrength): boolean {
      vibrateCalls.push(strength);
      if (typeof options.vibrate === 'function') return options.vibrate(strength);
      return options.vibrate ?? true;
    },
  };
  return {
    bridge: bridge as unknown as IPlatformBridge,
    vibrateCalls,
    fireInterruption(active: boolean) {
      for (const listener of [...listeners]) listener(active);
    },
    unsubscribeCalls: () => unsubscribed,
    listenerCount: () => listeners.size,
  };
}

const MANIFEST: AudioManifestSlice = {
  bagProfile: 'opp_crisp_v1',
  crustPool: 'eggshell_crack',
  coreProfile: 'lava_squelch',
  viscosity: 0.5,
  elasticity: 0.5,
  stretchCohesion: 0.5,
  colorMixRate: 0.5,
};

async function flush(): Promise<void> {
  await Promise.resolve();
  await Promise.resolve();
  await new Promise((resolve) => setImmediate(resolve));
}

function makeFrame(overrides: Record<string, number | boolean> = {}) {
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
    ...overrides,
  };
}

function setup(options: { seed?: number } = {}) {
  const ctx = new FakeAudioContext();
  const mock = createBridge(ctx);
  const clock = { t: 0 };
  const engine = new AudioEngine(mock.bridge, MANIFEST, { now: () => clock.t, seed: options.seed ?? 42 });
  return { ctx, mock, clock, engine };
}

async function makeRunning(options: { seed?: number } = {}) {
  const s = setup(options);
  s.engine.onUserGesture();
  await flush();
  assert.equal(s.engine.diagnostics().unlocked, true);
  return s;
}

/* --------------------------------- tests ---------------------------------- */

test('engine builds one procedural graph with zero recorded assets and fixed node count', async () => {
  const { ctx, engine, clock } = await makeRunning();
  const diag = engine.diagnostics();
  assert.equal(diag.available, true);
  assert.equal(diag.contextState, 'running');
  assert.equal(diag.phase, 'running');
  assert.equal(diag.unlocked, true);
  assert.equal(diag.updateErrors, 0);

  // Two synthesized noise buffers (white + pink) at the calibrated sample rate.
  assert.equal(ctx.buffers.length, 2);
  for (const buffer of ctx.buffers) {
    assert.equal(buffer.numberOfChannels, 1);
    assert.equal(buffer.length, Math.floor(22050 * 1.5));
    assert.equal(buffer.sampleRate, 22050);
    const data = buffer.getChannelData(0);
    let peak = 0;
    let sumSquares = 0;
    for (let i = 0; i < data.length; i++) {
      const sample = data[i]!;
      assert.ok(Number.isFinite(sample) && sample >= -1 && sample <= 1, 'samples stay normalized');
      peak = Math.max(peak, Math.abs(sample));
      sumSquares += sample * sample;
    }
    assert.ok(peak > 0.2, 'noise buffer is populated');
    assert.ok(Math.sqrt(sumSquares / data.length) > 0.05, 'noise buffer has audible energy');
  }
  assert.notDeepEqual([...ctx.buffers[0]!.getChannelData(0).slice(0, 64)], [...ctx.buffers[1]!.getChannelData(0).slice(0, 64)]);

  // Master chain: master -> compressor -> destination.
  assert.equal(ctx.compressors.length, 1);
  assert.ok(ctx.compressors[0]!.destinations.includes(ctx.destination), 'limiter feeds destination');
  assert.ok(ctx.gains[0]!.destinations.includes(ctx.compressors[0]!), 'master bus feeds limiter');

  // 19 reserved source nodes (4 noise beds, 3 squelch pulses, 6 x 2 crust layers), all started once at t=0.
  assert.equal(ctx.sources.length, 19);
  for (const source of ctx.sources) {
    assert.equal(source.starts.length, 1, 'each source starts exactly once');
    assert.equal(source.starts[0], 0);
    assert.equal(source.loop, true);
    assert.ok(source.buffer !== null, 'every source is bound to a synthesized buffer');
    assert.ok(source.buffer === ctx.buffers[0] || source.buffer === ctx.buffers[1]);
  }
  assert.equal(ctx.panners.length, AUDIO_SYNTH_CALIBRATION.crustPoolMaxVoices);

  // Fixed graph: 65 nodes total (20 gains, 19 filters, 6 panners, 1 compressor, 19 sources).
  assert.equal(diag.nodeCount, 65);
  assert.equal(diag.nodeCount, ctx.gains.length + ctx.filters.length + ctx.panners.length + ctx.compressors.length + ctx.sources.length);

  // Drive 600 frames with movement, squeeze and fracture requests: no audio nodes are created.
  const gainsBefore = ctx.gains.length;
  const sourcesBefore = ctx.sources.length;
  for (let i = 0; i < 600; i++) {
    clock.t += 16;
    ctx.currentTime += 0.016;
    engine.update(
      makeFrame({
        pointerSpeed: 0.4 + 0.5 * Math.abs(Math.sin(i * 0.1)),
        bagStrainRate: 0.3,
        coreShearEnergy: 0.5,
        squeezeRate: 0.6,
        coreMix: 0.7,
        pinchAmount: 0.4,
        stillMs: 0,
      }),
    );
    engine.requestCrustVoice({ pool: 'eggshell_crack', intensity: 0.8, pan: 0.5, timeMs: clock.t });
  }
  assert.equal(ctx.gains.length, gainsBefore);
  assert.equal(ctx.sources.length, sourcesBefore);
  assert.equal(engine.diagnostics().nodeCount, 65);
  assert.equal(engine.diagnostics().updateErrors, 0, engine.lastError);
  assert.ok(engine.diagnostics().bubblesTriggered > 0);
  assert.ok(engine.diagnostics().crustAdmitted > 0);
  assert.ok(engine.diagnostics().crustRejected > 0);
  assert.ok(engine.diagnostics().crustActive <= 6);
  engine.dispose();
});

test('bag film tone follows touch speed/strain and is hard-silent by 80 ms of stillness', async () => {
  const { ctx, engine, clock } = await makeRunning();
  const bagFilter = ctx.filters[0]!;
  const bagGainNode = bagFilter.destinations[0] as FakeGain;
  assert.ok(bagGainNode instanceof FakeGain);
  const bagSource = ctx.sources[0]!;

  // Slow touch.
  clock.t += 16;
  ctx.currentTime += 0.016;
  engine.update(makeFrame({ pointerSpeed: 0.1 }));
  const slow = engine.diagnostics();
  assert.ok(slow.bagGain > 0 && slow.bagCutoffHz > 0 && slow.bagRate >= 0.85);
  assert.equal(bagFilter.frequency.last('target')?.value, slow.bagCutoffHz);
  assert.equal(bagSource.playbackRate.last('target')?.value, slow.bagRate);
  assert.equal(bagGainNode.gain.last('target')?.value, slow.bagGain);

  // Fast touch: louder, brighter and pitch/rate rises on the real source node.
  clock.t += 16;
  ctx.currentTime += 0.016;
  engine.update(makeFrame({ pointerSpeed: 0.9 }));
  const fast = engine.diagnostics();
  assert.ok(fast.bagGain > slow.bagGain, 'faster touch is louder');
  assert.ok(fast.bagCutoffHz > slow.bagCutoffHz, 'faster touch raises the band-pass cutoff');
  assert.ok(fast.bagRate > slow.bagRate, 'faster touch raises the noise playback rate');
  assert.equal(bagFilter.frequency.last('target')?.value, fast.bagCutoffHz);
  assert.equal(bagSource.playbackRate.last('target')?.value, fast.bagRate);
  assert.equal(bagGainNode.gain.last('target')?.value, fast.bagGain);

  // Strain alone (film movement with no pointer speed) excites the film channel.
  clock.t += 16;
  ctx.currentTime += 0.016;
  engine.update(makeFrame({ bagStrainRate: 0.7 }));
  assert.ok(engine.diagnostics().bagGain > 0);

  // Just before the fade window (68 ms) gain is still steered by setTargetAtTime.
  clock.t += 16;
  ctx.currentTime += 0.016;
  engine.update(makeFrame({ pointerSpeed: 0.5, stillMs: 67 }));
  const beforeFade = engine.diagnostics();
  assert.ok(beforeFade.bagGain > 0);
  assert.equal(bagGainNode.gain.last('target')?.value, beforeFade.bagGain);

  // Inside the 12 ms fade window: a linear ramp that lands at motionStop + 80 ms.
  clock.t += 16;
  ctx.currentTime += 0.001;
  engine.update(makeFrame({ pointerSpeed: 0.5, stillMs: 74 }));
  const ramp = bagGainNode.gain.last('linear');
  assert.ok(ramp, 'fade window applies a linear ramp');
  assert.equal(ramp!.value, 0);
  assert.ok(Math.abs(ramp!.time - (ctx.currentTime + 0.006)) < 1e-9, 'ramp ends at motionStop + 80 ms');
  const airRamp = (ctx.filters[1]!.destinations[0] as FakeGain).gain.last('linear');
  assert.ok(airRamp && airRamp.value === 0, 'airy layer fades together with the body layer');

  // At 80 ms: hard zero, no residue.
  clock.t += 16;
  ctx.currentTime += 0.016;
  engine.update(makeFrame({ pointerSpeed: 0.5, stillMs: 80 }));
  assert.equal(engine.diagnostics().bagGain, 0);
  assert.equal(bagGainNode.gain.last('set')?.value, 0);
  assert.equal((ctx.filters[1]!.destinations[0] as FakeGain).gain.last('set')?.value, 0);
  assert.equal(engine.diagnostics().bagGain, 0);
  engine.dispose();
});

test('core squelch is driven by mix/squeeze/pinch and pulses stay gated while locked or muted', async () => {
  const ctx = new FakeAudioContext();
  const mock = createBridge(ctx);
  const clock = { t: 0 };
  const engine = new AudioEngine(mock.bridge, MANIFEST, { now: () => clock.t, seed: 7 });
  const squeezeFrame = makeFrame({
    coreShearEnergy: 0.8,
    squeezeRate: 0.9,
    coreMix: 0.9,
    pinchSpeed: 0.8,
    pinchAmount: 0.9,
  });

  // Before the first gesture: planner runs, but no pulse is scheduled into a frozen context.
  for (let i = 0; i < 30; i++) {
    clock.t += 16;
    engine.update(squeezeFrame);
  }
  assert.equal(engine.diagnostics().bubblesTriggered, 0, 'locked context schedules nothing');
  assert.equal(engine.diagnostics().unlocked, false);
  assert.equal(engine.requestCrustVoice({ pool: 'eggshell_crack', intensity: 1, pan: 0.5, timeMs: 100 }), false);
  assert.equal(engine.diagnostics().crustAdmitted, 0, 'crust events are ignored until the graph is live');

  engine.onUserGesture();
  await flush();
  assert.equal(engine.diagnostics().unlocked, true);
  ctx.currentTime = 2;
  const coreGainNode = ctx.filters[3]!.destinations[0] as FakeGain; // coreBand -> coreWetGain
  const coreLowGainNode = ctx.filters[2]!.destinations[0] as FakeGain; // coreLowpass -> coreGain
  for (let i = 0; i < 30; i++) {
    clock.t += 16;
    ctx.currentTime += 0.016;
    engine.update(squeezeFrame);
  }
  const squeeze = engine.diagnostics();
  assert.ok(squeeze.coreGain > 0, 'squeeze produces the core channel');
  assert.ok(squeeze.bubblesTriggered > 0, 'sustained squeeze emits pulses once unlocked');
  assert.equal(coreLowGainNode.gain.last('target')?.value, squeeze.coreGain);
  assert.equal(coreGainNode.gain.last('target')?.value, squeeze.coreGain * engine.planner.coreProfile.wet);
  assert.ok(squeeze.coreLowpassHz > 0 && squeeze.coreResonanceHz > 0);
  assert.equal(engine.diagnostics().updateErrors, 0, engine.lastError);

  // The pulse voice envelopes are scheduled on real nodes with a positive decay ramp.
  const pulseGains = ctx.gains.slice(5, 8);
  assert.ok(pulseGains.some((g) => g.gain.history.some((op) => op.op === 'exp' && op.value > 0)), 'pulse voice scheduled');
  assert.ok(pulseGains.some((g) => g.gain.history.some((op) => op.op === 'linear' && op.value === 0)), 'pulse voice returns to silence');

  // Muting stops core gain and suppresses pulses/voices while keeping the graph intact.
  engine.setMasterMuted(true);
  assert.equal(engine.diagnostics().silent, true);
  const mutedBubbles = engine.diagnostics().bubblesTriggered;
  for (let i = 0; i < 20; i++) {
    clock.t += 16;
    ctx.currentTime += 0.016;
    engine.update(squeezeFrame);
  }
  assert.equal(engine.diagnostics().coreGain, 0);
  assert.equal(engine.diagnostics().bagGain, 0);
  assert.equal(engine.diagnostics().bubblesTriggered, mutedBubbles, 'no pulses while muted');
  assert.equal(engine.requestCrustVoice({ pool: 'eggshell_crack', intensity: 1, pan: 0.5, timeMs: 200 }), false);
  assert.equal(ctx.gains[0]!.gain.last('target')?.value, 0, 'master target is zero while muted');
  engine.setMasterMuted(false);
  assert.ok(Math.abs((ctx.gains[0]!.gain.last('target')?.value ?? 0) - 0.35) < 1e-9, 'silky master target restored when unmuted');
  assert.equal(engine.diagnostics().silent, false);

  // Stillness fades the core out.
  for (let i = 0; i < 40; i++) {
    clock.t += 16;
    ctx.currentTime += 0.016;
    engine.update(makeFrame({ stillMs: 520, coreMix: 0.5 }));
  }
  assert.equal(engine.diagnostics().coreGain, 0);
  engine.dispose();
});

test('crust fracture voices use six reserved channels, 35 ms spacing and per-slot envelopes', async () => {
  const { ctx, engine, clock } = await makeRunning({ seed: 1234 });
  ctx.currentTime = 3;
  const profile = engine.planner.crustProfile;
  assert.equal(profile, engine.planner.crustProfile);

  let admitted = 0;
  let rejected = 0;
  const seenSlots = new Set<number>();
  let last = -Infinity;
  for (let i = 0; i < 60; i++) {
    const timeMs = 1000 + i * 10;
    const ok = engine.requestCrustVoice({ pool: 'eggshell_crack', intensity: 0.8, pan: 0.3, timeMs });
    if (ok) {
      admitted++;
      const spec = engine.crustPool.spec;
      assert.ok(spec.slot >= 0 && spec.slot < 6, 'slot inside the six-channel pool');
      seenSlots.add(spec.slot);
      assert.ok(timeMs - last >= AUDIO_SYNTH_CALIBRATION.crustPoolMinIntervalMs, 'no event admitted inside the 35 ms window');
      last = timeMs;
      const highGainNode = ctx.gains[8 + 2 * spec.slot] as FakeGain;
      const bodyGainNode = ctx.gains[9 + 2 * spec.slot] as FakeGain;
      assert.equal(highGainNode.gain.history[0]?.op, 'cancel', 'envelope replaced from now');
      assert.equal(highGainNode.gain.history[0]?.time, ctx.currentTime);
      assert.equal(highGainNode.gain.last('set')?.value, 0.0001);
      assert.ok(highGainNode.gain.history.some((op) => op.op === 'linear' && Math.abs(op.value - Math.max(0.0002, spec.gain)) < 1e-12));
      assert.ok(highGainNode.gain.last('linear')?.value === 0, 'crust voice ends at zero');
      assert.ok(bodyGainNode.gain.history.some((op) => op.op === 'linear' && op.value > 0));
      const panner = ctx.panners[spec.slot]!;
      assert.equal(panner.pan.last('set')?.value, spec.pan);
    } else {
      rejected++;
    }
  }
  assert.equal(engine.diagnostics().crustAdmitted, admitted);
  assert.equal(engine.diagnostics().crustRejected, rejected);
  assert.equal(admitted + rejected, 60);
  assert.ok(admitted > 0 && rejected > 0);
  assert.ok(admitted <= Math.ceil(590 / 35) + 1, '35 ms spacing caps admissions');
  assert.ok(seenSlots.size >= 1 && seenSlots.size <= 6, 'pool rotates across at most six voices');
  assert.ok(ctx.gains[8 + 2 * engine.crustPool.spec.slot!] !== undefined);

  // After the busy window expires a fresh burst is admitted again, cycling all six slots.
  ctx.currentTime = 4;
  let admittedLater = 0;
  for (let i = 0; i < 24; i++) {
    const ok = engine.requestCrustVoice({ pool: 'eggshell_crack', intensity: 0.5, pan: 0.5, timeMs: 5000 + i * 80 });
    if (ok) admittedLater++;
  }
  assert.equal(admittedLater, 24, 'spacing frees the pool so every request fits');
  assert.equal(ctx.sources.length, 19, 'no voices were allocated beyond the reserved six');
  assert.equal(engine.diagnostics().updateErrors, 0, engine.lastError);
  engine.dispose();
});

test('haptics route through IPlatformBridge.vibrateShort with per-strength cooldowns and graceful degradation', async () => {
  const { mock, engine } = setup();
  assert.equal(engine.requestHaptic('light', 1000), true);
  assert.equal(engine.requestHaptic('light', 1050), false, 'light cooldown is 140 ms');
  assert.equal(engine.requestHaptic('light', 1000 + 140 - 0.01), false);
  assert.equal(engine.requestHaptic('light', 1000 + 140), true);
  assert.equal(engine.requestHaptic('medium', 1000), true, 'medium is gated independently');
  assert.equal(engine.requestHaptic('heavy', 1000), true, 'heavy is gated independently');
  assert.equal(engine.requestHaptic('heavy', 1074), false, 'heavy cooldown is 75 ms');
  assert.equal(engine.requestHaptic('heavy', 1075), true);
  assert.deepEqual(mock.vibrateCalls, ['light', 'light', 'medium', 'heavy', 'heavy']);
  const d = engine.diagnostics();
  assert.equal(d.hapticsTriggered, 5);
  assert.equal(d.hapticsSuppressed, 3);
  assert.equal(engine.requestHaptic('light', Number.NaN), false);
  engine.dispose();
  assert.equal(engine.requestHaptic('light', 5000), false, 'disposed engine never vibrates');

  // Web without navigator.vibrate: bridge reports false, the engine degrades quietly.
  const webCtx = new FakeAudioContext();
  const webMock = createBridge(webCtx, { vibrate: false });
  const web = new AudioEngine(webMock.bridge, MANIFEST);
  assert.equal(web.requestHaptic('heavy', 100), false);
  assert.equal(web.requestHaptic('heavy', 500), false);
  assert.equal(webMock.vibrateCalls.length, 2, 'failed delivery is still rate limited at the bridge');

  // Host that throws from vibrateShort: swallowed, reported as not delivered.
  const throwingCtx = new FakeAudioContext();
  const throwing = createBridge(throwingCtx, {
    vibrate: () => {
      throw new Error('motor unavailable');
    },
  });
  const guarded = new AudioEngine(throwing.bridge, MANIFEST);
  assert.equal(guarded.requestHaptic('medium', 10), false);
  guarded.dispose();
  web.dispose();
});

test('haptics switch takes effect immediately and hidden/interrupted hosts stay silent', async () => {
  const { engine, mock } = await makeRunning();
  const before = engine.diagnostics().hapticsTriggered;
  engine.setHapticsEnabled(false);
  assert.equal(engine.isHapticsEnabled, false);
  assert.equal(engine.requestHaptic('heavy', 1000), false);
  assert.equal(engine.diagnostics().hapticsTriggered, before, 'switched-off haptics admit nothing');
  engine.setHapticsEnabled(true);
  assert.equal(engine.requestHaptic('heavy', 1000), true);
  assert.equal(engine.requestHaptic('heavy', 1030), false, 'cooldown still applies after re-enable');
  engine.setHidden(true);
  assert.equal(engine.requestHaptic('heavy', 3000), false, 'backgrounded host cannot vibrate');
  engine.setHidden(false);
  assert.equal(engine.requestHaptic('heavy', 3000), true);
  mock.fireInterruption(true);
  assert.equal(engine.requestHaptic('heavy', 6000), false, 'interrupted audio session also holds haptics');
  mock.fireInterruption(false);
  assert.equal(engine.requestHaptic('heavy', 6000), true);
  engine.dispose();
});

test('lifecycle unlocks synchronously on gesture, suspends on hide/interruption and resumes only when allowed', async () => {
  const { ctx, mock, engine } = setup();
  assert.equal(engine.diagnostics().phase, 'locked');
  assert.equal(engine.backendLabel, '待解锁');
  assert.equal(ctx.resumeCalls, 0);

  engine.onUserGesture();
  assert.equal(ctx.resumeCalls, 1, 'resume() is called inside the gesture turn');
  await flush();
  assert.equal(engine.diagnostics().phase, 'running');
  assert.equal(engine.diagnostics().unlocked, true);
  assert.equal(engine.backendLabel, '运行中');
  engine.setMasterMuted(true);
  assert.equal(engine.backendLabel, '运行中 · 静音');
  engine.setMasterMuted(false);
  assert.equal(engine.backendLabel, '运行中');
  engine.onUserGesture();
  await flush();
  assert.equal(ctx.resumeCalls, 1, 'already-running context is not resumed again');

  // Background / foreground.
  engine.setHidden(true);
  assert.equal(ctx.suspendCalls, 1);
  assert.equal(engine.diagnostics().phase, 'suspended');
  assert.equal(engine.backendLabel, '后台暂停');
  assert.equal(engine.diagnostics().silent, true);
  engine.setHidden(true);
  assert.equal(ctx.suspendCalls, 1, 'repeated hide is idempotent');
  engine.setHidden(false);
  await flush();
  assert.equal(ctx.resumeCalls, 2);
  assert.equal(engine.diagnostics().phase, 'running');
  assert.equal(engine.diagnostics().silent, false);
  assert.equal(engine.backendLabel, '运行中 · 待手势重建');

  // Host audio interruption (phone call, another app taking the audio session).
  mock.fireInterruption(true);
  assert.equal(ctx.suspendCalls, 2);
  assert.equal(engine.diagnostics().phase, 'suspended');
  assert.equal(engine.backendLabel, '已中断 · 待手势重建');
  assert.equal(engine.diagnostics().silent, true);
  mock.fireInterruption(true);
  assert.equal(ctx.suspendCalls, 2, 'duplicate interrupt is idempotent');
  mock.fireInterruption(false);
  await flush();
  assert.equal(ctx.resumeCalls, 3);
  assert.equal(engine.diagnostics().phase, 'running');
  assert.equal(engine.diagnostics().silent, false);

  // Interruption ending while still hidden must not auto-resume.
  engine.setHidden(true);
  const suspendsBefore = ctx.suspendCalls;
  mock.fireInterruption(true);
  mock.fireInterruption(false);
  await flush();
  assert.equal(engine.diagnostics().silent, true, 'hidden still mutes');
  assert.equal(engine.diagnostics().phase, 'suspended');
  assert.equal(ctx.resumeCalls, 3, 'no resume request while hidden');
  engine.setHidden(false);
  await flush();
  assert.equal(ctx.resumeCalls, 4);
  assert.equal(engine.diagnostics().phase, 'running');
  assert.ok(ctx.suspendCalls >= suspendsBefore);
  engine.dispose();
});

test('a rejected gesture unlock stays locked and the next gesture retries; sync and async resume both work', async () => {
  const { ctx, engine } = setup();
  ctx.resumeMode = 'reject';
  engine.onUserGesture();
  await flush();
  assert.equal(ctx.resumeCalls, 1);
  assert.equal(engine.diagnostics().unlocked, false);
  assert.equal(engine.diagnostics().phase, 'locked', 'failed first unlock does not pretend to run');
  assert.equal(engine.requestCrustVoice({ pool: 'eggshell_crack', intensity: 0.5, pan: 0.5, timeMs: 50 }), false);

  ctx.resumeMode = 'resolve';
  engine.onUserGesture();
  await flush();
  assert.equal(ctx.resumeCalls, 2);
  assert.equal(engine.diagnostics().phase, 'running');
  assert.equal(engine.diagnostics().unlocked, true);

  // Synchronous resume() (some hosts return undefined instead of a Promise).
  const sync = setup();
  sync.ctx.resumeMode = 'sync';
  sync.engine.onUserGesture();
  assert.equal(sync.engine.diagnostics().phase, 'running');
  sync.engine.dispose();

  // unlock() resolves to the settled state; unavailable graphs resolve false.
  const unlocked = await setup().engine.unlock();
  assert.equal(unlocked, true);
  engine.dispose();
});

test('engine degrades cleanly without Web Audio support or when host construction fails', async () => {
  const noAudio = createBridge(null, { webaudio: false });
  const plain = new AudioEngine(noAudio.bridge, MANIFEST);
  assert.equal(plain.available, false);
  assert.equal(plain.backendLabel, '降级 · 无WebAudio');
  assert.equal(plain.diagnostics().contextState, 'unsupported');
  assert.equal(await plain.unlock(), false);
  plain.onUserGesture();
  assert.equal(plain.diagnostics().phase, 'locked');
  plain.update(makeFrame({ pointerSpeed: 0.9, squeezeRate: 0.9, coreShearEnergy: 0.9 }));
  assert.equal(plain.diagnostics().bubblesTriggered, 0);
  assert.equal(plain.requestCrustVoice({ pool: 'eggshell_crack', intensity: 1, pan: 0.5, timeMs: 10 }), false);
  assert.equal(plain.requestHaptic('light', 0), true, 'haptics still work without audio');
  assert.equal(plain.diagnostics().updateErrors, 0);
  plain.dispose();
  plain.dispose();
  assert.equal(noAudio.unsubscribeCalls(), 1);

  // webaudio capability says yes but the host hands back a non-context object.
  const minimal = {
    capabilities: { webaudio: true },
    createAudioContext: () => ({}),
    onAudioInterruption: () => () => undefined,
    vibrateShort: () => false,
  } as unknown as IPlatformBridge;
  const broken = new AudioEngine(minimal, MANIFEST);
  assert.equal(broken.available, false);
  assert.equal(broken.diagnostics().contextState, 'unavailable');
  broken.update(makeFrame({ pointerSpeed: 1 }));
  assert.equal(broken.diagnostics().bubblesTriggered, 0, 'no graph means no pulse can be scheduled');
  assert.equal(broken.diagnostics().updateErrors, 0);
  broken.dispose();

  // A throwing host factory is contained.
  const raising = {
    capabilities: { webaudio: true },
    createAudioContext: () => {
      throw new Error('constructor exploded');
    },
    onAudioInterruption: () => () => undefined,
    vibrateShort: () => false,
  } as unknown as IPlatformBridge;
  const contained = new AudioEngine(raising, MANIFEST);
  // Graph construction is lazy (avoids pre-gesture AudioContext warnings); the
  // throwing factory is first exercised on the unlocking gesture and contained.
  assert.equal(contained.available, false);
  assert.equal(contained.lastError, '');
  contained.onUserGesture();
  assert.equal(contained.available, false);
  assert.equal(contained.backendLabel, '降级 · 创建失败');
  assert.match(contained.lastError, /constructor exploded/);
  contained.dispose();
});

test('update errors are contained, reported, and recovery continues without leaking nodes', async () => {
  const { ctx, engine, clock } = await makeRunning();
  const bagGainNode = ctx.filters[0]!.destinations[0] as FakeGain;
  const original = bagGainNode.gain.setTargetAtTime;
  bagGainNode.gain.setTargetAtTime = () => {
    throw new Error('synthetic param failure');
  };
  clock.t += 16;
  ctx.currentTime += 0.016;
  engine.update(makeFrame({ pointerSpeed: 0.6 }));
  assert.equal(engine.diagnostics().updateErrors, 1);
  assert.match(engine.lastError, /synthetic param failure/);
  bagGainNode.gain.setTargetAtTime = original;

  clock.t += 16;
  ctx.currentTime += 0.016;
  engine.update(makeFrame({ pointerSpeed: 0.6 }));
  assert.equal(engine.diagnostics().updateErrors, 1, 'recovered on the next frame');
  assert.ok(engine.diagnostics().bagGain > 0);

  // Paused context detected by polling even without statechange events.
  ctx.state = 'suspended';
  clock.t += 16;
  ctx.currentTime += 0.016;
  engine.update(makeFrame({ pointerSpeed: 0.6 }));
  assert.equal(engine.diagnostics().phase, 'suspended');
  engine.dispose();
});

test('dispose stops all sources, closes the context, unsubscribes and ignores later calls', async () => {
  const { ctx, mock, engine } = await makeRunning();
  mock.fireInterruption(true);
  await flush();
  assert.equal(ctx.state, 'suspended');
  for (const source of ctx.sources) assert.equal(source.stopped, false);
  engine.dispose();
  assert.equal(mock.unsubscribeCalls(), 1);
  assert.equal(mock.listenerCount(), 0);
  assert.equal(ctx.closeCalls, 1);
  for (const source of ctx.sources) assert.equal(source.stopped, true, 'every source is stopped on dispose');
  assert.equal(engine.available, false);
  engine.dispose();
  assert.equal(ctx.closeCalls, 1, 'second dispose is a no-op');
  mock.fireInterruption(false);
  engine.onUserGesture();
  engine.update(makeFrame({ pointerSpeed: 1 }));
  assert.equal(engine.requestCrustVoice({ pool: 'eggshell_crack', intensity: 1, pan: 0.5, timeMs: 10 }), false);
});

/* ------------------- M4 A1: stale graph rebuild on gesture ------------------- */

interface CycleHarness {
  bridge: IPlatformBridge;
  contexts: FakeAudioContext[];
  listenerCount(): number;
}

function createCycleBridge(factory: () => FakeAudioContext): CycleHarness {
  const contexts: FakeAudioContext[] = [];
  const listeners = new Set<(active: boolean) => void>();
  const bridge = {
    capabilities: { webaudio: true },
    createAudioContext: () => {
      const ctx = factory();
      contexts.push(ctx);
      return ctx;
    },
    onAudioInterruption(callback: (active: boolean) => void): () => void {
      listeners.add(callback);
      return () => {
        listeners.delete(callback);
      };
    },
    vibrateShort: () => true,
  };
  return {
    bridge: bridge as unknown as IPlatformBridge,
    contexts,
    listenerCount: () => listeners.size,
  };
}

test('M4 A1: suspend/background rebuilds exactly once inside the next synchronous gesture, never on show', async () => {
  const harness = createCycleBridge(() => new FakeAudioContext());
  const engine = new AudioEngine(harness.bridge, MANIFEST, { seed: 5 });

  // Foreground gesture before any suspension: first build, no rebuild.
  engine.onUserGesture();
  await flush();
  assert.equal(harness.contexts.length, 1, 'first gesture builds the graph once');
  assert.equal(engine.diagnostics().phase, 'running');
  engine.onUserGesture();
  await flush();
  assert.equal(harness.contexts.length, 1, 'subsequent foreground gestures do not rebuild');
  assert.equal(harness.contexts[0]!.closeCalls, 0);

  // Background -> foreground: onShow may resume the old context but must not rebuild.
  engine.setHidden(true);
  assert.equal(harness.contexts[0]!.suspendCalls, 1);
  engine.setHidden(false);
  await flush();
  assert.equal(harness.contexts.length, 1, 'onShow does not rebuild');
  assert.equal(harness.contexts[0]!.closeCalls, 0);

  // First gesture after the background cycle closes the stale graph and builds one fresh graph.
  engine.onUserGesture();
  await flush();
  assert.equal(harness.contexts.length, 2, 'gesture rebuilds exactly once');
  assert.equal(harness.contexts[0]!.closeCalls, 1, 'the stale context is closed');
  assert.equal(harness.contexts[0]!.state, 'closed');
  for (const source of harness.contexts[0]!.sources) assert.equal(source.stopped, true, 'stale sources stopped');
  assert.equal(harness.contexts[1]!.state, 'running', 'fresh graph resumed in the same gesture');
  assert.equal(engine.diagnostics().nodeCount, 65);
  assert.equal(engine.diagnostics().phase, 'running');
  assert.equal(engine.diagnostics().available, true);

  // A second gesture right after the rebuild is a no-op.
  engine.onUserGesture();
  await flush();
  assert.equal(harness.contexts.length, 2, 'second gesture does not rebuild again');
  assert.equal(harness.contexts[1]!.closeCalls, 0);

  // dispose after foreground use must not rebuild.
  engine.dispose();
  assert.equal(harness.contexts.length, 2, 'dispose never rebuilds');
  assert.equal(harness.contexts[1]!.closeCalls, 1);
  assert.equal(harness.listenerCount(), 0);
});

test('M4 A1: host audio interruption marks the graph stale and the next gesture rebuilds once', async () => {
  const harness = createCycleBridge(() => new FakeAudioContext());
  let interruptionCallback: ((active: boolean) => void) | null = null;
  const bridge = harness.bridge as unknown as {
    onAudioInterruption: (cb: (active: boolean) => void) => () => void;
  };
  const originalOnInterruption = bridge.onAudioInterruption.bind(bridge);
  bridge.onAudioInterruption = (cb) => {
    interruptionCallback = cb;
    return originalOnInterruption(cb);
  };
  const engine = new AudioEngine(harness.bridge, MANIFEST, { seed: 6 });
  engine.onUserGesture();
  await flush();
  assert.equal(harness.contexts.length, 1);
  assert.ok(interruptionCallback);
  interruptionCallback!(true);
  assert.equal(harness.contexts[0]!.suspendCalls, 1);
  assert.equal(engine.diagnostics().phase, 'suspended');
  // Host lies: context reports running afterwards. The stale graph must not
  // let that host state flip the lifecycle back to running before a gesture.
  harness.contexts[0]!.state = 'running';
  engine.update(makeFrame({ pointerSpeed: 0.5 }));
  assert.equal(engine.diagnostics().unlocked, false);
  assert.equal(engine.diagnostics().phase, 'suspended');
  engine.onUserGesture();
  await flush();
  assert.equal(harness.contexts.length, 2, 'one rebuild on the gesture after interruption');
  assert.equal(harness.contexts[0]!.closeCalls, 1);
  assert.equal(harness.contexts[1]!.state, 'running');
  assert.equal(engine.diagnostics().phase, 'running');
  engine.onUserGesture();
  await flush();
  assert.equal(harness.contexts.length, 2);

  // A throwing ctx.close() is contained and never blocks the rebuild.
  const throwingHarness = createCycleBridge(() => new FakeAudioContext());
  const throwing = new AudioEngine(throwingHarness.bridge, MANIFEST, { seed: 7 });
  throwing.onUserGesture();
  await flush();
  throwingHarness.contexts[0]!.close = () => {
    throw new Error('close failed on stale host context');
  };
  throwing.setHidden(true);
  throwing.setHidden(false);
  await flush();
  throwing.onUserGesture();
  await flush();
  assert.equal(throwingHarness.contexts.length, 2, 'rebuild still happens when close throws');
  assert.equal(throwing.diagnostics().available, true);
  assert.equal(throwing.diagnostics().nodeCount, 65);

  engine.dispose();
  throwing.dispose();
});

test('M4 A1: 50 background/foreground cycles leave only one live graph and leak nothing', async () => {
  const harness = createCycleBridge(() => new FakeAudioContext());
  const engine = new AudioEngine(harness.bridge, MANIFEST, { seed: 8 });
  engine.onUserGesture();
  await flush();
  assert.equal(harness.contexts.length, 1);

  for (let cycle = 0; cycle < 50; cycle++) {
    engine.setHidden(true);
    engine.setHidden(false);
    await flush();
    engine.onUserGesture();
    await flush();
  }
  assert.equal(harness.contexts.length, 1 + 50, 'exactly one fresh context per gesture after a hide');
  for (let i = 0; i < harness.contexts.length - 1; i++) {
    const old = harness.contexts[i]!;
    assert.equal(old.closeCalls, 1, `old context ${i} closed exactly once`);
    assert.equal(old.state, 'closed');
    assert.equal(old.sources.length, 19);
    assert.equal(old.gains.length + old.filters.length + old.panners.length + old.compressors.length + old.sources.length, 65);
    for (const source of old.sources) assert.equal(source.stopped, true, `old context ${i} sources stopped`);
  }
  const live = harness.contexts[harness.contexts.length - 1]!;
  assert.equal(live.closeCalls, 0);
  assert.equal(live.state, 'running');
  assert.equal(live.sources.length, 19, 'only the live graph holds sources');
  assert.equal(live.gains.length + live.filters.length + live.panners.length + live.compressors.length + live.sources.length, 65);
  assert.equal(engine.diagnostics().nodeCount, 65);
  assert.equal(engine.diagnostics().available, true);
  assert.equal(harness.listenerCount(), 1, 'interruption listener never accumulates');
  engine.dispose();
  assert.equal(live.closeCalls, 1);
  assert.equal(harness.listenerCount(), 0);
});

test('M4.1 silky master runs at 0.35 with gentle limiting; legacy A/B and style switches restore the original balance', async () => {
  const harness = createCycleBridge(() => new FakeAudioContext());
  const engine = new AudioEngine(harness.bridge, MANIFEST, { seed: 9 });
  engine.onUserGesture();
  await flush();
  assert.equal(harness.contexts.length, 1);
  const silkyCtx = harness.contexts[0]!;
  const silkyMaster = silkyCtx.gains[0]!;
  const silkyComp = silkyCtx.compressors[0]!;
  assert.ok(Math.abs(silkyMaster.gain.value - 0.35) < 1e-12, 'silky graph boots at 0.35');
  assert.ok(Math.abs((silkyMaster.gain.last('target')?.value ?? 0) - 0.35) < 1e-9, 'resume keeps the silky master target');
  assert.equal(silkyComp.threshold.value, -4);
  assert.equal(silkyComp.ratio.value, 2.5);
  assert.equal(silkyComp.knee.value, 12);
  assert.equal(silkyComp.attack.value, 0.015);
  assert.equal(silkyComp.release.value, 0.25);
  assert.equal(engine.diagnostics().calibrationVersion, 'm41-silky-2');

  engine.setAudioStyle('legacy');
  assert.equal(engine.currentAudioStyle, 'legacy');
  assert.equal(engine.diagnostics().calibrationVersion, 'm0-contract-1');
  assert.equal(silkyMaster.gain.last('target')?.value, 1, 'legacy restores unity master gain');
  assert.equal(silkyComp.threshold.last('target')?.value, -8, 'legacy restores the firmer limiter');
  assert.equal(silkyComp.ratio.last('target')?.value, 3);
  assert.equal(silkyCtx.gains.length, 20, 'style switch reuses the allocated graph');
  assert.equal(silkyCtx.compressors.length, 1);

  engine.setAudioStyle('silky');
  assert.ok(Math.abs((silkyMaster.gain.last('target')?.value ?? 0) - 0.35) < 1e-9);
  assert.equal(silkyComp.threshold.last('target')?.value, -4);
  assert.equal(silkyComp.ratio.last('target')?.value, 2.5);

  engine.setMasterMuted(true);
  assert.equal(silkyMaster.gain.last('target')?.value, 0);
  engine.setMasterMuted(false);
  assert.ok(Math.abs((silkyMaster.gain.last('target')?.value ?? 0) - 0.35) < 1e-9);
  assert.equal(silkyCtx.gains.length, 20);
  engine.dispose();

  const legacyHarness = createCycleBridge(() => new FakeAudioContext());
  const legacyEngine = new AudioEngine(legacyHarness.bridge, MANIFEST, { seed: 10, audioStyle: 'legacy' });
  legacyEngine.onUserGesture();
  await flush();
  const legacyCtx = legacyHarness.contexts[0]!;
  assert.equal(legacyCtx.gains[0]!.gain.value, 1);
  assert.equal(legacyCtx.gains[0]!.gain.last('target')?.value, 1);
  assert.equal(legacyCtx.compressors[0]!.threshold.value, -8);
  assert.equal(legacyCtx.compressors[0]!.ratio.value, 3);
  legacyEngine.dispose();
});

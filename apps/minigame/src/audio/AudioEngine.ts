/**
 * Procedural ASMR + haptic engine for every target.
 *
 * The engine owns a small platform-neutral WebAudio graph obtained through
 * IPlatformBridge.createAudioContext(). Every sound is synthesised live:
 *   - bag film:  white noise -> band-pass (frequency follows touch speed and
 *                film strain) -> gain (fades to zero within 80 ms of stillness)
 *   - core:      pink noise -> low-pass + resonant band-pass (follows core mix,
 *                squeeze speed and pinch) plus low-rate squelch pulses
 *   - crust:     six reserved fracture voices driven by SquishPhysics detached
 *                events, 35 ms minimum interval, seeded pitch/decay variation
 * No recording is ever loaded or played. Host APIs (audio context, vibration)
 * are reached only through the injected IPlatformBridge, never a concrete
 * platform namespace.
 */

import type { IPlatformBridge, HapticStrength } from '@squish-craft/platform-adapters';
import {
  AUDIO_CHANNELS,
  AUDIO_SYNTH_CALIBRATION,
  AUDIO_SYNTH_CALIBRATION_SILKY,
  AudioLifecycle,
  CrustVoicePool,
  HapticGate,
  SynthesisPlanner,
  softenCrustProfile,
  type AudioChannel,
  type AudioCalibration,
  type AudioLifecyclePhase,
  type AudioRateFrame,
  type AudioSynthContract,
  type CrustVoiceRequest,
  type CrustVoiceSpec,
  type SynthPlan,
} from '@squish-craft/audio-synth';

/* -------------------------------------------------------------------------- */
/* Structural audio-graph types (duck-typed; satisfied by DOM and WeChat)      */
/* -------------------------------------------------------------------------- */

interface AudioParamLike {
  value: number;
  setValueAtTime(value: number, startTime: number): unknown;
  linearRampToValueAtTime(value: number, endTime: number): unknown;
  exponentialRampToValueAtTime(value: number, endTime: number): unknown;
  setTargetAtTime(target: number, startTime: number, timeConstant: number): unknown;
  cancelScheduledValues(startTime: number): unknown;
}

interface AudioNodeLike {
  connect(destination: AudioNodeLike): unknown;
  disconnect?(): void;
}

interface GainLike extends AudioNodeLike {
  gain: AudioParamLike;
}

interface FilterLike extends AudioNodeLike {
  type: string;
  frequency: AudioParamLike;
  Q: AudioParamLike;
}

interface PannerLike extends AudioNodeLike {
  pan: AudioParamLike;
}

interface CompressorLike extends AudioNodeLike {
  threshold: AudioParamLike;
  knee: AudioParamLike;
  ratio: AudioParamLike;
  attack: AudioParamLike;
  release: AudioParamLike;
}

interface AudioBufferLike {
  getChannelData(channel: number): Float32Array;
}

interface BufferSourceLike extends AudioNodeLike {
  buffer: AudioBufferLike | null;
  loop: boolean;
  playbackRate: AudioParamLike;
  start(when?: number): void;
  stop?(when?: number): void;
}

interface GraphContextLike {
  readonly currentTime: number;
  readonly state?: string;
  readonly sampleRate?: number;
  readonly destination: AudioNodeLike;
  createGain(): GainLike;
  createBiquadFilter(): FilterLike;
  createBuffer(channels: number, length: number, sampleRate: number): AudioBufferLike;
  createBufferSource(): BufferSourceLike;
  createDynamicsCompressor?(): CompressorLike;
  createStereoPanner?(): PannerLike;
  resume?(): unknown;
  suspend?(): unknown;
  close?(): unknown;
  onstatechange?: (() => void) | null;
  removeEventListener?(type: string, listener: () => void): void;
}

/** Extra feel channels carried with AudioRateFrame; older callers may omit them. */
export interface EngineRateFrame extends AudioRateFrame {
  readonly coreMix?: number;
  readonly squeezeRate?: number;
  readonly pinchSpeed?: number;
  readonly pinchAmount?: number;
  readonly crush?: number;
}

/** Manifest slice needed by the engine (tokens + physical feel). */
export interface AudioManifestSlice {
  readonly bagProfile: string;
  readonly crustPool: string | null;
  readonly coreProfile: string;
  readonly viscosity: number;
  readonly elasticity: number;
  readonly stretchCohesion: number;
  readonly colorMixRate: number;
}

export type AudioStyle = 'silky' | 'legacy';

export interface AudioEngineOptions {
  /** Monotonic clock in milliseconds; injectable for deterministic tests. */
  readonly now?: () => number;
  /** Deterministic seed for the noise buffers and crust voice variation. */
  readonly seed?: number;
  /** Defaults to the M4.1 silky balance; legacy reproduces the pre-M4.1 mix. */
  readonly audioStyle?: AudioStyle;
}

export interface AudioDiagnostics {
  readonly available: boolean;
  readonly phase: AudioLifecyclePhase;
  readonly silent: boolean;
  readonly unlocked: boolean;
  readonly contextState: string;
  readonly contextTimeSec: number;
  readonly bagGain: number;
  readonly bagCutoffHz: number;
  readonly bagRate: number;
  readonly coreGain: number;
  readonly coreLowpassHz: number;
  readonly coreResonanceHz: number;
  readonly coreMix: number;
  readonly squeeze: number;
  readonly bubblesTriggered: number;
  readonly crustAdmitted: number;
  readonly crustRejected: number;
  readonly crustActive: number;
  readonly hapticsTriggered: number;
  readonly hapticsSuppressed: number;
  readonly updateErrors: number;
  readonly nodeCount: number;
  readonly audioStyle: AudioStyle;
  readonly calibrationVersion: string;
}

const WHITE_NOISE_SECONDS = 1.5;
const CORE_PULSE_VOICES = 3;
const BAG_FADE_START_MS = AUDIO_SYNTH_CALIBRATION_SILKY.bagStillFadeMs - AUDIO_SYNTH_CALIBRATION_SILKY.bagIdleRampMs;
const PULSE_DETUNE: readonly number[] = [0.92, 1.0, 1.09];
const SILKY_MASTER_GAIN = 0.35;
const LEGACY_MASTER_GAIN = 1;
const SILKY_DYNAMICS = Object.freeze({
  threshold: -4,
  knee: 12,
  ratio: 2.5,
  attack: 0.015,
  release: 0.25,
});
const LEGACY_DYNAMICS = Object.freeze({
  threshold: -8,
  knee: 20,
  ratio: 3,
  attack: 0.012,
  release: 0.22,
});

function clamp(value: number, min: number, max: number): number {
  return value < min ? min : value > max ? max : value;
}

function clamp01(value: number): number {
  return clamp(Number.isFinite(value) ? value : 0, 0, 1);
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

function mulberry32(state: number): () => number {
  let a = state | 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), a | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function looksLikeAudioContext(value: unknown): value is GraphContextLike {
  if (typeof value !== 'object' || value === null) return false;
  const ctx = value as Partial<GraphContextLike>;
  return (
    typeof ctx.createGain === 'function' &&
    typeof ctx.createBiquadFilter === 'function' &&
    typeof ctx.createBufferSource === 'function' &&
    typeof ctx.createBuffer === 'function' &&
    typeof ctx.currentTime === 'number' &&
    typeof ctx.destination === 'object' &&
    ctx.destination !== null
  );
}

function isPromiseLike(value: unknown): value is PromiseLike<unknown> {
  return typeof value === 'object' && value !== null && typeof (value as PromiseLike<unknown>).then === 'function';
}

interface CrustVoiceNodes {
  readonly highSource: BufferSourceLike;
  readonly highFilter: FilterLike;
  readonly highGain: GainLike;
  readonly bodySource: BufferSourceLike;
  readonly bodyFilter: FilterLike;
  readonly bodyGain: GainLike;
  readonly panner: PannerLike | null;
}

interface PulseVoiceNodes {
  readonly source: BufferSourceLike;
  readonly filter: FilterLike;
  readonly gain: GainLike;
  readonly detune: number;
  busyUntil: number;
}

interface GraphHandles {
  readonly ctx: GraphContextLike;
  readonly master: GainLike;
  readonly compressor: CompressorLike | null;
  readonly bagGain: GainLike;
  readonly bagAirGain: GainLike;
  readonly bagFilter: FilterLike;
  readonly bagAirFilter: FilterLike;
  readonly bagSource: BufferSourceLike;
  readonly bagAirSource: BufferSourceLike;
  readonly coreGain: GainLike;
  readonly coreWetGain: GainLike;
  readonly coreLowpass: FilterLike;
  readonly coreBand: FilterLike;
  readonly pulses: PulseVoiceNodes[];
  readonly crust: CrustVoiceNodes[];
  readonly allSources: BufferSourceLike[];
  nodeCount: number;
}

interface GraphSpec {
  readonly bag: Readonly<{ brightness: number; gainScale: number; q: number; air: number; rateScale: number }>;
  readonly crust: Readonly<{ centerHz: number; q: number; decayMs: number; bodyHz: number; bodyGain: number; gain: number; holdMs: number }>;
  readonly core: Readonly<{ lowpassHz: number; resonanceHz: number; q: number; gainScale: number; wet: number; bubbleRateHz: number; bubbleDecayMs: number; bubbleHz: number; releaseMs: number }>;
}

/** Mutable working frame reused every update tick; never allocated in frame(). */
interface MutableAcousticFrame {
  pointerSpeed: number;
  bagStrainRate: number;
  coreShearEnergy: number;
  reboundVelocity: number;
  stillMs: number;
  silent: boolean;
  coreMix: number;
  squeezeRate: number;
  pinchSpeed: number;
  pinchAmount: number;
  crush: number;
}

export class AudioEngine implements AudioSynthContract {
  readonly channels: readonly AudioChannel[] = AUDIO_CHANNELS;
  planner: SynthesisPlanner;
  readonly lifecycle = new AudioLifecycle();
  readonly crustPool: CrustVoicePool;
  readonly hapticGate = new HapticGate();

  private readonly bridge: IPlatformBridge;
  private readonly now: () => number;
  private readonly frame: MutableAcousticFrame = {
    pointerSpeed: 0,
    bagStrainRate: 0,
    coreShearEnergy: 0,
    reboundVelocity: 0,
    stillMs: 0,
    silent: true,
    coreMix: 0,
    squeezeRate: 0,
    pinchSpeed: 0,
    pinchAmount: 0,
    crush: 0,
  };
  private graph: GraphHandles | null = null;
  /**
   * Lifecycle-owned staleness flag. Host audio contexts (especially iOS and
   * WeChat after an interruption or background cycle) can keep reporting a
   * stale state, so rebuild decisions trust only this flag. It is set on hide,
   * interruption and suspend, and cleared only when the graph is closed.
   */
  private graphStale = false;
  private readonly seed: number;
  private manifestSlice: AudioManifestSlice;
  private audioStyle: AudioStyle;
  private disposed = false;
  private hapticsEnabled = true;
  private lastUpdateMs = -1;
  private bubblesTriggered = 0;
  private lastCrustRequestMs = 0;
  private updateErrors = 0;
  private lastErrorText = '';
  private unsubscribers: Array<() => void> = [];

  private readonly onContextStateChange = (): void => {
    const ctx = this.graph?.ctx;
    if (!ctx) return;
    if (this.graphStale) return;
    const running = ctx.state === 'running';
    this.lifecycle.markRunning(running);
  };

  private readonly onAudioInterruption = (active: boolean): void => {
    if (this.disposed) return;
    // Trust the lifecycle event, not the host context's possibly-stale state:
    // the graph will be rebuilt inside the next synchronous user gesture.
    if (active) this.graphStale = true;
    const action = this.lifecycle.setInterrupted(active);
    if (action === 'suspend') this.suspendForLifecycle();
    else if (action === 'resume') void this.tryResumeFromLifecycle();
  };

  constructor(bridge: IPlatformBridge, manifest: AudioManifestSlice, options: AudioEngineOptions = {}) {
    this.bridge = bridge;
    const perf = globalThis.performance;
    this.now =
      options.now ??
      (perf && typeof perf.now === 'function' ? () => perf.now() : () => Date.now());
    this.seed = options.seed ?? 0x2473a11;
    this.manifestSlice = manifest;
    this.audioStyle = options.audioStyle ?? 'silky';
    this.planner = this.makePlanner(manifest);
    this.crustPool = new CrustVoicePool(this.calibration.crustPoolMaxVoices, options.seed ?? 0x51c7c0de);
    // Never construct AudioContext at page load: browsers and mini-game hosts
    // emit autoplay warnings for a suspended context created before a gesture.
    // The graph is built lazily inside the first synchronous touch gesture.
    this.unsubscribers.push(bridge.onAudioInterruption(this.onAudioInterruption));
  }

  private get calibration(): AudioCalibration {
    return this.audioStyle === 'legacy' ? AUDIO_SYNTH_CALIBRATION : AUDIO_SYNTH_CALIBRATION_SILKY;
  }

  /** Active A/B audio branch. Defaults to the M4.1 silky balance. */
  get currentAudioStyle(): AudioStyle {
    return this.audioStyle;
  }

  private makePlanner(manifest: AudioManifestSlice): SynthesisPlanner {
    return new SynthesisPlanner(
      manifest.bagProfile,
      manifest.crustPool,
      manifest.coreProfile,
      {
        viscosity: manifest.viscosity,
        elasticity: manifest.elasticity,
        stretchCohesion: manifest.stretchCohesion,
        colorMixRate: manifest.colorMixRate,
      },
      this.calibration,
    );
  }

  /**
   * A/B switch between the M4.1 silky balance and the legacy M0/M2 balance.
   * The planner, master gain and limiter follow the style; the reserved audio
   * graph stays allocated, so switching never leaks nodes or re-locks audio.
   */
  setAudioStyle(style: AudioStyle): void {
    if (this.disposed || style === this.audioStyle) return;
    this.audioStyle = style;
    this.planner = this.makePlanner(this.manifestSlice);
    this.crustPool.reset();
    this.lastCrustRequestMs = 0;
    const graph = this.graph;
    if (graph) {
      this.applyMasterTarget();
      this.applyDynamics(graph);
    }
  }

  private effectiveCrustProfile() {
    const profile = this.planner.crustProfile;
    return this.audioStyle === 'legacy' ? profile : softenCrustProfile(profile);
  }

  /**
   * Switch acoustic profiles (SKU change). Replaces the planner and, when a
   * context already exists, rebuilds its graph with the new profile; otherwise
   * the next gesture builds it from the new planner.
   */
  configure(manifest: AudioManifestSlice): void {
    if (this.disposed) return;
    this.manifestSlice = manifest;
    this.planner = this.makePlanner(manifest);
    this.crustPool.reset();
    if (this.graph) {
      this.closeGraph();
      if (!this.ensureGraph()) return;
      this.lifecycle.markRunning(false);
      void this.tryResumeFromLifecycle();
    }
  }

  /** Build the lazy audio graph on demand; safe to call repeatedly. */
  private ensureGraph(allowStaleRebuild = false): boolean {
    if (this.disposed) return false;
    if (this.graph && this.graphStale) {
      // Rebuilding is only allowed from onUserGesture()'s synchronous call
      // stack, never from visibility callbacks or delayed host events.
      if (!allowStaleRebuild) return false;
      this.closeGraph();
    }
    if (this.graph) return true;
    if (!this.bridge.capabilities.webaudio) return false;
    try {
      this.graph = this.buildGraph(this.bridge, this.seed);
    } catch (error) {
      this.graph = null;
      this.lastErrorText = error instanceof Error ? error.message : String(error);
      return false;
    }
    const graph = this.graph;
    if (!graph) return false;
    try {
      graph.ctx.onstatechange = this.onContextStateChange;
    } catch {
      // Some minimal contexts expose a read-only onstatechange; polling update() covers them.
    }
    return true;
  }

  get available(): boolean {
    return this.graph !== null;
  }

  /**
   * Human-readable backend state derived only from the engine's own
   * lifecycle, graph and error records (never samples the hot path). Used by
   * RuntimeMetrics.audioBackend so telemetry reflects the real engine state
   * from construction through unlock, mute, background and degradation.
   */
  get backendLabel(): string {
    if (this.disposed) return '已释放';
    if (!this.bridge.capabilities.webaudio) return '降级 · 无WebAudio';
    if (this.graph === null) {
      return this.lastErrorText.length > 0 ? '降级 · 创建失败' : '待解锁';
    }
    if (this.lifecycle.isHidden) return '后台暂停';
    if (this.lifecycle.isInterrupted) return '已中断 · 待手势重建';
    if (this.lifecycle.phase === 'suspended') {
      return this.graphStale ? '已暂停 · 待手势重建' : '已暂停';
    }
    if (this.lifecycle.phase === 'locked') return '待解锁';
    if (this.graphStale) return '运行中 · 待手势重建';
    return this.lifecycle.isMuted ? '运行中 · 静音' : '运行中';
  }

  /* ------------------------------- lifecycle ------------------------------ */

  /** Must be called synchronously from the first pointer-down / touch-start. */
  onUserGesture(): void {
    if (this.disposed) return;
    const staleBeforeGesture = this.graph !== null && this.graphStale;
    // Build + resume synchronously inside the gesture call stack (iOS / WeChat requirement).
    this.ensureGraph(true);
    const action = this.lifecycle.onUserGesture();
    if (!this.graph) {
      if (action !== 'none' || staleBeforeGesture) this.lifecycle.markRunning(false);
      return;
    }
    if (staleBeforeGesture) {
      // The rebuilt context is fresh; resume it inside this same gesture turn
      // even if the old lifecycle record was still marked running.
      this.lifecycle.markRunning(false);
      void this.tryResumeFromLifecycle();
      return;
    }
    if (action === 'none') return;
    void this.tryResumeFromLifecycle();
  }

  unlock(): Promise<boolean> {
    if (this.disposed) return Promise.resolve(false);
    if (!this.graph && !this.ensureGraph()) return Promise.resolve(false);
    return this.tryResumeFromLifecycle();
  }

  setMasterMuted(muted: boolean): void {
    this.lifecycle.setMuted(muted);
    this.applyMasterTarget();
  }

  /** App foreground/background. Hidden suspends; shown attempts a host resume. */
  setHidden(hidden: boolean): void {
    if (this.disposed) return;
    if (hidden) this.graphStale = true;
    const action = this.lifecycle.setHidden(hidden);
    if (action === 'suspend') this.suspendForLifecycle();
    else if (action === 'resume') void this.tryResumeFromLifecycle();
    this.applyMasterTarget();
  }

  /* ------------------------------ frame update ---------------------------- */

  update(frame: AudioRateFrame | EngineRateFrame): void {
    if (this.disposed) return;
    const nowMs = this.now();
    const dtMs = this.lastUpdateMs < 0 ? 0 : nowMs - this.lastUpdateMs;
    this.lastUpdateMs = nowMs;
    const scratch = this.frame;
    scratch.pointerSpeed = clamp01(Number.isFinite(frame.pointerSpeed) ? frame.pointerSpeed : 0);
    scratch.bagStrainRate = clamp01(Number.isFinite(frame.bagStrainRate) ? frame.bagStrainRate : 0);
    scratch.coreShearEnergy = clamp01(Number.isFinite(frame.coreShearEnergy) ? frame.coreShearEnergy : 0);
    scratch.reboundVelocity = clamp01(Number.isFinite(frame.reboundVelocity) ? frame.reboundVelocity : 0);
    scratch.stillMs = Number.isFinite(frame.stillMs) ? Math.max(0, frame.stillMs) : 0;
    scratch.silent = frame.silent === true || this.lifecycle.silent;
    const extended = frame as EngineRateFrame;
    scratch.coreMix = clamp01(isFiniteNumber(extended.coreMix) ? extended.coreMix : 0);
    scratch.squeezeRate = clamp01(isFiniteNumber(extended.squeezeRate) ? extended.squeezeRate : 0);
    scratch.pinchSpeed = clamp01(isFiniteNumber(extended.pinchSpeed) ? extended.pinchSpeed : 0);
    scratch.pinchAmount = clamp01(isFiniteNumber(extended.pinchAmount) ? extended.pinchAmount : 0);
    scratch.crush = clamp01(isFiniteNumber(extended.crush) ? extended.crush : 0);

    const plan = this.planner.update(scratch, dtMs);
    const graph = this.graph;
    if (!graph) return;
    try {
      const ctx = graph.ctx;
      // Pick up a host-side state change even when onstatechange is unavailable.
      if (!this.graphStale) {
        if (ctx.state === 'running') this.lifecycle.markRunning(true);
        else if (ctx.state === 'suspended' || ctx.state === 'interrupted') this.lifecycle.markRunning(false);
      }
      const now = ctx.currentTime;
      this.applyBag(graph, plan, scratch.stillMs, now);
      this.applyCore(graph, plan, now);
      this.applyMasterTarget(now);
      const pending = plan.bubblesPending;
      plan.bubblesPending = 0;
      if (!scratch.silent && this.lifecycle.shouldSound) {
        for (let i = 0; i < pending; i++) this.triggerPulse(graph, plan, now);
      }
    } catch (error) {
      this.updateErrors++;
      this.lastErrorText = error instanceof Error ? error.message : String(error);
    }
  }

  /* --------------------------------- events ------------------------------- */

  requestCrustVoice(request: CrustVoiceRequest): boolean {
    if (this.disposed || !this.graph) return false;
    if (!this.lifecycle.shouldSound) return false;
    if (Number.isFinite(request.timeMs)) this.lastCrustRequestMs = request.timeMs;
    const accepted = this.crustPool.tryAdmit(request, this.effectiveCrustProfile());
    if (!accepted) return false;
    const slot = this.crustPool.spec.slot;
    const voice = this.graph.crust[slot];
    if (!voice) return false;
    try {
      this.fireCrustVoice(voice, this.crustPool.spec, this.graph.ctx.currentTime);
      return true;
    } catch (error) {
      this.updateErrors++;
      this.lastErrorText = error instanceof Error ? error.message : String(error);
      return false;
    }
  }

  /**
   * Guest-facing haptics switch ("震动" toggle). Takes effect on the very next
   * request with no cooldown residue: while off no vibration is admitted, and
   * re-enabling does not replay events that happened while it was off.
   */
  setHapticsEnabled(enabled: boolean): void {
    this.hapticsEnabled = enabled !== false;
  }

  get isHapticsEnabled(): boolean {
    return this.hapticsEnabled;
  }

  /**
   * Request a tiered vibration. Every gameplay event passes through the pure
   * per-strength cooldown gate before reaching IPlatformBridge.vibrateShort.
   */
  requestHaptic(strength: HapticStrength, nowMs: number): boolean {
    if (this.disposed) return false;
    if (!this.hapticsEnabled || this.lifecycle.isHidden || this.lifecycle.isInterrupted) return false;
    if (!this.hapticGate.admit(strength, nowMs)) return false;
    let delivered = false;
    try {
      delivered = this.bridge.vibrateShort(strength);
    } catch {
      delivered = false;
    }
    return delivered;
  }

  diagnostics(): AudioDiagnostics {
    const graph = this.graph;
    const plan = this.planner.plan;
    const ctx = graph?.ctx;
    const state = ctx?.state;
    const minimal = this.bridge.capabilities.webaudio;
    return {
      available: graph !== null,
      phase: this.lifecycle.phase,
      silent: this.lifecycle.silent,
      unlocked: this.lifecycle.isRunning,
      contextState: typeof state === 'string' ? state : graph ? 'unknown' : minimal ? 'unavailable' : 'unsupported',
      contextTimeSec: ctx ? ctx.currentTime : 0,
      bagGain: plan.bagGain,
      bagCutoffHz: plan.bagCutoffHz,
      bagRate: plan.bagRate,
      coreGain: plan.coreGain,
      coreLowpassHz: plan.coreLowpassHz,
      coreResonanceHz: plan.coreResonanceHz,
      coreMix: plan.coreMix,
      squeeze: plan.squeeze,
      bubblesTriggered: this.bubblesTriggered,
      crustAdmitted: this.crustPool.totalAdmitted,
      crustRejected: this.crustPool.totalRejected,
      crustActive: graph ? this.crustPool.activeVoicesAt(this.lastCrustRequestMs) : 0,
      hapticsTriggered: this.hapticGate.totalAdmitted,
      hapticsSuppressed: this.hapticGate.totalSuppressed,
      updateErrors: this.updateErrors,
      nodeCount: graph ? graph.nodeCount : 0,
      audioStyle: this.audioStyle,
      calibrationVersion: this.calibration.version,
    };
  }

  /** Last internal error text (diagnostics only; empty when healthy). */
  get lastError(): string {
    return this.lastErrorText;
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    for (let i = 0; i < this.unsubscribers.length; i++) {
      try {
        this.unsubscribers[i]!();
      } catch {
        // ignore listener teardown failures
      }
    }
    this.unsubscribers = [];
    this.closeGraph();
    this.crustPool.reset();
    this.hapticGate.reset();
    this.lifecycle.reset();
  }

  /** Disconnect and close the current graph without touching engine-level policy. */
  private closeGraph(): void {
    const graph = this.graph;
    this.graph = null;
    this.graphStale = false;
    if (!graph) return;
    try {
      graph.ctx.onstatechange = null;
    } catch {
      // ignore
    }
    for (let i = 0; i < graph.allSources.length; i++) {
      try {
        graph.allSources[i]!.stop?.();
        graph.allSources[i]!.disconnect?.();
      } catch {
        // sources may already have ended
      }
    }
    try {
      graph.master.gain.cancelScheduledValues(graph.ctx.currentTime);
      graph.master.gain.setValueAtTime(0, graph.ctx.currentTime);
    } catch {
      // context may already be closed
    }
    try {
      const closeResult = graph.ctx.close?.();
      if (isPromiseLike(closeResult)) void Promise.resolve(closeResult).catch(() => undefined);
    } catch {
      // ignore
    }
  }

  /* --------------------------------- private ------------------------------ */

  private buildGraph(bridge: IPlatformBridge, seed: number): GraphHandles | null {
    const raw = bridge.createAudioContext();
    if (!looksLikeAudioContext(raw)) return null;
    const ctx = raw;
    const sampleRate = isFiniteNumber(ctx.sampleRate) && ctx.sampleRate > 0 ? ctx.sampleRate : AUDIO_SYNTH_CALIBRATION.sampleRateHz;
    const spec: GraphSpec = {
      bag: this.planner.bagProfile,
      crust: this.effectiveCrustProfile(),
      core: this.planner.coreProfile,
    };
    const random = mulberry32(seed);
    const length = Math.max(256, Math.floor(sampleRate * WHITE_NOISE_SECONDS));
    const whiteBuffer = ctx.createBuffer(1, length, sampleRate);
    const pinkBuffer = ctx.createBuffer(1, length, sampleRate);
    const whiteData = whiteBuffer.getChannelData(0);
    const pinkData = pinkBuffer.getChannelData(0);
    // Pink noise via Paul Kellet's economy filter, run over the same white source.
    let b0 = 0;
    let b1 = 0;
    let b2 = 0;
    for (let i = 0; i < length; i++) {
      const white = random() * 2 - 1;
      whiteData[i] = white * 0.85;
      b0 = 0.99765 * b0 + white * 0.099046;
      b1 = 0.963 * b1 + white * 0.2965164;
      b2 = 0.57 * b2 + white * 1.0526913;
      pinkData[i] = clamp((b0 + b1 + b2 + white * 0.1848) * 0.22, -1, 1);
    }

    let nodeCount = 0;
    const makeGain = (): GainLike => {
      const node = ctx.createGain();
      node.gain.value = 0;
      nodeCount++;
      return node;
    };
    const makeFilter = (type: string, frequency: number, q: number): FilterLike => {
      const node = ctx.createBiquadFilter();
      node.type = type;
      node.frequency.value = frequency;
      node.Q.value = q;
      nodeCount++;
      return node;
    };
    const makeSource = (buffer: AudioBufferLike): BufferSourceLike => {
      const node = ctx.createBufferSource();
      node.buffer = buffer;
      node.loop = true;
      nodeCount++;
      return node;
    };
    const allSources: BufferSourceLike[] = [];

    // Master bus: quiet headroom gain -> gentle limiter -> destination.
    // Silky runs at a bedside-friendly 0.35 and a soft 2.5:1 ceiling; the
    // legacy A/B branch keeps unity gain and the original firmer limiter.
    const master = makeGain();
    master.gain.value = this.audioStyle === 'silky' ? SILKY_MASTER_GAIN : LEGACY_MASTER_GAIN;
    let tail: AudioNodeLike = master;
    let compressorNode: CompressorLike | null = null;
    if (typeof ctx.createDynamicsCompressor === 'function') {
      const compressor = ctx.createDynamicsCompressor();
      const dynamics = this.audioStyle === 'silky' ? SILKY_DYNAMICS : LEGACY_DYNAMICS;
      compressor.threshold.value = dynamics.threshold;
      compressor.knee.value = dynamics.knee;
      compressor.ratio.value = dynamics.ratio;
      compressor.attack.value = dynamics.attack;
      compressor.release.value = dynamics.release;
      master.connect(compressor);
      tail = compressor;
      compressorNode = compressor;
      nodeCount++;
    }
    tail.connect(ctx.destination);

    // ---- Bag film: white noise -> band-pass -> gain, plus airy high-pass ----
    const bagFilter = makeFilter('bandpass', 2600, spec.bag.q);
    const bagGain = makeGain();
    const bagSource = makeSource(whiteBuffer);
    bagSource.connect(bagFilter);
    bagFilter.connect(bagGain);
    bagGain.connect(master);
    allSources.push(bagSource);

    const bagAirFilter = makeFilter('highpass', 5200, 0.7);
    const bagAirGain = makeGain();
    const bagAirSource = makeSource(whiteBuffer);
    bagAirSource.connect(bagAirFilter);
    bagAirFilter.connect(bagAirGain);
    bagAirGain.connect(master);
    allSources.push(bagAirSource);

    // ---- Core: pink noise low-pass + resonant band-pass ----------------------
    const coreLowpass = makeFilter('lowpass', spec.core.lowpassHz, 0.9);
    const coreGain = makeGain();
    const coreLowSource = makeSource(pinkBuffer);
    coreLowSource.connect(coreLowpass);
    coreLowpass.connect(coreGain);
    coreGain.connect(master);
    allSources.push(coreLowSource);

    const coreBand = makeFilter('bandpass', spec.core.resonanceHz, spec.core.q);
    const coreWetGain = makeGain();
    const coreBandSource = makeSource(pinkBuffer);
    coreBandSource.connect(coreBand);
    coreBand.connect(coreWetGain);
    coreWetGain.connect(master);
    allSources.push(coreBandSource);

    // ---- Squelch pulse voices (looping, gated per pulse by the planner) ------
    const pulses: PulseVoiceNodes[] = [];
    for (let i = 0; i < CORE_PULSE_VOICES; i++) {
      const source = ctx.createBufferSource();
      source.buffer = whiteBuffer;
      source.loop = true;
      const filter = makeFilter('bandpass', spec.core.bubbleHz, 1.8);
      const gain = makeGain();
      source.connect(filter);
      filter.connect(gain);
      gain.connect(master);
      allSources.push(source);
      nodeCount++;
      pulses.push({ source, filter, gain, detune: PULSE_DETUNE[i] ?? 1, busyUntil: -1 });
    }

    // ---- Crust fracture voices: six reserved channels ------------------------
    const crust: CrustVoiceNodes[] = [];
    const wantsPanner = typeof ctx.createStereoPanner === 'function';
    for (let i = 0; i < AUDIO_SYNTH_CALIBRATION.crustPoolMaxVoices; i++) {
      let panner: PannerLike | null = null;
      if (wantsPanner) {
        panner = ctx.createStereoPanner!();
        panner.pan.value = 0;
        panner.connect(master);
        nodeCount++;
      }
      const highSource = makeSource(whiteBuffer);
      const highFilter = makeFilter('bandpass', spec.crust.centerHz, spec.crust.q);
      const highGain = makeGain();
      highSource.connect(highFilter);
      highFilter.connect(highGain);
      highGain.connect(panner ?? master);
      allSources.push(highSource);

      const bodySource = makeSource(pinkBuffer);
      const bodyFilter = makeFilter('lowpass', spec.crust.bodyHz, 0.7);
      const bodyGain = makeGain();
      bodySource.connect(bodyFilter);
      bodyFilter.connect(bodyGain);
      bodyGain.connect(panner ?? master);
      allSources.push(bodySource);

      crust.push({ highSource, highFilter, highGain, bodySource, bodyFilter, bodyGain, panner });
    }

    // Start every source once; the suspended context holds them at time zero
    // until the first gesture unlocks playback.
    for (let i = 0; i < allSources.length; i++) {
      allSources[i]!.start(0);
    }

    void spec;
    return {
      ctx,
      master,
      compressor: compressorNode,
      bagGain,
      bagAirGain,
      bagFilter,
      bagAirFilter,
      bagSource,
      bagAirSource,
      coreGain,
      coreWetGain,
      coreLowpass,
      coreBand,
      pulses,
      crust,
      allSources,
      nodeCount,
    };
  }

  private applyBag(graph: GraphHandles, plan: SynthPlan, stillMs: number, now: number): void {
    const gain = graph.bagGain.gain;
    if (plan.bagGain <= 0 || stillMs >= AUDIO_SYNTH_CALIBRATION.bagStillFadeMs) {
      // Hard zero at the end of the fade budget; guarantees silence within 80 ms.
      gain.cancelScheduledValues(now);
      gain.setValueAtTime(0, now);
      const air = graph.bagAirGain.gain;
      air.cancelScheduledValues(now);
      air.setValueAtTime(0, now);
    } else if (stillMs >= BAG_FADE_START_MS) {
      // Inside the 12 ms fade: linear ramp that lands exactly at motionStop + 80 ms.
      const remainingSec = Math.max(0, (AUDIO_SYNTH_CALIBRATION.bagStillFadeMs - stillMs) / 1000);
      const endTime = now + remainingSec;
      const current = Math.max(0, isFiniteNumber(gain.value) ? gain.value : plan.bagGain);
      gain.cancelScheduledValues(now);
      gain.setValueAtTime(current, now);
      gain.linearRampToValueAtTime(0, endTime);
      const air = graph.bagAirGain.gain;
      const currentAir = Math.max(0, isFiniteNumber(air.value) ? air.value : plan.bagAirGain);
      air.cancelScheduledValues(now);
      air.setValueAtTime(currentAir, now);
      air.linearRampToValueAtTime(0, endTime);
    } else {
      gain.setTargetAtTime(plan.bagGain, now, AUDIO_SYNTH_CALIBRATION.bagIdleRampMs / 1000);
      graph.bagAirGain.gain.setTargetAtTime(plan.bagAirGain, now, 0.016);
    }
    graph.bagFilter.frequency.setTargetAtTime(plan.bagCutoffHz, now, 0.02);
    graph.bagFilter.Q.setTargetAtTime(plan.bagQ, now, 0.03);
    if (graph.bagSource.playbackRate) graph.bagSource.playbackRate.setTargetAtTime(plan.bagRate, now, 0.03);
    if (graph.bagAirSource.playbackRate) graph.bagAirSource.playbackRate.setTargetAtTime(plan.bagRate, now, 0.03);
  }

  private applyCore(graph: GraphHandles, plan: SynthPlan, now: number): void {
    graph.coreGain.gain.setTargetAtTime(plan.coreGain, now, 0.02);
    graph.coreWetGain.gain.setTargetAtTime(plan.coreWetGain, now, 0.02);
    graph.coreLowpass.frequency.setTargetAtTime(plan.coreLowpassHz, now, 0.03);
    graph.coreBand.frequency.setTargetAtTime(plan.coreResonanceHz, now, 0.03);
    graph.coreBand.Q.setTargetAtTime(plan.coreQ, now, 0.04);
  }

  private applyMasterTarget(now?: number): void {
    const graph = this.graph;
    if (!graph) return;
    const t = now ?? graph.ctx.currentTime;
    const target = this.lifecycle.silent
      ? 0
      : this.audioStyle === 'silky' ? SILKY_MASTER_GAIN : LEGACY_MASTER_GAIN;
    graph.master.gain.setTargetAtTime(target, t, 0.015);
  }

  /** Move the limiter to the selected style's settings without rebuilding the graph. */
  private applyDynamics(graph: GraphHandles): void {
    const compressor = graph.compressor;
    if (!compressor) return;
    const dynamics = this.audioStyle === 'silky' ? SILKY_DYNAMICS : LEGACY_DYNAMICS;
    const now = graph.ctx.currentTime;
    compressor.threshold.setTargetAtTime(dynamics.threshold, now, 0.02);
    compressor.knee.setTargetAtTime(dynamics.knee, now, 0.02);
    compressor.ratio.setTargetAtTime(dynamics.ratio, now, 0.02);
    compressor.attack.setTargetAtTime(dynamics.attack, now, 0.02);
    compressor.release.setTargetAtTime(dynamics.release, now, 0.02);
  }

  private triggerPulse(graph: GraphHandles, plan: SynthPlan, now: number): void {
    const profile = this.planner.coreProfile;
    for (let i = 0; i < graph.pulses.length; i++) {
      const voice = graph.pulses[i]!;
      if (voice.busyUntil > now) continue;
      const decaySec = Math.max(0.02, (profile.bubbleDecayMs * (0.85 + 0.3 * ((i * 37) % 10) / 10)) / 1000);
      const frequency = clamp(
        profile.bubbleHz * (0.75 + 0.5 * plan.coreMix) * (0.85 + 0.3 * plan.squeeze) * voice.detune,
        80,
        4000,
      );
      const peak = Math.min(0.16, plan.coreGain * 0.36 * (0.6 + 0.4 * plan.coreMix));
      const attack = 0.009;
      voice.filter.frequency.cancelScheduledValues(now);
      voice.filter.frequency.setValueAtTime(frequency, now);
      voice.filter.frequency.exponentialRampToValueAtTime(Math.max(80, frequency * 0.62), now + decaySec);
      const gain = voice.gain.gain;
      gain.cancelScheduledValues(now);
      gain.setValueAtTime(0.0001, now);
      gain.linearRampToValueAtTime(peak, now + attack);
      gain.exponentialRampToValueAtTime(0.0005, now + attack + decaySec);
      gain.linearRampToValueAtTime(0, now + attack + decaySec + 0.008);
      voice.busyUntil = now + attack + decaySec + 0.02;
      this.bubblesTriggered++;
      return;
    }
  }

  private fireCrustVoice(voice: CrustVoiceNodes, spec: CrustVoiceSpec, now: number): void {
    const t = now;
    const attackSec = this.calibration.crustVoiceAttackMs / 1000;
    const releaseSec = this.calibration.crustVoiceReleaseMs / 1000;
    const decaySec = Math.max(0.012, spec.decayMs / 1000);
    const bodyDecaySec = decaySec * 1.6;
    const endSec = Math.max(attackSec + decaySec + releaseSec, attackSec + bodyDecaySec + releaseSec);
    if (voice.panner) voice.panner.pan.setValueAtTime(spec.pan, t);

    voice.highFilter.frequency.cancelScheduledValues(t);
    voice.highFilter.frequency.setValueAtTime(spec.centerHz, t);
    voice.highFilter.Q.setValueAtTime(spec.q, t);
    const high = voice.highGain.gain;
    high.cancelScheduledValues(t);
    high.setValueAtTime(0.0001, t);
    high.linearRampToValueAtTime(Math.max(0.0002, spec.gain), t + attackSec);
    high.exponentialRampToValueAtTime(Math.max(0.0004, spec.gain * 0.0015), t + attackSec + decaySec);
    high.linearRampToValueAtTime(0, t + attackSec + decaySec + releaseSec);

    voice.bodyFilter.frequency.cancelScheduledValues(t);
    voice.bodyFilter.frequency.setValueAtTime(spec.bodyHz, t);
    voice.bodyFilter.Q.setValueAtTime(0.7, t);
    const body = voice.bodyGain.gain;
    const bodyPeak = Math.max(0.0002, spec.gain * spec.bodyGain);
    body.cancelScheduledValues(t);
    body.setValueAtTime(0.0001, t);
    body.linearRampToValueAtTime(bodyPeak, t + attackSec);
    body.exponentialRampToValueAtTime(Math.max(0.0004, bodyPeak * 0.0015), t + attackSec + bodyDecaySec);
    body.linearRampToValueAtTime(0, t + attackSec + bodyDecaySec + releaseSec);
    // Keep the reservation bounded to the scheduled envelope; pool.reservation was checked earlier.
    if (!Number.isFinite(endSec)) throw new Error('invalid crust envelope');
  }

  private suspendForLifecycle(): void {
    this.graphStale = true;
    const ctx = this.graph?.ctx;
    if (!ctx) return;
    this.applyMasterTarget();
    try {
      const result = ctx.suspend?.();
      if (isPromiseLike(result)) void Promise.resolve(result).catch(() => undefined);
    } catch {
      // The host may already be suspended; the next gesture retries.
    }
    this.lifecycle.markRunning(false);
  }

  private tryResumeFromLifecycle(): Promise<boolean> {
    const graph = this.graph;
    if (!graph) return Promise.resolve(false);
    const ctx = graph.ctx;
    let result: unknown;
    try {
      result = ctx.resume?.();
    } catch {
      this.lifecycle.markRunning(false);
      return Promise.resolve(false);
    }
    const settle = (): boolean => {
      const state = ctx.state;
      const running = state === 'running' || state === undefined;
      this.lifecycle.markRunning(running);
      if (running) this.applyMasterTarget();
      return running;
    };
    if (isPromiseLike(result)) {
      return Promise.resolve(result).then(settle, () => {
        this.lifecycle.markRunning(false);
        return false;
      });
    }
    return Promise.resolve(settle());
  }
}

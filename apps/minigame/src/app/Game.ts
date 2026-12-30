import type {
  IPlatformBridge,
  PointerInput,
  SubpackageProgressListener,
  ViewportMetrics,
  VisibilityState,
} from '@squish-craft/platform-adapters';
import {
  GestureDispatcher,
  type PinchGestureEvent,
  type ShardDetachedEvent,
  type SingleGestureEvent,
  type SquishPhysics,
} from '@squish-craft/physics-core';
import { HAPTIC_STRENGTH_BY_EVENT } from '@squish-craft/audio-synth';
import type { SkuManifest } from '@squish-craft/sku-schema';
import { parseSkuManifest } from '@squish-craft/sku-schema';
import {
  evaluateInterstitial,
  evaluateRewarded,
  isSkuUnlocked,
  parseProgress,
  recordInterstitialShown,
  recordKnead,
  serializeProgress,
  setPreferences,
  unlockSku,
  type PlayerProgress,
} from '@squish-craft/game-state';
import type { AdPlacement, RewardedAdResult } from '@squish-craft/platform-adapters';
import type { AudioManifestSlice } from '../audio/AudioEngine';
import { AudioEngine, type AudioDiagnostics } from '../audio/AudioEngine';
import { catalogMetadata, DEFAULT_SKU_ID, getMainPackageSku, MAIN_PACKAGE_SKUS } from '../config/mainCatalog';
import type { SkuCatalogItemMetadata } from '../config/catalogRules';
import { PhysicsController, POUCH_WIDTH } from '../physics/PhysicsController';
import { BagRenderer, type LocalPoint } from '../render/BagRenderer';
import { StageRenderer, type StageDiagnostics } from '../render/WoodStage';
import {
  createRuntimeMetrics,
  GESTURE_LABELS,
  GESTURE_PINCH_CANCEL,
  GESTURE_PINCH_END,
  GESTURE_PINCH_MOVE,
  GESTURE_PINCH_START,
  GESTURE_SINGLE_CANCEL,
  GESTURE_SINGLE_END,
  GESTURE_SINGLE_MOVE,
  GESTURE_SINGLE_START,
  percentileOfSortedPrefix,
  sortFrameTimePrefix,
  type RuntimeMetrics,
} from './metrics';
import {
  effectiveDpr,
  nextRenderScaleIndex,
  QUALITY_PROFILES,
  RENDER_SCALE_COOLDOWN_WINDOWS,
  RENDER_SCALE_STEPS,
  renderDprFor,
  SlowFrameGovernor,
  type QualityTier,
} from './quality';
import {
  DEFAULT_GAME_FEATURE_FLAGS,
  type GameFeatureFlags,
} from './featureFlags';
import {
  DIY_FILL_GLOSS,
  DIY_FILL_LABELS,
  DIY_WRAP_LABELS,
  DIY_WRAP_TINTS,
  GameUi,
  type CatalogCard,
  type UiDialog,
  type UiSnapshot,
} from '../ui/GameUi';

const FPS_SAMPLE_WINDOW_MS = 500;
const MAX_FRAME_DT_SEC = 1 / 30;
const DEFAULT_FRAME_DT_SEC = 1 / 60;
const PROGRESS_KEY = 'squishcraft.progress.v1';
const GUIDE_IDLE_MS = 2000;
const GUIDE_FADE_MS = 450;

const perfHost = globalThis.performance;
const perfNow: () => number =
  perfHost && typeof perfHost.now === 'function' ? () => perfHost.now() : () => Date.now();

export interface GameDiagnostics extends StageDiagnostics {
  readonly target: string;
  readonly skuId: string;
  readonly capabilities: IPlatformBridge['capabilities'];
  readonly audio: AudioDiagnostics;
  readonly catalogOpen: boolean;
  readonly unlockedSkuIds: readonly string[];
  readonly interstitialShownCount: number;
  readonly selectedSkuId: string;
}

function clamp01(value: number): number {
  return value < 0 ? 0 : value > 1 ? 1 : value;
}

function audioSliceOf(manifest: SkuManifest): AudioManifestSlice {
  return {
    bagProfile: manifest.audio.bagProfile,
    crustPool: manifest.audio.crustPool,
    coreProfile: manifest.audio.coreProfile,
    viscosity: manifest.physics.viscosity,
    elasticity: manifest.physics.elasticity,
    stretchCohesion: manifest.physics.stretchCohesion,
    colorMixRate: manifest.physics.colorMixRate,
  };
}

/**
 * Shared game shell for every target. rAF runs one pre-bound callback:
 * gesture state -> pure physics.step(dt) -> four-layer bag render -> UI quad.
 * Platform APIs reach this class only through IPlatformBridge.
 */
export class Game {
  readonly bridge: IPlatformBridge;
  readonly dispatcher = new GestureDispatcher();
  readonly metrics: RuntimeMetrics;
  readonly stageRenderer: StageRenderer;
  manifest: SkuManifest;
  physicsController: PhysicsController;
  physics: SquishPhysics;
  bagRenderer: BagRenderer;
  readonly audio: AudioEngine;
  readonly ui: GameUi;

  private viewport: ViewportMetrics;
  private readonly unsubscribers: Array<() => void> = [];
  private readonly singlePoint: LocalPoint = { x: 0, y: 0 };
  private readonly vectorPoint: LocalPoint = { x: 0, y: 0 };
  private animationHandle = 0;
  private running = false;
  private disposed = false;
  private lastFrameMs = 0;
  private fpsFrames = 0;
  private fpsElapsedMs = 0;
  private fpsWorstMs = 0;
  private stepMsAccum = 0;
  private stepMsWorst = 0;
  private qualityTier: QualityTier = 'high';
  private readonly adaptiveRenderScaleEnabled: boolean;
  private renderScaleIndex = 0;
  private windowsSinceRenderScaleStep = RENDER_SCALE_COOLDOWN_WINDOWS;
  /** Reused every FPS window; never reallocated per frame. */
  private readonly frameTimeScratch = new Float32Array(2048);
  private frameTimeCount = 0;
  private readonly governor = new SlowFrameGovernor();
  private fallbackController: PhysicsController | null = null;
  private fallbackBagRenderer: BagRenderer | null = null;
  private retiredBagRenderer: BagRenderer | null = null;
  private resetPointerId = -1;
  private uiPointerId = -1;
  private audioStillMs = 0;
  private readonly audioFrame = {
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
  };
  private readonly crustRequest = { pool: '', intensity: 0, pan: 0.5, timeMs: 0 };

  /* --------------------------- catalog / progress -------------------------- */

  private readonly catalogEntries: readonly SkuCatalogItemMetadata[];
  private readonly catalogIndexTotal: number;
  private readonly manifests = new Map<string, SkuManifest>();
  private progress: PlayerProgress;
  private switching = false;
  private loadingSkuId = '';
  private adBusy = false;
  private bootRestored = false;
  private interstitialShownCount = 0;
  private kneadBankMs = 0;
  private lastReleaseAtMs = 0;
  private lastTouchPersistMs = 0;

  /* --------------------------------- guide -------------------------------- */

  private guideText = '';
  private guideAlpha = 0;
  private guideFadeAtMs = 0;

  constructor(bridge: IPlatformBridge, flags: GameFeatureFlags = DEFAULT_GAME_FEATURE_FLAGS) {
    this.bridge = bridge;
    this.adaptiveRenderScaleEnabled = flags.adaptiveRenderScale === true;
    const nowMs = perfNow();
    this.catalogEntries = catalogMetadata.items;
    this.catalogIndexTotal = this.catalogEntries.reduce((max, item) => Math.max(max, item.index), 0) || 24;
    for (let i = 0; i < MAIN_PACKAGE_SKUS.length; i++) {
      const sku = MAIN_PACKAGE_SKUS[i]!;
      this.manifests.set(sku.id, sku);
    }
    const validSkuIds = this.catalogEntries.map((item) => item.id);
    this.progress = parseProgress(bridge.readStorage(PROGRESS_KEY), {
      nowMs,
      validSkuIds,
      freeSkuIds: catalogMetadata.mainPackageSkuIds,
    });

    const canvas = bridge.createCanvas({ fullscreen: true });
    this.viewport = bridge.getViewport();
    const profile = QUALITY_PROFILES[this.qualityTier];
    this.stageRenderer = new StageRenderer({
      canvas,
      width: this.viewport.width,
      height: this.viewport.height,
      pixelRatio: this.currentRenderDpr(),
    });
    const diagnostics = this.stageRenderer.diagnostics();
    const initial = this.manifests.get(this.progress.selectedSkuId) ?? getMainPackageSku(DEFAULT_SKU_ID);
    this.manifest = initial;
    this.metrics = createRuntimeMetrics(
      bridge.target,
      initial.id,
      diagnostics.renderer,
      diagnostics.maxTextureSize,
    );
    this.physicsController = new PhysicsController(this.manifest, this.qualityTier);
    this.physics = this.physicsController.physics;
    this.audio = new AudioEngine(bridge, audioSliceOf(this.manifest), { audioStyle: this.progress.audioStyle });
    this.metrics.audioBackend = this.audio.backendLabel;
    this.audio.setMasterMuted(this.progress.muted);
    this.audio.setHapticsEnabled(this.progress.hapticsEnabled);
    this.audio.setAudioStyle(this.progress.audioStyle);
    this.bagRenderer = new BagRenderer(
      this.stageRenderer.renderer,
      bridge,
      this.manifest,
      this.physics,
      profile.particleCapacity,
    );
    this.ui = new GameUi(bridge);
    this.syncSimulationMetrics();
    this.syncUiHeader();
    this.applyViewport(this.viewport);
    this.showGuide(nowMs);
    this.buildFallback();
    this.renderOnce();
    this.unsubscribers.push(
      bridge.onResize(this.handleResize),
      bridge.onVisibilityChange(this.handleVisibility),
      bridge.bindPointerInput(this.handlePointer),
      this.dispatcher.onSingle(this.handleSingle),
      this.dispatcher.onPinch(this.handlePinch),
    );
  }

  get isRunning(): boolean {
    return this.running;
  }

  get isDisposed(): boolean {
    return this.disposed;
  }

  start(): void {
    if (this.disposed || this.running) return;
    this.running = true;
    this.metrics.paused = false;
    this.lastFrameMs = 0;
    this.fpsFrames = 0;
    this.fpsElapsedMs = 0;
    this.fpsWorstMs = 0;
    this.stepMsAccum = 0;
    this.stepMsWorst = 0;
    this.frameTimeCount = 0;
    this.audio.setHidden(false);
    if (!this.bootRestored) {
      this.bootRestored = true;
      void this.restoreSavedSelection();
    }
    this.animationHandle = this.bridge.requestAnimationFrame(this.frame);
  }

  pause(): void {
    if (!this.running) return;
    this.running = false;
    this.metrics.paused = true;
    this.bridge.cancelAnimationFrame(this.animationHandle);
    this.animationHandle = 0;
    this.clearInteraction();
    this.uiPointerId = -1;
    this.flushKnead();
    this.audio.setHidden(true);
  }

  resume(): void {
    if (this.disposed || this.running) return;
    this.start();
  }

  /** Re-soften the current SKU without rebuilding renderer resources. */
  resetSquish(): void {
    if (this.disposed) return;
    const stepBeforeReset = this.physics.stepIndex;
    this.dispatcher.reset();
    this.physicsController.reset();
    this.metrics.activePointers = 0;
    this.metrics.lastGesture = GESTURE_LABELS[0]!;
    this.metrics.gesturePhase = 'idle';
    this.metrics.gestureValue = 0;
    this.metrics.gestureValueSecondary = 0;
    this.metrics.gestureDurationMs = 0;
    this.metrics.resetCount++;
    this.metrics.lastResetAtStep = stepBeforeReset;
    this.audioStillMs = 0;
    this.audio.requestHaptic(HAPTIC_STRENGTH_BY_EVENT.repinchReset, perfNow());
    this.showGuide(perfNow());
    this.syncSimulationMetrics();
    this.renderOnce();
  }

  /** One-way high→medium fallback; never called per frame and never upgrades mid-session. */
  downgradeQuality(): boolean {
    if (this.disposed || this.qualityTier === 'medium') return false;
    const nextController = this.fallbackController;
    const nextRenderer = this.fallbackBagRenderer;
    if (!nextController || !nextRenderer) return false;
    nextController.adoptFrom(this.physicsController);
    this.retiredBagRenderer = this.bagRenderer;
    this.physicsController = nextController;
    this.physics = nextController.physics;
    this.bagRenderer = nextRenderer;
    this.fallbackController = null;
    this.fallbackBagRenderer = null;
    this.qualityTier = 'medium';
    // Stage 2 is monotonic: keep the already-reduced scale even when the
    // high→medium tier downgrade happens at the 0.7 floor. Resetting to 1
    // here would raise the drawing-buffer DPR again on the next applyViewport.
    if (!this.adaptiveRenderScaleEnabled) this.renderScaleIndex = 0;
    this.windowsSinceRenderScaleStep = RENDER_SCALE_COOLDOWN_WINDOWS;
    this.governor.reset();
    this.applyViewport(this.viewport);
    this.syncSimulationMetrics();
    this.renderOnce();
    return true;
  }

  diagnostics(): GameDiagnostics {
    return {
      ...this.stageRenderer.diagnostics(),
      target: this.bridge.target,
      skuId: this.metrics.skuId,
      capabilities: this.bridge.capabilities,
      audio: this.audio.diagnostics(),
      catalogOpen: this.ui.isCatalogOpen,
      unlockedSkuIds: this.progress.unlockedSkuIds,
      interstitialShownCount: this.interstitialShownCount,
      selectedSkuId: this.progress.selectedSkuId,
    };
  }

  /** Exposed for host boot layers and tests: current progress snapshot (copied). */
  get progressSnapshot(): PlayerProgress {
    return this.progress;
  }

  loadSubpackage(name: string, onProgress?: SubpackageProgressListener): Promise<void> {
    return this.bridge.loadSubpackage(name, onProgress);
  }

  dispose(): void {
    if (this.disposed) return;
    this.pause();
    this.flushKnead();
    this.persist();
    this.disposed = true;
    for (let i = 0; i < this.unsubscribers.length; i++) this.unsubscribers[i]!();
    this.unsubscribers.length = 0;
    this.dispatcher.reset();
    this.ui.dispose();
    this.bagRenderer.dispose();
    this.retiredBagRenderer?.dispose();
    this.retiredBagRenderer = null;
    this.fallbackBagRenderer?.dispose();
    this.fallbackBagRenderer = null;
    this.fallbackController = null;
    this.audio.dispose();
    this.stageRenderer.dispose();
    this.metrics.disposed = true;
    this.metrics.activePointers = 0;
  }

  /* ------------------------------ frame loop ------------------------------- */

  private readonly frame = (timestampMs: number): void => {
    if (this.disposed || !this.running) return;
    const now = typeof timestampMs === 'number' ? timestampMs : Date.now();
    const rawMs = this.lastFrameMs > 0 ? now - this.lastFrameMs : 0;
    this.lastFrameMs = now;
    const metrics = this.metrics;
    if (rawMs > 0 && this.frameTimeCount < this.frameTimeScratch.length) {
      this.frameTimeScratch[this.frameTimeCount++] = rawMs;
    }
    const dt = rawMs > 0 ? Math.min(rawMs / 1000, MAX_FRAME_DT_SEC) : DEFAULT_FRAME_DT_SEC;
    const physics = this.physics;

    this.physicsController.beforeStep(dt);
    const stepStart = perfNow();
    physics.step(dt);
    physics.drainEvents(this.onCrustEvent);
    this.physicsController.readAcoustics();
    const stepMs = perfNow() - stepStart;
    metrics.physicsStepMs = stepMs;
    metrics.physicsSteps = physics.stepIndex;
    metrics.physicsVolumeError = physics.volumeError;
    metrics.shardsDetached = physics.detachedCount;
    this.pumpAudio(rawMs);
    this.updateGuide(now);
    this.ui.tick(now);
    if (this.dispatcher.activePointerCount > 0 && rawMs > 0) {
      this.kneadBankMs += Math.min(rawMs, 100);
      if (this.kneadBankMs >= 1000 && now - this.lastTouchPersistMs >= 5000) {
        this.lastTouchPersistMs = now;
        this.flushKnead();
      }
    }

    this.renderOnce();
    metrics.frameCount++;
    metrics.activePointers = this.resetPointerId >= 0 || this.uiPointerId >= 0 ? 1 : this.dispatcher.activePointerCount;

    if (rawMs > 0) {
      this.fpsFrames++;
      this.fpsElapsedMs += rawMs;
      this.stepMsAccum += stepMs;
      if (rawMs > this.fpsWorstMs) this.fpsWorstMs = rawMs;
      if (stepMs > this.stepMsWorst) this.stepMsWorst = stepMs;
      if (this.fpsElapsedMs >= FPS_SAMPLE_WINDOW_MS) {
        const measuredFps = (this.fpsFrames * 1000) / this.fpsElapsedMs;
        const windowMs = this.fpsElapsedMs;
        metrics.fps = measuredFps;
        metrics.frameMsAvg = windowMs / this.fpsFrames;
        metrics.frameMsMax = this.fpsWorstMs;
        metrics.physicsStepMsAvg = this.stepMsAccum / this.fpsFrames;
        metrics.physicsStepMsMax = this.stepMsWorst;
        metrics.physicsMaxHeightDeviation = physics.getMaxHeightDeviation();
        sortFrameTimePrefix(this.frameTimeScratch, this.frameTimeCount);
        metrics.frameTimeP50Ms = percentileOfSortedPrefix(this.frameTimeScratch, this.frameTimeCount, 0.5);
        metrics.frameTimeP95Ms = percentileOfSortedPrefix(this.frameTimeScratch, this.frameTimeCount, 0.95);
        this.frameTimeCount = 0;
        this.windowsSinceRenderScaleStep++;
        if (this.governor.pushWindow(measuredFps, windowMs)) this.handleSlowWindow();
        metrics.audioBackend = this.audio.backendLabel;
        this.fpsFrames = 0;
        this.fpsElapsedMs = 0;
        this.fpsWorstMs = 0;
        this.stepMsAccum = 0;
        this.stepMsWorst = 0;
      }
    }
    this.animationHandle = this.bridge.requestAnimationFrame(this.frame);
  };

  /**
   * Current effective render DPR. With the stage-2 knob off (default) this is
   * exactly the approved M3 cap [1, 1.5]; with it on, the clamped downward
   * render scale is applied and never rises again within the session.
   */
  private currentRenderDpr(): number {
    const profile = QUALITY_PROFILES[this.qualityTier];
    if (!this.adaptiveRenderScaleEnabled) return renderDprFor(this.viewport.pixelRatio, profile);
    const scale = RENDER_SCALE_STEPS[this.renderScaleIndex] ?? 1;
    return effectiveDpr(this.viewport.pixelRatio, scale, profile);
  }

  /**
   * One slow-window verdict. Default path: legacy immediate high→medium tier
   * downgrade. Opt-in stage-2 path: step render scale down first (1 → 0.85 →
   * 0.7, cooldown enforced by the pure state machine), and only downgrade the
   * physics/render tier once the scale ladder is exhausted.
   */
  private handleSlowWindow(): void {
    if (!this.adaptiveRenderScaleEnabled) {
      this.downgradeQuality();
      return;
    }
    if (this.qualityTier !== 'high') return;
    const decision = nextRenderScaleIndex({
      currentIndex: this.renderScaleIndex,
      slowTriggered: true,
      windowsSinceLastStep: this.windowsSinceRenderScaleStep,
      cooldownWindows: RENDER_SCALE_COOLDOWN_WINDOWS,
    });
    if (decision.stepped) {
      this.renderScaleIndex = decision.index;
      this.windowsSinceRenderScaleStep = 0;
      this.governor.reset();
      this.applyViewport(this.viewport);
      this.renderOnce();
      return;
    }
    if (decision.atMinimum) {
      this.downgradeQuality();
      return;
    }
    // Cooldown not yet satisfied: keep the current rung and restart the slow streak.
    this.governor.reset();
  }

  private pumpAudio(rawMs: number): void {
    const controller = this.physicsController;
    const frameDtMs = rawMs > 0 ? Math.min(rawMs, 100) : 0;
    const pointerSpeed = clamp01(Math.max(controller.squeezeRate, controller.pinchSpeed));
    const moving =
      pointerSpeed > 0.02 ||
      controller.bagStrainRate > 0.02 ||
      controller.coreShearEnergy > 0.02 ||
      controller.reboundVelocity > 0.02;
    this.audioStillMs = moving ? 0 : this.audioStillMs + frameDtMs;
    const frame = this.audioFrame;
    frame.pointerSpeed = pointerSpeed;
    frame.bagStrainRate = controller.bagStrainRate;
    frame.coreShearEnergy = controller.coreShearEnergy;
    frame.reboundVelocity = controller.reboundVelocity;
    frame.stillMs = this.audioStillMs;
    frame.silent = this.audio.lifecycle.silent;
    frame.coreMix = controller.coreMix;
    frame.squeezeRate = controller.squeezeRate;
    frame.pinchSpeed = controller.pinchSpeed;
    frame.pinchAmount = controller.pinchAmount;
    frame.crush = controller.crush;
    this.audio.update(frame);
  }

  private readonly onCrustEvent = (event: ShardDetachedEvent): void => {
    const nowMs = perfNow();
    const request = this.crustRequest;
    request.pool = this.manifest.audio.crustPool ?? 'default_crust';
    request.intensity = clamp01(0.35 + event.stress * 0.9);
    request.pan = clamp01(event.x / POUCH_WIDTH + 0.5);
    request.timeMs = nowMs;
    this.audio.requestCrustVoice(request);
    this.audio.requestHaptic(HAPTIC_STRENGTH_BY_EVENT.crustCrack, nowMs);
  };

  private renderOnce(): void {
    const renderer = this.stageRenderer.renderer;
    this.bagRenderer.render(renderer, this.stageRenderer.stage.scene, this.stageRenderer.stage.camera);
    this.ui.render(renderer);
    const info = renderer.info.render;
    this.metrics.drawCalls = info.calls;
    this.metrics.triangles = info.triangles;
  }

  private syncSimulationMetrics(): void {
    const metrics = this.metrics;
    metrics.skuId = this.manifest.id;
    metrics.qualityTier = this.qualityTier;
    metrics.audioBackend = this.audio.backendLabel;
    metrics.effectiveRenderDpr = this.stageRenderer.renderer.getPixelRatio();
    metrics.renderScale = this.adaptiveRenderScaleEnabled ? RENDER_SCALE_STEPS[this.renderScaleIndex]! : 1;
    metrics.adaptiveRenderScale = this.adaptiveRenderScaleEnabled;
    metrics.shardsTotal = this.physics.shardCount;
    metrics.shardsDetached = this.physics.detachedCount;
    metrics.particleCount = this.physics.particleCount;
    metrics.particleCapacity = this.bagRenderer.particleCapacity;
    metrics.gridColumns = this.physics.nx;
    metrics.gridRows = this.physics.ny;
    metrics.physicsSteps = this.physics.stepIndex;
    metrics.physicsVolumeError = this.physics.volumeError;
    metrics.physicsMaxHeightDeviation = this.physics.getMaxHeightDeviation();
  }

  private clearInteraction(): void {
    this.dispatcher.reset();
    this.physicsController.clearInputs();
    this.resetPointerId = -1;
    this.bagRenderer.setResetPressed(false);
    this.metrics.activePointers = 0;
  }

  /* ------------------------------- UI / guide ------------------------------ */

  private showGuide(nowMs: number): void {
    this.guideText = this.manifest.guidance.initial;
    this.guideAlpha = 1;
    this.guideFadeAtMs = nowMs + GUIDE_IDLE_MS;
    this.ui.setGuide(1, this.guideText);
  }

  private updateGuide(nowMs: number): void {
    if (this.guideAlpha <= 0 || this.ui.isCatalogOpen) return;
    let alpha = 1;
    if (nowMs > this.guideFadeAtMs) {
      alpha = 1 - (nowMs - this.guideFadeAtMs) / GUIDE_FADE_MS;
      if (alpha < 0) alpha = 0;
    }
    if (Math.abs(alpha - this.guideAlpha) >= 0.07 || (alpha === 0 && this.guideAlpha !== 0)) {
      this.guideAlpha = alpha;
      this.ui.setGuide(alpha, this.guideText);
    }
  }

  private catalogCards(): CatalogCard[] {
    const cards: CatalogCard[] = [];
    for (let i = 0; i < this.catalogEntries.length; i++) {
      const item = this.catalogEntries[i]!;
      const manifest = this.manifests.get(item.id);
      cards.push({
        id: item.id,
        index: item.index,
        name: manifest?.name ?? item.name ?? item.id,
        category: item.category,
        placement: item.placement,
        tier: manifest?.monetizationTier ?? item.monetizationTier ?? 'free',
        unlocked: isSkuUnlocked(this.progress, item.id, catalogMetadata.mainPackageSkuIds),
        loaded: manifest !== undefined,
        current: item.id === this.manifest.id,
      });
    }
    return cards;
  }

  private syncUiHeader(): void {
    let collected = 0;
    let currentIndex = this.manifest.index;
    for (let i = 0; i < this.catalogEntries.length; i++) {
      const item = this.catalogEntries[i]!;
      if (isSkuUnlocked(this.progress, item.id, catalogMetadata.mainPackageSkuIds)) collected++;
      if (item.id === this.manifest.id) currentIndex = item.index;
    }
    const snapshot: UiSnapshot = {
      collected,
      total: this.catalogEntries.length,
      index: currentIndex,
      indexTotal: this.catalogIndexTotal,
      name: this.manifest.name,
      hapticOn: this.progress.hapticsEnabled,
      muted: this.progress.muted,
      audioStyle: this.progress.audioStyle,
    };
    this.ui.setSnapshot(snapshot);
    if (this.ui.isCatalogOpen) this.ui.setCatalog(true, this.catalogCards());
  }

  private openCatalog(): void {
    this.clearInteraction();
    this.ui.setDialog(null);
    this.ui.setCatalog(true, this.catalogCards());
    this.ui.setGuide(0, this.guideText);
  }

  private closeCatalog(transition: boolean): void {
    this.ui.setCatalog(false, []);
    this.ui.setDialog(null);
    if (transition) {
      if (this.guideAlpha > 0) this.ui.setGuide(this.guideAlpha, this.guideText);
      void this.maybeShowInterstitial(perfNow());
    }
  }

  private handleUiAction(hit: string, nowMs: number): boolean {
    if (hit === 'block') return true;
    if (this.adBusy) return true;
    if (hit === 'header_catalog') {
      this.openCatalog();
      return true;
    }
    if (hit === 'header_haptics') {
      const next = !this.progress.hapticsEnabled;
      this.progress = setPreferences(this.progress, { hapticsEnabled: next });
      this.audio.setHapticsEnabled(next);
      if (next) this.audio.requestHaptic('light', nowMs);
      this.persist();
      this.syncUiHeader();
      return true;
    }
    if (hit === 'catalog_close') {
      this.closeCatalog(true);
      return true;
    }
    if (hit === 'catalog_mute') {
      const next = !this.progress.muted;
      this.progress = setPreferences(this.progress, { muted: next });
      this.audio.setMasterMuted(next);
      this.persist();
      this.syncUiHeader();
      this.ui.showToast(next ? '音效已静音' : '音效已开启', nowMs, 1300);
      return true;
    }
    if (hit === 'catalog_audio') {
      const next = this.progress.audioStyle === 'legacy' ? 'silky' : 'legacy';
      this.progress = setPreferences(this.progress, { audioStyle: next });
      this.audio.setAudioStyle(next);
      this.persist();
      this.syncUiHeader();
      this.ui.showToast(next === 'silky' ? '声音已切换 · 轻柔' : '声音已切换 · 标准', nowMs, 1300);
      return true;
    }
    if (hit === 'catalog_diy') {
      this.ui.setDialog({
        kind: 'diy',
        title: 'DIY 装袋机',
        body: '挑一层包膜、定一份装填，现装现捏。',
        confirmLabel: '装袋开捏',
        note: '',
        skuId: this.manifest.id,
      });
      return true;
    }
    if (hit === 'dialog_cancel' || hit === 'diy_close') {
      this.ui.setDialog(null);
      return true;
    }
    if (hit === 'dialog_confirm') {
      void this.handleConfirmUnlock();
      return true;
    }
    if (hit.startsWith('diy_wrap:')) {
      this.ui.setDiySelection(Number(hit.slice(9)), this.ui.diyFill);
      return true;
    }
    if (hit.startsWith('diy_fill:')) {
      this.ui.setDiySelection(this.ui.diyWrap, Number(hit.slice(9)));
      return true;
    }
    if (hit === 'diy_apply') {
      const wrap = this.ui.diyWrap;
      const fill = this.ui.diyFill;
      this.bagRenderer.setDiyLook(DIY_WRAP_TINTS[wrap] ?? DIY_WRAP_TINTS[0]!, DIY_FILL_GLOSS[fill] ?? 1);
      this.ui.setDialog(null);
      this.closeCatalog(true);
      this.ui.showToast(`已装袋 · ${DIY_WRAP_LABELS[wrap]} · ${DIY_FILL_LABELS[fill]}`, nowMs);
      return true;
    }
    if (hit.startsWith('card:')) {
      void this.handleCardTap(hit.slice(5));
      return true;
    }
    return false;
  }

  /* ---------------------------------- input -------------------------------- */

  private readonly handlePointer = (sample: PointerInput): void => {
    if (this.adBusy) {
      if (sample.phase === 'down') this.audio.onUserGesture();
      return;
    }
    // First gesture must reach resume()/unlock synchronously inside this call stack.
    if (sample.phase === 'down') {
      this.audio.onUserGesture();
      this.metrics.audioBackend = this.audio.backendLabel;
    }
    const nowMs = perfNow();

    // A touch captured by the HUD/drawer is drained here and never reaches the bag.
    if (this.uiPointerId >= 0) {
      if (sample.pointerId === this.uiPointerId && (sample.phase === 'up' || sample.phase === 'cancel')) {
        this.uiPointerId = -1;
        this.metrics.activePointers = this.dispatcher.activePointerCount;
      }
      return;
    }
    if (sample.phase === 'down') {
      const hit = this.ui.hitTest(sample.x, sample.y);
      if (hit !== null) {
        this.uiPointerId = sample.pointerId;
        this.metrics.activePointers = 1;
        this.handleUiAction(hit, nowMs);
        return;
      }
    }

    const captured = this.resetPointerId;
    if (captured >= 0) {
      if (sample.pointerId !== captured) return;
      if (sample.phase === 'move') {
        this.bagRenderer.setResetPressed(this.bagRenderer.hitTestResetButton(sample.x, sample.y));
        this.metrics.activePointers = 1;
        return;
      }
      if (sample.phase === 'up' || sample.phase === 'cancel') {
        const shouldReset = sample.phase === 'up' && this.bagRenderer.hitTestResetButton(sample.x, sample.y);
        this.bagRenderer.setResetPressed(false);
        this.resetPointerId = -1;
        this.metrics.activePointers = 0;
        if (shouldReset) this.resetSquish();
      }
      return;
    }
    if (sample.phase === 'down' && this.bagRenderer.hitTestResetButton(sample.x, sample.y)) {
      // clearInteraction() also drops resetPointerId — take the capture after it.
      this.clearInteraction();
      this.resetPointerId = sample.pointerId;
      this.bagRenderer.setResetPressed(true);
      this.metrics.activePointers = 1;
      return;
    }
    if (sample.phase === 'up' || sample.phase === 'cancel') {
      this.lastReleaseAtMs = nowMs;
      this.flushKnead();
    }
    this.dispatcher.handle(sample);
    if (this.dispatcher.activePointerCount > 0 || sample.phase === 'move') {
      // Any active kneading keeps the coachmark alive; 2 s of stillness fades it.
      this.guideFadeAtMs = nowMs + GUIDE_IDLE_MS;
    }
    this.metrics.activePointers = this.dispatcher.activePointerCount;
  };

  private readonly handleSingle = (event: SingleGestureEvent): void => {
    const metrics = this.metrics;
    metrics.lastGesture = GESTURE_LABELS[event.phase === 'start' ? GESTURE_SINGLE_START : event.phase === 'move' ? GESTURE_SINGLE_MOVE : event.phase === 'end' ? GESTURE_SINGLE_END : GESTURE_SINGLE_CANCEL]!;
    metrics.gesturePhase = event.phase;
    metrics.gestureValue = event.vx;
    metrics.gestureValueSecondary = event.vy;
    metrics.gestureDurationMs = event.durationMs;
    if (event.phase === 'end' || event.phase === 'cancel') {
      this.physicsController.applySingle(event.phase, 0, 0, 0, 0);
      return;
    }
    if (event.phase === 'start') {
      this.audio.requestHaptic(HAPTIC_STRENGTH_BY_EVENT.strongPress, perfNow());
    }
    this.bagRenderer.screenToLocal(event.x, event.y, this.singlePoint);
    this.bagRenderer.screenVectorToLocal(event.vx, event.vy, this.vectorPoint);
    this.physicsController.applySingle(
      event.phase,
      this.singlePoint.x,
      this.singlePoint.y,
      this.vectorPoint.x,
      this.vectorPoint.y,
    );
  };

  private readonly handlePinch = (event: PinchGestureEvent): void => {
    const metrics = this.metrics;
    metrics.lastGesture = GESTURE_LABELS[event.phase === 'start' ? GESTURE_PINCH_START : event.phase === 'move' ? GESTURE_PINCH_MOVE : event.phase === 'end' ? GESTURE_PINCH_END : GESTURE_PINCH_CANCEL]!;
    metrics.gesturePhase = event.phase;
    metrics.gestureValue = event.scale;
    metrics.gestureValueSecondary = event.velocity;
    metrics.gestureDurationMs = event.durationMs;
    if (event.phase === 'end' || event.phase === 'cancel') {
      this.physicsController.applyPinch(event.phase, 0, 0, 0, 0, 0, 1, 0);
      return;
    }
    this.bagRenderer.screenToLocal(event.centerX, event.centerY, this.singlePoint);
    this.bagRenderer.screenVectorToLocal(event.axisX, event.axisY, this.vectorPoint);
    const axisVectorLength = Math.hypot(this.vectorPoint.x, this.vectorPoint.y);
    const axisX = axisVectorLength > 1e-6 ? this.vectorPoint.x / axisVectorLength : 1;
    const axisY = axisVectorLength > 1e-6 ? this.vectorPoint.y / axisVectorLength : 0;
    this.physicsController.applyPinch(
      event.phase,
      this.singlePoint.x,
      this.singlePoint.y,
      event.distance * axisVectorLength,
      event.velocity * axisVectorLength,
      -event.rotation,
      axisX,
      axisY,
    );
  };

  private readonly handleResize = (viewport: ViewportMetrics): void => {
    this.applyViewport(viewport);
  };

  private readonly handleVisibility = (state: VisibilityState): void => {
    this.metrics.visibility = state;
    if (state === 'hide') {
      this.flushKnead();
      this.persist();
      this.pause();
    } else if (!this.disposed) {
      this.resume();
    }
  };

  private applyViewport(viewport: ViewportMetrics): void {
    this.viewport = viewport;
    const metrics = this.metrics;
    const ratio = this.currentRenderDpr();
    metrics.width = viewport.width;
    metrics.height = viewport.height;
    this.stageRenderer.applySize(viewport.width, viewport.height, ratio);
    const canvas = this.stageRenderer.renderer.domElement;
    metrics.drawingBufferWidth = canvas.width;
    metrics.drawingBufferHeight = canvas.height;
    metrics.pixelRatio = this.stageRenderer.renderer.getPixelRatio();
    metrics.effectiveRenderDpr = metrics.pixelRatio;
    metrics.renderScale = this.adaptiveRenderScaleEnabled ? RENDER_SCALE_STEPS[this.renderScaleIndex]! : 1;
    metrics.adaptiveRenderScale = this.adaptiveRenderScaleEnabled;
    metrics.qualityTier = this.qualityTier;
    this.bagRenderer.resize(
      canvas.width,
      canvas.height,
      viewport.width,
      viewport.height,
      viewport.safeAreaBottom,
    );
    this.fallbackBagRenderer?.resize(
      canvas.width,
      canvas.height,
      viewport.width,
      viewport.height,
      viewport.safeAreaBottom,
    );
    this.ui.resize(
      viewport.width,
      viewport.height,
      viewport.safeAreaTop ?? 0,
      viewport.safeAreaBottom,
      viewport.menuButtonRect ?? null,
    );
  }

  /* -------------------------- persistence & catalog ------------------------ */

  private persist(): void {
    try {
      this.bridge.writeStorage(PROGRESS_KEY, serializeProgress(this.progress));
    } catch {
      // Storage denial keeps the in-memory session functional.
    }
  }

  private flushKnead(): void {
    if (this.kneadBankMs < 1) return;
    const delta = Math.floor(this.kneadBankMs);
    this.kneadBankMs -= delta;
    this.progress = recordKnead(this.progress, this.manifest.id, delta);
    this.persist();
  }

  private isKneading(): boolean {
    return this.dispatcher.activePointerCount > 0 || this.resetPointerId >= 0;
  }

  private async ensureManifest(id: string): Promise<SkuManifest> {
    const cached = this.manifests.get(id);
    if (cached) return cached;
    const item = this.catalogEntries.find((candidate) => candidate.id === id);
    if (!item) throw new Error(`unknown SKU ${id}`);
    await this.bridge.loadSubpackage(`sku_${id}`);
    const text = await this.bridge.readSubpackageFile(item.entry);
    const manifest = parseSkuManifest(JSON.parse(text));
    if (manifest.id !== id) throw new Error('manifest id mismatch');
    this.manifests.set(id, manifest);
    return manifest;
  }

  private buildFallback(): void {
    if (this.qualityTier !== 'high') return;
    const renderer = this.stageRenderer.renderer;
    const controller = new PhysicsController(this.manifest, 'medium');
    const bagRenderer = new BagRenderer(
      renderer,
      this.bridge,
      this.manifest,
      controller.physics,
      QUALITY_PROFILES.medium.particleCapacity,
    );
    const buffer = renderer.domElement;
    bagRenderer.resize(buffer.width, buffer.height, this.viewport.width, this.viewport.height, this.viewport.safeAreaBottom);
    bagRenderer.render(renderer, this.stageRenderer.stage.scene, this.stageRenderer.stage.camera);
    this.fallbackController = controller;
    this.fallbackBagRenderer = bagRenderer;
  }

  private applyManifest(manifest: SkuManifest): void {
    this.flushKnead();
    const renderer = this.stageRenderer.renderer;
    this.retiredBagRenderer?.dispose();
    this.retiredBagRenderer = null;
    this.fallbackBagRenderer?.dispose();
    this.fallbackBagRenderer = null;
    this.fallbackController = null;
    this.bagRenderer.dispose();
    this.manifest = manifest;
    this.audio.configure(audioSliceOf(manifest));
    this.physicsController = new PhysicsController(manifest, this.qualityTier);
    this.physics = this.physicsController.physics;
    this.bagRenderer = new BagRenderer(
      renderer,
      this.bridge,
      manifest,
      this.physics,
      QUALITY_PROFILES[this.qualityTier].particleCapacity,
    );
    this.dispatcher.reset();
    this.resetPointerId = -1;
    this.uiPointerId = -1;
    this.metrics.activePointers = 0;
    this.audioStillMs = 0;
    this.buildFallback();
    this.applyViewport(this.viewport);
    this.syncSimulationMetrics();
    this.syncUiHeader();
    this.showGuide(perfNow());
    this.renderOnce();
  }

  private async activateSku(id: string, byUser: boolean): Promise<void> {
    if (this.disposed || this.switching) return;
    if (!isSkuUnlocked(this.progress, id, catalogMetadata.mainPackageSkuIds)) return;
    this.switching = true;
    this.loadingSkuId = id;
    try {
      const manifest = await this.ensureManifest(id);
      if (this.manifest.id !== id) {
        this.applyManifest(manifest);
        this.progress = { ...this.progress, selectedSkuId: id };
        this.persist();
      }
      this.ui.setDialog(null);
      this.ui.setCatalog(false, []);
      if (byUser) {
        this.ui.showToast(`开捏 · ${manifest.name}`, perfNow(), 1400);
        void this.maybeShowInterstitial(perfNow());
      }
    } catch {
      this.ui.showToast('加载失败，请稍后再试', perfNow());
    } finally {
      this.switching = false;
      if (this.loadingSkuId === id) this.loadingSkuId = '';
    }
  }

  private async restoreSavedSelection(): Promise<void> {
    const saved = this.progress.selectedSkuId;
    if (!saved || saved === this.manifest.id) return;
    if (!isSkuUnlocked(this.progress, saved, catalogMetadata.mainPackageSkuIds)) return;
    await this.activateSku(saved, false);
  }

  private async handleCardTap(id: string): Promise<void> {
    if (this.adBusy || this.switching || this.loadingSkuId.length > 0) return;
    if (isSkuUnlocked(this.progress, id, catalogMetadata.mainPackageSkuIds)) {
      await this.activateSku(id, true);
      return;
    }
    this.loadingSkuId = id;
    try {
      const manifest = await this.ensureManifest(id);
      if (manifest.monetizationTier === 'free') {
        this.grantFreeUnlock(manifest);
        this.loadingSkuId = '';
        await this.activateSku(id, true);
        return;
      }
      this.openUnlockDialog(manifest);
    } catch {
      this.ui.showToast('加载失败，请检查网络后重试', perfNow());
    } finally {
      if (this.loadingSkuId === id) this.loadingSkuId = '';
    }
  }

  private grantFreeUnlock(manifest: SkuManifest): void {
    if (isSkuUnlocked(this.progress, manifest.id, catalogMetadata.mainPackageSkuIds)) return;
    this.progress = unlockSku(this.progress, manifest.id);
    this.persist();
    this.syncUiHeader();
  }

  private openUnlockDialog(manifest: SkuManifest): void {
    const rewarded = manifest.monetizationTier === 'rewarded_ad';
    const dialog: UiDialog = {
      kind: 'confirm',
      title: `解锁「${manifest.name}」`,
      body: rewarded
        ? '观看一段激励视频，即可永久解锁这款捏捏。\n解锁后会立即开始揉捏。'
        : '分享给好友，或观看一段激励视频，\n即可永久解锁这款捏捏。',
      confirmLabel: rewarded ? '看视频解锁' : '分享解锁',
      note: this.bridge.target === 'web' ? '网页预览为本地模拟，不会播放真实广告' : '',
      skuId: manifest.id,
    };
    this.ui.setDialog(dialog);
  }

  private async handleConfirmUnlock(): Promise<void> {
    const dialog = this.ui.openDialog;
    if (!dialog || dialog.kind !== 'confirm') return;
    const manifest = this.manifests.get(dialog.skuId);
    if (!manifest) return;
    if (manifest.monetizationTier === 'share_or_ad') {
      await this.tryShareUnlock(manifest);
      return;
    }
    await this.runRewardedUnlock(manifest);
  }

  private async tryShareUnlock(manifest: SkuManifest): Promise<void> {
    if (this.adBusy) return;
    this.adBusy = true;
    let shared = false;
    try {
      shared = await this.bridge.share({
        title: `来捏「${manifest.name}」解压`,
        query: `sku=${encodeURIComponent(manifest.id)}`,
      });
    } catch {
      shared = false;
    }
    this.adBusy = false;
    if (shared) {
      this.grantUnlock(manifest, false);
      return;
    }
    this.ui.showToast('分享未完成，改为观看激励视频解锁', perfNow());
    await this.runRewardedUnlock(manifest);
  }

  private async runRewardedUnlock(manifest: SkuManifest): Promise<void> {
    if (this.adBusy) return;
    const nowMs = perfNow();
    const decision = evaluateRewarded({ kneading: this.isKneading(), busy: this.adBusy, available: true });
    if (!decision.allowed) return;
    this.adBusy = true;
    let result: RewardedAdResult;
    try {
      result = await this.bridge.showRewardedAd('unlock_sku' satisfies AdPlacement);
    } catch {
      result = { completed: false, simulated: false, reason: 'error' };
    }
    this.adBusy = false;
    if (result.completed) {
      this.grantUnlock(manifest, result.simulated);
      return;
    }
    const noFill = result.reason === 'no_fill' || result.reason === 'not_supported' || result.reason === 'error';
    this.ui.showToast(noFill ? '暂时没有可用的视频，稍后再试' : '看完视频才能解锁', perfNow(), 2200);
    void nowMs;
  }

  private grantUnlock(manifest: SkuManifest, simulated: boolean): void {
    this.progress = unlockSku(this.progress, manifest.id);
    this.persist();
    this.ui.setDialog(null);
    this.syncUiHeader();
    this.ui.showToast(
      simulated ? `解锁成功 · ${manifest.name}（网页本地模拟）` : `解锁成功 · ${manifest.name}`,
      perfNow(),
      1800,
    );
    void this.activateSku(manifest.id, true);
  }

  private async maybeShowInterstitial(nowMs: number): Promise<void> {
    if (this.adBusy || this.isKneading() || this.ui.isCatalogOpen) return;
    const decision = evaluateInterstitial({
      progress: this.progress,
      nowMs,
      kneading: this.isKneading(),
      lastReleaseAtMs: this.lastReleaseAtMs,
    });
    if (!decision.allowed) return;
    this.adBusy = true;
    try {
      const result = await this.bridge.showInterstitialAd();
      if (result.shown && !result.simulated) {
        this.progress = recordInterstitialShown(this.progress, nowMs);
        this.interstitialShownCount++;
        this.persist();
      }
    } catch {
      // Interstitial failure is always a silent downgrade.
    } finally {
      this.adBusy = false;
    }
  }
}

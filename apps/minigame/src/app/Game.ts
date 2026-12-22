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
  type SingleGestureEvent,
  type SquishPhysics,
} from '@squish-craft/physics-core';
import type { SkuManifest } from '@squish-craft/sku-schema';
import { DEFAULT_SKU_ID, getMainPackageSku } from '../config/mainCatalog';
import { PhysicsController } from '../physics/PhysicsController';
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
  type RuntimeMetrics,
} from './metrics';
import {
  QUALITY_PROFILES,
  renderDprFor,
  SlowFrameGovernor,
  type QualityTier,
} from './quality';

const FPS_SAMPLE_WINDOW_MS = 500;
const MAX_FRAME_DT_SEC = 1 / 30;
const DEFAULT_FRAME_DT_SEC = 1 / 60;

const perfHost = globalThis.performance;
const perfNow: () => number =
  perfHost && typeof perfHost.now === 'function' ? () => perfHost.now() : () => Date.now();

export interface GameDiagnostics extends StageDiagnostics {
  readonly target: string;
  readonly skuId: string;
  readonly capabilities: IPlatformBridge['capabilities'];
}

/**
 * Shared game shell for every target. rAF runs one pre-bound callback:
 * gesture state -> pure physics.step(dt) -> four-layer bag render.
 * Platform APIs reach this class only through IPlatformBridge.
 */
export class Game {
  readonly bridge: IPlatformBridge;
  readonly dispatcher = new GestureDispatcher();
  readonly metrics: RuntimeMetrics;
  readonly stageRenderer: StageRenderer;
  readonly manifest: SkuManifest;
  physicsController: PhysicsController;
  physics: SquishPhysics;
  bagRenderer: BagRenderer;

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
  private readonly governor = new SlowFrameGovernor();
  /** Pre-built, pre-warmed medium tier: swapping to it performs no construction or GL compilation. */
  private fallbackController: PhysicsController | null = null;
  private fallbackBagRenderer: BagRenderer | null = null;
  /** Retired high tier stays allocated until teardown so a downgrade never stalls on GL deletion. */
  private retiredBagRenderer: BagRenderer | null = null;
  /** Pointer currently captured by the drawn reset pill, or -1 when idle. */
  private resetPointerId = -1;

  constructor(bridge: IPlatformBridge) {
    this.bridge = bridge;
    const canvas = bridge.createCanvas({ fullscreen: true });
    this.viewport = bridge.getViewport();
    const profile = QUALITY_PROFILES[this.qualityTier];
    this.stageRenderer = new StageRenderer({
      canvas,
      width: this.viewport.width,
      height: this.viewport.height,
      pixelRatio: renderDprFor(this.viewport.pixelRatio, profile),
    });
    const diagnostics = this.stageRenderer.diagnostics();
    this.metrics = createRuntimeMetrics(
      bridge.target,
      DEFAULT_SKU_ID,
      diagnostics.renderer,
      diagnostics.maxTextureSize,
    );
    this.manifest = getMainPackageSku(DEFAULT_SKU_ID);
    this.physicsController = new PhysicsController(this.manifest, this.qualityTier);
    this.physics = this.physicsController.physics;
    this.bagRenderer = new BagRenderer(
      this.stageRenderer.renderer,
      bridge,
      this.manifest,
      this.physics,
      profile.particleCapacity,
    );
    this.syncSimulationMetrics();
    this.applyViewport(this.viewport);
    // Build the fallback before play starts. Rendering it once uploads its buffers and
    // warms its materials; the visible boot frame then comes from the high tier again.
    this.fallbackController = new PhysicsController(this.manifest, 'medium');
    this.fallbackBagRenderer = new BagRenderer(
      this.stageRenderer.renderer,
      bridge,
      this.manifest,
      this.fallbackController.physics,
      QUALITY_PROFILES.medium.particleCapacity,
    );
    const buffer = this.stageRenderer.renderer.domElement;
    this.fallbackBagRenderer.resize(buffer.width, buffer.height, this.viewport.width, this.viewport.height, this.viewport.safeAreaBottom);
    this.fallbackBagRenderer.render(this.stageRenderer.renderer, this.stageRenderer.stage.scene, this.stageRenderer.stage.camera);
    // Compile every active material and validate the full compositing path at boot.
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
    this.animationHandle = this.bridge.requestAnimationFrame(this.frame);
  }

  pause(): void {
    if (!this.running) return;
    this.running = false;
    this.metrics.paused = true;
    this.bridge.cancelAnimationFrame(this.animationHandle);
    this.animationHandle = 0;
    this.clearInteraction();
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
    this.syncSimulationMetrics();
    this.renderOnce();
  }

  /** One-way high→medium fallback; never called per frame and never upgrades mid-session. */
  downgradeQuality(): boolean {
    if (this.disposed || this.qualityTier === 'medium') return false;
    const nextController = this.fallbackController;
    const nextRenderer = this.fallbackBagRenderer;
    if (!nextController || !nextRenderer) return false;
    // Continue the same squish under the same fingers on the lighter grid.
    nextController.adoptFrom(this.physicsController);
    this.retiredBagRenderer = this.bagRenderer;
    this.physicsController = nextController;
    this.physics = nextController.physics;
    this.bagRenderer = nextRenderer;
    this.fallbackController = null;
    this.fallbackBagRenderer = null;
    this.qualityTier = 'medium';
    this.governor.reset();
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
    };
  }

  /** Mirrors the small set of route signals the boot layer needs for subpackages. */
  loadSubpackage(name: string, onProgress?: SubpackageProgressListener): Promise<void> {
    return this.bridge.loadSubpackage(name, onProgress);
  }

  dispose(): void {
    if (this.disposed) return;
    this.pause();
    this.disposed = true;
    for (let i = 0; i < this.unsubscribers.length; i++) this.unsubscribers[i]!();
    this.unsubscribers.length = 0;
    this.dispatcher.reset();
    this.bagRenderer.dispose();
    this.retiredBagRenderer?.dispose();
    this.retiredBagRenderer = null;
    this.fallbackBagRenderer?.dispose();
    this.fallbackBagRenderer = null;
    this.fallbackController = null;
    this.stageRenderer.dispose();
    this.metrics.disposed = true;
    this.metrics.activePointers = 0;
  }

  // Arrow-function fields are bound once per Game, never per animation frame.
  private readonly frame = (timestampMs: number): void => {
    if (this.disposed || !this.running) return;
    const now = typeof timestampMs === 'number' ? timestampMs : Date.now();
    const rawMs = this.lastFrameMs > 0 ? now - this.lastFrameMs : 0;
    this.lastFrameMs = now;
    const metrics = this.metrics;
    const dt = rawMs > 0 ? Math.min(rawMs / 1000, MAX_FRAME_DT_SEC) : DEFAULT_FRAME_DT_SEC;
    const physics = this.physics;

    this.physicsController.beforeStep(dt);
    const stepStart = perfNow();
    physics.step(dt);
    const stepMs = perfNow() - stepStart;
    metrics.physicsStepMs = stepMs;
    metrics.physicsSteps = physics.stepIndex;
    metrics.physicsVolumeError = physics.volumeError;
    metrics.shardsDetached = physics.detachedCount;

    this.renderOnce();
    metrics.frameCount++;
    metrics.activePointers = this.resetPointerId >= 0 ? 1 : this.dispatcher.activePointerCount;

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
        // A slow window extends the continuous-slow interval; a recovered window clears it.
        if (this.governor.pushWindow(measuredFps, windowMs)) this.downgradeQuality();
        this.fpsFrames = 0;
        this.fpsElapsedMs = 0;
        this.fpsWorstMs = 0;
        this.stepMsAccum = 0;
        this.stepMsWorst = 0;
      }
    }
    this.animationHandle = this.bridge.requestAnimationFrame(this.frame);
  };

  private renderOnce(): void {
    const renderer = this.stageRenderer.renderer;
    this.bagRenderer.render(renderer, this.stageRenderer.stage.scene, this.stageRenderer.stage.camera);
    const info = renderer.info.render;
    this.metrics.drawCalls = info.calls;
    this.metrics.triangles = info.triangles;
  }

  private syncSimulationMetrics(): void {
    const metrics = this.metrics;
    metrics.qualityTier = this.qualityTier;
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
    this.metrics.activePointers = 0;
  }

  private readonly handlePointer = (sample: PointerInput): void => {
    const captured = this.resetPointerId;
    if (captured >= 0) {
      // The pill owns one pointer until release; the dispatcher never sees that touch.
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
    if (
      sample.phase === 'down' &&
      this.bagRenderer.hitTestResetButton(sample.x, sample.y)
    ) {
      this.resetPointerId = sample.pointerId;
      this.clearInteraction();
      this.bagRenderer.setResetPressed(true);
      this.metrics.activePointers = 1;
      return;
    }
    this.dispatcher.handle(sample);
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
      this.pause();
    } else if (!this.disposed) {
      this.resume();
    }
  };

  private applyViewport(viewport: ViewportMetrics): void {
    this.viewport = viewport;
    const metrics = this.metrics;
    const ratio = renderDprFor(viewport.pixelRatio, QUALITY_PROFILES[this.qualityTier]);
    metrics.width = viewport.width;
    metrics.height = viewport.height;
    this.stageRenderer.applySize(viewport.width, viewport.height, ratio);
    const canvas = this.stageRenderer.renderer.domElement;
    metrics.drawingBufferWidth = canvas.width;
    metrics.drawingBufferHeight = canvas.height;
    metrics.pixelRatio = this.stageRenderer.renderer.getPixelRatio();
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
  }
}

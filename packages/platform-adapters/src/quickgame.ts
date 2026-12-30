import type {
  AdPlacement,
  AudioInterruptionListener,
  BridgeCreateOptions,
  CanvasOptions,
  CanvasSurface,
  FrameCallback,
  GameRecorderBridge,
  HapticStrength,
  IPlatformBridge,
  InterstitialAdResult,
  PlatformAdsConfig,
  PlatformCapabilities,
  PlatformTarget,
  PointerInputListener,
  PointerPhase,
  ResizeListener,
  RewardedAdResult,
  SharePayload,
  SubpackageProgressListener,
  ViewportMetrics,
  VisibilityListener,
} from './bridge';

export interface QgTouchLike { readonly identifier: number; readonly clientX: number; readonly clientY: number; }
export interface QgTouchEventLike {
  readonly changedTouches?: readonly QgTouchLike[];
  readonly touches?: readonly QgTouchLike[];
  readonly timeStamp?: number;
}
export interface QgWindowInfoLike {
  readonly windowWidth?: number;
  readonly screenWidth?: number;
  readonly windowHeight?: number;
  readonly screenHeight?: number;
  readonly pixelRatio?: number;
  readonly statusBarHeight?: number;
  readonly safeArea?: { readonly top: number; readonly bottom: number };
}
export interface QgCanvasLike {
  width: number;
  height: number;
  getContext(contextId: string, options?: unknown): unknown;
}
export interface QgAdLike {
  show?(): Promise<void> | void;
  load?(): Promise<void> | void;
  onClose?(callback: (result?: { readonly isEnded?: boolean }) => void): void;
  offClose?(callback: (result?: { readonly isEnded?: boolean }) => void): void;
  onError?(callback: (error: unknown) => void): void;
  offError?(callback: (error: unknown) => void): void;
}
export interface QgRuntimeLike {
  createCanvas?(): QgCanvasLike;
  getWindowInfo?(): QgWindowInfoLike;
  getSystemInfoSync?(): QgWindowInfoLike;
  createWebAudioContext?(): unknown;
  createAudioContext?(): unknown;
  createInnerAudioContext?(): unknown;
  vibrateShort?(options: { readonly type?: HapticStrength } | HapticStrength): void;
  vibrate?(options: { readonly type?: HapticStrength } | HapticStrength): void;
  onShow?(callback: () => void): void;
  offShow?(callback: () => void): void;
  onHide?(callback: () => void): void;
  offHide?(callback: () => void): void;
  onAudioInterruptionBegin?(callback: () => void): void;
  offAudioInterruptionBegin?(callback: () => void): void;
  onAudioInterruptionEnd?(callback: () => void): void;
  offAudioInterruptionEnd?(callback: () => void): void;
  onWindowResize?(callback: (result: QgWindowInfoLike) => void): void;
  offWindowResize?(callback: (result: QgWindowInfoLike) => void): void;
  onTouchStart?(callback: (event: QgTouchEventLike) => void): void;
  onTouchMove?(callback: (event: QgTouchEventLike) => void): void;
  onTouchEnd?(callback: (event: QgTouchEventLike) => void): void;
  onTouchCancel?(callback: (event: QgTouchEventLike) => void): void;
  offTouchStart?(callback: (event: QgTouchEventLike) => void): void;
  offTouchMove?(callback: (event: QgTouchEventLike) => void): void;
  offTouchEnd?(callback: (event: QgTouchEventLike) => void): void;
  offTouchCancel?(callback: (event: QgTouchEventLike) => void): void;
  loadSubpackage?(options: {
    readonly name: string;
    readonly success?: () => void;
    readonly fail?: (error: unknown) => void;
  }): { onProgressUpdate?(callback: (result: { readonly progress: number }) => void): void } | void;
  share?(options: Record<string, unknown>): void;
  shareAppMessage?(options: Record<string, unknown>): void;
  getFileSystemManager?(): {
    readFile?(options: {
      readonly filePath: string;
      readonly encoding: string;
      readonly success: (result: { readonly data: unknown }) => void;
      readonly fail: (error: unknown) => void;
    }): void;
  };
  getStorageSync?(key: string): unknown;
  setStorageSync?(key: string, value: string): void;
  createRewardedVideoAd?(options: { readonly adUnitId: string }): QgAdLike;
  createInterstitialAd?(options: { readonly adUnitId: string }): QgAdLike;
}

export type QuickGameTarget = 'harmony' | 'xiaomi';
type QgScope = {
  qg?: QgRuntimeLike;
  has?: QgRuntimeLike;
  requestAnimationFrame?: (callback: FrameCallback) => number;
  cancelAnimationFrame?: (handle: number) => void;
  setTimeout?: (callback: () => void, delayMs: number) => number;
  clearTimeout?: (handle: number) => void;
};
interface MutablePointerSample { pointerId: number; phase: PointerPhase; x: number; y: number; timeMs: number; }

function describeError(error: unknown): string {
  if (error instanceof Error) return error.message;
  if (typeof error === 'object' && error !== null && 'errMsg' in error) return String((error as { errMsg: unknown }).errMsg);
  return String(error);
}

/** Shared quick-game adapter for HarmonyOS (`qg`/`has`) and Xiaomi quick games (`qg`). */
export class QuickGameBridge implements IPlatformBridge {
  readonly target: PlatformTarget;
  readonly capabilities: PlatformCapabilities;
  private readonly host: QgRuntimeLike;
  private readonly scope: QgScope;
  private readonly ads: PlatformAdsConfig;
  private readonly sample: MutablePointerSample = { pointerId: -1, phase: 'down', x: 0, y: 0, timeMs: 0 };
  private readonly rewardedAds = new Map<string, QgAdLike>();
  private interstitialAd: QgAdLike | null = null;
  private primaryCanvas: QgCanvasLike | null = null;
  private viewWidth = 375;
  private viewHeight = 667;

  constructor(target: QuickGameTarget, options: BridgeCreateOptions = {}) {
    this.target = target;
    this.scope = (options.global as QgScope | undefined) ?? (globalThis as unknown as QgScope);
    const host = (options.host as QgRuntimeLike | undefined) ?? this.scope.qg ?? (target === 'harmony' ? this.scope.has : undefined);
    if (!host || typeof host !== 'object') throw new Error(`${target} game bridge requires the qg runtime (global qg or options.host)`);
    this.host = host;
    this.ads = options.ads ?? {};
    this.capabilities = Object.freeze({
      webgl2: typeof host.createCanvas === 'function',
      webaudio: typeof host.createWebAudioContext === 'function' || typeof host.createAudioContext === 'function',
      audioFallback: typeof host.createInnerAudioContext === 'function',
      vibration: typeof host.vibrateShort === 'function' || typeof host.vibrate === 'function',
      rewardedAd: typeof host.createRewardedVideoAd === 'function',
      gameRecorder: false,
      subpackages: typeof host.loadSubpackage === 'function',
      share: typeof host.share === 'function' || typeof host.shareAppMessage === 'function',
      safeArea: typeof host.getWindowInfo === 'function' || typeof host.getSystemInfoSync === 'function',
    });
    this.readViewport();
  }

  createCanvas(options: CanvasOptions = {}): CanvasSurface {
    if (typeof this.host.createCanvas !== 'function') throw new Error('qg.createCanvas is unavailable in this runtime');
    const wantsPrimary = options.fullscreen !== false;
    let canvas: QgCanvasLike;
    if (wantsPrimary && this.primaryCanvas) canvas = this.primaryCanvas;
    else {
      canvas = this.host.createCanvas();
      if (typeof canvas !== 'object' || canvas === null || typeof canvas.getContext !== 'function') {
        throw new Error('qg.createCanvas did not return a canvas with getContext()');
      }
      if (wantsPrimary) {
        this.primaryCanvas = canvas;
        canvas.width = Math.max(1, Math.round(this.viewWidth * this.getPixelRatio()));
        canvas.height = Math.max(1, Math.round(this.viewHeight * this.getPixelRatio()));
      }
    }
    return {
      native: canvas,
      get width() { return canvas.width; },
      get height() { return canvas.height; },
    };
  }

  getViewport(): ViewportMetrics { return this.readViewport(); }

  createAudioContext(): unknown | null {
    const creator = typeof this.host.createWebAudioContext === 'function'
      ? this.host.createWebAudioContext
      : this.host.createAudioContext;
    if (typeof creator !== 'function') return null;
    try { return creator.call(this.host); } catch { return null; }
  }

  vibrate(strength: HapticStrength): boolean { return this.vibrateShort(strength); }

  vibrateShort(strength: HapticStrength): boolean {
    const host = this.host;
    const vibrator = typeof host.vibrateShort === 'function' ? host.vibrateShort : host.vibrate;
    if (typeof vibrator !== 'function') return false;
    try {
      vibrator.call(host, { type: strength });
      return true;
    } catch {
      try { vibrator.call(host, strength); return true; } catch { return false; }
    }
  }

  onAudioInterruption(listener: AudioInterruptionListener): () => void {
    const host = this.host;
    const onBegin = (): void => listener(true);
    const onEnd = (): void => listener(false);
    if (typeof host.onAudioInterruptionBegin === 'function') host.onAudioInterruptionBegin(onBegin);
    if (typeof host.onAudioInterruptionEnd === 'function') host.onAudioInterruptionEnd(onEnd);
    return () => {
      if (typeof host.offAudioInterruptionBegin === 'function') host.offAudioInterruptionBegin(onBegin);
      if (typeof host.offAudioInterruptionEnd === 'function') host.offAudioInterruptionEnd(onEnd);
    };
  }

  requestAnimationFrame(callback: FrameCallback): number {
    const scope = this.scope;
    if (typeof scope.requestAnimationFrame === 'function') return scope.requestAnimationFrame.call(scope, callback);
    if (typeof scope.setTimeout === 'function') return scope.setTimeout(() => callback(Date.now()), 16);
    return Number(globalThis.setTimeout(() => callback(Date.now()), 16));
  }

  cancelAnimationFrame(handle: number): void {
    const scope = this.scope;
    if (typeof scope.cancelAnimationFrame === 'function') { scope.cancelAnimationFrame.call(scope, handle); return; }
    if (typeof scope.clearTimeout === 'function') { scope.clearTimeout.call(scope, handle); return; }
    clearTimeout(handle);
  }

  onResize(listener: ResizeListener): () => void {
    const host = this.host;
    if (typeof host.onWindowResize !== 'function') return () => undefined;
    const onResize = (): void => listener(this.readViewport());
    host.onWindowResize(onResize);
    return () => { if (typeof host.offWindowResize === 'function') host.offWindowResize(onResize); };
  }

  onVisibilityChange(listener: VisibilityListener): () => void {
    const host = this.host;
    const onShow = (): void => listener('show');
    const onHide = (): void => listener('hide');
    if (typeof host.onShow === 'function') host.onShow(onShow);
    if (typeof host.onHide === 'function') host.onHide(onHide);
    return () => {
      if (typeof host.offShow === 'function') host.offShow(onShow);
      if (typeof host.offHide === 'function') host.offHide(onHide);
    };
  }

  bindPointerInput(listener: PointerInputListener): () => void {
    const host = this.host;
    const sample = this.sample;
    const dispatch = (phase: PointerPhase, event: QgTouchEventLike): void => {
      const changed = event.changedTouches;
      if (!changed) return;
      const width = this.viewWidth > 0 ? this.viewWidth : 1;
      const height = this.viewHeight > 0 ? this.viewHeight : 1;
      const timeMs = typeof event.timeStamp === 'number' ? event.timeStamp : Date.now();
      for (let i = 0; i < changed.length; i++) {
        const touch = changed[i];
        if (!touch) continue;
        sample.pointerId = touch.identifier;
        sample.phase = phase;
        sample.x = touch.clientX / width;
        sample.y = touch.clientY / height;
        sample.timeMs = timeMs;
        listener(sample);
      }
    };
    const onStart = (event: QgTouchEventLike): void => dispatch('down', event);
    const onMove = (event: QgTouchEventLike): void => dispatch('move', event);
    const onEnd = (event: QgTouchEventLike): void => dispatch('up', event);
    const onCancel = (event: QgTouchEventLike): void => dispatch('cancel', event);
    if (typeof host.onTouchStart === 'function') host.onTouchStart(onStart);
    if (typeof host.onTouchMove === 'function') host.onTouchMove(onMove);
    if (typeof host.onTouchEnd === 'function') host.onTouchEnd(onEnd);
    if (typeof host.onTouchCancel === 'function') host.onTouchCancel(onCancel);
    return () => {
      if (typeof host.offTouchStart === 'function') host.offTouchStart(onStart);
      if (typeof host.offTouchMove === 'function') host.offTouchMove(onMove);
      if (typeof host.offTouchEnd === 'function') host.offTouchEnd(onEnd);
      if (typeof host.offTouchCancel === 'function') host.offTouchCancel(onCancel);
    };
  }

  loadSubpackage(name: string, onProgress?: SubpackageProgressListener): Promise<void> {
    const host = this.host;
    if (typeof host.loadSubpackage !== 'function') return Promise.reject(new Error('qg.loadSubpackage is unavailable in this runtime'));
    return new Promise<void>((resolve, reject) => {
      try {
        const task = host.loadSubpackage!({
          name,
          success: () => resolve(),
          fail: (error: unknown) => reject(new Error(`qg.loadSubpackage("${name}") failed: ${describeError(error)}`)),
        });
        if (onProgress && task && typeof task === 'object' && typeof task.onProgressUpdate === 'function') {
          task.onProgressUpdate((result) => onProgress(result.progress));
        }
      } catch (error) {
        reject(new Error(`qg.loadSubpackage("${name}") threw: ${describeError(error)}`));
      }
    });
  }

  share(payload: SharePayload): Promise<boolean> {
    const host = this.host;
    const recipient = typeof host.share === 'function' ? host.share : host.shareAppMessage;
    if (typeof recipient !== 'function') return Promise.resolve(false);
    return new Promise<boolean>((resolve) => {
      const options: Record<string, unknown> = {
        title: payload.title,
        success: () => resolve(true),
        fail: () => resolve(false),
      };
      if (payload.query !== undefined) options.query = payload.query;
      if (payload.imageUrl !== undefined) options.imageUrl = payload.imageUrl;
      try { recipient.call(host, options); } catch { resolve(false); }
    });
  }

  getRecorder(): GameRecorderBridge | null { return null; }

  readStorage(key: string): string | null {
    if (typeof this.host.getStorageSync !== 'function') return null;
    try {
      const value = this.host.getStorageSync(key);
      return typeof value === 'string' ? value : null;
    } catch { return null; }
  }

  writeStorage(key: string, value: string): void {
    if (typeof this.host.setStorageSync !== 'function') return;
    try { this.host.setStorageSync(key, value); } catch { /* ignore */ }
  }

  readSubpackageFile(entry: string): Promise<string> {
    const fs = typeof this.host.getFileSystemManager === 'function' ? this.host.getFileSystemManager() : undefined;
    if (!fs || typeof fs.readFile !== 'function') return Promise.reject(new Error('qg file system is unavailable'));
    return new Promise<string>((resolve, reject) => {
      try {
        fs.readFile!({
          filePath: entry,
          encoding: 'utf8',
          success: (result) => resolve(typeof result.data === 'string' ? result.data : String(result.data)),
          fail: (error) => reject(new Error(`qg readFile("${entry}") failed: ${describeError(error)}`)),
        });
      } catch (error) { reject(new Error(`qg readFile("${entry}") threw: ${describeError(error)}`)); }
    });
  }

  showRewardedAd(_placement: AdPlacement): Promise<RewardedAdResult> {
    const host = this.host;
    const adUnitId = this.ads.rewardedAdUnitId;
    if (typeof host.createRewardedVideoAd !== 'function' || !adUnitId) {
      return Promise.resolve({ completed: false, simulated: false, reason: 'not_supported' });
    }
    let ad = this.rewardedAds.get(adUnitId);
    if (!ad) {
      try { ad = host.createRewardedVideoAd({ adUnitId }); this.rewardedAds.set(adUnitId, ad); }
      catch { return Promise.resolve({ completed: false, simulated: false, reason: 'error' }); }
    }
    const instance = ad;
    return new Promise<RewardedAdResult>((resolve) => {
      let settled = false;
      const onClose = (result?: { readonly isEnded?: boolean }): void => {
        if (settled) return;
        settled = true;
        cleanup();
        const ended = result === undefined || result.isEnded === true;
        resolve(ended ? { completed: true, simulated: false, reason: 'watched' } : { completed: false, simulated: false, reason: 'skipped' });
      };
      const onError = (): void => {
        if (settled) return;
        settled = true;
        cleanup();
        resolve({ completed: false, simulated: false, reason: 'error' });
      };
      const cleanup = (): void => {
        try { instance.offClose?.(onClose); } catch { /* ignore */ }
        try { instance.offError?.(onError); } catch { /* ignore */ }
      };
      try {
        instance.onClose?.(onClose);
        instance.onError?.(onError);
        Promise.resolve(instance.show?.()).catch(() => {
          if (typeof instance.load !== 'function') throw new Error('no ad load fallback');
          return Promise.resolve(instance.load!()).then(() => { instance.show?.(); });
        }).catch(onError);
      } catch { onError(); }
    });
  }

  showInterstitialAd(): Promise<InterstitialAdResult> {
    const host = this.host;
    const adUnitId = this.ads.interstitialAdUnitId;
    if (typeof host.createInterstitialAd !== 'function' || !adUnitId) {
      return Promise.resolve({ shown: false, simulated: false, reason: 'not_supported' });
    }
    if (!this.interstitialAd) {
      try { this.interstitialAd = host.createInterstitialAd({ adUnitId }); }
      catch { return Promise.resolve({ shown: false, simulated: false, reason: 'error' }); }
    }
    const ad = this.interstitialAd;
    return Promise.resolve(ad.show?.()).then(
      () => ({ shown: true, simulated: false, reason: 'shown' as const }),
      () => {
        if (typeof ad.load !== 'function') return { shown: false, simulated: false, reason: 'no_fill' as const };
        return Promise.resolve(ad.load()).then(
          () => Promise.resolve(ad.show?.()).then(
            () => ({ shown: true, simulated: false, reason: 'shown' as const }),
            () => ({ shown: false, simulated: false, reason: 'no_fill' as const }),
          ),
          () => ({ shown: false, simulated: false, reason: 'no_fill' as const }),
        );
      },
    );
  }

  private getPixelRatio(): number {
    const info = this.readWindowInfo();
    return info?.pixelRatio && info.pixelRatio > 0 ? info.pixelRatio : 1;
  }

  private readWindowInfo(): QgWindowInfoLike | undefined {
    try {
      if (typeof this.host.getWindowInfo === 'function') return this.host.getWindowInfo();
      if (typeof this.host.getSystemInfoSync === 'function') return this.host.getSystemInfoSync();
    } catch { /* ignore */ }
    return undefined;
  }

  private readViewport(): ViewportMetrics {
    const info = this.readWindowInfo();
    const width = (info?.windowWidth ?? info?.screenWidth) ?? 375;
    const height = (info?.windowHeight ?? info?.screenHeight) ?? 667;
    const pixelRatio = info?.pixelRatio && info.pixelRatio > 0 ? info.pixelRatio : 1;
    const safeTop = info?.safeArea ? info.safeArea.top : (info?.statusBarHeight ?? 0);
    const safeBottom = info?.safeArea ? Math.max(0, height - info.safeArea.bottom) : 0;
    this.viewWidth = width > 0 ? width : 375;
    this.viewHeight = height > 0 ? height : 667;
    return { width: this.viewWidth, height: this.viewHeight, pixelRatio, safeAreaTop: Math.max(0, safeTop), safeAreaBottom: safeBottom };
  }
}

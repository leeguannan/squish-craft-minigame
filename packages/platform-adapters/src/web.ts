import type {
  AdPlacement,
  AudioInterruptionListener,
  BridgeCreateOptions,
  CanvasOptions,
  CanvasSurface,
  DeviceProfile,
  FrameCallback,
  GameRecorderBridge,
  HapticStrength,
  IPlatformBridge,
  InterstitialAdResult,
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
  VisibilityState,
} from './bridge';

/** Subset of the DOM used by the browser preview. Tests inject a lightweight mock. */
export interface WebHost {
  readonly window?: Window;
  readonly document?: Document;
  readonly navigator?: Navigator;
}

interface MutablePointerSample {
  pointerId: number;
  phase: PointerPhase;
  x: number;
  y: number;
  timeMs: number;
}

type RafScope = {
  requestAnimationFrame?: (callback: FrameCallback) => number;
  cancelAnimationFrame?: (handle: number) => void;
  setTimeout?: (callback: () => void, delayMs: number) => number;
  clearTimeout?: (handle: number) => void;
  performance?: { now(): number };
};

type AudioContextConstructor = new () => unknown;

function nowMs(scope: RafScope | undefined): number {
  const perf = scope?.performance ?? (typeof performance !== 'undefined' ? performance : undefined);
  return perf && typeof perf.now === 'function' ? perf.now() : Date.now();
}

/**
 * Browser preview adapter. It is the zero-dependency local debugging fallback
 * and the reference implementation of IPlatformBridge. Only rAF callbacks are
 * hot; every callback reference is created once during setup.
 */
export class WebBridge implements IPlatformBridge {
  readonly target: PlatformTarget = 'web';
  readonly capabilities: PlatformCapabilities;

  private readonly win: Window | undefined;
  private readonly doc: Document | undefined;
  private readonly nav: Navigator | undefined;
  private readonly scope: RafScope | undefined;
  private canvas: HTMLCanvasElement | null = null;
  private readonly sample: MutablePointerSample = { pointerId: -1, phase: 'down', x: 0, y: 0, timeMs: 0 };

  constructor(options: BridgeCreateOptions = {}) {
    const host = options.host as WebHost | undefined;
    const globalWindow = typeof window !== 'undefined' ? window : undefined;
    this.win = host?.window ?? globalWindow;
    this.doc = host?.document ?? this.win?.document ?? (typeof document !== 'undefined' ? document : undefined);
    this.nav = host?.navigator ?? this.win?.navigator ?? (typeof navigator !== 'undefined' ? navigator : undefined);
    this.scope = (options.global as RafScope | undefined) ?? (globalThis as unknown as RafScope);
    const audioWindow = this.win as
      | (Window & { AudioContext?: AudioContextConstructor; webkitAudioContext?: AudioContextConstructor })
      | undefined;
    const scopeAudio = options.global as { AudioContext?: AudioContextConstructor } | undefined;
    const audioCtor = audioWindow?.AudioContext ?? audioWindow?.webkitAudioContext ?? scopeAudio?.AudioContext;
    const navVibration = this.nav as (Navigator & { vibrate?: (pattern: number | number[]) => boolean }) | undefined;
    this.capabilities = Object.freeze({
      webgl2: typeof this.doc?.createElement === 'function',
      webaudio: typeof audioCtor === 'function',
      audioFallback: false,
      vibration: typeof navVibration?.vibrate === 'function',
      rewardedAd: false,
      gameRecorder: false,
      subpackages: true,
      share: typeof (this.nav as (Navigator & { share?: unknown }) | undefined)?.share === 'function',
      safeArea: false,
    });
  }

  createCanvas(options: CanvasOptions = {}): CanvasSurface {
    const doc = this.doc;
    if (!doc || typeof doc.createElement !== 'function') {
      throw new Error('WebBridge.createCanvas requires a DOM document');
    }
    const canvas = doc.createElement('canvas');
    if (options.fullscreen !== false) {
      canvas.style.position = 'fixed';
      canvas.style.inset = '0';
      canvas.style.width = '100%';
      canvas.style.height = '100%';
      canvas.style.display = 'block';
      canvas.style.touchAction = 'none';
      canvas.style.userSelect = 'none';
      canvas.style.outline = 'none';
      canvas.style.background = '#d8c09a';
      const parent = doc.body ?? doc.documentElement;
      if (parent) parent.appendChild(canvas);
      this.canvas = canvas;
    }
    return {
      native: canvas,
      get width() {
        return canvas.width;
      },
      get height() {
        return canvas.height;
      },
    };
  }

  getViewport(): ViewportMetrics {
    const win = this.win;
    return {
      width: win?.innerWidth ?? 390,
      height: win?.innerHeight ?? 844,
      pixelRatio: win?.devicePixelRatio ?? 1,
      safeAreaTop: 0,
      safeAreaBottom: 0,
    };
  }

  getDeviceProfile(): DeviceProfile {
    const nav = this.nav as
      | (Navigator & { deviceMemory?: number; hardwareConcurrency?: number })
      | undefined;
    const profile: { deviceMemory?: number; hardwareConcurrency?: number } = {};
    if (typeof nav?.deviceMemory === 'number' && nav.deviceMemory > 0) profile.deviceMemory = nav.deviceMemory;
    if (typeof nav?.hardwareConcurrency === 'number' && nav.hardwareConcurrency > 0) {
      profile.hardwareConcurrency = nav.hardwareConcurrency;
    }
    return profile;
  }

  createAudioContext(): unknown | null {
    const w = this.win as
      | (Window & { AudioContext?: AudioContextConstructor; webkitAudioContext?: AudioContextConstructor })
      | undefined;
    const g = this.scope as unknown as { AudioContext?: AudioContextConstructor } | undefined;
    const Ctor = w?.AudioContext ?? w?.webkitAudioContext ?? g?.AudioContext;
    if (typeof Ctor !== 'function') return null;
    try {
      return new Ctor();
    } catch {
      return null;
    }
  }

  vibrate(strength: HapticStrength): boolean {
    return this.vibrateShort(strength);
  }

  vibrateShort(strength: HapticStrength): boolean {
    const nav = this.nav as
      | (Navigator & {
          vibrate?: (pattern: number | number[]) => boolean;
          userActivation?: { hasBeenActive?: boolean };
        })
      | undefined;
    if (typeof nav?.vibrate !== 'function') return false;
    // Browsers reject navigator.vibrate with a console intervention until the
    // document has received a genuine user gesture. Skip the call instead of
    // letting the host log a warning on synthetic or not-yet-activated input.
    const activation = nav.userActivation;
    if (activation && activation.hasBeenActive === false) return false;
    const pattern = strength === 'heavy' ? 35 : strength === 'medium' ? 20 : 10;
    try {
      return Boolean(nav.vibrate(pattern));
    } catch {
      return false;
    }
  }

  /**
   * Browsers expose audio interruptions by suspending the context itself, which
   * the audio engine watches through statechange; there is no separate host event.
   */
  onAudioInterruption(_listener: AudioInterruptionListener): () => void {
    return () => undefined;
  }

  requestAnimationFrame(callback: FrameCallback): number {
    const win = this.win;
    if (win && typeof win.requestAnimationFrame === 'function') return win.requestAnimationFrame(callback);
    const scope = this.scope;
    if (scope && typeof scope.requestAnimationFrame === 'function') return scope.requestAnimationFrame(callback);
    const setTimer = scope?.setTimeout ?? setTimeout;
    return setTimer(() => callback(nowMs(scope)), 16);
  }

  cancelAnimationFrame(handle: number): void {
    const win = this.win;
    if (win && typeof win.cancelAnimationFrame === 'function') {
      win.cancelAnimationFrame(handle);
      return;
    }
    const scope = this.scope;
    if (scope && typeof scope.cancelAnimationFrame === 'function') {
      scope.cancelAnimationFrame(handle);
      return;
    }
    const clear = scope?.clearTimeout ?? clearTimeout;
    clear(handle);
  }

  onResize(listener: ResizeListener): () => void {
    const win = this.win;
    if (!win || typeof win.addEventListener !== 'function') return () => undefined;
    const onResize = (): void => listener(this.getViewport());
    win.addEventListener('resize', onResize);
    return () => win.removeEventListener('resize', onResize);
  }

  onVisibilityChange(listener: VisibilityListener): () => void {
    const doc = this.doc;
    if (!doc || typeof doc.addEventListener !== 'function') return () => undefined;
    let state: VisibilityState = doc.hidden ? 'hide' : 'show';
    const onVisibility = (): void => {
      const next: VisibilityState = doc.hidden ? 'hide' : 'show';
      if (next === state) return;
      state = next;
      listener(next);
    };
    doc.addEventListener('visibilitychange', onVisibility);
    return () => doc.removeEventListener('visibilitychange', onVisibility);
  }

  bindPointerInput(listener: PointerInputListener): () => void {
    const canvas = this.canvas;
    if (!canvas) throw new Error('WebBridge.bindPointerInput requires createCanvas() first');
    canvas.style.touchAction = 'none';
    const sample = this.sample;
    const scope = this.scope;

    const locate = (event: PointerEvent): void => {
      const rect = canvas.getBoundingClientRect();
      sample.pointerId = event.pointerId;
      sample.x = rect.width > 0 ? (event.clientX - rect.left) / rect.width : 0;
      sample.y = rect.height > 0 ? (event.clientY - rect.top) / rect.height : 0;
      sample.timeMs = typeof event.timeStamp === 'number' ? event.timeStamp : nowMs(scope);
    };
    const onDown = (event: PointerEvent): void => {
      if (event.pointerType === 'mouse' && event.button !== 0) return;
      locate(event);
      sample.phase = 'down';
      try {
        if (typeof canvas.setPointerCapture === 'function') canvas.setPointerCapture(event.pointerId);
      } catch {
        // Synthetic pointers may not be capturable; normal event delivery still works.
      }
      listener(sample);
    };
    const onMove = (event: PointerEvent): void => {
      locate(event);
      sample.phase = 'move';
      listener(sample);
    };
    const onUp = (event: PointerEvent): void => {
      locate(event);
      sample.phase = 'up';
      try {
        if (typeof canvas.releasePointerCapture === 'function' && canvas.hasPointerCapture?.(event.pointerId)) {
          canvas.releasePointerCapture(event.pointerId);
        }
      } catch {
        // Ignore capture release failures after an already-finished pointer.
      }
      listener(sample);
    };
    const onCancel = (event: PointerEvent): void => {
      locate(event);
      sample.phase = 'cancel';
      listener(sample);
    };
    const onContextMenu = (event: Event): void => event.preventDefault();

    canvas.addEventListener('pointerdown', onDown);
    canvas.addEventListener('pointermove', onMove);
    canvas.addEventListener('pointerup', onUp);
    canvas.addEventListener('pointercancel', onCancel);
    canvas.addEventListener('contextmenu', onContextMenu);
    return () => {
      canvas.removeEventListener('pointerdown', onDown);
      canvas.removeEventListener('pointermove', onMove);
      canvas.removeEventListener('pointerup', onUp);
      canvas.removeEventListener('pointercancel', onCancel);
      canvas.removeEventListener('contextmenu', onContextMenu);
    };
  }

  loadSubpackage(_name: string, onProgress?: SubpackageProgressListener): Promise<void> {
    // Web has no host subpackage downloads: the manifest is fetched on demand
    // by readSubpackageFile, so reaching 100% here means "go read it now".
    if (onProgress) onProgress(1);
    return Promise.resolve();
  }

  readSubpackageFile(entry: string): Promise<string> {
    const fetchFn = (this.scope as { fetch?: typeof fetch } | undefined)?.fetch ?? globalThis.fetch;
    if (typeof fetchFn !== 'function') return Promise.reject(new Error('fetch is unavailable'));
    try {
      return fetchFn(`./${entry.replace(/^\/+/, '')}`).then((response) => {
        if (!response.ok) throw new Error(`HTTP ${response.status} while loading ${entry}`);
        return response.text();
      });
    } catch (error) {
      return Promise.reject(error instanceof Error ? error : new Error(String(error)));
    }
  }

  readStorage(key: string): string | null {
    try {
      const storage = this.win?.localStorage;
      if (!storage || typeof storage.getItem !== 'function') return null;
      const value = storage.getItem(key);
      return typeof value === 'string' ? value : null;
    } catch {
      return null;
    }
  }

  writeStorage(key: string, value: string): void {
    try {
      const storage = this.win?.localStorage;
      if (!storage || typeof storage.setItem !== 'function') return;
      storage.setItem(key, value);
    } catch {
      // Private browsing / quota denial leaves the in-memory session intact.
    }
  }

  showRewardedAd(_placement: AdPlacement): Promise<RewardedAdResult> {
    // Browser preview has no ad network. This is an explicitly marked local
    // simulation: the caller must label it as non-real in its UI.
    return Promise.resolve({ completed: true, simulated: true, reason: 'web_simulation' });
  }

  showInterstitialAd(): Promise<InterstitialAdResult> {
    // A safe non-interruptive local fallback: nothing is displayed on web.
    return Promise.resolve({ shown: false, simulated: true, reason: 'web_simulation' });
  }

  share(payload: SharePayload): Promise<boolean> {
    const nav = this.nav as (Navigator & { share?: (data: { title: string; text?: string }) => Promise<void> }) | undefined;
    if (typeof nav?.share !== 'function') return Promise.resolve(false);
    try {
      return nav.share({ title: payload.title }).then(
        () => true,
        () => false,
      );
    } catch {
      return Promise.resolve(false);
    }
  }

  getRecorder(): GameRecorderBridge | null {
    return null;
  }
}

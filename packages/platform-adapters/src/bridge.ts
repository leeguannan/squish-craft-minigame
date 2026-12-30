/**
 * IPlatformBridge is the ONLY contract business code may use for host access.
 * Private wx/tt/qg APIs live strictly inside per-target implementations of
 * this interface. Frame, audio and input types are platform-neutral.
 */

export type PlatformTarget = 'web' | 'wx' | 'tt' | 'harmony' | 'xiaomi';

export type PointerPhase = 'down' | 'move' | 'up' | 'cancel';

/** Reusable pointer sample. Listeners must copy fields synchronously to retain them. */
export interface PointerInput {
  readonly pointerId: number;
  readonly phase: PointerPhase;
  /** Normalised [0, 1] viewport coordinate, origin at top-left. */
  readonly x: number;
  /** Normalised [0, 1] viewport coordinate, origin at top-left. */
  readonly y: number;
  readonly timeMs: number;
}

export type FrameCallback = (timeMs: number) => void;
export type VisibilityState = 'show' | 'hide';
export type HapticStrength = 'light' | 'medium' | 'heavy';
export type PointerInputListener = (input: PointerInput) => void;
export type VisibilityListener = (state: VisibilityState) => void;
export type AudioInterruptionListener = (active: boolean) => void;
export type ResizeListener = (viewport: ViewportMetrics) => void;
export type SubpackageProgressListener = (progress: number) => void;

export interface PlatformCapabilities {
  readonly webgl2: boolean;
  /** A procedural audio graph (Web Audio / WeChat WebAudioContext) is exposed. */
  readonly webaudio: boolean;
  /** A reduced audio path exists for hosts without the procedural graph. */
  readonly audioFallback: boolean;
  readonly vibration: boolean;
  readonly rewardedAd: boolean;
  readonly gameRecorder: boolean;
  readonly subpackages: boolean;
  readonly share: boolean;
  readonly safeArea: boolean;
}

export interface CanvasOptions {
  /** true (default) returns the primary on-screen canvas; false requests an auxiliary surface. */
  readonly fullscreen?: boolean;
}

export interface CanvasSurface {
  /** Native HTMLCanvasElement on web, wx canvas on WeChat. */
  readonly native: unknown;
  readonly width: number;
  readonly height: number;
}

/** Host capsule rectangle in logical CSS pixels, origin at the viewport top-left. */
export interface MenuButtonRect {
  readonly left: number;
  readonly top: number;
  readonly right: number;
  readonly bottom: number;
}

export interface ViewportMetrics {
  readonly width: number;
  readonly height: number;
  readonly pixelRatio: number;
  readonly safeAreaTop: number;
  readonly safeAreaBottom: number;
  /** Optional top-right system capsule (mini-game menu button) to keep top UI clear of. */
  readonly menuButtonRect?: MenuButtonRect;
}

/**
 * Clamp a host capsule rect to the viewport and reject malformed readings.
 * Kept pure so every host adapter and layout test can share one interpretation.
 */
export function normalizeMenuButtonRect(
  raw: unknown,
  viewportWidth: number,
  viewportHeight: number,
): MenuButtonRect | undefined {
  if (typeof raw !== 'object' || raw === null) return undefined;
  const candidate = raw as Partial<MenuButtonRect>;
  const left = Number(candidate.left);
  const top = Number(candidate.top);
  const right = Number(candidate.right);
  const bottom = Number(candidate.bottom);
  if (![left, top, right, bottom].every(Number.isFinite)) return undefined;
  if (!(viewportWidth > 0 && viewportHeight > 0)) return undefined;
  const clampedLeft = Math.max(0, Math.min(viewportWidth, left));
  const clampedTop = Math.max(0, Math.min(viewportHeight, top));
  const clampedRight = Math.max(clampedLeft, Math.min(viewportWidth, right));
  const clampedBottom = Math.max(clampedTop, Math.min(viewportHeight, bottom));
  if (clampedRight <= clampedLeft || clampedBottom <= clampedTop) return undefined;
  return { left: clampedLeft, top: clampedTop, right: clampedRight, bottom: clampedBottom };
}

export interface SharePayload {
  readonly title: string;
  readonly imageUrl?: string;
  readonly query?: string;
  /** Douyin only: recorded clip path to share as a video card (other hosts ignore it). */
  readonly videoPath?: string;
  readonly videoTopics?: readonly string[];
}

/** Placements are stable analytics keys; hosts map them to their own ad units. */
export type AdPlacement = 'unlock_sku' | 'daily_box' | 'diy_rare' | 'ambient_sound';

export interface RewardedAdResult {
  /** True only when the host reports the user watched the ad to its reward point. */
  readonly completed: boolean;
  /** True when this was a local simulation (browser preview) and never a real ad. */
  readonly simulated: boolean;
  readonly reason?: 'watched' | 'skipped' | 'no_fill' | 'error' | 'web_simulation' | 'not_supported';
}

export interface InterstitialAdResult {
  readonly shown: boolean;
  readonly simulated: boolean;
  readonly reason?: 'shown' | 'no_fill' | 'error' | 'web_simulation' | 'not_supported';
}

/**
 * Recording stays abstract in M0. Douyin's recorder entry is added behind this
 * contract in its own target module; business code never calls tt.* directly.
 */
export interface GameRecorderBridge {
  readonly available: boolean;
  start(options: { readonly durationSec: number }): void;
  stop(): void;
  onStop(listener: (videoPath: string) => void): () => void;
}

/** Coarse device hints for adaptive render scale; every field is optional. */
export interface DeviceProfile {
  readonly deviceMemory?: number;
  readonly hardwareConcurrency?: number;
}

export interface IPlatformBridge {
  readonly target: PlatformTarget;
  readonly capabilities: PlatformCapabilities;

  /** Returns the primary rendering surface (default fullscreen) or an auxiliary one. */
  createCanvas(options?: CanvasOptions): CanvasSurface;
  /** Logical CSS-like dimensions plus device pixel ratio and safe-area insets. */
  getViewport(): ViewportMetrics;
  /** Optional device capability hints used by the adaptive DPR controller. */
  getDeviceProfile?(): DeviceProfile;
  /** Host-native audio context object, or null for reduced/fallback paths. */
  createAudioContext(): unknown | null;
  /** Returns false when haptics are unavailable; never throws. */
  vibrate(strength: HapticStrength): boolean;
  /**
   * Tiered short vibration used by M2 gameplay events (shard crack, repinch
   * reset, strong press). Web maps it to navigator.vibrate when present and
   * degrades to false otherwise; never throws.
   */
  vibrateShort(strength: HapticStrength): boolean;

  requestAnimationFrame(callback: FrameCallback): number;
  cancelAnimationFrame(handle: number): void;

  onResize(listener: ResizeListener): () => void;
  onVisibilityChange(listener: VisibilityListener): () => void;
  /**
   * Host audio-session interruptions (calls, other apps, system audio loss).
   * listener(true) means audio must pause; listener(false) allows resuming on
   * the next gesture or immediately when the host permits. Hosts without an
   * interruption signal return a no-op unsubscribe.
   */
  onAudioInterruption(listener: AudioInterruptionListener): () => void;
  /** Binds the primary canvas (web) or global touch stream (WeChat). */
  bindPointerInput(listener: PointerInputListener): () => void;

  /** Resolves after the named platform subpackage is ready. */
  loadSubpackage(name: string, onProgress?: SubpackageProgressListener): Promise<void>;
  /** Resolves true when the host accepted a share, false when unsupported/declined. */
  share(payload: SharePayload): Promise<boolean>;
  /** Optional recorder capability; null on hosts without it. */
  getRecorder(): GameRecorderBridge | null;

  /** Local key-value persistence (web localStorage, wx getStorageSync, ...). */
  readStorage(key: string): string | null;
  writeStorage(key: string, value: string): void;
  /**
   * Reads a text file that belongs to an already loaded subpackage. Web fetches
   * it relative to the page; mini-game hosts read the code package.
   */
  readSubpackageFile(entry: string): Promise<string>;
  /**
   * User-initiated rewarded placement. Web preview resolves a clearly marked
   * local simulation (`simulated: true`) without contacting any ad network.
   */
  showRewardedAd(placement: AdPlacement): Promise<RewardedAdResult>;
  /** Host interstitial. Callers must apply the game-state frequency policy first. */
  showInterstitialAd(): Promise<InterstitialAdResult>;
}

/** Semantic alias used in the architecture documents. */
export type PlatformAdapter = IPlatformBridge;

export interface BridgeCreateOptions {
  /** Test/embedding injection: a DOM host on web, the wx namespace on WeChat. */
  readonly host?: unknown;
  /** Test/embedding injection for the global rAF/timer scope. */
  readonly global?: unknown;
  /** Ad-unit configuration supplied by the hosting target; never hard-coded in business code. */
  readonly ads?: PlatformAdsConfig;
}

export interface PlatformAdsConfig {
  readonly rewardedAdUnitId?: string;
  readonly interstitialAdUnitId?: string;
}

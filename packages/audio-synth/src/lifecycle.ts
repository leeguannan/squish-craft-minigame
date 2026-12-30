/**
 * Pure audio lifecycle policy for autoplay unlock, mute, foreground/background
 * and host audio interruptions. The backend owns the actual suspend/resume
 * calls; this class answers "should the graph be producing sound right now?"
 * and "does this host transition require a resume?" without touching a host.
 */

export type AudioLifecyclePhase = 'locked' | 'suspended' | 'running';

export const AUDIO_LIFECYCLE_ACTIONS = ['none', 'unlock', 'resume', 'suspend'] as const;
export type AudioLifecycleAction = (typeof AUDIO_LIFECYCLE_ACTIONS)[number];

export class AudioLifecycle {
  private contextRunning = false;
  /** True after the first successful gesture unlock; a guest mute does not clear it. */
  private unlockedOnce = false;
  private muted = false;
  private hidden = false;
  private interrupted = false;

  /** Phase derived from the last known host state and whether unlock ever succeeded. */
  get phase(): AudioLifecyclePhase {
    if (!this.unlockedOnce) return 'locked';
    return this.contextRunning ? 'running' : 'suspended';
  }

  get isRunning(): boolean {
    return this.unlockedOnce && this.contextRunning;
  }

  get isMuted(): boolean {
    return this.muted;
  }

  get isHidden(): boolean {
    return this.hidden;
  }

  get isInterrupted(): boolean {
    return this.interrupted;
  }

  /** Master mute sent to the synthesis planner: muted, hidden or host-interrupted. */
  get silent(): boolean {
    return this.muted || this.hidden || this.interrupted;
  }

  /** True when the graph is unlocked and every lifecycle gate allows playback. */
  get shouldSound(): boolean {
    return this.isRunning && !this.silent;
  }

  /**
   * Host reported the context running (after resume()/unlock or a state change).
   * Only a genuinely running context marks the first unlock as complete.
   */
  markRunning(running: boolean): void {
    this.contextRunning = running;
    if (running) this.unlockedOnce = true;
  }

  /** A user gesture is the only moment a locked or suspended context may resume. */
  onUserGesture(): AudioLifecycleAction {
    if (!this.unlockedOnce) return 'unlock';
    if (!this.contextRunning) return 'resume';
    return 'none';
  }

  setMuted(muted: boolean): void {
    this.muted = muted;
  }

  /** Returns the action a backend should take on the audio context, if any. */
  setHidden(hidden: boolean): AudioLifecycleAction {
    if (hidden === this.hidden) return 'none';
    this.hidden = hidden;
    if (hidden) return 'suspend';
    return !this.hidden && this.unlockedOnce && !this.silent ? 'resume' : 'none';
  }

  /** Host audio interruption (phone call, other app, system audio session loss). */
  setInterrupted(interrupted: boolean): AudioLifecycleAction {
    if (interrupted === this.interrupted) return 'none';
    this.interrupted = interrupted;
    if (interrupted) return 'suspend';
    return this.unlockedOnce && !this.silent ? 'resume' : 'none';
  }

  /** Forget unlock state (e.g. context closed or engine disposed). */
  reset(): void {
    this.contextRunning = false;
    this.unlockedOnce = false;
    this.muted = false;
    this.hidden = false;
    this.interrupted = false;
  }
}

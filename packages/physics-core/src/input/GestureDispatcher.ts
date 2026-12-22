import { normalizeAngleDelta } from '../math';

export type PointerPhase = 'down' | 'move' | 'up' | 'cancel';

/** Viewport-normalised pointer sample produced by IPlatformBridge touch adapters. */
export interface PointerSample {
  readonly pointerId: number;
  readonly phase: PointerPhase;
  /** Normalised [0, 1] across the playable viewport. */
  readonly x: number;
  /** Normalised [0, 1] down the playable viewport. */
  readonly y: number;
  readonly timeMs: number;
}

export type SingleGesturePhase = 'start' | 'move' | 'end' | 'cancel';
export type PinchGesturePhase = 'start' | 'move' | 'end' | 'cancel';

/**
 * Normalised one-finger drag. Instances are owned and reused by the dispatcher:
 * copy scalar fields synchronously if they must outlive the callback.
 */
export interface SingleGestureEvent {
  readonly kind: 'single';
  readonly phase: SingleGesturePhase;
  readonly pointerId: number;
  readonly x: number;
  readonly y: number;
  readonly startX: number;
  readonly startY: number;
  readonly dx: number;
  readonly dy: number;
  /** Instantaneous velocity in normalised viewport units per second. */
  readonly vx: number;
  readonly vy: number;
  readonly durationMs: number;
  readonly activePointers: number;
}

/** Normalised two-finger pinch/rotate/pan, owned and reused by the dispatcher. */
export interface PinchGestureEvent {
  readonly kind: 'pinch';
  readonly phase: PinchGesturePhase;
  readonly pointerId: number;
  readonly secondaryPointerId: number;
  readonly centerX: number;
  readonly centerY: number;
  readonly dx: number;
  readonly dy: number;
  readonly distance: number;
  readonly prevDistance: number;
  /** distance / prevDistance for this event, clamped to avoid division spikes. */
  readonly scale: number;
  /** distance - prevDistance, signed: negative = squeeze, positive = stretch. */
  readonly spread: number;
  /** Angular change in radians for this event. */
  readonly rotation: number;
  /** Unit direction from the primary finger to the secondary finger (local gesture space). */
  readonly axisX: number;
  readonly axisY: number;
  /** Rate of distance change in normalised units per second. */
  readonly velocity: number;
  readonly durationMs: number;
  readonly activePointers: number;
}

export type SingleGestureListener = (event: SingleGestureEvent) => void;
export type PinchGestureListener = (event: PinchGestureEvent) => void;

class PointerSlot {
  active = false;
  id = -1;
  x = 0;
  y = 0;
  startX = 0;
  startY = 0;
  downTimeMs = 0;
  lastTimeMs = 0;
  lastX = 0;
  lastY = 0;
  vx = 0;
  vy = 0;

  clear(): void {
    this.active = false;
    this.id = -1;
    this.vx = 0;
    this.vy = 0;
  }
}

class MutableSingleEvent implements SingleGestureEvent {
  readonly kind = 'single' as const;
  phase: SingleGesturePhase = 'start';
  pointerId = -1;
  x = 0;
  y = 0;
  startX = 0;
  startY = 0;
  dx = 0;
  dy = 0;
  vx = 0;
  vy = 0;
  durationMs = 0;
  activePointers = 0;
}

class MutablePinchEvent implements PinchGestureEvent {
  readonly kind = 'pinch' as const;
  phase: PinchGesturePhase = 'start';
  pointerId = -1;
  secondaryPointerId = -1;
  centerX = 0;
  centerY = 0;
  dx = 0;
  dy = 0;
  distance = 0;
  prevDistance = 0;
  scale = 1;
  spread = 0;
  rotation = 0;
  axisX = 1;
  axisY = 0;
  velocity = 0;
  durationMs = 0;
  activePointers = 0;
}

const MIN_SCALE_DISTANCE = 0.0001;

/**
 * Standardised single-finger / pinch gesture dispatcher.
 *
 * - Coordinates are normalised to [0, 1] viewport space by the platform layer.
 * - A second finger ends the single gesture and starts a pinch.
 * - Lifting either pinch finger ends the pinch and restarts a single gesture
 *   for the survivor, so dragging can continue without lifting both fingers.
 * - A third finger is ignored. A cancelled touch cancels the whole gesture.
 * - handle() performs zero allocations: two pointer slots and both event
 *   objects are preallocated at construction time.
 */
export class GestureDispatcher {
  private readonly primary = new PointerSlot();
  private readonly secondary = new PointerSlot();
  private readonly singleEvent = new MutableSingleEvent();
  private readonly pinchEvent = new MutablePinchEvent();
  private readonly singleListeners: SingleGestureListener[] = [];
  private readonly pinchListeners: PinchGestureListener[] = [];

  private pinchActive = false;
  private pinchStartTimeMs = 0;
  private pinchLastTimeMs = 0;
  private pinchLastCenterX = 0;
  private pinchLastCenterY = 0;
  private pinchLastDistance = 0;
  private pinchLastAngle = 0;
  private lastTimeMs = 0;

  get activePointerCount(): number {
    return (this.primary.active ? 1 : 0) + (this.secondary.active ? 1 : 0);
  }

  get isPinching(): boolean {
    return this.pinchActive;
  }

  onSingle(listener: SingleGestureListener): () => void {
    this.singleListeners.push(listener);
    let subscribed = true;
    return () => {
      if (!subscribed) return;
      subscribed = false;
      const index = this.singleListeners.indexOf(listener);
      if (index >= 0) this.singleListeners.splice(index, 1);
    };
  }

  onPinch(listener: PinchGestureListener): () => void {
    this.pinchListeners.push(listener);
    let subscribed = true;
    return () => {
      if (!subscribed) return;
      subscribed = false;
      const index = this.pinchListeners.indexOf(listener);
      if (index >= 0) this.pinchListeners.splice(index, 1);
    };
  }

  handle(sample: PointerSample): void {
    switch (sample.phase) {
      case 'down':
        this.handleDown(sample);
        break;
      case 'move':
        this.handleMove(sample);
        break;
      case 'up':
        this.handleUp(sample);
        break;
      case 'cancel':
        this.handleCancel(sample);
        break;
      default:
        break;
    }
    if (sample.timeMs > this.lastTimeMs) this.lastTimeMs = sample.timeMs;
  }

  /** Silently clears gesture state, e.g. when the app is hidden. Emits nothing. */
  reset(): void {
    this.primary.clear();
    this.secondary.clear();
    this.pinchActive = false;
  }

  /** Cancels an in-flight gesture with normalised cancel events, then clears it. */
  cancel(timeMs = this.lastTimeMs): void {
    const count = this.activePointerCount;
    if (count === 0) return;
    if (count === 2) {
      this.fillPinch('cancel', this.primary.x, this.primary.y, this.secondary.x, this.secondary.y, timeMs, 0);
      this.emitPinch();
      const a = this.primary;
      this.fillSingle('cancel', a, a.x, a.y, timeMs, 0, 0);
      this.singleEvent.activePointers = 0;
      this.emitSingle();
    } else {
      const a = this.primary.active ? this.primary : this.secondary;
      this.fillSingle('cancel', a, a.x, a.y, timeMs, 0, 0);
      this.singleEvent.activePointers = 0;
      this.emitSingle();
    }
    this.primary.clear();
    this.secondary.clear();
    this.pinchActive = false;
    if (timeMs > this.lastTimeMs) this.lastTimeMs = timeMs;
  }

  private handleDown(sample: PointerSample): void {
    if (!this.primary.active) {
      this.activate(this.primary, sample);
      this.fillSingle('start', this.primary, sample.x, sample.y, sample.timeMs, 0, 0);
      this.singleEvent.activePointers = 1;
      this.emitSingle();
      return;
    }
    if (!this.secondary.active) {
      // The single-finger drag becomes a pinch: close the single stream first.
      this.fillSingleEndFrom(this.primary, sample.timeMs);
      this.singleEvent.activePointers = 2;
      this.emitSingle();
      this.activate(this.secondary, sample);
      this.beginPinch(sample.timeMs);
      return;
    }
    // A third finger is intentionally ignored until one of the tracked fingers lifts.
  }

  private handleMove(sample: PointerSample): void {
    let slot: PointerSlot | null = null;
    if (this.primary.active && this.primary.id === sample.pointerId) slot = this.primary;
    else if (this.secondary.active && this.secondary.id === sample.pointerId) slot = this.secondary;
    if (!slot) return;
    this.updateSlotVelocity(slot, sample);
    if (this.pinchActive && this.primary.active && this.secondary.active) {
      this.fillPinch('move', this.primary.x, this.primary.y, this.secondary.x, this.secondary.y, sample.timeMs, null);
      this.emitPinch();
    } else {
      this.fillSingle('move', slot, sample.x, sample.y, sample.timeMs, slot.vx, slot.vy);
      this.singleEvent.activePointers = 1;
      this.emitSingle();
    }
  }

  private handleUp(sample: PointerSample): void {
    let slot: PointerSlot | null = null;
    if (this.primary.active && this.primary.id === sample.pointerId) slot = this.primary;
    else if (this.secondary.active && this.secondary.id === sample.pointerId) slot = this.secondary;
    if (!slot) return;
    this.updateSlotVelocity(slot, sample);
    if (this.pinchActive && this.primary.active && this.secondary.active) {
      this.fillPinch('end', this.primary.x, this.primary.y, this.secondary.x, this.secondary.y, sample.timeMs, null);
      this.emitPinch();
      const survivor = slot === this.primary ? this.secondary : this.primary;
      this.promoteSurvivor(survivor, sample.timeMs);
      this.fillSingle('start', this.primary, this.primary.x, this.primary.y, sample.timeMs, 0, 0);
      this.singleEvent.activePointers = 1;
      this.emitSingle();
      return;
    }
    this.fillSingle('end', slot, sample.x, sample.y, sample.timeMs, slot.vx, slot.vy);
    this.singleEvent.activePointers = 0;
    this.emitSingle();
    this.primary.clear();
    this.secondary.clear();
    this.pinchActive = false;
  }

  private handleCancel(sample: PointerSample): void {
    const known =
      (this.primary.active && this.primary.id === sample.pointerId) ||
      (this.secondary.active && this.secondary.id === sample.pointerId);
    if (!known) return;
    this.cancel(sample.timeMs);
  }

  private activate(slot: PointerSlot, sample: PointerSample): void {
    slot.active = true;
    slot.id = sample.pointerId;
    slot.x = sample.x;
    slot.y = sample.y;
    slot.startX = sample.x;
    slot.startY = sample.y;
    slot.downTimeMs = sample.timeMs;
    slot.lastTimeMs = sample.timeMs;
    slot.lastX = sample.x;
    slot.lastY = sample.y;
    slot.vx = 0;
    slot.vy = 0;
  }

  private updateSlotVelocity(slot: PointerSlot, sample: PointerSample): void {
    const dtSec = (sample.timeMs - slot.lastTimeMs) / 1000;
    if (dtSec > 0.0001) {
      slot.vx = (sample.x - slot.lastX) / dtSec;
      slot.vy = (sample.y - slot.lastY) / dtSec;
    }
    slot.lastTimeMs = sample.timeMs;
    slot.lastX = sample.x;
    slot.lastY = sample.y;
    slot.x = sample.x;
    slot.y = sample.y;
  }

  private beginPinch(timeMs: number): void {
    this.pinchActive = true;
    this.pinchStartTimeMs = timeMs;
    this.pinchLastTimeMs = timeMs;
    const dx = this.secondary.x - this.primary.x;
    const dy = this.secondary.y - this.primary.y;
    this.pinchLastCenterX = (this.primary.x + this.secondary.x) * 0.5;
    this.pinchLastCenterY = (this.primary.y + this.secondary.y) * 0.5;
    this.pinchLastDistance = Math.hypot(dx, dy);
    this.pinchLastAngle = Math.atan2(dy, dx);
    const p = this.fillPinch('start', this.primary.x, this.primary.y, this.secondary.x, this.secondary.y, timeMs, 0);
    p.dx = 0;
    p.dy = 0;
    p.prevDistance = p.distance;
    p.scale = 1;
    p.spread = 0;
    p.rotation = 0;
    p.velocity = 0;
    p.durationMs = 0;
    p.activePointers = 2;
    this.emitPinch();
  }

  private fillPinch(
    phase: PinchGesturePhase,
    ax: number,
    ay: number,
    bx: number,
    by: number,
    timeMs: number,
    fixedVelocity: number | null,
  ): MutablePinchEvent {
    const p = this.pinchEvent;
    const dx = bx - ax;
    const dy = by - ay;
    const centerX = (ax + bx) * 0.5;
    const centerY = (ay + by) * 0.5;
    const distance = Math.hypot(dx, dy);
    const angle = Math.atan2(dy, dx);
    const dtMs = timeMs - this.pinchLastTimeMs;
    const dtSec = dtMs / 1000;
    p.phase = phase;
    p.pointerId = this.primary.id;
    p.secondaryPointerId = this.secondary.id;
    p.centerX = centerX;
    p.centerY = centerY;
    p.dx = centerX - this.pinchLastCenterX;
    p.dy = centerY - this.pinchLastCenterY;
    p.prevDistance = this.pinchLastDistance;
    p.distance = distance;
    p.scale = this.pinchLastDistance > MIN_SCALE_DISTANCE ? distance / this.pinchLastDistance : 1;
    p.spread = distance - this.pinchLastDistance;
    p.rotation = normalizeAngleDelta(angle - this.pinchLastAngle);
    p.axisX = distance > 1e-9 ? dx / distance : 1;
    p.axisY = distance > 1e-9 ? dy / distance : 0;
    p.velocity = fixedVelocity !== null ? fixedVelocity : dtSec > 0.0001 ? (distance - this.pinchLastDistance) / dtSec : 0;
    p.durationMs = timeMs - this.pinchStartTimeMs;
    p.activePointers = phase === 'end' ? 1 : 2;
    this.pinchLastCenterX = centerX;
    this.pinchLastCenterY = centerY;
    this.pinchLastDistance = distance;
    this.pinchLastAngle = angle;
    this.pinchLastTimeMs = timeMs;
    return p;
  }

  private fillSingle(
    phase: SingleGesturePhase,
    slot: PointerSlot,
    x: number,
    y: number,
    timeMs: number,
    vx: number,
    vy: number,
  ): MutableSingleEvent {
    const s = this.singleEvent;
    s.phase = phase;
    s.pointerId = slot.id;
    s.x = x;
    s.y = y;
    s.startX = slot.startX;
    s.startY = slot.startY;
    s.dx = x - slot.startX;
    s.dy = y - slot.startY;
    s.vx = vx;
    s.vy = vy;
    s.durationMs = timeMs - slot.downTimeMs;
    s.activePointers = 1;
    return s;
  }

  private fillSingleEndFrom(slot: PointerSlot, timeMs: number): void {
    this.fillSingle('end', slot, slot.x, slot.y, timeMs, slot.vx, slot.vy);
    this.singleEvent.durationMs = timeMs - slot.downTimeMs;
  }

  private promoteSurvivor(survivor: PointerSlot, timeMs: number): void {
    this.primary.active = true;
    this.primary.id = survivor.id;
    this.primary.x = survivor.x;
    this.primary.y = survivor.y;
    this.primary.startX = survivor.x;
    this.primary.startY = survivor.y;
    this.primary.downTimeMs = timeMs;
    this.primary.lastTimeMs = timeMs;
    this.primary.lastX = survivor.x;
    this.primary.lastY = survivor.y;
    this.primary.vx = 0;
    this.primary.vy = 0;
    this.secondary.clear();
    this.pinchActive = false;
  }

  private emitSingle(): void {
    for (let i = 0; i < this.singleListeners.length; i++) {
      this.singleListeners[i]!(this.singleEvent);
    }
  }

  private emitPinch(): void {
    for (let i = 0; i < this.pinchListeners.length; i++) {
      this.pinchListeners[i]!(this.pinchEvent);
    }
  }
}

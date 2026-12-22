import { clamp } from '../math';

/** A writable two-component sink; reused by callers to avoid per-step allocation. */
export interface Vec2Sink {
  x: number;
  y: number;
}

/**
 * Signed distance to a rounded box centred on the origin.
 * Negative inside, zero on the bag wall, positive outside.
 * This is the analytic wall constraint later sampled by crust shards and
 * particle integration so nothing can tunnel through the bag.
 */
export function sdRoundedBox(px: number, py: number, halfW: number, halfH: number, radius: number): number {
  const w = Math.abs(halfW);
  const h = Math.abs(halfH);
  const r = clamp(radius, 0, Math.min(w, h));
  const qx = Math.abs(px) - w + r;
  const qy = Math.abs(py) - h + r;
  const outsideX = qx > 0 ? qx : 0;
  const outsideY = qy > 0 ? qy : 0;
  return Math.min(Math.max(qx, qy), 0) + Math.hypot(outsideX, outsideY) - r;
}

/**
 * Central-difference gradient of sdRoundedBox, written into a caller-owned sink.
 * The gradient points outward; normalising it yields the wall normal for
 * projection and friction.
 */
export function sdRoundedBoxGradient(
  px: number,
  py: number,
  halfW: number,
  halfH: number,
  radius: number,
  out: Vec2Sink,
  epsilon = 0.01,
): void {
  const e = epsilon > 0 ? epsilon : 0.01;
  const dx = sdRoundedBox(px + e, py, halfW, halfH, radius) - sdRoundedBox(px - e, py, halfW, halfH, radius);
  const dy = sdRoundedBox(px, py + e, halfW, halfH, radius) - sdRoundedBox(px, py - e, halfW, halfH, radius);
  const inv = 0.5 / e;
  out.x = dx * inv;
  out.y = dy * inv;
}

/** Scratch gradient reused by projection; projection is synchronous and non-reentrant. */
const projectionGradient: Vec2Sink = { x: 0, y: 0 };

/** Projects a point onto the bag wall when it has crossed outside. */
export function projectIntoRoundedBox(
  point: Vec2Sink,
  halfW: number,
  halfH: number,
  radius: number,
  epsilon = 0.02,
): boolean {
  const d = sdRoundedBox(point.x, point.y, halfW, halfH, radius);
  if (d <= 0) return false;
  sdRoundedBoxGradient(point.x, point.y, halfW, halfH, radius, projectionGradient);
  const length = Math.hypot(projectionGradient.x, projectionGradient.y);
  if (length > 1e-8) {
    const correction = d + epsilon;
    point.x -= (projectionGradient.x / length) * correction;
    point.y -= (projectionGradient.y / length) * correction;
  } else {
    point.x = 0;
    point.y = 0;
  }
  return true;
}

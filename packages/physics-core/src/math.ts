export const TAU = Math.PI * 2;

export function clamp(value: number, min: number, max: number): number {
  return value < min ? min : value > max ? max : value;
}

export function clamp01(value: number): number {
  return value < 0 ? 0 : value > 1 ? 1 : value;
}

export function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

export function smoothstep(edge0: number, edge1: number, value: number): number {
  if (edge0 === edge1) return value < edge0 ? 0 : 1;
  const t = clamp01((value - edge0) / (edge1 - edge0));
  return t * t * (3 - 2 * t);
}

/** Wraps an angle delta into [-PI, PI]; used for two-finger rotation. */
export function normalizeAngleDelta(delta: number): number {
  let wrapped = (delta + Math.PI) % TAU;
  if (wrapped < 0) wrapped += TAU;
  return wrapped - Math.PI;
}

/** Exponential half-life decay: one unit of time halves the amplitude. */
export function halfLifeDecay(initial: number, halfLifeSec: number, dtSec: number): number {
  if (halfLifeSec <= 0 || dtSec <= 0) return initial;
  return initial * Math.pow(0.5, dtSec / halfLifeSec);
}

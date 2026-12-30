/** Data-driven body silhouettes. Renderers and the solver share these resolved values. */
export const SKU_BODY_SHAPES = ['egg', 'pill', 'brick', 'mochi', 'cup'] as const;
export type SkuBodyShapeKind = (typeof SKU_BODY_SHAPES)[number];

export interface SkuShape {
  readonly kind: SkuBodyShapeKind;
  /** Width / height of the sculpted body. */
  readonly aspect?: number;
  /** 1 = fully round, lower values square off a brick / pill / cup silhouette. */
  readonly cornerRatio?: number;
  /** Dome depth at the body centre in local units. */
  readonly dome?: number;
}

export interface ResolvedSkuShape {
  readonly kind: SkuBodyShapeKind;
  readonly aspect: number;
  readonly cornerRatio: number;
  readonly dome: number;
  /** Superellipse exponent of the footprint. */
  readonly exponent: number;
  /** Linear taper of the flank for cup-like silhouettes. */
  readonly taper: number;
}

const SHAPE_DEFAULTS: Readonly<Record<SkuBodyShapeKind, ResolvedSkuShape>> = Object.freeze({
  egg: Object.freeze({ kind: 'egg', aspect: 0.87, cornerRatio: 1, dome: 0.48, exponent: 2, taper: 0 }),
  pill: Object.freeze({ kind: 'pill', aspect: 1.12, cornerRatio: 0.9, dome: 0.36, exponent: 2.6, taper: 0 }),
  brick: Object.freeze({ kind: 'brick', aspect: 1.02, cornerRatio: 0.32, dome: 0.3, exponent: 4.2, taper: 0 }),
  mochi: Object.freeze({ kind: 'mochi', aspect: 1.32, cornerRatio: 1, dome: 0.23, exponent: 2.15, taper: 0 }),
  cup: Object.freeze({ kind: 'cup', aspect: 0.86, cornerRatio: 0.82, dome: 0.34, exponent: 2.35, taper: 0.12 }),
});

function clamp(value: number, min: number, max: number): number {
  return value < min ? min : value > max ? max : value;
}

/**
 * Resolve optional manifest shape data. Older manifests without shape stay
 * valid: crusted bodies fall back to an upright egg, gel bodies to soft mochi.
 */
export function resolveSkuShape(shape: SkuShape | undefined, hasCrust: boolean): ResolvedSkuShape {
  const kind: SkuBodyShapeKind = shape && (SKU_BODY_SHAPES as readonly string[]).includes(shape.kind)
    ? shape.kind
    : hasCrust
      ? 'egg'
      : 'mochi';
  const base = SHAPE_DEFAULTS[kind];
  const aspect = shape && Number.isFinite(shape.aspect) ? clamp(shape.aspect!, 0.55, 1.6) : base.aspect;
  const cornerRatio = shape && Number.isFinite(shape.cornerRatio) ? clamp(shape.cornerRatio!, 0.1, 1) : base.cornerRatio;
  const dome = shape && Number.isFinite(shape.dome) ? clamp(shape.dome!, 0.12, 0.7) : base.dome;
  const exponent = shape && shape.cornerRatio !== undefined
    ? clamp(1.6 + (1 - cornerRatio) * 3.6, 1.8, 5)
    : base.exponent;
  return { kind, aspect, cornerRatio, dome, exponent, taper: base.taper };
}

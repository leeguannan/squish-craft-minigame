export const SKU_SCHEMA_VERSION = '1.1.0' as const;

export const SKU_CATEGORIES = ['crispy', 'creamy', 'fruity', 'mixin'] as const;
export type SkuCategory = (typeof SKU_CATEGORIES)[number];

export const MONETIZATION_TIERS = ['free', 'rewarded_ad', 'share_or_ad'] as const;
export type MonetizationTier = (typeof MONETIZATION_TIERS)[number];

export { SKU_BODY_SHAPES } from './shape';
export type { SkuBodyShapeKind, SkuShape } from './shape';

export interface SkuPhysics {
  readonly hasCrust: boolean;
  readonly crustShardCount: number;
  readonly crustFractureThreshold: number;
  readonly viscosity: number;
  readonly elasticity: number;
  readonly reboundHalfLifeSec: number;
  readonly stretchCohesion: number;
  readonly colorMixRate: number;
}

export interface SkuParticles {
  readonly type: string;
  readonly label: string;
  readonly count: number;
  readonly radiusPx: number;
  readonly drag: number;
}

export interface SkuAudio {
  readonly bagProfile: string;
  readonly crustPool: string | null;
  readonly coreProfile: string;
}

export interface SkuGuidance {
  readonly initial: string;
  readonly cracked: string;
  readonly kneading: string;
  readonly mastered: string;
}

export interface SkuBagStyle {
  readonly widthRatio: number;
  readonly heightRatio: number;
  readonly sealPattern: string;
  readonly wrinkleIntensity: number;
}

/** Renderer inputs only; no shader branches on an SKU identifier. */
export interface SkuVisual {
  readonly bodyColor: string;
  readonly coreColor: string;
  readonly crustColor: string;
  readonly crustShadeColor: string;
  readonly crumbColors: readonly [string, string, string];
  readonly plasticTint: string;
  readonly inkColor: string;
  readonly stampColor: string;
  /** Ink artwork silk-screened onto the film; kept in data for new SKUs. */
  readonly printTitle: string;
  readonly printSubtitle: string;
  readonly sealText: string;
  /** Width / height of a generic procedural sprinkle. */
  readonly particleAspect: number;
  readonly gloss: number;
}

export interface SkuManifest {
  readonly schemaVersion: typeof SKU_SCHEMA_VERSION;
  readonly id: string;
  readonly index: number;
  readonly name: string;
  readonly englishLabel: string;
  readonly stampText: string;
  readonly category: SkuCategory;
  readonly monetizationTier: MonetizationTier;
  readonly bagStyle: SkuBagStyle;
  /** Optional sculpted silhouette; omitted on older manifests. */
  readonly shape?: import('./shape').SkuShape;
  readonly visual: SkuVisual;
  readonly physics: SkuPhysics;
  readonly particles: SkuParticles;
  readonly audio: SkuAudio;
  readonly guidance: SkuGuidance;
  readonly bundleBudgetKb: number;
}

export interface ValidationIssue {
  readonly path: string;
  readonly code: string;
  readonly message: string;
}

export interface ValidationResult {
  readonly valid: boolean;
  readonly issues: readonly ValidationIssue[];
}

export const SKU_MANIFEST_LIMITS = Object.freeze({
  indexMin: 1,
  indexMax: 999,
  thresholdMin: 0.1,
  thresholdMax: 1,
  shardMin: 48,
  shardMax: 84,
  viscosityMin: 0,
  viscosityMax: 1,
  elasticityMin: 0,
  elasticityMax: 1,
  halfLifeMin: 0.2,
  halfLifeMax: 8,
  cohesionMin: 0,
  cohesionMax: 1,
  colorMixMin: 0,
  colorMixMax: 1,
  particleCountMin: 0,
  particleCountMax: 180,
  particleRadiusMin: 0.5,
  particleRadiusMax: 24,
  dragMin: 0,
  dragMax: 1,
  budgetMinKb: 32,
  budgetMaxKb: 1536,
  widthRatioMin: 0.2,
  widthRatioMax: 1.5,
  heightRatioMin: 0.2,
  heightRatioMax: 1.5,
  wrinkleMin: 0,
  wrinkleMax: 1,
  particleAspectMin: 0.35,
  particleAspectMax: 3.2,
  glossMin: 0,
  glossMax: 1,
  printTitleMin: 1,
  printTitleMax: 18,
  printSubtitleMin: 1,
  printSubtitleMax: 28,
  sealTextMin: 1,
  sealTextMax: 4,
  shapeAspectMin: 0.55,
  shapeAspectMax: 1.6,
  shapeCornerMin: 0.1,
  shapeCornerMax: 1,
  shapeDomeMin: 0.12,
  shapeDomeMax: 0.7,
});

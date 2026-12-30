import {
  MONETIZATION_TIERS,
  SKU_CATEGORIES,
  SKU_MANIFEST_LIMITS as L,
  SKU_SCHEMA_VERSION,
  type ValidationIssue,
  type ValidationResult,
} from './types';
import { SKU_BODY_SHAPES } from './shape';

const ID_PATTERN = /^[a-z][a-z0-9]*(?:_[a-z0-9]+)*$/;
const TOKEN_PATTERN = /^[a-z][a-z0-9_]*$/;
const LABEL_PATTERN = /^[A-Z0-9][A-Z0-9 /-]*$/;
const SEAL_PATTERNS = ['serrated_clear', 'smooth_clear', 'heat_sealed', 'rippled_vacuum'] as const;
const HEX_COLOR = /^#[0-9a-f]{6}$/;

type UnknownRecord = Record<string, unknown>;

class IssueSink {
  readonly items: ValidationIssue[] = [];

  add(path: string, code: string, message: string): void {
    this.items.push({ path, code, message });
  }
}

function isRecord(value: unknown): value is UnknownRecord {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function child(sink: IssueSink, value: unknown, path: string): UnknownRecord | null {
  if (!isRecord(value)) {
    sink.add(path, 'type_object', 'must be an object');
    return null;
  }
  return value;
}

function rejectUnknownKeys(sink: IssueSink, value: UnknownRecord, path: string, allowed: readonly string[]): void {
  for (const key of Object.keys(value)) {
    if (!allowed.includes(key)) {
      sink.add(`${path}.${key}`, 'unknown_key', 'is not declared by the SKU schema');
    }
  }
}

function inspectKeys(
  sink: IssueSink,
  value: UnknownRecord,
  path: string,
  allowed: readonly string[],
): void {
  rejectUnknownKeys(sink, value, path, allowed);
  for (const key of allowed) {
    if (!Object.prototype.hasOwnProperty.call(value, key)) {
      sink.add(`${path}.${key}`, 'required', 'is required');
    }
  }
}

function readString(
  sink: IssueSink,
  value: unknown,
  path: string,
  options: { pattern?: RegExp; min?: number; max?: number },
): string | null {
  if (typeof value !== 'string') {
    sink.add(path, 'type_string', 'must be a string');
    return null;
  }
  const length = Array.from(value).length;
  const min = options.min ?? 1;
  const max = options.max ?? 64;
  if (length < min || length > max) {
    sink.add(path, 'length', `must contain ${min}..${max} characters`);
    return null;
  }
  if (value.trim() !== value || value.length === 0) {
    sink.add(path, 'not_trimmed', 'must not have leading or trailing whitespace');
    return null;
  }
  if (options.pattern && !options.pattern.test(value)) {
    sink.add(path, 'pattern', `must match ${options.pattern}`);
    return null;
  }
  return value;
}

function readNumber(
  sink: IssueSink,
  value: unknown,
  path: string,
  min: number,
  max: number,
  integer = false,
): number | null {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    sink.add(path, 'type_number', 'must be a finite number');
    return null;
  }
  if (integer && !Number.isInteger(value)) {
    sink.add(path, 'invalid_integer', 'must be an integer');
    return null;
  }
  if (value < min || value > max) {
    sink.add(path, 'out_of_range', `must be within ${min}..${max}`);
    return null;
  }
  return value;
}

function readEnum<T extends string>(
  sink: IssueSink,
  value: unknown,
  path: string,
  allowed: readonly T[],
): T | null {
  if (typeof value !== 'string' || !allowed.includes(value as T)) {
    sink.add(path, 'invalid_enum', `must be one of: ${allowed.join(', ')}`);
    return null;
  }
  return value as T;
}

function validateBagStyle(sink: IssueSink, value: unknown, path: string): void {
  const section = child(sink, value, path);
  if (!section) return;
  inspectKeys(sink, section, path, ['widthRatio', 'heightRatio', 'sealPattern', 'wrinkleIntensity']);
  if ('widthRatio' in section) readNumber(sink, section.widthRatio, `${path}.widthRatio`, L.widthRatioMin, L.widthRatioMax);
  if ('heightRatio' in section) readNumber(sink, section.heightRatio, `${path}.heightRatio`, L.heightRatioMin, L.heightRatioMax);
  if ('sealPattern' in section) readEnum(sink, section.sealPattern, `${path}.sealPattern`, SEAL_PATTERNS);
  if ('wrinkleIntensity' in section) readNumber(sink, section.wrinkleIntensity, `${path}.wrinkleIntensity`, L.wrinkleMin, L.wrinkleMax);
}


function validateShape(sink: IssueSink, value: unknown, path: string): void {
  const section = child(sink, value, path);
  if (!section) return;
  rejectUnknownKeys(sink, section, path, ['kind', 'aspect', 'cornerRatio', 'dome']);
  if (!Object.prototype.hasOwnProperty.call(section, 'kind')) {
    sink.add(`${path}.kind`, 'required', 'is required');
  } else {
    readEnum(sink, section.kind, `${path}.kind`, SKU_BODY_SHAPES);
  }
  if ('aspect' in section) readNumber(sink, section.aspect, `${path}.aspect`, L.shapeAspectMin, L.shapeAspectMax);
  if ('cornerRatio' in section) readNumber(sink, section.cornerRatio, `${path}.cornerRatio`, L.shapeCornerMin, L.shapeCornerMax);
  if ('dome' in section) readNumber(sink, section.dome, `${path}.dome`, L.shapeDomeMin, L.shapeDomeMax);
}

function validatePhysics(sink: IssueSink, value: unknown, path: string): void {
  const section = child(sink, value, path);
  if (!section) return;
  inspectKeys(sink, section, path, [
    'hasCrust',
    'crustShardCount',
    'crustFractureThreshold',
    'viscosity',
    'elasticity',
    'reboundHalfLifeSec',
    'stretchCohesion',
    'colorMixRate',
  ]);
  let hasCrust: boolean | null = null;
  if ('hasCrust' in section) {
    if (typeof section.hasCrust !== 'boolean') sink.add(`${path}.hasCrust`, 'type_boolean', 'must be a boolean');
    else hasCrust = section.hasCrust;
  }
  const shardsPresent = 'crustShardCount' in section;
  const thresholdPresent = 'crustFractureThreshold' in section;
  let shardsValid = false;
  let thresholdValid = false;
  if (shardsPresent) {
    const expectedMin = hasCrust === false ? 0 : L.shardMin;
    const expectedMax = hasCrust === false ? 0 : L.shardMax;
    shardsValid = readNumber(sink, section.crustShardCount, `${path}.crustShardCount`, expectedMin, expectedMax, true) !== null;
  }
  if (thresholdPresent) {
    const expectedMin = hasCrust === false ? 0 : L.thresholdMin;
    const expectedMax = hasCrust === false ? 0 : L.thresholdMax;
    thresholdValid = readNumber(
      sink,
      section.crustFractureThreshold,
      `${path}.crustFractureThreshold`,
      expectedMin,
      expectedMax,
    ) !== null;
  }
  if (hasCrust === true) {
    if (shardsPresent && !shardsValid) {
      sink.add(`${path}.crustShardCount`, 'inconsistent_crust_config', 'a crusted SKU needs 48..84 Voronoi shards');
    }
    if (thresholdPresent && !thresholdValid) {
      sink.add(`${path}.crustFractureThreshold`, 'inconsistent_crust_config', 'a crusted SKU needs a fracture threshold within 0.1..1.0');
    }
  }
  if ('viscosity' in section) readNumber(sink, section.viscosity, `${path}.viscosity`, L.viscosityMin, L.viscosityMax);
  if ('elasticity' in section) readNumber(sink, section.elasticity, `${path}.elasticity`, L.elasticityMin, L.elasticityMax);
  if ('reboundHalfLifeSec' in section) {
    readNumber(sink, section.reboundHalfLifeSec, `${path}.reboundHalfLifeSec`, L.halfLifeMin, L.halfLifeMax);
  }
  if ('stretchCohesion' in section) readNumber(sink, section.stretchCohesion, `${path}.stretchCohesion`, L.cohesionMin, L.cohesionMax);
  if ('colorMixRate' in section) readNumber(sink, section.colorMixRate, `${path}.colorMixRate`, L.colorMixMin, L.colorMixMax);
}

function validateVisual(sink: IssueSink, value: unknown, path: string): void {
  const section = child(sink, value, path);
  if (!section) return;
  inspectKeys(sink, section, path, [
    'bodyColor',
    'coreColor',
    'crustColor',
    'crustShadeColor',
    'crumbColors',
    'plasticTint',
    'inkColor',
    'stampColor',
    'printTitle',
    'printSubtitle',
    'sealText',
    'particleAspect',
    'gloss',
  ]);
  for (const key of ['bodyColor', 'coreColor', 'crustColor', 'crustShadeColor', 'plasticTint', 'inkColor', 'stampColor'] as const) {
    if (key in section) readString(sink, section[key], `${path}.${key}`, { pattern: HEX_COLOR, min: 7, max: 7 });
  }
  if ('crumbColors' in section) {
    const colors = section.crumbColors;
    if (!Array.isArray(colors)) {
      sink.add(`${path}.crumbColors`, 'type_array', 'must be an array of 3 hex colours');
    } else if (colors.length !== 3) {
      sink.add(`${path}.crumbColors`, 'length', 'must declare exactly 3 crumb colours');
    } else {
      for (let i = 0; i < colors.length; i++) {
        readString(sink, colors[i], `${path}.crumbColors[${i}]`, { pattern: HEX_COLOR, min: 7, max: 7 });
      }
      if (new Set(colors).size !== colors.length) {
        sink.add(`${path}.crumbColors`, 'unique_items', 'crumb colours must be distinct');
      }
    }
  }
  if ('particleAspect' in section) {
    readNumber(sink, section.particleAspect, `${path}.particleAspect`, L.particleAspectMin, L.particleAspectMax);
  }
  if ('printTitle' in section) {
    const value = section.printTitle;
    readString(sink, typeof value === 'string' ? value.trim() : value, `${path}.printTitle`, {
      min: L.printTitleMin,
      max: L.printTitleMax,
      pattern: /^[^\u0000-\u001f\u007f]+$/,
    });
  }
  if ('printSubtitle' in section) {
    const value = section.printSubtitle;
    readString(sink, typeof value === 'string' ? value.trim() : value, `${path}.printSubtitle`, {
      min: L.printSubtitleMin,
      max: L.printSubtitleMax,
      pattern: /^[^\u0000-\u001f\u007f]+$/,
    });
  }
  if ('sealText' in section) {
    const value = section.sealText;
    readString(sink, typeof value === 'string' ? value.trim() : value, `${path}.sealText`, {
      min: L.sealTextMin,
      max: L.sealTextMax,
      pattern: /^[^\u0000-\u001f\u007f]+$/,
    });
  }
  if ('gloss' in section) readNumber(sink, section.gloss, `${path}.gloss`, L.glossMin, L.glossMax);
}

function validateParticles(sink: IssueSink, value: unknown, path: string): void {
  const section = child(sink, value, path);
  if (!section) return;
  inspectKeys(sink, section, path, ['type', 'label', 'count', 'radiusPx', 'drag']);
  let type: string | null = null;
  let count: number | null = null;
  if ('type' in section) type = readString(sink, section.type, `${path}.type`, { pattern: TOKEN_PATTERN, max: 48 });
  if ('label' in section) readString(sink, section.label, `${path}.label`, { max: 32 });
  if ('count' in section) count = readNumber(sink, section.count, `${path}.count`, L.particleCountMin, L.particleCountMax, true);
  if ('radiusPx' in section) {
    const empty = count === 0;
    readNumber(sink, section.radiusPx, `${path}.radiusPx`, empty ? 0 : L.particleRadiusMin, empty ? 0 : L.particleRadiusMax);
  }
  if ('drag' in section) {
    const empty = count === 0;
    readNumber(sink, section.drag, `${path}.drag`, 0, empty ? 0 : L.dragMax);
  }
  if (type !== null && count !== null) {
    if (count === 0 && type !== 'none') {
      sink.add(`${path}.type`, 'inconsistent_particle_config', 'an empty particle system must use type "none"');
    }
    if (count > 0 && type === 'none') {
      sink.add(`${path}.type`, 'inconsistent_particle_config', 'type "none" cannot declare particles; use count 0');
    }
  }
}

function validateAudio(sink: IssueSink, value: unknown, path: string, hasCrust: boolean | null): void {
  const section = child(sink, value, path);
  if (!section) return;
  inspectKeys(sink, section, path, ['bagProfile', 'crustPool', 'coreProfile']);
  if ('bagProfile' in section) readString(sink, section.bagProfile, `${path}.bagProfile`, { pattern: TOKEN_PATTERN, max: 48 });
  if ('coreProfile' in section) readString(sink, section.coreProfile, `${path}.coreProfile`, { pattern: TOKEN_PATTERN, max: 48 });
  if (!('crustPool' in section)) return;
  const pool = section.crustPool;
  if (hasCrust === false) {
    if (pool !== null) sink.add(`${path}.crustPool`, 'inconsistent_crust_config', 'a SKU without crust must set crustPool to null');
    return;
  }
  if (pool === null) {
    if (hasCrust === true) sink.add(`${path}.crustPool`, 'inconsistent_crust_config', 'a crusted SKU must name a crust audio pool');
    return;
  }
  readString(sink, pool, `${path}.crustPool`, { pattern: TOKEN_PATTERN, max: 48 });
}

function validateGuidance(sink: IssueSink, value: unknown, path: string): void {
  const section = child(sink, value, path);
  if (!section) return;
  const keys = ['initial', 'cracked', 'kneading', 'mastered'] as const;
  inspectKeys(sink, section, path, keys);
  for (const key of keys) {
    if (key in section) readString(sink, section[key], `${path}.${key}`, { max: 48 });
  }
}

/**
 * Runtime validator for sku-manifest.json. It mirrors
 * schema/sku-manifest.schema.json and reports every issue with a JSON path.
 * Pure data in, pure data out: no filesystem, DOM or host object is touched.
 */
export function validateSkuManifest(input: unknown): ValidationResult {
  const sink = new IssueSink();
  if (!isRecord(input)) {
    sink.add('$', 'type_object', 'SKU manifest must be an object');
    return { valid: false, issues: sink.items };
  }
  inspectKeys(sink, input, '$', [
    'schemaVersion',
    'id',
    'index',
    'name',
    'englishLabel',
    'stampText',
    'category',
    'monetizationTier',
    'bagStyle',
    'shape',
    'visual',
    'physics',
    'particles',
    'audio',
    'guidance',
    'bundleBudgetKb',
  ]);
  if ('schemaVersion' in input && input.schemaVersion !== SKU_SCHEMA_VERSION) {
    sink.add('$.schemaVersion', 'unsupported_version', `only schemaVersion "${SKU_SCHEMA_VERSION}" is supported`);
  }
  if ('id' in input) readString(sink, input.id, '$.id', { pattern: ID_PATTERN, max: 48 });
  if ('index' in input) readNumber(sink, input.index, '$.index', L.indexMin, L.indexMax, true);
  if ('name' in input) readString(sink, input.name, '$.name', { max: 24 });
  if ('englishLabel' in input) readString(sink, input.englishLabel, '$.englishLabel', { pattern: LABEL_PATTERN, max: 40 });
  if ('stampText' in input) readString(sink, input.stampText, '$.stampText', { max: 12 });
  if ('category' in input) readEnum(sink, input.category, '$.category', SKU_CATEGORIES);
  if ('monetizationTier' in input) readEnum(sink, input.monetizationTier, '$.monetizationTier', MONETIZATION_TIERS);
  if ('bagStyle' in input) validateBagStyle(sink, input.bagStyle, '$.bagStyle');
  if ('shape' in input && input.shape !== undefined) validateShape(sink, input.shape, '$.shape');
  if ('visual' in input) validateVisual(sink, input.visual, '$.visual');
  if ('physics' in input) validatePhysics(sink, input.physics, '$.physics');
  if ('particles' in input) validateParticles(sink, input.particles, '$.particles');
  const hasCrust = readCrustFlag(input.physics);
  if ('audio' in input) validateAudio(sink, input.audio, '$.audio', hasCrust);
  if ('guidance' in input) validateGuidance(sink, input.guidance, '$.guidance');
  if ('bundleBudgetKb' in input) {
    readNumber(sink, input.bundleBudgetKb, '$.bundleBudgetKb', L.budgetMinKb, L.budgetMaxKb, true);
  }
  return { valid: sink.items.length === 0, issues: sink.items };
}

function readCrustFlag(physics: unknown): boolean | null {
  if (!isRecord(physics) || typeof physics.hasCrust !== 'boolean') return null;
  return physics.hasCrust;
}

export class SkuManifestValidationError extends Error {
  readonly issues: readonly ValidationIssue[];

  constructor(issues: readonly ValidationIssue[]) {
    const summary = issues.slice(0, 6).map((issue) => `${issue.path}: ${issue.message}`).join('; ');
    super(`SKU manifest validation failed with ${issues.length} issue(s): ${summary}`);
    this.name = 'SkuManifestValidationError';
    this.issues = issues;
  }
}

/** Validates and returns the original object typed as SkuManifest; throws on any issue. */
export function parseSkuManifest(input: unknown): import('./types').SkuManifest {
  const result = validateSkuManifest(input);
  if (!result.valid) throw new SkuManifestValidationError(result.issues);
  return input as import('./types').SkuManifest;
}

export function formatValidationIssues(result: ValidationResult): string {
  return result.issues.map((issue) => `${issue.path} [${issue.code}] ${issue.message}`).join('\n');
}

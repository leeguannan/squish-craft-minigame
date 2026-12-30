import type { SkuManifest } from '@squish-craft/sku-schema';
import { SKU_CATEGORIES, SKU_SCHEMA_VERSION } from '@squish-craft/sku-schema';

export type SkuPlacement = 'main' | 'subpackage';

export interface SkuCatalogItemMetadata {
  readonly id: string;
  readonly index: number;
  readonly category: string;
  readonly entry: string;
  readonly placement: SkuPlacement;
  /** Optional display name duplicated in catalog so locked cards render before download. */
  readonly name?: string;
  /** Optional tier hint used only for pre-download labels; gameplay trusts the manifest. */
  readonly monetizationTier?: string;
}

export interface SkuCatalogMetadata {
  readonly schemaVersion: string;
  readonly milestone: string;
  readonly mainPackageSkuIds: readonly string[];
  readonly items: readonly SkuCatalogItemMetadata[];
}

/** The main package ships the engine plus at most two free SKUs. */
export const MAX_MAIN_PACKAGE_SKUS = 2;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Cross-checks catalog placement metadata against validated manifests.
 * Returns human-readable problems; empty means the catalog is consistent.
 */
export function validateCatalogMetadata(
  raw: unknown,
  manifests: readonly SkuManifest[],
  maxMainSkus = MAX_MAIN_PACKAGE_SKUS,
): string[] {
  const problems: string[] = [];
  if (!isRecord(raw)) return ['catalog metadata must be an object'];
  if (raw.schemaVersion !== SKU_SCHEMA_VERSION) {
    problems.push(`catalog schemaVersion must be "${SKU_SCHEMA_VERSION}"`);
  }
  if (typeof raw.milestone !== 'string' || raw.milestone.length === 0) {
    problems.push('catalog milestone must be a non-empty string');
  }
  if (!Array.isArray(raw.mainPackageSkuIds) || !raw.mainPackageSkuIds.every((id) => typeof id === 'string')) {
    problems.push('catalog mainPackageSkuIds must be a string array');
    return problems;
  }
  if (!Array.isArray(raw.items)) {
    problems.push('catalog items must be an array');
    return problems;
  }
  const mainIds = raw.mainPackageSkuIds as string[];
  const mainSet = new Set(mainIds);
  if (mainSet.size !== mainIds.length) problems.push('catalog mainPackageSkuIds contains duplicates');
  if (mainIds.length < 1) problems.push('catalog must ship at least one main-package SKU');
  if (mainIds.length > maxMainSkus) {
    problems.push(`catalog ships ${mainIds.length} main-package SKUs; limit is ${maxMainSkus}`);
  }

  const manifestById = new Map<string, SkuManifest>();
  for (const manifest of manifests) manifestById.set(manifest.id, manifest);
  for (const id of mainIds) {
    if (!manifestById.has(id)) problems.push(`main-package SKU "${id}" has no validated manifest`);
  }

  const seenItemIds = new Set<string>();
  for (let i = 0; i < raw.items.length; i++) {
    const item = raw.items[i];
    const path = `items[${i}]`;
    if (!isRecord(item)) {
      problems.push(`${path} must be an object`);
      continue;
    }
    if (typeof item.id !== 'string' || item.id.length === 0) {
      problems.push(`${path}.id must be a non-empty string`);
      continue;
    }
    if (seenItemIds.has(item.id)) problems.push(`${path}.id duplicates "${item.id}"`);
    seenItemIds.add(item.id);
    if (!Number.isInteger(item.index) || (item.index as number) < 1) {
      problems.push(`${path}.index must be a positive integer`);
    }
    if (typeof item.category !== 'string' || !(SKU_CATEGORIES as readonly string[]).includes(item.category)) {
      problems.push(`${path}.category is not a known SKU category`);
    }
    if (item.entry !== `skus/${item.id}/manifest.json`) {
      problems.push(`${path}.entry must be "skus/${item.id}/manifest.json"`);
    }
    if (item.placement !== 'main' && item.placement !== 'subpackage') {
      problems.push(`${path}.placement must be "main" or "subpackage"`);
      continue;
    }
    if ((item.placement === 'main') !== mainSet.has(item.id)) {
      problems.push(`${path}.placement disagrees with mainPackageSkuIds`);
    }
    const manifest = manifestById.get(item.id);
    if (!manifest) {
      // Non-main items are not imported into the main runtime bundle; tests validate all 12.
      continue;
    }
    if (manifest.index !== item.index) problems.push(`${path}.index disagrees with manifest ${manifest.id}`);
    if (manifest.category !== item.category) problems.push(`${path}.category disagrees with manifest ${manifest.id}`);
  }
  for (const id of mainIds) {
    if (!seenItemIds.has(id)) problems.push(`main-package SKU "${id}" is missing from catalog items`);
  }
  return problems;
}

export function parseCatalogMetadata(raw: unknown): SkuCatalogMetadata {
  if (!isRecord(raw)) throw new Error('catalog metadata must be an object');
  return raw as unknown as SkuCatalogMetadata;
}

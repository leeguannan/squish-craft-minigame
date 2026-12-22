import type { SkuCategory, SkuManifest, ValidationIssue } from './types';
import { parseSkuManifest, validateSkuManifest } from './validate';

export interface CatalogIssue extends ValidationIssue {
  readonly itemIndex: number;
}

export interface CatalogValidationResult {
  readonly valid: boolean;
  readonly issues: readonly CatalogIssue[];
  readonly manifests: readonly SkuManifest[];
}

/**
 * Data-driven registry. Lookup is keyed by manifest id; no caller ever needs
 * to branch on a concrete SKU id to choose physics or rendering behaviour.
 */
export class SkuRegistry {
  private readonly byId = new Map<string, SkuManifest>();
  private readonly ordered: SkuManifest[] = [];

  register(input: unknown): SkuManifest {
    const manifest = parseSkuManifest(input);
    const existing = this.byId.get(manifest.id);
    if (existing) {
      throw new Error(`SKU "${manifest.id}" is already registered (manifest index ${existing.index})`);
    }
    this.byId.set(manifest.id, manifest);
    this.ordered.push(manifest);
    return manifest;
  }

  get(id: string): SkuManifest | undefined {
    return this.byId.get(id);
  }

  require(id: string): SkuManifest {
    const manifest = this.byId.get(id);
    if (!manifest) throw new Error(`Unknown SKU "${id}"`);
    return manifest;
  }

  has(id: string): boolean {
    return this.byId.has(id);
  }

  get size(): number {
    return this.ordered.length;
  }

  list(): readonly SkuManifest[] {
    return this.ordered;
  }

  byCategory(category: SkuCategory): readonly SkuManifest[] {
    return this.ordered.filter((manifest) => manifest.category === category);
  }
}

/** Validates a full catalog, including cross-item id and display-index uniqueness. */
export function validateSkuCatalog(inputs: readonly unknown[]): CatalogValidationResult {
  const issues: CatalogIssue[] = [];
  const manifests: SkuManifest[] = [];
  const seenIds = new Map<string, number>();
  const seenIndexes = new Map<number, number>();
  if (!Array.isArray(inputs)) {
    issues.push({ itemIndex: -1, path: '$', code: 'type_array', message: 'catalog must be an array' });
    return { valid: false, issues, manifests };
  }
  for (let i = 0; i < inputs.length; i++) {
    const result = validateSkuManifest(inputs[i]);
    if (!result.valid) {
      for (const issue of result.issues) issues.push({ itemIndex: i, ...issue });
      continue;
    }
    const manifest = inputs[i] as SkuManifest;
    let duplicate = false;
    const idOwner = seenIds.get(manifest.id);
    if (idOwner !== undefined) {
      issues.push({ itemIndex: i, path: '$.id', code: 'duplicate_id', message: `id "${manifest.id}" already used by item ${idOwner}` });
      duplicate = true;
    }
    const indexOwner = seenIndexes.get(manifest.index);
    if (indexOwner !== undefined) {
      issues.push({ itemIndex: i, path: '$.index', code: 'duplicate_index', message: `index ${manifest.index} already used by item ${indexOwner}` });
      duplicate = true;
    }
    if (!duplicate) {
      seenIds.set(manifest.id, i);
      seenIndexes.set(manifest.index, i);
      manifests.push(manifest);
    }
  }
  return { valid: issues.length === 0, issues, manifests };
}

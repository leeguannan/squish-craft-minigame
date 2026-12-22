import { validateSkuCatalog, type SkuManifest, type SkuRegistry } from '@squish-craft/sku-schema';
import rawCatalog from '../../assets/skus/catalog.json';
import pureMilkBrick from '../../assets/skus/pure_milk_brick/manifest.json';
import saltedEggLava from '../../assets/skus/salted_egg_lava/manifest.json';
import { parseCatalogMetadata, validateCatalogMetadata } from './catalogRules';

/**
 * Only the two free main-package SKUs are statically imported. Paid SKUs live
 * in platform subpackages and will be registered on demand by a later milestone.
 */
const mainInputs: readonly unknown[] = [saltedEggLava, pureMilkBrick];
const validation = validateSkuCatalog(mainInputs);
if (!validation.valid) {
  const detail = validation.issues.map((issue) => `[${issue.code}] ${issue.path}: ${issue.message}`).join('\n');
  throw new Error(`Main-package SKU manifests failed validation:\n${detail}`);
}

export const catalogMetadata = parseCatalogMetadata(rawCatalog);
const catalogProblems = validateCatalogMetadata(catalogMetadata, validation.manifests);
if (catalogProblems.length > 0) {
  throw new Error(`SKU catalog metadata is inconsistent:\n${catalogProblems.join('\n')}`);
}

export const MAIN_PACKAGE_SKUS: readonly SkuManifest[] = Object.freeze(
  validation.manifests.map((manifest) => Object.freeze(manifest)),
);

export const DEFAULT_SKU_ID: string = catalogMetadata.mainPackageSkuIds[0] ?? MAIN_PACKAGE_SKUS[0]!.id;

export function getMainPackageSku(id: string): SkuManifest {
  const manifest = MAIN_PACKAGE_SKUS.find((candidate) => candidate.id === id);
  if (!manifest) throw new Error(`SKU "${id}" is not part of the main package`);
  return manifest;
}

export function registerMainPackageSkus(registry: SkuRegistry): SkuRegistry {
  for (const manifest of MAIN_PACKAGE_SKUS) registry.register(manifest);
  return registry;
}

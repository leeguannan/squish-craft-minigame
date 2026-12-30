import test from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import {
  SKU_MANIFEST_LIMITS,
  SKU_SCHEMA_VERSION,
  SkuManifestValidationError,
  SkuRegistry,
  formatValidationIssues,
  parseSkuManifest,
  validateSkuCatalog,
  validateSkuManifest,
} from '../packages/sku-schema/src/index';
import type { SkuManifest, ValidationResult } from '../packages/sku-schema/src/index';
import { validateCatalogMetadata } from '../apps/minigame/src/config/catalogRules';
import * as mainCatalog from '../apps/minigame/src/config/mainCatalog';

const skuRoot = fileURLToPath(new URL('../apps/minigame/assets/skus/', import.meta.url));
const directories = readdirSync(skuRoot, { withFileTypes: true })
  .filter((entry) => entry.isDirectory())
  .map((entry) => entry.name)
  .sort();

function loadRaw(id: string): unknown {
  return JSON.parse(readFileSync(`${skuRoot}${id}/manifest.json`, 'utf8')) as unknown;
}

function loadManifest(id: string): SkuManifest {
  return parseSkuManifest(loadRaw(id));
}

function mutation(id: string, edit: (draft: Record<string, any>) => void): Record<string, any> {
  const draft = structuredClone(loadRaw(id)) as Record<string, any>;
  edit(draft);
  return draft;
}

function hasIssue(result: ValidationResult, path: string, code: string): boolean {
  return result.issues.some((issue) => issue.path === path && issue.code === code);
}

const manifests = directories.map(loadManifest);
const byId = new Map(manifests.map((manifest) => [manifest.id, manifest]));

test('the first catalog contains twelve valid, uniquely identified SKU manifests', () => {
  assert.equal(SKU_SCHEMA_VERSION, '1.1.0');
  assert.equal(directories.length, 12);
  assert.equal(manifests.length, 12);
  assert.equal(byId.size, 12);
  assert.equal(new Set(manifests.map((manifest) => manifest.index)).size, 12);
  for (const directory of directories) {
    const raw = loadRaw(directory);
    const result = validateSkuManifest(raw);
    assert.equal(result.valid, true, `${directory}: ${formatValidationIssues(result)}`);
    assert.deepEqual(result.issues, []);
    assert.equal(parseSkuManifest(raw), raw);
    const manifest = byId.get(directory);
    assert.ok(manifest);
    assert.equal(manifest.id, directory);
    assert.equal(manifest.bundleBudgetKb <= 1536, true);
    assert.ok(Number.isFinite(manifest.bundleBudgetKb) && manifest.bundleBudgetKb > 0);
  }
});

test('the six specified launch recipes keep their physics, particle and audio parameters', () => {
  const expected = [
    ['salted_egg_lava', '流心咸鸭蛋', 'SALTED EGG', 0.38, 0.22, 0.15, 3.2, 0.35, 110, 'eggshell_crack', 'lava_squelch', 260],
    ['sea_salt_mint_choco', '海盐薄巧', 'SEA SALT CHOCO', 0.32, 0.58, 0.42, 1.5, 0.25, 95, 'choco_snap', 'dense_cream', 245],
    ['butter_pineapple_bun', '黄油菠萝包', 'PINEAPPLE BUN', 0.42, 0.52, 0.72, 1.8, 0.32, 120, 'pastry_crumble', 'sponge_rebound', 255],
    ['lava_fried_egg', '爆浆荷包蛋', 'FRIED EGG', 0.28, 0.2, 0.48, 1.4, 0.4, 65, 'thin_membrane_pop', 'yolk_ooze', 220],
    ['pistachio_donut', '开心果甜甜圈', 'PISTACHIO DONUT', 0.36, 0.55, 0.65, 1.6, 0.3, 110, 'glaze_crack', 'soft_dough', 250],
    ['crispy_apple_tart', '脆皮苹果派', 'APPLE PIE', 0.4, 0.42, 0.28,2.2, 0.55, 90, 'pastry_crumble', 'jam_squelch', 240],
  ] as const;
  for (const [id, name, label, threshold, viscosity, elasticity, halfLife, cohesion, count, crack, core, budget] of expected) {
    const manifest = byId.get(id);
    assert.ok(manifest, id);
    assert.equal(manifest.name, name);
    assert.equal(manifest.englishLabel, label);
    assert.equal(manifest.physics.crustFractureThreshold, threshold);
    assert.equal(manifest.physics.viscosity, viscosity);
    assert.equal(manifest.physics.elasticity, elasticity);
    assert.equal(manifest.physics.reboundHalfLifeSec, halfLife);
    assert.equal(manifest.physics.stretchCohesion, cohesion);
    assert.equal(manifest.particles.count, count);
    assert.equal(manifest.audio.crustPool, crack);
    assert.equal(manifest.audio.coreProfile, core);
    assert.equal(manifest.bundleBudgetKb, budget);
  }
  assert.equal(byId.get('salted_egg_lava')?.particles.label, '彩糖珠与金星亮片');
  assert.equal(byId.get('sea_salt_mint_choco')?.particles.label, '海盐晶粒');
  assert.equal(byId.get('butter_pineapple_bun')?.particles.label, '酥皮细屑');
  assert.equal(byId.get('lava_fried_egg')?.particles.label, '黑胡椒碎');
  assert.equal(byId.get('pistachio_donut')?.particles.label, '开心果碎粒');
  assert.equal(byId.get('crispy_apple_tart')?.particles.label, '肉桂糖粒');
});

test('the machine-readable schema version stays aligned with the runtime schema', () => {
  const schema = JSON.parse(readFileSync(new URL('../packages/sku-schema/schema/sku-manifest.schema.json', import.meta.url), 'utf8')) as any;
  assert.equal(schema.$schema, 'https://json-schema.org/draft/2020-12/schema');
  assert.equal(schema.properties.schemaVersion.const, SKU_SCHEMA_VERSION);
  for (const key of ['id', 'index', 'name', 'englishLabel', 'stampText', 'category', 'monetizationTier', 'bagStyle', 'physics', 'particles', 'audio', 'guidance', 'bundleBudgetKb']) {
    assert.ok(schema.required.includes(key), `schema requires ${key}`);
    assert.ok(schema.properties[key], `schema describes ${key}`);
  }
  assert.equal(schema.additionalProperties, false);
  assert.equal(schema.properties.bundleBudgetKb.maximum, 1536);
  assert.equal(schema.properties.physics.properties.crustShardCount.minimum, 0, 'crustless recipes declare zero shards');
  assert.equal(schema.properties.physics.properties.crustShardCount.maximum, SKU_MANIFEST_LIMITS.shardMax);
  assert.equal(schema.properties.particles.properties.count.maximum, SKU_MANIFEST_LIMITS.particleCountMax);
});

test('non-object inputs and missing or unknown fields are rejected with precise paths', () => {
  for (const input of [null, undefined, 'salted', 42, []]) {
    const result = validateSkuManifest(input);
    assert.equal(result.valid, false);
    assert.deepEqual(result.issues.map((issue) => issue.code), ['type_object']);
    assert.equal(result.issues[0]?.path, '$');
  }
  const missing = mutation('salted_egg_lava', (draft) => { delete draft.name; delete draft.audio.crustPool; });
  const missingResult = validateSkuManifest(missing);
  assert.equal(missingResult.valid, false);
  assert.ok(hasIssue(missingResult, '$.name', 'required'));
  assert.ok(hasIssue(missingResult, '$.audio.crustPool', 'required'));
  const extra = mutation('salted_egg_lava', (draft) => { draft.flavorHack = true; draft.physics.fakeAnimation = 1; });
  const extraResult = validateSkuManifest(extra);
  assert.ok(hasIssue(extraResult, '$.flavorHack', 'unknown_key'));
  assert.ok(hasIssue(extraResult, '$.physics.fakeAnimation', 'unknown_key'));
});

test('identity, labels, enums, versions and string hygiene are validated', () => {
  const invalidCases: Array<[RegExp, (draft: Record<string, any>) => void]> = [
    [/^\$\.id$/, (d) => { d.id = 'Salted-Egg'; }],
    [/^\$\.id$/, (d) => { d.id = 'salted__egg'; }],
    [/^\$\.index$/, (d) => { d.index = 0; }],
    [/^\$\.index$/, (d) => { d.index = 1.5; }],
    [/^\$\.index$/, (d) => { d.index = '1'; }],
    [/^\$\.schemaVersion$/, (d) => { d.schemaVersion = '2.0.0'; }],
    [/^\$\.name$/, (d) => { d.name = ' 流心咸鸭蛋'; }],
    [/^\$\.name$/, (d) => { d.name = ''; }],
    [/^\$\.englishLabel$/, (d) => { d.englishLabel = 'salted egg'; }],
    [/^\$\.category$/, (d) => { d.category = 'gelatin'; }],
    [/^\$\.monetizationTier$/, (d) => { d.monetizationTier = 'subscription'; }],
    [/^\$\.bagStyle\.sealPattern$/, (d) => { d.bagStyle.sealPattern = 'glue'; }],
    [/^\$\.guidance\.initial$/, (d) => { d.guidance.initial = '捏'.repeat(49); }],
    [/^\$\.guidance\.mastered$/, (d) => { d.guidance.mastered = 7; }],
    [/^\$\.audio\.bagProfile$/, (d) => { d.audio.bagProfile = 'Bad-Profile'; }],
    [/^\$\.audio\.coreProfile$/, (d) => { d.audio.coreProfile = 'Bad Profile'; }],
  ];
  for (const [path, edit] of invalidCases) {
    const result = validateSkuManifest(mutation('salted_egg_lava', edit));
    assert.equal(result.valid, false, String(path));
    assert.ok(result.issues.some((issue) => path.test(issue.path)), `expected an issue at ${path}, got ${formatValidationIssues(result)}`);
  }
});

test('numbers are finite and bounded, with the SKU incremental budget capped at 1536 KB (1.5 MB)', () => {
  const cases: Array<[(draft: Record<string, any>) => void, string]> = [
    [(d) => { d.bundleBudgetKb = 1537; }, '$.bundleBudgetKb'],
    [(d) => { d.bundleBudgetKb = 31; }, '$.bundleBudgetKb'],
    [(d) => { d.bundleBudgetKb = Number.NaN; }, '$.bundleBudgetKb'],
    [(d) => { d.bundleBudgetKb = Number.POSITIVE_INFINITY; }, '$.bundleBudgetKb'],
    [(d) => { d.physics.viscosity = 1.01; }, '$.physics.viscosity'],
    [(d) => { d.physics.elasticity = -0.01; }, '$.physics.elasticity'],
    [(d) => { d.physics.reboundHalfLifeSec = 0.1; }, '$.physics.reboundHalfLifeSec'],
    [(d) => { d.physics.stretchCohesion = 2; }, '$.physics.stretchCohesion'],
    [(d) => { d.physics.colorMixRate = 'fast'; }, '$.physics.colorMixRate'],
    [(d) => { d.particles.count = 181; }, '$.particles.count'],
    [(d) => { d.particles.count = 1.2; }, '$.particles.count'],
    [(d) => { d.particles.radiusPx = 0.1; }, '$.particles.radiusPx'],
    [(d) => { d.particles.drag = 1.1; }, '$.particles.drag'],
    [(d) => { d.bagStyle.widthRatio = 1.6; }, '$.bagStyle.widthRatio'],
    [(d) => { d.bagStyle.heightRatio = 0.1; }, '$.bagStyle.heightRatio'],
    [(d) => { d.bagStyle.wrinkleIntensity = -0.1; }, '$.bagStyle.wrinkleIntensity'],
  ];
  for (const [edit, path] of cases) {
    const result = validateSkuManifest(mutation('salted_egg_lava', edit));
    assert.equal(result.valid, false, path);
    assert.ok(result.issues.some((issue) => issue.path === path), `expected issue at ${path}, got ${formatValidationIssues(result)}`);
  }
});

test('crust, particles and audio declarations must agree with each other', () => {
  const missingCrustPool = validateSkuManifest(mutation('salted_egg_lava', (d) => { d.audio.crustPool = null; }));
  assert.ok(hasIssue(missingCrustPool, '$.audio.crustPool', 'inconsistent_crust_config'));

  const falseCrustWithPool = validateSkuManifest(mutation('pure_milk_brick', (d) => { d.audio.crustPool = 'eggshell_crack'; }));
  assert.ok(hasIssue(falseCrustWithPool, '$.audio.crustPool', 'inconsistent_crust_config'));

  const tooManyShards = validateSkuManifest(mutation('salted_egg_lava', (d) => { d.physics.crustShardCount = 85; }));
  assert.ok(hasIssue(tooManyShards, '$.physics.crustShardCount', 'out_of_range'));
  assert.ok(hasIssue(tooManyShards, '$.physics.crustShardCount', 'inconsistent_crust_config'));

  const crustWithoutShards = validateSkuManifest(mutation('salted_egg_lava', (d) => { d.physics.crustShardCount = 0; }));
  assert.equal(crustWithoutShards.valid, false);
  assert.ok(hasIssue(crustWithoutShards, '$.physics.crustShardCount', 'inconsistent_crust_config'));

  const crustFalseWithShards = validateSkuManifest(mutation('pure_milk_brick', (d) => { d.physics.crustShardCount = 64; }));
  assert.ok(hasIssue(crustFalseWithShards, '$.physics.crustShardCount', 'out_of_range'));

  const crustFalseWithThreshold = validateSkuManifest(mutation('pure_milk_brick', (d) => { d.physics.crustFractureThreshold = 0.4; }));
  assert.ok(hasIssue(crustFalseWithThreshold, '$.physics.crustFractureThreshold', 'out_of_range'));

  const emptyWithParticles = validateSkuManifest(mutation('pure_milk_brick', (d) => {
    d.particles.type = 'sugar';
  }));
  assert.ok(hasIssue(emptyWithParticles, '$.particles.type', 'inconsistent_particle_config'));
  assert.equal(byId.get('pure_milk_brick')?.particles.count, 0);
  assert.equal(byId.get('pure_milk_brick')?.particles.type, 'none');
  assert.equal(byId.get('pure_milk_brick')?.audio.crustPool, null);

  const denseButNone = validateSkuManifest(mutation('salted_egg_lava', (d) => { d.particles.type = 'none'; }));
  assert.ok(hasIssue(denseButNone, '$.particles.type', 'inconsistent_particle_config'));
});

test('validation reports every issue instead of stopping at the first one', () => {
  const broken = mutation('salted_egg_lava', (d) => {
    d.name = '';
    d.index = -3;
    d.budgetHack = 1;
    d.physics.viscosity = 5;
    d.particles.count = 500;
    d.guidance.cracked = ' ';
  });
  const result = validateSkuManifest(broken);
  assert.equal(result.valid, false);
  assert.ok(result.issues.length >= 6);
  assert.ok(hasIssue(result, '$.name', 'length'));
  assert.ok(hasIssue(result, '$.index', 'out_of_range'));
  assert.ok(hasIssue(result, '$.budgetHack', 'unknown_key'));
  assert.ok(hasIssue(result, '$.physics.viscosity', 'out_of_range'));
  assert.ok(hasIssue(result, '$.guidance.cracked', 'not_trimmed'));
  const formatted = formatValidationIssues(result);
  assert.match(formatted, /\$\.name \[length\]/);
  assert.equal(formatted.split('\n').length, result.issues.length);
});

test('parseSkuManifest throws a typed error carrying the validation issues', () => {
  const valid = validateSkuManifest(loadRaw('salted_egg_lava'));
  assert.equal(valid.valid, true);
  const bad = mutation('salted_egg_lava', (d) => { d.audio.crustPool = null; });
  assert.throws(
    () => parseSkuManifest(bad),
    (error: unknown) => {
      assert.ok(error instanceof SkuManifestValidationError);
      assert.ok(error instanceof Error);
      assert.equal(error.name, 'SkuManifestValidationError');
      assert.ok(error.issues.some((issue) => issue.path === '$.audio.crustPool' && issue.code === 'inconsistent_crust_config'));
      assert.match(error.message, /validation failed with \d+ issue/);
      return true;
    },
  );
});

test('registry supports data-driven lookup, ordering, categories and duplicate rejection', () => {
  const registry = new SkuRegistry();
  assert.equal(registry.size, 0);
  for (const manifest of manifests) {
    assert.equal(registry.register(structuredClone(manifest)).id, manifest.id);
  }
  assert.equal(registry.size, 12);
  assert.deepEqual(registry.list().map((manifest) => manifest.id), directories);
  assert.equal(registry.get('salted_egg_lava'), registry.require('salted_egg_lava'));
  assert.equal(registry.has('missing'), false);
  assert.equal(registry.get('missing'), undefined);
  assert.throws(() => registry.require('missing'), /Unknown SKU "missing"/);
  assert.throws(() => registry.register(structuredClone(byId.get('salted_egg_lava'))), /already registered/);
  assert.throws(() => registry.register({ id: 'broken' }), SkuManifestValidationError);
  assert.deepEqual(registry.byCategory('crispy').map((manifest) => manifest.id), ['butter_pineapple_bun', 'crispy_apple_tart', 'lava_fried_egg', 'pistachio_donut', 'salted_egg_lava', 'sea_salt_mint_choco']);
  for (const manifest of registry.list()) assert.equal(manifest.category, registry.require(manifest.id).category);
  assert.equal(registry.size, 12);
});

test('catalog validation detects duplicate identifiers and invalid entries', () => {
  const rawCatalog = manifests.map((manifest) => structuredClone(manifest));
  const ok = validateSkuCatalog(rawCatalog);
  assert.equal(ok.valid, true);
  assert.deepEqual(ok.issues, []);
  assert.equal(ok.manifests.length, 12);

  const duplicateId = rawCatalog.map((manifest) => structuredClone(manifest));
  (duplicateId[1] as { id: string }).id = duplicateId[0]!.id;
  const duplicateIdResult = validateSkuCatalog(duplicateId);
  assert.equal(duplicateIdResult.valid, false);
  assert.ok(duplicateIdResult.issues.some((issue) => issue.code === 'duplicate_id' && issue.itemIndex === 1));
  assert.equal(duplicateIdResult.manifests.length, 11);

  const duplicateIndex = rawCatalog.map((manifest) => structuredClone(manifest));
  (duplicateIndex[2] as { index: number }).index = duplicateIndex[0]!.index;
  const duplicateIndexResult = validateSkuCatalog(duplicateIndex);
  assert.ok(duplicateIndexResult.issues.some((issue) => issue.code === 'duplicate_index' && issue.itemIndex === 2));

  const broken = rawCatalog.map((manifest) => structuredClone(manifest));
  (broken[3] as any).audio.crustPool = null;
  const brokenResult = validateSkuCatalog(broken);
  assert.equal(brokenResult.valid, false);
  assert.ok(brokenResult.issues.every((issue) => issue.itemIndex === 3));
  assert.equal(brokenResult.manifests.length, 11);

  const notArray = validateSkuCatalog('nope' as unknown as readonly unknown[]);
  assert.equal(notArray.valid, false);
  assert.equal(notArray.issues[0]?.code, 'type_array');
  assert.equal(notArray.issues[0]?.itemIndex, -1);
});

test('main-package catalog metadata matches the manifests and rejects drift', () => {
  const rawCatalog = JSON.parse(readFileSync(`${skuRoot}catalog.json`, 'utf8')) as Record<string, any>;
  assert.deepEqual(validateCatalogMetadata(rawCatalog, manifests), []);
  assert.deepEqual(rawCatalog.mainPackageSkuIds, ['salted_egg_lava', 'pure_milk_brick']);
  assert.equal(rawCatalog.items.length, 12);
  assert.equal(rawCatalog.items.filter((item: any) => item.placement === 'main').length, 2);
  assert.equal(rawCatalog.items.filter((item: any) => item.placement === 'subpackage').length, 10);

  const tooManyMain = structuredClone(rawCatalog);
  tooManyMain.mainPackageSkuIds.push('sea_salt_mint_choco');
  assert.ok(validateCatalogMetadata(tooManyMain, manifests).some((message: string) => /limit is 2/.test(message)));

  const duplicateMain = structuredClone(rawCatalog);
  duplicateMain.mainPackageSkuIds = ['salted_egg_lava', 'salted_egg_lava'];
  assert.ok(validateCatalogMetadata(duplicateMain, manifests).length > 0);

  const unknownMain = structuredClone(rawCatalog);
  unknownMain.mainPackageSkuIds = ['salted_egg_lava', 'not_a_sku'];
  assert.ok(validateCatalogMetadata(unknownMain, manifests).some((message: string) => /not_a_sku/.test(message)));

  const wrongEntry = structuredClone(rawCatalog);
  wrongEntry.items[1].entry = 'skus/wrong/manifest.json';
  assert.ok(validateCatalogMetadata(wrongEntry, manifests).some((message: string) => /entry/.test(message)));

  const wrongPlacement = structuredClone(rawCatalog);
  wrongPlacement.items[0].placement = 'subpackage';
  assert.ok(validateCatalogMetadata(wrongPlacement, manifests).length > 0);

  const wrongCategory = structuredClone(rawCatalog);
  wrongCategory.items[0].category = 'creamy';
  assert.ok(validateCatalogMetadata(wrongCategory, manifests).some((message: string) => /category/.test(message)));

  const missingMainItem = structuredClone(rawCatalog);
  missingMainItem.items = missingMainItem.items.filter((item: any) => item.id !== 'pure_milk_brick');
  assert.ok(
    validateCatalogMetadata(missingMainItem, manifests).some((message: string) => /pure_milk_brick.*missing from catalog items/.test(message)),
  );
});

test('the browser entry statically bundles only the two main-package recipes', () => {
  assert.equal(mainCatalog.DEFAULT_SKU_ID, 'salted_egg_lava');
  assert.deepEqual(mainCatalog.MAIN_PACKAGE_SKUS.map((manifest: SkuManifest) => manifest.id), ['salted_egg_lava', 'pure_milk_brick']);
  assert.throws(() => mainCatalog.getMainPackageSku('pistachio_donut'), /not part of the main package/);
  assert.equal(mainCatalog.getMainPackageSku('pure_milk_brick')?.index, 8);
  assert.equal(Object.isFrozen(mainCatalog.MAIN_PACKAGE_SKUS), true);
  assert.equal(Object.isFrozen(mainCatalog.MAIN_PACKAGE_SKUS[0]), true);
  const registry = mainCatalog.registerMainPackageSkus(new SkuRegistry());
  assert.equal(registry.size, 2);
  assert.ok(registry.has('salted_egg_lava'));
  assert.ok(registry.has('pure_milk_brick'));
  assert.equal(registry.has('sea_salt_mint_choco'), false);
});

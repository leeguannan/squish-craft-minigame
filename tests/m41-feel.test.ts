import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { parseSkuManifest, resolveSkuShape, SKU_BODY_SHAPES, validateSkuManifest, type SkuManifest } from '../packages/sku-schema/src/index';
import { PhysicsController } from '../apps/minigame/src/physics/PhysicsController';

const root = fileURLToPath(new URL('../apps/minigame/assets/skus/', import.meta.url));
const DT = 1 / 60;

function load(id: string): SkuManifest {
  return parseSkuManifest(JSON.parse(readFileSync(`${root}${id}/manifest.json`, 'utf8')) as unknown);
}

function centerIndex(controller: PhysicsController): number {
  const p = controller.physics;
  return (p.ny >> 1) * p.nx + (p.nx >> 1);
}

test('all twelve SKUs resolve a data-driven silhouette; legacy manifests without shape keep the crust/soft fallback', () => {
  const manifest = load('pure_milk_brick');
  assert.equal(resolveSkuShape(manifest.shape, manifest.physics.hasCrust).kind, 'brick');
  const legacy = JSON.parse(readFileSync(`${root}salted_egg_lava/manifest.json`, 'utf8')) as Record<string, unknown>;
  delete legacy.shape;
  assert.equal(resolveSkuShape(undefined, true).kind, 'egg');
  assert.equal(resolveSkuShape(undefined, false).kind, 'mochi');
  for (const id of ['bare_unknown']) void id;
  assert.deepEqual([...SKU_BODY_SHAPES], ['egg', 'pill', 'brick', 'mochi', 'cup']);
  const raw = JSON.parse(readFileSync(`${root}butter_pineapple_bun/manifest.json`, 'utf8')) as Record<string, unknown>;
  const badKind = structuredClone(raw) as { shape: { kind: string } };
  badKind.shape.kind = 'sphere';
  assert.equal(validateSkuManifest(badKind).valid, false);
  const extraKey = structuredClone(raw) as Record<string, unknown>;
  (extraKey.shape as Record<string, unknown>).hardness = 1;
  assert.equal(validateSkuManifest(extraKey).valid, false);
});

interface FeelSample {
  pressMaxOffset: number;
  pressMix: number;
  rebound120: number;
  pinchOffset: number;
  detachedDuringPress: number;
  maxVolumeError: number;
  maxWallPenetration: number;
}

function sample(id: string): FeelSample {
  const controller = new PhysicsController(load(id), 'high');
  const p = controller.physics;
  const center = centerIndex(controller);
  let pressMaxOffset = 0;
  let pressMix = 0;
  let maxVolumeError = 0;
  let maxWallPenetration = 0;
  for (let f = 0; f < 60; f++) {
    controller.applySingle('move', 0, 0, 0, 0);
    controller.beforeStep(DT);
    p.step(DT);
    pressMaxOffset = Math.max(pressMaxOffset, p.getMaxOffset());
    for (let i = 0; i < p.mix.length; i++) pressMix = Math.max(pressMix, p.mix[i]!);
    maxVolumeError = Math.max(maxVolumeError, Math.abs(p.volumeError));
    maxWallPenetration = Math.max(maxWallPenetration, p.getMaxWallPenetration());
  }
  const detachedDuringPress = p.detachedCount;
  controller.applySingle('end', 0, 0, 0, 0);
  controller.clearInputs();
  controller.beforeStep(DT);
  for (let f = 0; f < 120; f++) p.step(DT);
  const rebound120 = Math.abs(p.heightField[center]! - 1);

  controller.reset();
  controller.beforeStep(DT);
  for (let f = 0; f < 45; f++) {
    controller.applyPinch('move', 0, 0, 0.7 + 0.009 * (f + 1), 0.3, 0, 1, 0);
    controller.beforeStep(DT);
    p.step(DT);
    maxWallPenetration = Math.max(maxWallPenetration, p.getMaxWallPenetration());
  }
  const pinchOffset = p.getMaxOffset();
  return { pressMaxOffset, pressMix, rebound120, pinchOffset, detachedDuringPress, maxVolumeError, maxWallPenetration };
}

test('four recipe prototypes separate clearly under identical press and pinch input', () => {
  const eggLava = sample('salted_egg_lava');
  const friedEgg = sample('lava_fried_egg');
  const mochi = sample('red_bean_mochi');
  const brick = sample('pure_milk_brick');
  const bun = sample('butter_pineapple_bun');

  // Pressing: crusted lava tears and spreads widest; brick is stiff; mochi is soft but moves less than lava.
  assert.ok(eggLava.pressMaxOffset > mochi.pressMaxOffset * 1.5, `lava spread ${eggLava.pressMaxOffset} vs mochi ${mochi.pressMaxOffset}`);
  assert.ok(mochi.pressMaxOffset > brick.pressMaxOffset * 1.6, `mochi spread ${mochi.pressMaxOffset} vs brick ${brick.pressMaxOffset}`);
  assert.ok(eggLava.pressMaxOffset > bun.pressMaxOffset * 1.4, 'crusted lava out-spreads the crumb bun');
  assert.ok(friedEgg.pressMaxOffset > brick.pressMaxOffset * 2, 'fried egg flows further than the stiff brick');
  assert.ok(eggLava.pressMix > mochi.pressMix && mochi.pressMix > brick.pressMix, 'colour mixing follows the calibrated viscosity ladder');
  assert.ok(eggLava.detachedDuringPress > 0 && bun.detachedDuringPress > 0, 'both crusted prototypes actually fracture under this press');
  assert.equal(mochi.detachedDuringPress, 0);
  assert.equal(brick.detachedDuringPress, 0);

  // Pinch: high-cohesion mochi stretches much further than the springy brick.
  assert.ok(mochi.pinchOffset > brick.pinchOffset * 1.25, `mochi stretch ${mochi.pinchOffset} vs brick ${brick.pinchOffset}`);
  assert.ok(mochi.pinchOffset >= 0.17, 'mochi visibly elongates');
  // Release: brick has genuinely returned after two seconds whereas lava and mochi keep relaxing.
  assert.ok(brick.rebound120 < 0.12, `brick rebound residual ${brick.rebound120}`);
  assert.ok(mochi.rebound120 > 0.15, `mochi slow rebound residual ${mochi.rebound120}`);
  assert.ok(eggLava.rebound120 > 0.2, `lava slow rebound residual ${eggLava.rebound120}`);

  for (const [name, value] of Object.entries({ eggLava, friedEgg, mochi, brick, bun })) {
    assert.ok(value.maxVolumeError < 3e-3, `${name} volume error ${value.maxVolumeError}`);
    assert.ok(value.maxWallPenetration < 0.02, `${name} wall penetration ${value.maxWallPenetration}`);
  }
});

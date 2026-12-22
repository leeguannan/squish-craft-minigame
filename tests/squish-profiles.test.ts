import test from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { parseSkuManifest } from '../packages/sku-schema/src/index';
import type { SkuManifest } from '../packages/sku-schema/src/index';
import { PhysicsController } from '../apps/minigame/src/physics/PhysicsController';

const skuRoot = fileURLToPath(new URL('../apps/minigame/assets/skus/', import.meta.url));
const manifestIds = readdirSync(skuRoot, { withFileTypes: true })
  .filter((entry) => entry.isDirectory())
  .map((entry) => entry.name)
  .sort();

function loadManifest(id: string): SkuManifest {
  return parseSkuManifest(JSON.parse(readFileSync(`${skuRoot}${id}/manifest.json`, 'utf8')) as unknown);
}

function allFinite(values: Float32Array): boolean {
  for (let i = 0; i < values.length; i++) if (!Number.isFinite(values[i]!)) return false;
  return true;
}

test('every catalogued manifest drives one runtime controller without host-specific branches', () => {
  assert.equal(manifestIds.length, 12);
  const signatures = new Set<string>();
  for (const id of manifestIds) {
    const manifest = loadManifest(id);
    const controller = new PhysicsController(manifest);
    const physics = controller.physics;
    const feel = manifest.physics;
    assert.equal(physics.nx, 48, id);
    assert.equal(physics.ny, 48, id);
    assert.equal(physics.crust.count, feel.hasCrust ? feel.crustShardCount : 0, id);
    assert.equal(physics.particleCount, manifest.particles.count, id);
    assert.equal(physics.viscosity, feel.viscosity, id);
    assert.equal(physics.elasticity, feel.elasticity, id);
    assert.equal(physics.reboundHalfLifeSec, feel.reboundHalfLifeSec, id);
    assert.equal(physics.stretchCohesion, feel.stretchCohesion, id);
    assert.equal(physics.colorMixRate, feel.colorMixRate, id);
    if (feel.hasCrust) assert.equal(physics.crustFractureThreshold, feel.crustFractureThreshold, id);
    if (manifest.particles.count > 0) {
      assert.ok(Math.abs(physics.particleRadius - manifest.particles.radiusPx / 200) < 1e-7, id);
    }

    controller.applySingle('start', -0.25, 0.05, 0, 0);
    let minPressedHeight = Number.POSITIVE_INFINITY;
    let maxBulgeHeight = Number.NEGATIVE_INFINITY;
    for (let step = 0; step < 240; step++) {
      controller.beforeStep(1 / 60);
      physics.step(1 / 60);
      if (step % 20 === 0) {
        for (let i = 0; i < physics.heightField.length; i++) {
          const h = physics.heightField[i]!;
          if (h < minPressedHeight) minPressedHeight = h;
          if (h > maxBulgeHeight) maxBulgeHeight = h;
        }
      }
    }
    assert.ok(minPressedHeight < 0.7, `${id}: pressure must dent the contact skin`);
    assert.ok(maxBulgeHeight > 1.02, `${id}: pressure must raise surrounding gel`);
    assert.ok(Math.abs(physics.volumeError) < 1e-5, `${id}: volume must be conserved`);

    controller.applySingle('end', 0, 0, 0, 0);
    controller.applyPinch('start', 0, 0.02, 0.45, 0.8, 0, 1, 0);
    for (let step = 0; step < 90; step++) {
      controller.beforeStep(1 / 60);
      physics.step(1 / 60);
    }
    for (const field of [physics.heightField, physics.offsetX, physics.offsetY, physics.mix, physics.particleX, physics.particleY]) {
      assert.ok(allFinite(field), `${id}: state must remain finite`);
    }
    assert.ok(Math.abs(physics.volumeError) < 1e-5, `${id}: pinch must conserve volume`);
    assert.ok(physics.detachedCount <= physics.shardCount, id);
    if (!feel.hasCrust) assert.equal(physics.detachedCount, 0, `${id}: no shards without a crust`);
    if (!feel.hasCrust) assert.equal(physics.shardCount, 0, id);
    signatures.add(`${physics.viscosity}/${physics.elasticity}/${physics.stretchCohesion}/${physics.particleCount}`);
  }
  assert.equal(signatures.size, 12, 'all twelve hand-feel profiles must be distinct');
});

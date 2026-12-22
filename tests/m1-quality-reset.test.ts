import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { parseSkuManifest, type SkuManifest } from '../packages/sku-schema/src/index';
import {
  activeParticleCount,
  AUTO_DOWNGRADE_FPS,
  AUTO_DOWNGRADE_WINDOW_MS,
  QUALITY_PROFILES,
  renderDprFor,
  SlowFrameGovernor,
} from '../apps/minigame/src/app/quality';
import { PhysicsController } from '../apps/minigame/src/physics/PhysicsController';

const skuRoot = fileURLToPath(new URL('../apps/minigame/assets/skus/', import.meta.url));

function loadManifest(id: string): SkuManifest {
  return parseSkuManifest(JSON.parse(readFileSync(`${skuRoot}${id}/manifest.json`, 'utf8')) as unknown);
}

function everyEquals(values: Float32Array | Uint8Array, expected: number): boolean {
  for (let i = 0; i < values.length; i++) if (values[i] !== expected) return false;
  return true;
}

function everyMatches(values: Float32Array, reference: Float32Array): boolean {
  if (values.length !== reference.length) return false;
  for (let i = 0; i < values.length; i++) if (values[i] !== reference[i]) return false;
  return true;
}

test('M1 quality tiers cap render DPR at 1.5 and apply the 48²/180 and 36²/90 budgets', () => {
  const high = QUALITY_PROFILES.high;
  const medium = QUALITY_PROFILES.medium;
  assert.deepEqual({ ...high }, { tier: 'high', columns: 48, rows: 48, particleCapacity: 180, maxRenderDpr: 1.5 });
  assert.deepEqual({ ...medium }, { tier: 'medium', columns: 36, rows: 36, particleCapacity: 90, maxRenderDpr: 1.5 });
  assert.equal(AUTO_DOWNGRADE_FPS, 48);
  assert.equal(AUTO_DOWNGRADE_WINDOW_MS, 3000);
  assert.equal(renderDprFor(3, high), 1.5);
  assert.equal(renderDprFor(1.25, high), 1.25);
  assert.equal(renderDprFor(0.8, high), 1);
  assert.equal(renderDprFor(2, medium), 1.5);
  assert.equal(activeParticleCount(110, high), 110);
  assert.equal(activeParticleCount(125, high), 125);
  assert.equal(activeParticleCount(110, medium), 90);
  assert.equal(activeParticleCount(65, medium), 65);
  assert.equal(activeParticleCount(0, high), 0);

  for (const id of ['salted_egg_lava', 'pure_milk_brick']) {
    const manifest = loadManifest(id);
    const highController = new PhysicsController(manifest, 'high');
    const mediumController = new PhysicsController(manifest, 'medium');
    assert.equal(highController.physics.nx, 48, id);
    assert.equal(highController.physics.ny, 48, id);
    assert.equal(highController.physics.nodeCount, 48 * 48, id);
    assert.equal(highController.physics.particleCount, Math.min(manifest.particles.count, 180), id);
    assert.equal(mediumController.physics.nx, 36, id);
    assert.equal(mediumController.physics.ny, 36, id);
    assert.equal(mediumController.physics.nodeCount, 36 * 36, id);
    assert.equal(mediumController.physics.particleCount, Math.min(manifest.particles.count, 90), id);
  }
});

test('only a continuous three-second window below 48 FPS requests a downgrade', () => {
  const governor = new SlowFrameGovernor();
  // Five slow 500 ms windows = 2.5 s: still high quality.
  for (let i = 0; i < 5; i++) assert.equal(governor.pushWindow(47.99, 500), false);
  // A recovered window breaks the streak completely.
  assert.equal(governor.pushWindow(48, 500), false);
  for (let i = 0; i < 5; i++) assert.equal(governor.pushWindow(30, 500), false);
  assert.equal(governor.pushWindow(30, 500), true, 'six uninterrupted slow windows reach 3000 ms');
  // The counter restarts after signalling; a later slow streak is independent.
  for (let i = 0; i < 5; i++) assert.equal(governor.pushWindow(20, 500), false);
  assert.equal(governor.pushWindow(20, 500), true);
});

test('resetSquish-equivalent controller reset restores all four layers without rebuilding', () => {
  const controller = new PhysicsController(loadManifest('salted_egg_lava'), 'high');
  const p = controller.physics;
  const homeParticleX = Float32Array.from(p.particleX);
  const homeParticleY = Float32Array.from(p.particleY);
  const homeParticleAngle = Float32Array.from(p.particleAngle);
  const dt = 1 / 60;

  controller.applySingle('start', -0.35, 0.05, 0, 0);
  for (let i = 0; i < 150; i++) {
    controller.applySingle(
      'move',
      -0.35 + Math.sin(i * 0.09) * 0.42,
      0.05 + Math.cos(i * 0.07) * 0.24,
      Math.cos(i * 0.09) * 1.9,
      -Math.sin(i * 0.07) * 1.4,
    );
    controller.beforeStep(dt);
    p.step(dt);
  }
  controller.applySingle('end', 0, 0, 0, 0);
  controller.applyPinch('start', 0.02, 0, 0.34, 1.2, 0.03, 1, 0);
  for (let i = 0; i < 100; i++) {
    controller.applyPinch('move', 0.02 + i * 0.001, -i * 0.001, 0.34 + i * 0.004, 1.2, i === 0 ? 0 : 0.035, 1, 0);
    controller.beforeStep(dt);
    p.step(dt);
  }

  // Prove that all four layers were meaningfully deformed before the reset.
  assert.ok(p.detachedCount > 0, 'stretching detaches real crust shards');
  assert.ok(p.getMaxHeightDeviation() > 0.05, 'Layer 0 carries a height dent/bulge');
  assert.ok(p.getMaxOffset() > 0.005, 'Layer 2 carries displaced flow/gel');
  let mixed = false;
  for (let i = 0; i < p.mix.length; i++) if (p.mix[i]! > 1e-4) mixed = true;
  assert.ok(mixed, 'Layer 2 dye mixture advanced');
  let movedParticle = false;
  for (let i = 0; i < p.particleCount; i++) {
    if (p.particleX[i] !== homeParticleX[i] || p.particleY[i] !== homeParticleY[i]) movedParticle = true;
  }
  assert.ok(movedParticle, 'Layer 3 particles were carried by the flow');

  controller.reset();
  assert.equal(p.timeSec, 0);
  assert.equal(p.stepIndex, 0);
  assert.equal(p.detachedCount, 0);
  assert.equal(p.eventCount, 0);
  assert.equal(p.volumeError, 0);
  assert.ok(everyEquals(p.heightField, 1), 'all gel columns return to rest height');
  for (const field of [p.heightVelocity, p.laplacian, p.pressure, p.flowX, p.flowY, p.offsetX, p.offsetY, p.divergence, p.vorticity, p.mix]) {
    assert.ok(everyEquals(field, 0), 'velocity, flow, displacement, pressure and mix reset exactly');
  }
  assert.ok(everyEquals(p.shardAttached, 1), 'every Voronoi shard is attached again');
  assert.ok(everyMatches(p.shardX, p.crust.homeX));
  assert.ok(everyMatches(p.shardY, p.crust.homeY));
  assert.ok(everyEquals(p.shardScale, 1));
  for (const field of [p.shardVX, p.shardVY, p.shardAngle, p.shardAngularVelocity, p.shardStress]) {
    assert.ok(everyEquals(field, 0));
  }
  assert.ok(everyMatches(p.particleX, homeParticleX));
  assert.ok(everyMatches(p.particleY, homeParticleY));
  assert.ok(everyMatches(p.particleAngle, homeParticleAngle));
  for (const field of [p.particleVX, p.particleVY, p.particleAngularVelocity]) {
    assert.ok(everyEquals(field, 0));
  }

  // Controller input caches are also clear: a further step cannot resurrect the pinch.
  for (let i = 0; i < 8; i++) {
    controller.beforeStep(dt);
    p.step(dt);
  }
  assert.ok(p.getMaxHeightDeviation() < 1e-6);
  assert.ok(p.getMaxOffset() < 1e-6);
  assert.ok(Math.abs(p.volumeError) < 1e-6);
  assert.equal(p.detachedCount, 0);
  assert.ok(p.getMaxWallPenetration() <= 0);
});

test('downgrade migration resamples gel, keeps detached shards, particles and the active touch', () => {
  const manifest = loadManifest('salted_egg_lava');
  const high = new PhysicsController(manifest, 'high');
  const medium = new PhysicsController(manifest, 'medium');
  const from = high.physics;
  const to = medium.physics;
  const dt = 1 / 60;
  high.applySingle('start', -0.35, 0.05, 0, 0);
  for (let i = 0; i < 150; i++) {
    high.applySingle('move', -0.35 + Math.sin(i * 0.09) * 0.42, 0.05 + Math.cos(i * 0.07) * 0.24, Math.cos(i * 0.09) * 1.9, -Math.sin(i * 0.07) * 1.4);
    high.beforeStep(dt);
    from.step(dt);
  }
  assert.ok(from.detachedCount > 0);
  assert.equal(from.shardCount, to.shardCount);
  assert.equal(to.stepIndex, 0);

  medium.adoptFrom(high);
  assert.equal(to.stepIndex, from.stepIndex);
  assert.equal(to.detachedCount, from.detachedCount);
  assert.equal(to.timeSec, from.timeSec);
  assert.ok(to.getMaxHeightDeviation() > 0.05, 'bilinear resample retains the dent/bulge');
  assert.ok(to.getMaxOffset() > 0.002, 'bilinear resample retains in-plane gel displacement');
  assert.ok(everyEquals(to.shardAttached, 1) === false, 'already detached shards stay detached');
  assert.ok(everyMatches(to.particleX, from.particleX.subarray(0, to.particleCount)));
  assert.ok(everyMatches(to.particleY, from.particleY.subarray(0, to.particleCount)));
  let mixed = false;
  for (let i = 0; i < to.mix.length; i++) if (to.mix[i]! > 1e-4) mixed = true;
  assert.ok(mixed, 'resampled dye remains mixed');

  // The finger was still down on the high tier. Its copied state keeps denting the medium grid.
  const beforeCenter = to.heightField[18 * to.nx + 18]!;
  medium.beforeStep(dt);
  to.step(dt);
  assert.ok(to.heightField[18 * to.nx + 18]! < 0.98, 'active single-finger pressure survives the swap');
  assert.ok(beforeCenter < 1);
  assert.equal(to.detachedCount >= from.detachedCount, true);
  assert.ok(Math.abs(to.volumeError) < 1e-5);
  for (let i = 0; i < 8; i++) {
    medium.beforeStep(dt);
    to.step(dt);
  }
  assert.equal(to.stepIndex, from.stepIndex + 9);
  assert.ok(Math.abs(to.volumeError) < 1e-5);
  assert.ok(to.getMaxWallPenetration() <= 0.001);
  for (const field of [to.heightField, to.offsetX, to.offsetY, to.mix, to.particleX, to.particleY, to.shardX, to.shardY]) {
    for (let i = 0; i < field.length; i++) assert.ok(Number.isFinite(field[i]), 'migrated state stays finite');
  }
});

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { SquishPhysics, SHARD_EVENT_CAPACITY, type ShardDetachedEvent, type SquishPhysicsOptions } from '@squish-craft/physics-core';

const DT = 1 / 60;
const salted: SquishPhysicsOptions = {
  width: 1.9,
  height: 1.52,
  columns: 48,
  rows: 36,
  hasCrust: true,
  crustShardCount: 64,
  crustFractureThreshold: 0.38,
  viscosity: 0.22,
  elasticity: 0.15,
  reboundHalfLifeSec: 3.2,
  stretchCohesion: 0.35,
  colorMixRate: 0.65,
  particleCount: 110,
  particleRadius: 0.018,
  particleDrag: 0.84,
  seed: 1,
};

function make(overrides: Partial<SquishPhysicsOptions> = {}): SquishPhysics {
  return new SquishPhysics({ ...salted, ...overrides });
}

function centerIndex(p: SquishPhysics): number {
  return (p.ny >> 1) * p.nx + (p.nx >> 1);
}

function interiorMean(p: SquishPhysics): number {
  let sum = 0;
  let count = 0;
  for (let iy = 1; iy < p.ny - 1; iy++) {
    for (let ix = 1; ix < p.nx - 1; ix++) {
      sum += p.heightField[iy * p.nx + ix]!;
      count++;
    }
  }
  return sum / count;
}

function finiteState(p: SquishPhysics): boolean {
  for (const field of [p.heightField, p.heightVelocity, p.flowX, p.flowY, p.offsetX, p.offsetY, p.mix]) {
    for (let i = 0; i < field.length; i++) if (!Number.isFinite(field[i]!)) return false;
  }
  for (let i = 0; i < p.shardCount; i++) {
    if (![p.shardX[i]!, p.shardY[i]!, p.shardVX[i]!, p.shardVY[i]!, p.shardAngle[i]!, p.shardScale[i]!, p.shardStress[i]!].every(Number.isFinite)) return false;
  }
  for (let i = 0; i < p.particleCount; i++) {
    if (![p.particleX[i]!, p.particleY[i]!, p.particleVX[i]!, p.particleVY[i]!, p.particleAngle[i]!].every(Number.isFinite)) return false;
  }
  return true;
}

function lateralOffsetMoment(p: SquishPhysics): number {
  let moment = 0;
  for (let iy = 0; iy < p.ny; iy++) {
    for (let ix = 0; ix < p.nx; ix++) {
      const i = iy * p.nx + ix;
      moment += p.offsetX[i]! * (-p.halfW + ix * p.spacingX);
    }
  }
  return moment;
}

test('Voronoi crust tessellates the rounded bag, uses real particles and respects hasCrust', () => {
  const p = make();
  assert.equal(p.crust.count, 64);
  assert.equal(p.shardCount, 64);
  assert.ok(p.crust.vertexCount > 64 * 3);
  assert.ok(p.crust.triangles.length > 0 && p.crust.triangles.length % 3 === 0);
  let area = 0;
  let maxTriangle = 0;
  let maxVertexRadius = 0;
  for (let i = 0; i < 64; i++) {
    area += p.crust.area[i]!;
    assert.ok(p.crust.area[i]! > 0.005, 'every shell cell has non-zero area');
    maxVertexRadius = Math.max(maxVertexRadius, p.crust.maxRadius[i]!);
  }
  for (let i = 0; i < p.crust.triangles.length; i++) maxTriangle = Math.max(maxTriangle, p.crust.triangles[i]!);
  assert.ok(maxTriangle < p.crust.vertexCount);
  // Rounded box: 1.9*1.52 - (4-pi)*0.5624^2 ≈ 2.6165 local²; the inscribed polygon is slightly smaller.
  const footprint = 1.9 * 1.52 - (4 - Math.PI) * 0.5624 * 0.5624;
  assert.ok(area > footprint * 0.985 && area <= footprint + 1e-4, `Voronoi area ${area} should cover the bag footprint`);
  assert.ok(maxVertexRadius > 0.04 && maxVertexRadius < 0.3);
  assert.equal(p.particleCount, 110);
  assert.equal(p.particleX.length, 110);
  const view = new Float32Array(p.crust.vertexCount * 2);
  p.writeShardVertexPositions(view);
  for (let v = 0; v < p.crust.vertexCount; v++) {
    assert.ok(Number.isFinite(view[v * 2]!) && Number.isFinite(view[v * 2 + 1]!));
  }
  assert.ok(p.getMaxWallPenetration() <= 0);
  const noCrust = make({ hasCrust: false, crustShardCount: 64, particleCount: 0, particleRadius: 0.01 });
  assert.equal(noCrust.crust.count, 0);
  assert.equal(noCrust.shardCount, 0);
  assert.equal(noCrust.particleCount, 0);
  noCrust.setSinglePointer(0, 0, 1, 0, 0);
  for (let i = 0; i < 40; i++) noCrust.step(DT);
  assert.ok(noCrust.detachedCount === 0);
  assert.ok(noCrust.heightField[centerIndex(noCrust)]! < 0.6);
});

test('an untouched bag is at rest, conserves volume and emits no events', () => {
  for (const hasCrust of [true, false]) {
    const p = make({ hasCrust });
    for (let i = 0; i < 180; i++) p.step(DT);
    assert.ok(p.getMaxHeightDeviation() < 1e-4);
    assert.ok(Math.abs(p.volumeError) < 1e-7);
    assert.ok(p.getMaxOffset() < 1e-4);
    assert.equal(p.detachedCount, 0);
    assert.equal(p.eventCount, 0);
    assert.ok(p.getMaxWallPenetration() <= 0);
    assert.ok(finiteState(p));
  }
});

test('single-finger pressure dents the contact, bulges a surrounding ring and conserves volume every frame', () => {
  const p = make();
  const center = centerIndex(p);
  const startParticles = Array.from(p.particleX);
  p.setSinglePointer(0, 0, 1, 0, 0);
  let bulge = 0;
  for (let f = 0; f < 12; f++) {
    p.step(DT);
    assert.ok(Math.abs(interiorMean(p) - 1) < 2e-6, 'interior mean thickness stays exactly normalised');
    assert.ok(Math.abs(p.volumeError) < 2e-6);
  }
  for (let iy = 1; iy < p.ny - 1; iy++) {
    for (let ix = 1; ix < p.nx - 1; ix++) {
      const dx = (ix - (p.nx >> 1)) * p.spacingX;
      const dy = (iy - (p.ny >> 1)) * p.spacingY;
      const r = Math.hypot(dx, dy);
      if (r > 0.3 && r < 0.8) bulge = Math.max(bulge, p.heightField[iy * p.nx + ix]!);
    }
  }
  assert.ok(p.heightField[center]! < 0.65, 'real height dent at the finger');
  assert.ok(bulge > 1.025, 'displaced volume lifts the surrounding membrane');
  assert.ok(p.getMaxHeightDeviation() > 0.45);
  assert.ok(p.mix[center]! > 0.03, 'kneading drives the colour-mix field');
  assert.ok(Math.max(...Array.from(p.particleVX, Math.abs)) > 0.005);
  p.clearSinglePointer();
  for (let f = 0; f < 360; f++) p.step(DT);
  assert.ok(Math.abs(p.heightField[center]! - 1) < 0.12, 'viscoelastic rebound returns toward rest');
  assert.ok(finiteState(p));
});

test('drag injects directional flow, carries dye and moves particles; releasing lets the flow relax', () => {
  const p = make();
  const startX = Array.from(p.particleX);
  const startY = Array.from(p.particleY);
  let peakFlow = 0;
  for (let f = 0; f < 45; f++) {
    p.setSinglePointer(-0.25 + f * 0.012, 0, 1, 1.2, 0);
    p.step(DT);
    peakFlow = Math.max(peakFlow, ...Array.from(p.flowX, Math.abs), ...Array.from(p.flowY, Math.abs));
    assert.ok(Math.abs(interiorMean(p) - 1) < 2e-6);
  }
  assert.ok(peakFlow > 0.15);
  assert.ok(p.getMaxOffset() > 0.03);
  assert.ok(Math.max(...p.mix) > 0.2);
  let particleTravel = 0;
  for (let i = 0; i < p.particleCount; i++) particleTravel += Math.hypot(p.particleX[i]! - startX[i]!, p.particleY[i]! - startY[i]!);
  particleTravel /= p.particleCount;
  assert.ok(particleTravel > 0.001, `flow should visibly carry tracers (mean travel ${particleTravel})`);
  assert.ok(Math.max(...Array.from(p.particleVX, Math.abs)) > 0.02);
  p.clearSinglePointer();
  for (let f = 0; f < 600; f++) p.step(DT);
  let residualFlow = 0;
  for (let i = 0; i < p.nodeCount; i++) residualFlow = Math.max(residualFlow, Math.hypot(p.flowX[i]!, p.flowY[i]!));
  assert.ok(residualFlow < 0.08, `flow should relax after the drag (residual ${residualFlow})`);
  assert.ok(p.getMaxOffset() < 0.018);
  assert.ok(p.getMaxWallPenetration() <= 0.001);
});

test('pinch squeezes in-plane and bulges, stretch does the opposite, and both rebound on release', () => {
  const run = (direction: -1 | 1): { p: SquishPhysics; moment: number; offset: number; height: number } => {
    const p = make();
    for (let i = 0; i < 8; i++) {
      p.setPinch(0, 0, 0.7, 0, 0, 1, 0);
      p.step(DT);
    }
    for (let i = 0; i < 35; i++) {
      const distance = 0.7 + direction * 0.009 * (i + 1);
      p.setPinch(0, 0, distance, direction * 0.4, 0, 1, 0);
      p.step(DT);
      assert.ok(Math.abs(p.volumeError) < 2e-6);
    }
    return { p, moment: lateralOffsetMoment(p), offset: p.getMaxOffset(), height: p.heightField[centerIndex(p)]! };
  };
  const squeeze = run(-1);
  const stretch = run(1);
  assert.ok(squeeze.height > 1.08, `squeeze center height ${squeeze.height}`);
  assert.ok(stretch.height < 0.93, `stretch center height ${stretch.height}`);
  assert.ok(squeeze.offset > 0.012 && stretch.offset > 0.012);
  assert.ok(squeeze.moment < -0.1, `squeeze draws both sides inward (${squeeze.moment})`);
  assert.ok(stretch.moment > 0.1, `stretch pulls both sides outward (${stretch.moment})`);
  assert.ok(Math.abs(squeeze.height - stretch.height) > 0.25);
  for (const r of [squeeze, stretch]) {
    r.p.clearPinch();
    for (let i = 0; i < 420; i++) r.p.step(DT);
    assert.ok(r.p.getMaxOffset() < r.offset * 0.45, 'cohesive flow returns toward rest');
    assert.ok(Math.abs(r.p.heightField[centerIndex(r.p)]! - 1) < Math.abs(r.height - 1) * 0.6);
    assert.ok(r.p.getMaxWallPenetration() <= 0);
    assert.ok(finiteState(r.p));
  }
});

test('pinch rotation advects a tangential flow and produces torque without NaNs', () => {
  const p = make();
  for (let i = 0; i < 8; i++) {
    p.setPinch(0, 0, 0.7, 0, 0, 1, 0);
    p.step(DT);
  }
  let peakTorque = -Infinity;
  for (let f = 0; f < 36; f++) {
    p.setPinch(0, 0, 0.7, 0, 0.025, 1, 0);
    p.step(DT);
    let torque = 0;
    for (let iy = 0; iy < p.ny; iy++) {
      for (let ix = 0; ix < p.nx; ix++) {
        const i = iy * p.nx + ix;
        const x = -p.halfW + ix * p.spacingX;
        const y = -p.halfH + iy * p.spacingY;
        torque += x * p.flowY[i]! - y * p.flowX[i]!;
      }
    }
    peakTorque = Math.max(peakTorque, torque);
  }
  assert.ok(totalAbsolute(p.offsetX) + totalAbsolute(p.offsetY) > 0.2);
  assert.ok(peakTorque > 0.05, `counter-clockwise twist should inject positive angular momentum, got ${peakTorque}`);
  assert.ok(p.getMaxWallPenetration() <= 0);
  assert.ok(finiteState(p));
});

function totalAbsolute(field: Float32Array): number {
  let s = 0;
  for (let i = 0; i < field.length; i++) s += Math.abs(field[i]!);
  return s;
}

test('crust shards detach sparsely at their material threshold and emit reusable preallocated events', () => {
  const p = make();
  const reusable = p.events[0];
  p.setSinglePointer(0, 0, 1, 0, 0);
  for (let i = 0; i < 24; i++) p.step(DT);
  assert.ok(p.detachedCount >= 1, 'firm sustained pressure fractures at least one shard');
  assert.ok(p.detachedCount < 16, `fracture should be sparse, not the entire shell (${p.detachedCount}/64)`);
  assert.equal(p.eventCount, p.detachedCount);
  const received: ShardDetachedEvent[] = [];
  const drained = p.drainEvents((event) => received.push({ ...event }));
  assert.equal(drained, p.detachedCount);
  assert.equal(p.eventCount, 0);
  assert.equal(p.drainEvents(() => assert.fail('queue must be empty after draining')), 0);
  for (const e of received) {
    assert.equal(e.type, 'shard_detached');
    assert.ok(e.step >= 1 && e.step <= p.stepIndex);
    assert.ok(e.timeSec > 0 && e.timeSec <= p.timeSec);
    assert.ok(e.stress >= 0.38, `event stress ${e.stress} must meet the configured threshold`);
    assert.ok(e.stress <= 1 + 1e-6);
    assert.ok(Number.isFinite(e.x) && Number.isFinite(e.y) && Number.isFinite(e.vx) && Number.isFinite(e.vy));
    assert.equal(p.shardAttached[e.shardId], 0);
  }
  assert.equal(p.shardAttached.reduce((a, b) => a + b, 0), 64 - p.detachedCount);
  p.reset();
  p.setSinglePointer(0, 0, 1, 0, 0);
  for (let i = 0; i < 24; i++) p.step(DT);
  assert.ok(p.eventCount > 0);
  assert.equal(p.events[0], reusable, 'event ring reuses the same objects');
  p.reset();
  assert.equal(p.eventCount, 0);
});

test('fracture threshold is monotone and high-strength crust survives the same press', () => {
  const countFor = (threshold: number): { count: number; minStress: number } => {
    const p = make({ crustFractureThreshold: threshold });
    p.setSinglePointer(0, 0, 1, 0, 0);
    for (let i = 0; i < 24; i++) p.step(DT);
    let minStress = Infinity;
    p.drainEvents((e) => {
      minStress = Math.min(minStress, e.stress);
    });
    return { count: p.detachedCount, minStress };
  };
  const soft = countFor(0.2);
  const salted = countFor(0.38);
  const hard = countFor(0.6);
  const stone = countFor(1);
  assert.ok(soft.count >= salted.count);
  assert.ok(salted.minStress >= 0.38);
  assert.ok(soft.minStress >= 0.2);
  assert.equal(hard.count, 0);
  assert.equal(stone.count, 0);
  const maxEvents = make({ crustFractureThreshold: 0.01, seed: 7 });
  maxEvents.setSinglePointer(0, 0, 1, 0, 0);
  for (let i = 0; i < 96; i++) maxEvents.step(DT);
  assert.ok(maxEvents.detachedCount <= 64);
  assert.equal(maxEvents.eventCount, Math.min(SHARD_EVENT_CAPACITY, maxEvents.detachedCount));
  let seen = 0;
  maxEvents.drainEvents((e) => {
    assert.ok(e.stress >= 0.01);
    seen++;
  });
  assert.equal(seen, maxEvents.detachedCount);
  assert.ok(seen > 8 && seen <= SHARD_EVENT_CAPACITY);
  assert.equal(maxEvents.eventCount, 0);
});

test('detached crust is advected by the flow with rotation and remains strictly inside the bag SDF', () => {
  const p = make();
  p.setSinglePointer(0, 0, 1, 0, 0);
  for (let i = 0; i < 24; i++) p.step(DT);
  const detached: number[] = [];
  for (let i = 0; i < p.shardCount; i++) if (p.shardAttached[i] === 0) detached.push(i);
  assert.ok(detached.length >= 1);
  const before = detached.map((id) => ({ x: p.shardX[id]!, y: p.shardY[id]!, angle: p.shardAngle[id]! }));
  p.drainEvents(() => {});
  p.clearSinglePointer();
  for (let i = 0; i < 40; i++) {
    p.setSinglePointer(-0.38 + i * 0.018, 0, 1, 0.9, 0);
    p.step(DT);
    assert.ok(p.getMaxWallPenetration() <= 0.001, 'no wall penetration during advection');
  }
  for (let k = 0; k < detached.length; k++) {
    const id = detached[k]!;
    const drift = Math.hypot(p.shardX[id]! - before[k]!.x, p.shardY[id]! - before[k]!.y);
    assert.ok(drift > 0.012, `shard ${id} should visibly ride the flow (drift ${drift})`);
    assert.ok(Math.abs(p.shardAngle[id]! - before[k]!.angle) > 0.005, 'flow vorticity rotates the shard');
    assert.ok(p.shardScale[id]! < 1 && p.shardScale[id]! >= 0.9, 'detached membrane relaxes slightly');
  }
  const view = new Float32Array(p.crust.vertexCount * 2);
  p.writeShardVertexPositions(view);
  for (let v = 0; v < p.crust.vertexCount; v++) {
    assert.ok(Number.isFinite(view[v * 2]!) && Number.isFinite(view[v * 2 + 1]!));
  }
});

test('long violent kneading stays finite, volume-safe and wall-safe for shards and all particles', () => {
  const p = make();
  p.setSinglePointer(0, 0, 1, 0, 0);
  for (let i = 0; i < 24; i++) p.step(DT);
  let worstWall = -Infinity;
  let maxFlow = 0;
  for (let i = 0; i < 1200; i++) {
    const t = i / 60;
    if (i % 100 < 70) {
      p.setSinglePointer(0.78 * Math.sin(t * 7), 0.55 * Math.cos(t * 5.3), 1, 3 * Math.cos(t * 7), -3 * Math.sin(t * 5.3));
    } else {
      p.setSinglePointer(-0.5 * Math.cos(t * 3), 0.4 * Math.sin(t * 4), 0.8, -2 * Math.sin(t * 3), 2.4 * Math.cos(t * 4));
    }
    p.step(DT);
    if (i % 8 === 0) worstWall = Math.max(worstWall, p.getMaxWallPenetration());
    if (i % 40 === 0) {
      assert.ok(finiteState(p));
      assert.ok(Math.abs(p.volumeError) < 2e-6);
    }
    if (i % 17 === 0) p.drainEvents(() => {});
    maxFlow = Math.max(maxFlow, p.getMaxOffset());
  }
  assert.ok(worstWall <= 0.001, `worst signed penetration ${worstWall} must stay inside the bag`);
  assert.ok(maxFlow <= p.maxOffset + 0.004, 'in-plane displacement is bounded');
  assert.ok(p.detachedCount > 8, 'violent play exfoliates crust over time');
  assert.ok(p.detachedCount <= 64);
  assert.ok(p.getMaxHeightDeviation() < 1.1);
  assert.ok(finiteState(p));
  assert.ok(Math.abs(interiorMean(p) - 1) < 2e-6);
  p.reset();
  assert.equal(p.detachedCount, 0);
  assert.equal(p.stepIndex, 0);
  assert.equal(p.timeSec, 0);
  assert.equal(p.getMaxHeightDeviation(), 0);
  assert.equal(p.getMaxOffset(), 0);
  assert.equal(p.eventCount, 0);
  assert.ok(p.getMaxWallPenetration() <= 0);
  for (let i = 0; i < p.nodeCount; i++) assert.equal(p.mix[i], 0);
  for (let i = 0; i < p.shardCount; i++) assert.equal(p.shardAttached[i], 1);
});

test('invalid dt is ignored and a large frame delta is clamped to a stable 30 Hz step', () => {
  const p = make();
  p.step(Number.NaN);
  p.step(-1);
  p.step(0);
  assert.equal(p.stepIndex, 0);
  p.setSinglePointer(0, 0, 1, 0, 0);
  p.step(5);
  assert.ok(Math.abs(p.timeSec - 1 / 30) < 1e-12);
  assert.ok(finiteState(p));
  assert.ok(Math.abs(p.volumeError) < 2e-6);
});

test('simulation step stays allocation-light after warm-up (no per-frame object or array churn)', () => {
  const p = make();
  const noop = (): void => {};
  for (let i = 0; i < 400; i++) {
    p.setSinglePointer(0.2 * Math.sin(i * 0.12), 0.1 * Math.sin(i * 0.08), 1, 0.5 * Math.cos(i * 0.12), 0.3 * Math.cos(i * 0.08));
    p.step(DT);
    p.drainEvents(noop);
  }
  const gc = (globalThis as { gc?: () => void }).gc;
  if (typeof gc !== 'function') return;
  gc();
  const before = process.memoryUsage().heapUsed;
  for (let i = 0; i < 3000; i++) {
    p.setSinglePointer(0.2 * Math.sin(i * 0.12), 0.1 * Math.sin(i * 0.08), 1, 0.5 * Math.cos(i * 0.12), 0.3 * Math.cos(i * 0.08));
    p.step(DT);
    p.drainEvents(noop);
  }
  gc();
  const after = process.memoryUsage().heapUsed;
  const growth = after - before;
  assert.ok(growth < 64 * 1024, `heap grew by ${growth} bytes across 3000 steps; expected no retained per-frame allocations`);
  assert.ok(finiteState(p));
});

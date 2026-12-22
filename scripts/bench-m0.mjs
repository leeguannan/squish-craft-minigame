#!/usr/bin/env node
/** Hot-path probe: gesture dispatch plus the M1 48×48 soft-body step. */
import { performance } from 'node:perf_hooks';
import { GestureDispatcher, SquishPhysics } from '@squish-craft/physics-core';

const dispatcher = new GestureDispatcher();
const first = { pointerId: 1, phase: 'down', x: 160, y: 470, timeMs: 0 };
const second = { pointerId: 2, phase: 'down', x: 270, y: 470, timeMs: 0 };
const count = 2_000_000;

for (let i = 0; i < 200_000; i++) {
  first.phase = 'move';
  first.x = 170 + Math.sin(i * 0.01) * 30;
  first.y = 480 + Math.cos(i * 0.01) * 20;
  first.timeMs = i * 8;
  dispatcher.handle(first);
}
dispatcher.reset();
first.phase = 'down';
second.phase = 'down';
first.x = 160; first.y = 470; first.timeMs = 0;
second.x = 270; second.y = 470; second.timeMs = 0;
dispatcher.handle(first);
dispatcher.handle(second);
let singleStarted = performance.now();
for (let i = 0; i < count; i++) {
  first.phase = 'move';
  first.x = 170 + Math.sin(i * 0.01) * 30;
  first.y = 480 + Math.cos(i * 0.01) * 20;
  first.timeMs = i * 8;
  dispatcher.handle(first);
}
const singleElapsedMs = performance.now() - singleStarted;
const singleNsPerEvent = (singleElapsedMs * 1e6) / count;

dispatcher.reset();
first.phase = 'down';
second.phase = 'down';
first.x = 160; first.y = 470; first.timeMs = 0;
second.x = 270; second.y = 470; second.timeMs = 0;
dispatcher.handle(first);
dispatcher.handle(second);
singleStarted = performance.now();
for (let i = 0; i < count; i++) {
  first.phase = 'move';
  first.x = 170 + Math.sin(i * 0.01) * 20;
  first.y = 480 + Math.cos(i * 0.01) * 12;
  first.timeMs = i * 8;
  dispatcher.handle(first);
  second.phase = 'move';
  second.x = 270 - Math.sin(i * 0.01) * 20;
  second.y = 480 - Math.cos(i * 0.01) * 12;
  second.timeMs = i * 8;
  dispatcher.handle(second);
}
const pinchElapsedMs = performance.now() - singleStarted;
const pinchNsPerPair = (pinchElapsedMs * 1e6) / count;

const physics = new SquishPhysics({
  width: 1.9, height: 1.52, columns: 48, rows: 48,
  hasCrust: true, crustShardCount: 64, crustFractureThreshold: 0.38,
  viscosity: 0.22, elasticity: 0.15, reboundHalfLifeSec: 3.2,
  stretchCohesion: 0.35, colorMixRate: 0.65,
  particleCount: 110, particleRadius: 0.0225, particleDrag: 0.84,
});
const warmupSteps = 180;
for (let i = 0; i < warmupSteps; i++) {
  physics.setSinglePointer(-0.35 + Math.sin(i * 0.035) * 0.45, 0.05 + Math.cos(i * 0.027) * 0.25, 1, Math.cos(i * 0.035) * 1.4, -Math.sin(i * 0.027) * 0.9);
  physics.step(1 / 60);
}
const stepIterations = 1200;
const stepSamples = new Float64Array(stepIterations);
let stepTotalMs = 0;
for (let i = 0; i < stepIterations; i++) {
  physics.setSinglePointer(-0.35 + Math.sin(i * 0.035) * 0.45, 0.05 + Math.cos(i * 0.027) * 0.25, 1, Math.cos(i * 0.035) * 1.4, -Math.sin(i * 0.027) * 0.9);
  const started = performance.now();
  physics.step(1 / 60);
  const elapsed = performance.now() - started;
  stepSamples[i] = elapsed;
  stepTotalMs += elapsed;
}
const sortedStepSamples = Array.from(stepSamples).sort((a, b) => a - b);
const avgMsPerStep = stepTotalMs / stepIterations;
const p95MsPerStep = sortedStepSamples[Math.floor(stepIterations * 0.95)];
const maxMsPerStep = sortedStepSamples[stepIterations - 1];

process.stdout.write(`${JSON.stringify({
  runtime: `Node ${process.version} ${process.platform}/${process.arch}`,
  gestureDispatch: {
    singleMove: { iterations: count, elapsedMs: singleElapsedMs, nsPerEvent: singleNsPerEvent, eventsPerFrame16_67ms: 16_666_667 / singleNsPerEvent },
    pinchMove: { iterations: count, elapsedMs: pinchElapsedMs, nsPerPointerEvent: pinchNsPerPair / 2, nsPerPair: pinchNsPerPair },
  },
  physicsStep: {
    grid: '48×48 + 64 Voronoi shards + 110 particles',
    scenario: 'continuous single-finger drag with pressure 1.0, dt=1/60 s',
    warmupSteps, iterations: stepIterations,
    totalMs: stepTotalMs, avgMsPerStep, p95MsPerStep, maxMsPerStep, minMsPerStep: sortedStepSamples[0],
    shareOf60FpsBudgetPercent: avgMsPerStep / (1000 / 60) * 100,
    volumeError: physics.volumeError, detachedShards: physics.detachedCount,
    finalStep: physics.stepIndex,
  },
}, null, 2)}\n`);

#!/usr/bin/env node
/** M0 hot-path probe. Gesture dispatch is measured; physics.step belongs to M1. */
import { performance } from 'node:perf_hooks';
import { GestureDispatcher } from '@squish-craft/physics-core';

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

process.stdout.write(`${JSON.stringify({
  runtime: `Node ${process.version} ${process.platform}/${process.arch}`,
  gestureDispatch: {
    singleMove: { iterations: count, elapsedMs: singleElapsedMs, nsPerEvent: singleNsPerEvent, eventsPerFrame16_67ms: 16_666_667 / singleNsPerEvent },
    pinchMove: { iterations: count, elapsedMs: pinchElapsedMs, nsPerPointerEvent: pinchNsPerPair / 2, nsPerPair: pinchNsPerPair },
  },
  physicsStep: 'N/A in M0: the soft-body solver and physics.step(dt) arrive with the physics milestone',
}, null, 2)}\n`);

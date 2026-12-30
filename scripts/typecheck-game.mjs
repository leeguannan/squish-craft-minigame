#!/usr/bin/env node
import { spawnSync } from 'node:child_process';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const tsc = join(root, 'node_modules/typescript/bin/tsc');
const projects = [
  'packages/sku-schema/tsconfig.json',
  'packages/physics-core/tsconfig.json',
  'packages/audio-synth/tsconfig.json',
  'packages/game-state/tsconfig.json',
  'packages/platform-adapters/tsconfig.json',
  'apps/minigame/tsconfig.json',
];

for (const project of projects) {
  console.log(`[typecheck] ${project}`);
  const result = spawnSync(process.execPath, [tsc, '--noEmit', '-p', join(root, project)], {
    cwd: root,
    stdio: 'inherit',
  });
  if (result.status !== 0) process.exit(result.status ?? 1);
}
console.log(`[typecheck] ${projects.length} projects passed with zero diagnostics`);

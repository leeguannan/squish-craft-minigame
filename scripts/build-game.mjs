#!/usr/bin/env node
import { build as esbuild } from 'esbuild';
import { cp, mkdir, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const target = process.argv[2] ?? process.env.TARGET_PLATFORM ?? 'web';
const MAIN_PACKAGE_LIMIT_BYTES = 2.8 * 1024 * 1024;
const SKU_BUDGET_LIMIT_KB = 350;

if (target !== 'web' && target !== 'wx') {
  console.error(`Unknown TARGET_PLATFORM "${target}". Expected "web" or "wx".`);
  process.exit(1);
}

async function listFiles(directory) {
  const entries = await readdir(directory, { withFileTypes: true });
  const files = [];
  for (const entry of entries) {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) files.push(...(await listFiles(path)));
    else if (entry.isFile()) files.push(path);
  }
  return files.sort();
}

async function measure(files) {
  let rawBytes = 0;
  let gzipBytes = 0;
  const details = [];
  for (const file of files) {
    const content = await readFile(file);
    const gz = gzipSync(content, { level: 9 }).byteLength;
    rawBytes += content.byteLength;
    gzipBytes += gz;
    details.push({
      file: relative(root, file),
      rawBytes: content.byteLength,
      gzipBytes: gz,
    });
  }
  return { rawBytes, gzipBytes, files: details };
}

function formatKb(bytes) {
  return `${(bytes / 1024).toFixed(2)} KB`;
}

async function assertMainBudget(measurement, label) {
  if (measurement.rawBytes > MAIN_PACKAGE_LIMIT_BYTES) {
    throw new Error(
      `${label} main package is ${formatKb(measurement.rawBytes)}, above 2.8 MB (${MAIN_PACKAGE_LIMIT_BYTES} bytes)`,
    );
  }
  if (measurement.gzipBytes > MAIN_PACKAGE_LIMIT_BYTES) {
    throw new Error(`${label} compressed main package exceeds 2.8 MB`);
  }
}

async function buildWeb() {
  const { build: viteBuild } = await import('vite');
  await viteBuild({
    configFile: join(root, 'apps/minigame/vite.config.ts'),
    logLevel: 'info',
  });
  const outDir = join(root, 'dist/web');
  const files = await listFiles(outDir);
  const total = await measure(files);
  await assertMainBudget(total, 'Web');
  const gameJs = files.find((file) => file.endsWith('/game.js'));
  if (!gameJs) throw new Error('Web build did not emit game.js');
  const code = await readFile(gameJs, 'utf8');
  if (code.includes('createInnerAudioContext') || code.includes('WeChatBridge')) {
    throw new Error('Web target leaked WeChat adapter code; check TARGET_PLATFORM tree-shaking');
  }
  const report = {
    target: 'web',
    generatedAt: new Date().toISOString(),
    outDir: relative(root, outDir),
    mainPackage: total,
    treeShaking: { wechatAdapterPresent: false },
  };
  const reportDir = join(root, 'dist/_reports');
  await mkdir(reportDir, { recursive: true });
  await writeFile(join(reportDir, 'build-web.json'), `${JSON.stringify(report, null, 2)}\n`);
  console.log(`[build:web] main package raw ${formatKb(total.rawBytes)} (${total.rawBytes} bytes), per-file gzip sum ${formatKb(total.gzipBytes)}; budget 2.80 MB OK`);
}

async function buildWx() {
  const outDir = join(root, 'dist/wx');
  await rm(outDir, { recursive: true, force: true });
  await mkdir(outDir, { recursive: true });

  const result = await esbuild({
    entryPoints: [join(root, 'apps/minigame/src/entries/wx.ts')],
    outfile: join(outDir, 'game.js'),
    bundle: true,
    platform: 'neutral',
    format: 'iife',
    target: ['es2019'],
    minify: true,
    treeShaking: true,
    conditions: ['squish-wx'],
    legalComments: 'none',
    charset: 'utf8',
    logLevel: 'info',
    define: {
      __TARGET_PLATFORM__: '"wx"',
      'process.env.NODE_ENV': '"production"',
    },
    metafile: true,
  });
  const code = await readFile(join(outDir, 'game.js'), 'utf8');
  if (!code.includes('createInnerAudioContext') || !code.includes('createCanvas')) {
    throw new Error('WeChat build is missing the wx adapter; check TARGET_PLATFORM selection');
  }
  if (code.includes('WebBridge') || code.includes('webkitAudioContext') || code.includes('pointerdown')) {
    throw new Error('WeChat build leaked the web adapter; check TARGET_PLATFORM tree-shaking');
  }

  const catalog = JSON.parse(await readFile(join(root, 'apps/minigame/assets/skus/catalog.json'), 'utf8'));
  const subpackages = [];
  const skuReport = [];
  for (const item of catalog.items) {
    const manifestPath = join(root, 'apps/minigame/assets', item.entry);
    const manifest = JSON.parse(await readFile(manifestPath, 'utf8'));
    if (manifest.bundleBudgetKb > SKU_BUDGET_LIMIT_KB) {
      throw new Error(`SKU ${manifest.id} declares ${manifest.bundleBudgetKb} KB, above ${SKU_BUDGET_LIMIT_KB} KB`);
    }
    if (item.placement === 'main') {
      skuReport.push({ id: manifest.id, placement: 'main', declaredBudgetKb: manifest.bundleBudgetKb });
      continue;
    }
    const destination = join(outDir, 'skus', manifest.id, 'manifest.json');
    await mkdir(dirname(destination), { recursive: true });
    await cp(manifestPath, destination);
    subpackages.push({ name: `sku_${manifest.id}`, root: `skus/${manifest.id}/` });
    skuReport.push({
      id: manifest.id,
      placement: 'subpackage',
      declaredBudgetKb: manifest.bundleBudgetKb,
      packagedBytes: (await stat(destination)).size,
    });
  }
  const mainSkuIds = catalog.items.filter((item) => item.placement === 'main').map((item) => item.id);
  if (mainSkuIds.length !== 2) {
    throw new Error(`Main package must carry exactly two free SKUs, found ${mainSkuIds.length}`);
  }

  const gameJson = {
    deviceOrientation: 'portrait',
    showStatusBar: false,
    networkTimeout: {
      request: 10000,
      connectSocket: 10000,
      uploadFile: 10000,
      downloadFile: 10000,
    },
    subpackages,
  };
  await writeFile(join(outDir, 'game.json'), `${JSON.stringify(gameJson, null, 2)}\n`);

  const allFiles = await listFiles(outDir);
  const mainFiles = allFiles.filter((file) => !relative(outDir, file).startsWith(`skus${process.platform === 'win32' ? '\\' : '/'}`));
  const main = await measure(mainFiles);
  await assertMainBudget(main, 'WeChat');
  const subpackageMeasurement = await measure(allFiles.filter((file) => !mainFiles.includes(file)));
  const report = {
    target: 'wx',
    generatedAt: new Date().toISOString(),
    outDir: relative(root, outDir),
    mainPackage: main,
    mainSkuIds,
    subpackages: {
      count: subpackages.length,
      total: subpackageMeasurement,
    },
    skuBudgets: skuReport,
    treeShaking: { webAdapterPresent: false, wxAdapterPresent: true },
  };
  const reportDir = join(root, 'dist/_reports');
  await mkdir(reportDir, { recursive: true });
  await writeFile(join(reportDir, 'build-wx.json'), `${JSON.stringify(report, null, 2)}\n`);
  await writeFile(join(reportDir, 'esbuild-wx-meta.json'), `${JSON.stringify(result.metafile, null, 2)}\n`);
  console.log(`[build:wx] main package raw ${formatKb(main.rawBytes)} (${main.rawBytes} bytes), per-file gzip sum ${formatKb(main.gzipBytes)}; budget 2.80 MB OK`);
  console.log(`[build:wx] ${subpackages.length} subpackage manifests; main SKUs: ${mainSkuIds.join(', ')}`);
}

if (target === 'web') await buildWeb();
else await buildWx();

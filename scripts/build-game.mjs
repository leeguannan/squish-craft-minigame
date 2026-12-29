#!/usr/bin/env node
import { build as esbuild } from 'esbuild';
import { cp, mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const target = process.argv[2] ?? process.env.TARGET_PLATFORM ?? 'web';
const MAIN_PACKAGE_LIMIT_BYTES = 2.8 * 1024 * 1024;
const SKU_BUDGET_LIMIT_KB = 350;
const SKU_BUDGET_LIMIT_BYTES = SKU_BUDGET_LIMIT_KB * 1024;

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

async function measureSkuPayloads(label) {
  const catalog = JSON.parse(await readFile(join(root, 'apps/minigame/assets/skus/catalog.json'), 'utf8'));
  const payloads = [];
  for (const item of catalog.items) {
    const manifestPath = join(root, 'apps/minigame/assets', item.entry);
    const content = await readFile(manifestPath);
    const manifest = JSON.parse(content.toString('utf8'));
    if (manifest.id !== item.id || manifest.bundleBudgetKb > SKU_BUDGET_LIMIT_KB) {
      throw new Error(`SKU ${item.id} manifest identity or declared budget is invalid`);
    }
    // M1 visuals are procedural. The only per-SKU resource shipped today is its manifest;
    // every byte of that payload, including its gzip form, must fit its declared envelope.
    const rawBytes = content.byteLength;
    const gzipBytes = gzipSync(content, { level: 9 }).byteLength;
    const declaredBudgetBytes = manifest.bundleBudgetKb * 1024;
    if (rawBytes > SKU_BUDGET_LIMIT_BYTES || gzipBytes > SKU_BUDGET_LIMIT_BYTES || rawBytes > declaredBudgetBytes || gzipBytes > declaredBudgetBytes) {
      throw new Error(`${label} SKU ${manifest.id} payload ${formatKb(rawBytes)} raw / ${formatKb(gzipBytes)} gzip exceeds budget ${manifest.bundleBudgetKb} KB (hard limit ${SKU_BUDGET_LIMIT_KB} KB)`);
    }
    payloads.push({
      id: manifest.id,
      placement: item.placement,
      declaredBudgetKb: manifest.bundleBudgetKb,
      payload: 'manifest.json + runtime-procedural visuals',
      rawBytes,
      gzipBytes,
      limitBytes: declaredBudgetBytes,
      withinBudget: true,
    });
  }
  return payloads;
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
  const skuBudgets = await measureSkuPayloads('Web');
  const report = {
    target: 'web',
    generatedAt: new Date().toISOString(),
    outDir: relative(root, outDir),
    mainPackage: total,
    treeShaking: { wechatAdapterPresent: false },
    skuBudgets,
    skuBudgetLimitKb: SKU_BUDGET_LIMIT_KB,
  };
  const reportDir = join(root, 'dist/_reports');
  await mkdir(reportDir, { recursive: true });
  await writeFile(join(reportDir, 'build-web.json'), `${JSON.stringify(report, null, 2)}\n`);
  console.log(`[build:web] main package raw ${formatKb(total.rawBytes)} (${total.rawBytes} bytes), per-file gzip sum ${formatKb(total.gzipBytes)}; budget 2.80 MB OK`);
  console.log(`[build:web] ${skuBudgets.length} SKU payloads within their declared budgets (hard limit ${SKU_BUDGET_LIMIT_KB} KB)`);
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
  const payloads = await measureSkuPayloads('WeChat');
  for (const item of catalog.items) {
    const manifestPath = join(root, 'apps/minigame/assets', item.entry);
    const manifest = JSON.parse(await readFile(manifestPath, 'utf8'));
    if (manifest.bundleBudgetKb > SKU_BUDGET_LIMIT_KB) {
      throw new Error(`SKU ${manifest.id} declares ${manifest.bundleBudgetKb} KB, above ${SKU_BUDGET_LIMIT_KB} KB`);
    }
    if (item.placement === 'main') {
      continue;
    }
    const destination = join(outDir, 'skus', manifest.id, 'manifest.json');
    await mkdir(dirname(destination), { recursive: true });
    await cp(manifestPath, destination);
    subpackages.push({ name: `sku_${manifest.id}`, root: `skus/${manifest.id}/` });
  }
  const skuReport = [];
  for (const item of catalog.items) {
    if (item.placement === 'main') {
      skuReport.push(payloads.find((payload) => payload.id === item.id));
      continue;
    }
    const packaged = await measure(await listFiles(join(outDir, 'skus', item.id)));
    const declaredKb = payloads.find((payload) => payload.id === item.id).declaredBudgetKb;
    const declaredBudgetBytes = declaredKb * 1024;
    if (packaged.rawBytes > SKU_BUDGET_LIMIT_BYTES || packaged.gzipBytes > SKU_BUDGET_LIMIT_BYTES || packaged.rawBytes > declaredBudgetBytes || packaged.gzipBytes > declaredBudgetBytes) {
      throw new Error(`WeChat SKU ${item.id} subpackage ${formatKb(packaged.rawBytes)} raw / ${formatKb(packaged.gzipBytes)} gzip exceeds budget ${declaredKb} KB`);
    }
    const measured = { ...payloads.find((payload) => payload.id === item.id), files: packaged.files, rawBytes: packaged.rawBytes, gzipBytes: packaged.gzipBytes };
    skuReport.push(measured);
    console.log(`[build:wx] SKU ${item.id} subpackage raw ${formatKb(packaged.rawBytes)}, gzip ${formatKb(packaged.gzipBytes)}; budget ${declaredKb} KB OK`);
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
    skuBudgetLimitKb: SKU_BUDGET_LIMIT_KB,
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

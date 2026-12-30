#!/usr/bin/env node
import { build as esbuild } from 'esbuild';
import { cp, mkdir, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const target = process.argv[2] ?? process.env.TARGET_PLATFORM ?? 'web';
// M4 budget (AGENTS.md + docs/02): internal main ≤ 2.8 MB under the 4 MB
// platform hard cap; one SKU subpackage ≤ 1.5 MB (1536 KB); main + all
// subpackages ≤ 30 MB free-hosting envelope. No remote JS download is allowed.
const MAIN_PACKAGE_LIMIT_BYTES = 2.8 * 1024 * 1024;
const OFFICIAL_PACKAGE_HARD_LIMIT_BYTES = 4 * 1024 * 1024;
const SKU_BUDGET_LIMIT_KB = 1536;
const SKU_BUDGET_LIMIT_BYTES = SKU_BUDGET_LIMIT_KB * 1024;
const TOTAL_PACKAGE_LIMIT_BYTES = 30 * 1024 * 1024;
const MINI_TARGETS = new Set(['wx', 'tt', 'harmony', 'xiaomi']);
const TARGETS = new Set(['web', ...MINI_TARGETS]);

if (!TARGETS.has(target)) {
  console.error(`Unknown TARGET_PLATFORM "${target}". Expected one of: web, wx, tt, harmony, xiaomi.`);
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
    details.push({ file: relative(root, file), rawBytes: content.byteLength, gzipBytes: gz });
  }
  return { rawBytes, gzipBytes, files: details };
}

function formatKb(bytes) {
  return `${(bytes / 1024).toFixed(2)} KB`;
}

async function assertMainBudget(measurement, label) {
  if (measurement.rawBytes > MAIN_PACKAGE_LIMIT_BYTES || measurement.gzipBytes > MAIN_PACKAGE_LIMIT_BYTES) {
    throw new Error(`${label} main package is ${formatKb(measurement.rawBytes)} raw / ${formatKb(measurement.gzipBytes)} gzip, above 2.8 MB`);
  }
}

async function assertTotalBudget(measurement, label) {
  if (measurement.rawBytes > TOTAL_PACKAGE_LIMIT_BYTES || measurement.gzipBytes > TOTAL_PACKAGE_LIMIT_BYTES) {
    throw new Error(`${label} total package (main + subpackages) is ${formatKb(measurement.rawBytes)} raw / ${formatKb(measurement.gzipBytes)} gzip, above 30 MB`);
  }
}

async function readCatalog() {
  return JSON.parse(await readFile(join(root, 'apps/minigame/assets/skus/catalog.json'), 'utf8'));
}

async function measureSkuPayloads(label) {
  const catalog = await readCatalog();
  const payloads = [];
  for (const item of catalog.items) {
    const manifestPath = join(root, 'apps/minigame/assets', item.entry);
    const content = await readFile(manifestPath);
    const manifest = JSON.parse(content.toString('utf8'));
    if (manifest.id !== item.id || manifest.bundleBudgetKb > SKU_BUDGET_LIMIT_KB) {
      throw new Error(`SKU ${item.id} manifest identity or declared budget is invalid`);
    }
    const rawBytes = content.byteLength;
    const gzipBytes = gzipSync(content, { level: 9 }).byteLength;
    const declaredBudgetBytes = manifest.bundleBudgetKb * 1024;
    if (rawBytes > SKU_BUDGET_LIMIT_BYTES || gzipBytes > SKU_BUDGET_LIMIT_BYTES || rawBytes > declaredBudgetBytes || gzipBytes > declaredBudgetBytes) {
      throw new Error(`${label} SKU ${manifest.id} payload ${formatKb(rawBytes)} raw exceeds budget ${manifest.bundleBudgetKb} KB`);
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
      files: [{ file: relative(root, manifestPath), rawBytes, gzipBytes }],
    });
  }
  return payloads;
}

async function copyCatalogTo(outDir) {
  const catalog = await readCatalog();
  for (const item of catalog.items) {
    const source = join(root, 'apps/minigame/assets', item.entry);
    const destination = join(outDir, 'skus', item.id, 'manifest.json');
    await mkdir(dirname(destination), { recursive: true });
    await cp(source, destination);
  }
  await cp(join(root, 'apps/minigame/assets/skus/catalog.json'), join(outDir, 'skus', 'catalog.json'));
}

async function writeReport(name, report) {
  const reportDir = join(root, 'dist/_reports');
  await mkdir(reportDir, { recursive: true });
  await writeFile(join(reportDir, name), `${JSON.stringify(report, null, 2)}\n`);
}

/**
 * Every native subpackage root must contain the entry file its host loads.
 * WeChat (reported on base library 3.18.3) and Douyin reject game.json when a
 * declared directory subpackage root has no game.js entry:
 *   未找到 ["subpackages"][i]["root"] 对应的 /skus/<id>/game.js 文件
 * Validate the exact table written to game.json so a packaging regression
 * can never produce an importable-looking but broken mini-game bundle.
 */
async function assertSubpackageEntryFiles(outDir, subpackages, label) {
  if (!Array.isArray(subpackages) || subpackages.length === 0) {
    throw new Error(`${label} game.json declares no subpackages`);
  }
  for (const entry of subpackages) {
    const root = typeof entry?.root === 'string' ? entry.root.replace(/^\/+|\/+$/g, '') : '';
    if (!root || root.includes('..')) {
      throw new Error(`${label} game.json has an invalid subpackage root: ${JSON.stringify(entry?.root)}`);
    }
    const entryPath = join(outDir, root, 'game.js');
    let info = null;
    try {
      info = await stat(entryPath);
    } catch {
      // reported below with the concrete path
    }
    if (!info || !info.isFile() || info.size <= 0) {
      throw new Error(`${label} game.json subpackage "${entry.name}" root "${entry.root}" is missing ${root}/game.js`);
    }
  }
}

async function buildWeb() {
  const { build: viteBuild } = await import('vite');
  await viteBuild({ configFile: join(root, 'apps/minigame/vite.config.ts'), logLevel: 'info' });
  const outDir = join(root, 'dist/web');
  await copyCatalogTo(outDir);
  const files = await listFiles(outDir);
  // On-demand SKU manifests live under skus/ and are excluded from the web main
  // shell budget, exactly like subpackages on the native mini-game targets.
  const mainFiles = files.filter((file) => !relative(outDir, file).startsWith('skus/'));
  const main = await measure(mainFiles);
  const total = await measure(files);
  await assertMainBudget(main, 'Web');
  const gameJs = files.find((file) => file.endsWith('/game.js'));
  if (!gameJs) throw new Error('Web build did not emit game.js');
  const code = await readFile(gameJs, 'utf8');
  if (code.includes('createInnerAudioContext') || code.includes('WeChatBridge')) {
    throw new Error('Web target leaked a native mini-game adapter; check TARGET_PLATFORM tree-shaking');
  }
  await assertTotalBudget(total, 'Web');
  const skuBudgets = await measureSkuPayloads('Web');
  const report = {
    target: 'web',
    generatedAt: new Date().toISOString(),
    outDir: relative(root, outDir),
    mainPackage: main,
    mainPackageLimitMb: 2.8,
    treeShaking: { wechatAdapterPresent: false },
    skuBudgets,
    skuBudgetLimitKb: SKU_BUDGET_LIMIT_KB,
    totalPackageLimitMb: 30,
    totalPackage: { rawBytes: total.rawBytes, gzipBytes: total.gzipBytes, withinBudget: true },
    officialMainPackageHardLimitMb: 4,
  };
  await writeReport('build-web.json', report);
  console.log(`[build:web] main package raw ${formatKb(main.rawBytes)} (${main.rawBytes} bytes), per-file gzip sum ${formatKb(main.gzipBytes)}; budget 2.80 MB OK; total raw ${formatKb(total.rawBytes)} ≤ 30 MB OK`);
  console.log(`[build:web] ${skuBudgets.length} SKU payloads copied to dist/web/skus and within budget (≤ ${SKU_BUDGET_LIMIT_KB} KB each)`);
}

async function buildMini(name, marker) {
  const outDir = join(root, 'dist', name);
  await rm(outDir, { recursive: true, force: true });
  await mkdir(outDir, { recursive: true });
  const result = await esbuild({
    entryPoints: [join(root, `apps/minigame/src/entries/${name}.ts`)],
    outfile: join(outDir, 'game.js'),
    bundle: true,
    platform: 'neutral',
    format: 'iife',
    target: ['es2019'],
    minify: true,
    treeShaking: true,
    conditions: [`squish-${name}`],
    legalComments: 'none',
    charset: 'utf8',
    logLevel: 'warning',
    define: {
      __TARGET_PLATFORM__: JSON.stringify(name),
      'process.env.NODE_ENV': '"production"',
    },
    metafile: true,
  });
  const code = await readFile(join(outDir, 'game.js'), 'utf8');
  if (!code.includes(marker)) {
    throw new Error(`${name} build is missing its adapter marker "${marker}"; check TARGET_PLATFORM selection`);
  }
  if (code.includes('WebBridge') || code.includes('webkitAudioContext') || code.includes('pointerdown')) {
    throw new Error(`${name} build leaked the web adapter; check TARGET_PLATFORM tree-shaking`);
  }

  const catalog = await readCatalog();
  const payloads = await measureSkuPayloads(name);
  const subpackages = [];
  const skuReport = [];
  for (const item of catalog.items) {
    const payload = payloads.find((candidate) => candidate.id === item.id);
    if (item.placement === 'main') {
      skuReport.push(payload);
      continue;
    }
    const source = join(root, 'apps/minigame/assets', item.entry);
    const destination = join(outDir, 'skus', item.id, 'manifest.json');
    await mkdir(dirname(destination), { recursive: true });
    await cp(source, destination);
    // WeChat/Douyin directory subpackages require an entry file at <root>/game.js.
    // It is intentionally empty (a single comment): all SKU logic stays in the
    // main bundle and switches data-driven after loadSubpackage() resolves.
    await writeFile(join(outDir, 'skus', item.id, 'game.js'), `// Subpackage entry for ${item.id}\n`, 'utf8');
    subpackages.push({ name: `sku_${item.id}`, root: `skus/${item.id}/` });
    const packaged = await measure(await listFiles(join(outDir, 'skus', item.id)));
    if (packaged.rawBytes > payload.limitBytes || packaged.gzipBytes > payload.limitBytes || packaged.rawBytes > SKU_BUDGET_LIMIT_BYTES) {
      throw new Error(`${name} SKU ${item.id} subpackage ${formatKb(packaged.rawBytes)} exceeds budget`);
    }
    skuReport.push({ ...payload, rawBytes: packaged.rawBytes, gzipBytes: packaged.gzipBytes, files: packaged.files });
  }
  const mainSkuIds = catalog.items.filter((item) => item.placement === 'main').map((item) => item.id);
  if (mainSkuIds.length !== 2) throw new Error(`Main package must carry exactly two free SKUs, found ${mainSkuIds.length}`);
  // WeChat's game.json uses `subpackages`; Douyin's official schema uses
  // camelCase `subPackages` for the same table. Harmony/Xiaomi keep the
  // existing lowercase field. The array itself is identical on every target.
  const subpackageField = name === 'tt' ? 'subPackages' : 'subpackages';
  const gameJson = {
    deviceOrientation: 'portrait',
    showStatusBar: false,
    networkTimeout: { request: 10000, connectSocket: 10000, uploadFile: 10000, downloadFile: 10000 },
    [subpackageField]: subpackages,
  };
  await writeFile(join(outDir, 'game.json'), `${JSON.stringify(gameJson, null, 2)}\n`);
  await assertSubpackageEntryFiles(outDir, gameJson[subpackageField], name);
  const allFiles = await listFiles(outDir);
  const skuPrefix = `skus${process.platform === 'win32' ? '\\' : '/'}`;
  const mainFiles = allFiles.filter((file) => !relative(outDir, file).startsWith(skuPrefix));
  const main = await measure(mainFiles);
  await assertMainBudget(main, name);
  const subpackageMeasurement = await measure(allFiles.filter((file) => !mainFiles.includes(file)));
  const totalPackage = {
    rawBytes: main.rawBytes + subpackageMeasurement.rawBytes,
    gzipBytes: main.gzipBytes + subpackageMeasurement.gzipBytes,
    withinBudget: true,
  };
  await assertTotalBudget(totalPackage, name);
  const report = {
    target: name,
    generatedAt: new Date().toISOString(),
    outDir: relative(root, outDir),
    mainPackage: main,
    mainSkuIds,
    subpackages: { count: subpackages.length, total: subpackageMeasurement },
    subpackageField,
    totalPackage,
    totalPackageLimitMb: 30,
    officialMainPackageHardLimitMb: 4,
    officialMainPackageHardLimitBytes: OFFICIAL_PACKAGE_HARD_LIMIT_BYTES,
    skuBudgets: skuReport,
    skuBudgetLimitKb: SKU_BUDGET_LIMIT_KB,
    treeShaking: { webAdapterPresent: false, nativeAdapterPresent: true },
  };
  await writeReport(`build-${name}.json`, report);
  await writeReport(`esbuild-${name}-meta.json`, result.metafile);
  console.log(`[build:${name}] main package raw ${formatKb(main.rawBytes)} (${main.rawBytes} bytes), gzip sum ${formatKb(main.gzipBytes)}; budget 2.80 MB OK; total package ${formatKb(totalPackage.rawBytes)} raw ≤ 30 MB OK`);
  console.log(`[build:${name}] ${subpackages.length} SKU subpackages within budget (≤ ${SKU_BUDGET_LIMIT_KB} KB each); main SKUs: ${mainSkuIds.join(', ')}`);
}

if (target === 'web') await buildWeb();
else if (target === 'wx') await buildMini('wx', 'createInnerAudioContext');
else if (target === 'tt') await buildMini('tt', 'getGameRecorderManager');
else if (target === 'harmony') await buildMini('harmony', 'loadSubpackage');
else await buildMini('xiaomi', 'loadSubpackage');

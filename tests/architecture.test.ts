import test from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const root = fileURLToPath(new URL('../', import.meta.url));
const purePackages = ['physics-core', 'sku-schema', 'audio-synth', 'game-state'] as const;
const hostGlobals = ['window', 'document', 'wx', 'tt', 'qg', 'three', 'requestAnimationFrame', 'HTMLCanvasElement', 'WebGLRenderingContext', 'WebGL2RenderingContext'] as const;

function sourceFiles(directory: string): string[] {
  const files: string[] = [];
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const full = path.join(directory, entry.name);
    if (entry.isDirectory()) files.push(...sourceFiles(full));
    else if (entry.isFile() && /\.(?:ts|mts|cts|js|mjs)$/.test(entry.name)) files.push(full);
  }
  return files.sort();
}

/** Remove comments while preserving line structure; source strings contain no URLs with //. */
function executableSource(file: string): string {
  return readFileSync(file, 'utf8')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/(^|[^:'"`])\/\/.*$/gm, '$1');
}

function importSpecifiers(code: string): string[] {
  const specifiers: string[] = [];
  const pattern = /(?:\bfrom\s*|\bimport\s*\(\s*|\bimport\s+|\brequire\s*\(\s*)['"]([^'"]+)['"]/g;
  for (const match of code.matchAll(pattern)) {
    if (match[1]) specifiers.push(match[1]);
  }
  return specifiers;
}

test('physics-core, sku-schema and audio-synth import only their own relative modules', () => {
  for (const pkg of purePackages) {
    const directory = path.join(root, 'packages', pkg, 'src');
    const files = sourceFiles(directory);
    assert.ok(files.length > 0, `${pkg} has source files`);
    for (const file of files) {
      const specifiers = importSpecifiers(executableSource(file));
      for (const specifier of specifiers) {
        assert.ok(specifier.startsWith('.'), `${path.relative(root, file)} imports host/third-party module "${specifier}"`);
      }
    }
    const pkgJson = JSON.parse(readFileSync(path.join(root, 'packages', pkg, 'package.json'), 'utf8')) as Record<string, any>;
    assert.deepEqual(Object.keys(pkgJson.dependencies ?? {}), [], `${pkg} declares runtime dependencies`);
  }
});

test('pure packages never touch three, DOM, wx/tt/qg or requestAnimationFrame globals', () => {
  for (const pkg of purePackages) {
    const files = sourceFiles(path.join(root, 'packages', pkg, 'src'));
    for (const file of files) {
      const code = executableSource(file);
      for (const identifier of hostGlobals) {
        const pattern = new RegExp(`\\b${identifier}\\b`);
        assert.equal(pattern.test(code), false, `${path.relative(root, file)} references forbidden host symbol "${identifier}"`);
      }
    }
  }
});

test('the audio-synth package is a pure contract and names no concrete host backend', () => {
  for (const file of sourceFiles(path.join(root, 'packages', 'audio-synth', 'src'))) {
    const code = executableSource(file);
    assert.equal(/\b(?:AudioContext|AudioWorkletNode|webkitAudioContext|createInnerAudioContext|createWebAudioContext|navigator)\b/.test(code), false, path.relative(root, file));
  }
});

test('business code in apps/minigame never calls a platform-private wx/tt/qg API', () => {
  const files = sourceFiles(path.join(root, 'apps', 'minigame', 'src'));
  assert.ok(files.length > 0);
  for (const file of files) {
    const code = executableSource(file);
    assert.equal(/\b(?:wx|tt|qg)\s*(?:\.|\[)/.test(code), false, `${path.relative(root, file)} performs direct host API access`);
    for (const specifier of importSpecifiers(code)) {
      assert.equal(/platform-adapters\/(?:src|wechat|web|entries)/.test(specifier), false, `${path.relative(root, file)} bypasses the adapter index: ${specifier}`);
    }
    assert.equal(/\b(?:new\s+(?:WeChatBridge|WxBridge|WebBrowserBridge|WebBridge))\b/.test(code), false, `${path.relative(root, file)} instantiates a concrete bridge`);
    assert.equal(/getGameRecorderManager|createRewardedVideoAd|createInnerAudioContext/.test(code), false, `${path.relative(root, file)} contains host-specific calls`);
  }
});

test('all platform-private APIs stay inside platform-adapters', () => {
  const files = sourceFiles(path.join(root, 'packages', 'platform-adapters', 'src'));
  const targets = files.map((file) => path.basename(file));
  assert.ok(targets.includes('wechat.ts'));
  assert.ok(targets.includes('web.ts'));
  assert.ok(targets.includes('bridge.ts'));
  const index = readFileSync(path.join(root, 'packages', 'platform-adapters', 'src', 'index.ts'), 'utf8');
  assert.equal(/from\s+['"]\.\/wechat['"]/.test(index), false, 'the generic index must not pull the WeChat adapter into web builds');
  const packageJson = JSON.parse(readFileSync(path.join(root, 'packages', 'platform-adapters', 'package.json'), 'utf8')) as Record<string, any>;
  assert.equal(packageJson.exports['./target']['squish-wx'], './src/entries/wx.ts');
  assert.equal(packageJson.exports['./target']['squish-tt'], './src/entries/tt.ts');
  assert.equal(packageJson.exports['./target']['squish-harmony'], './src/entries/harmony.ts');
  assert.equal(packageJson.exports['./target']['squish-xiaomi'], './src/entries/xiaomi.ts');
  assert.equal(packageJson.exports['./target'].default, './src/entries/web.ts');
});

test('only platform-adapters touches host storage, ads and subpackage APIs', () => {
  const businessDirs = [
    path.join(root, 'apps', 'minigame', 'src'),
    path.join(root, 'packages', 'game-state', 'src'),
    path.join(root, 'packages', 'physics-core', 'src'),
    path.join(root, 'packages', 'audio-synth', 'src'),
    path.join(root, 'packages', 'sku-schema', 'src'),
  ];
  for (const directory of businessDirs) {
    for (const file of sourceFiles(directory)) {
      const code = executableSource(file);
      assert.equal(/\b(?:localStorage|wx\.getStorage|tt\.getStorage|qg\.getStorage|navigator\.vibrate|createRewardedVideoAd|createInterstitialAd)\b/.test(code), false, `${path.relative(root, file)} bypasses the platform bridge`);
    }
  }
});

test('neither physics, rendering nor audio branches on a concrete SKU id', () => {
  const scanDirectories = [
    ...purePackages.map((pkg) => path.join(root, 'packages', pkg, 'src')),
    path.join(root, 'packages', 'platform-adapters', 'src'),
    path.join(root, 'apps', 'minigame', 'src', 'app'),
    path.join(root, 'apps', 'minigame', 'src', 'render'),
    path.join(root, 'apps', 'minigame', 'src', 'ui'),
  ];
  for (const directory of scanDirectories) {
    for (const file of sourceFiles(directory)) {
      const code = executableSource(file);
      assert.equal(/\bsku\.id\s*===|\bsku\.id\s*!==|\bswitch\s*\(\s*sku\.id\s*\)|\bif\s*\(\s*\w+\.id\s*===?\s*['"]/.test(code), false, `${path.relative(root, file)} hard-codes SKU behaviour`);
    }
  }
});

test('browser entries are separated and the main build ships no host bridge', () => {
  const web = readFileSync(path.join(root, 'apps/minigame/src/entries/web.ts'), 'utf8');
  const wx = executableSource(path.join(root, 'apps/minigame/src/entries/wx.ts'));
  assert.match(web, /createBridge/);
  assert.match(wx, /createBridge/);
  assert.equal(/\bwx\s*\./.test(wx), false);
  assert.equal(/\bwindow\b/.test(wx), false);
  assert.match(web, /DomDebugOverlay/);
  assert.equal(/DomDebugOverlay|document\./.test(wx), false);
  const entryFiles = readdirSync(path.join(root, 'apps/minigame/src/entries')).sort();
  assert.deepEqual(entryFiles, ['harmony.ts', 'tt.ts', 'web.ts', 'wx.ts', 'xiaomi.ts']);
});

#!/usr/bin/env node
/**
 * Real-browser acceptance probe for dist/web. Uses only Node built-ins:
 * a local static server, headless Chrome and the DevTools protocol.
 * CHROME_PATH may point at any recent Chrome/Chromium binary.
 */
import http from 'node:http';
import net from 'node:net';
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { dirname, extname, join, resolve, sep } from 'node:path';

const ROOT = resolve(import.meta.dirname, '..');
const WEB_ROOT = join(ROOT, 'dist', 'web');
const REPORT_DIR = join(ROOT, 'dist', '_reports');
const SCREENSHOT = join(REPORT_DIR, 'web-preview.png');
const PRESS_SCREENSHOT = join(REPORT_DIR, 'web-press.png');
const PINCH_SCREENSHOT = join(REPORT_DIR, 'web-pinch.png');
const RESET_SCREENSHOT = join(REPORT_DIR, 'web-reset.png');
const CLEAN_SCREENSHOT = join(REPORT_DIR, 'web-clean.png');
const CATALOG_SCREENSHOT = join(REPORT_DIR, 'web-catalog.png');
const DIALOG_SCREENSHOT = join(REPORT_DIR, 'web-unlock-dialog.png');
const UNLOCKED_SCREENSHOT = join(REPORT_DIR, 'web-unlocked.png');
const DIY_SCREENSHOT = join(REPORT_DIR, 'web-diy.png');
const SOFT_SCREENSHOT = join(REPORT_DIR, 'web-soft.png');
const MIX_SCREENSHOT = join(REPORT_DIR, 'web-mixin.png');
const MOCHI_SCREENSHOT = join(REPORT_DIR, 'web-mochi.png');
const BRICK_SCREENSHOT = join(REPORT_DIR, 'web-brick.png');
const BRICK_SEAL_SCREENSHOT = join(REPORT_DIR, 'web-brick-seal.png');
const CUP_SCREENSHOT = join(REPORT_DIR, 'web-cup.png');
const PLAYTHROUGH_VIDEO = join(REPORT_DIR, 'm1-playthrough.webm');
const REPORT = join(REPORT_DIR, 'web-measure.json');
const VIEWPORT = { width: 430, height: 932, deviceScaleFactor: Number(process.env.MEASURE_DSF ?? 2), mobile: true };
const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.png': 'image/png', '.svg': 'image/svg+xml', '.ico': 'image/x-icon',
};
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
const debug = (...parts) => { if (process.env.MEASURE_DEBUG) process.stderr.write(`[cdp] ${parts.join(' ')}\n`); };

function findChrome() {
  const cached = join(homedir(), 'Library/Caches/ms-playwright/chromium-1255/chrome-mac-arm64',
    'Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing');
  const headlessShell = join(homedir(), 'Library/Caches/ms-playwright/chromium_headless_shell-1255',
    'chrome-headless-shell-mac-arm64/chrome-headless-shell');
  const candidates = [
    process.env.CHROME_PATH, headlessShell, cached,
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/Applications/Chromium.app/Contents/MacOS/Chromium',
    '/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser',
  ];
  const found = candidates.find((candidate) => candidate && existsSync(candidate));
  if (!found) throw new Error('No Chrome/Chromium found; set CHROME_PATH');
  return found;
}

async function freePort() {
  const probe = net.createServer();
  await new Promise((done, fail) => probe.once('error', fail).listen(0, '127.0.0.1', done));
  const { port } = probe.address();
  await new Promise((done) => probe.close(done));
  return port;
}

async function startStaticServer() {
  if (!existsSync(join(WEB_ROOT, 'index.html'))) throw new Error('dist/web is missing; run npm run build:web first');
  const server = http.createServer((request, response) => {
    try {
      debug('http', request.method, request.url);
      const pathname = decodeURIComponent(new URL(request.url, 'http://127.0.0.1').pathname);
      const relative = pathname === '/' ? 'index.html' : pathname.replace(/^\/+/, '');
      const file = resolve(WEB_ROOT, relative);
      if (!file.startsWith(WEB_ROOT + sep)) throw new Error('outside web root');
      const body = readFileSync(file);
      response.writeHead(200, { 'content-type': MIME[extname(file)] ?? 'application/octet-stream', 'cache-control': 'no-store' });
      response.end(body);
    } catch {
      response.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' });
      response.end('not found');
    }
  });
  await new Promise((done, fail) => server.once('error', fail).listen(0, '127.0.0.1', done));
  return server;
}

async function connectDevTools(port, chrome, stderr) {
  let target;
  for (let attempt = 0; attempt < 100; attempt++) {
    if (chrome.exitCode !== null) throw new Error(`Chrome exited (${chrome.exitCode}): ${stderr.slice(-1200)}`);
    try {
      const targets = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
      target = targets.find((entry) => entry.type === 'page');
      if (target) break;
    } catch { /* browsing endpoint not up yet */ }
    await sleep(100);
  }
  if (!target) throw new Error(`Chrome DevTools endpoint did not become ready: ${stderr.slice(-1200)}`);
  const socket = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((done, fail) => {
    socket.addEventListener('open', done, { once: true });
    socket.addEventListener('error', () => fail(new Error('DevTools WebSocket failed to open')), { once: true });
  });
  let nextId = 0;
  const pending = new Map();
  const runtimeErrors = [];
  const consoleMessages = [];
  let screencastHandler = null;
  socket.addEventListener('message', (message) => {
    let packet;
    try { packet = JSON.parse(String(message.data)); } catch (error) {
      debug('unparseable frame', typeof message.data, String(message.data).slice(0, 200), String(error));
      return;
    }
    if (packet.id) {
      const waiter = pending.get(packet.id);
      if (!waiter) return;
      pending.delete(packet.id);
      clearTimeout(waiter.timer);
      debug('response', packet.id, waiter.method, packet.error ? `ERROR ${packet.error.message}` : 'ok');
      if (packet.error) waiter.reject(new Error(`${packet.error.message} (${packet.error.code ?? 'CDP'})`));
      else waiter.resolve(packet.result);
    } else if (packet.method === 'Runtime.exceptionThrown') {
      const details = packet.params.exceptionDetails;
      runtimeErrors.push(details.exception?.description ?? details.text ?? 'unknown exception');
    } else if (packet.method === 'Log.entryAdded') {
      const entry = packet.params.entry;
      consoleMessages.push({ source: entry.source ?? 'log', level: entry.level ?? 'info', text: String(entry.text ?? '') });
      if (entry.level === 'error') runtimeErrors.push(`${entry.text} (${entry.url ?? 'page'})`);
    } else if (packet.method === 'Runtime.consoleAPICalled') {
      const level = packet.params.type ?? 'log';
      const text = (packet.params.args ?? []).map((arg) => String(arg.value ?? arg.description ?? '')).join(' ');
      consoleMessages.push({ source: 'console', level, text });
      if (level === 'error' || level === 'assert') runtimeErrors.push(`console.${level}: ${text}`);
    } else if (packet.method === 'Page.screencastFrame' && screencastHandler) {
      screencastHandler(packet.params);
    }
  });
  const send = (method, params = {}) => new Promise((resolveCall, rejectCall) => {
    const id = ++nextId;
    const timer = setTimeout(() => {
      pending.delete(id);
      rejectCall(new Error(`DevTools timeout after 15000ms: ${method}`));
    }, 15000);
    pending.set(id, { resolve: resolveCall, reject: rejectCall, method, timer });
    debug('send', id, method);
    try { socket.send(JSON.stringify({ id, method, params })); } catch (error) {
      clearTimeout(timer);
      pending.delete(id);
      rejectCall(error);
    }
  });
  return { socket, send, runtimeErrors, consoleMessages, setScreencastHandler(handler) { screencastHandler = handler; } };
}

async function main() {
  mkdirSync(REPORT_DIR, { recursive: true });
  const chromePath = findChrome();
  const server = await startStaticServer();
  const address = server.address();
  const debugPort = await freePort();
  const profile = mkdtempSync(join(tmpdir(), 'squish-web-measure-'));
  let stderr = '';
  const chrome = spawn(chromePath, [
    '--headless=new', `--remote-debugging-port=${debugPort}`, '--remote-allow-origins=*',
    `--user-data-dir=${profile}`, '--no-first-run', '--no-default-browser-check',
    '--disable-background-timer-throttling', '--disable-backgrounding-occluded-windows',
    '--disable-renderer-backgrounding', '--ignore-gpu-blocklist', '--enable-webgl',
    '--enable-unsafe-swiftshader', '--hide-scrollbars', '--mute-audio',
    `--window-size=${VIEWPORT.width},${VIEWPORT.height}`, 'about:blank',
  ], { stdio: ['ignore', 'ignore', 'pipe'] });
  chrome.stderr.on('data', (chunk) => { stderr += chunk.toString(); if (stderr.length > 20000) stderr = stderr.slice(-10000); });
  let socket;
  let report;
  try {
    const devtools = await connectDevTools(debugPort, chrome, stderr);
    socket = devtools.socket;
    const { send, runtimeErrors, consoleMessages } = devtools;
    await send('Page.enable');
    await send('Runtime.enable');
    await send('Log.enable');
    await send('Emulation.setDeviceMetricsOverride', VIEWPORT);
    await send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 });
    await send('Page.navigate', { url: `http://127.0.0.1:${address.port}/?debug=1` });
    const evaluate = async (expression) => {
      const result = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
      if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description ?? result.exceptionDetails.text);
      return result.result.value;
    };
    // CDP touch injection produces trusted pointer events but does not set the
    // frame's sticky user activation. Grant it the way a real finger tap does
    // so the WebAudio autoplay gate is exercised faithfully after each load.
    const grantUserActivation = async () => {
      await send('Runtime.evaluate', { expression: 'void 0', userGesture: true });
    };
    let ready = false;
    for (let attempt = 0; attempt < 100; attempt++) {
      ready = await evaluate('Boolean(window.__squishGame && window.__squishGame.isRunning)');
      if (ready) break;
      await sleep(100);
    }
    if (!ready) {
      report = { ok: false, error: 'Game did not start', runtimeErrors, bootError: await evaluate('document.body.innerText.slice(0, 2000)') };
      throw new Error(`Game did not start: ${JSON.stringify(report)}`);
    }
    await grantUserActivation();
    const snapshotExpression = `(() => {
      const game = window.__squishGame;
      const renderer = game.stageRenderer.renderer;
      const gl = renderer.getContext();
      const debug = gl.getExtension('WEBGL_debug_renderer_info');
      return JSON.stringify({
        shape: game.physics.bodyShape ?? null,
        metrics: game.metrics,
        diagnostics: game.diagnostics(),
        gl: {
          version: gl.getParameter(gl.VERSION),
          shadingLanguage: gl.getParameter(gl.SHADING_LANGUAGE_VERSION),
          renderer: debug ? gl.getParameter(debug.UNMASKED_RENDERER_WEBGL) : 'masked',
          vendor: debug ? gl.getParameter(debug.UNMASKED_VENDOR_WEBGL) : 'masked',
          error: gl.getError(),
          drawingBufferSize: [gl.drawingBufferWidth, gl.drawingBufferHeight],
        },
        canvas: { width: renderer.domElement.width, height: renderer.domElement.height,
          cssWidth: renderer.domElement.clientWidth, cssHeight: renderer.domElement.clientHeight },
        domOverlay: document.body.innerText,
        debugCards: (() => {
          const top = document.querySelector('.hud__top');
          if (!top) return null;
          const brand = top.querySelector('.brand');
          const telemetry = top.querySelector('.telemetry');
          const rect = (el) => { if (!el) return null; const r = el.getBoundingClientRect(); return { top: r.top, right: r.right, bottom: r.bottom, left: r.left, width: r.width, height: r.height }; };
          const box = rect(top);
          return box ? { ...box, viewportWidth: innerWidth, viewportHeight: innerHeight, brand: rect(brand), telemetry: rect(telemetry) } : null;
        })(),
        bootErrorHidden: document.getElementById('boot-error')?.hidden ?? null,
        webgl2: renderer.capabilities.isWebGL2,
        userAgent: navigator.userAgent,
      });
    })()`;
    const snapshot = async () => JSON.parse(await evaluate(snapshotExpression));
    const screenshotTelemetry = {};
    const recordShot = async (name, state) => {
      const field = (label) => state.domOverlay?.match(new RegExp(`(?:^|\\n)${label}\\n([^\\n]+)`))?.[1]?.trim() ?? null;
      screenshotTelemetry[name] = {
        hud: { fps: field('FPS'), frameMs: field('FRAME'), drawCalls: field('DRAW CALLS'), shell: field('SHELL'), audio: field('AUDIO'), render: field('RENDER') },
        metrics: {
          fps: state.metrics.fps, frameMsAvg: state.metrics.frameMsAvg, frameCount: state.metrics.frameCount,
          shardsDetached: state.metrics.shardsDetached, shardsTotal: state.metrics.shardsTotal,
          tier: state.metrics.qualityTier, activePointers: state.metrics.activePointers,
          audioBackend: state.metrics.audioBackend, effectiveRenderDpr: state.metrics.effectiveRenderDpr,
          frameTimeP50Ms: state.metrics.frameTimeP50Ms, frameTimeP95Ms: state.metrics.frameTimeP95Ms,
          adaptiveRenderScale: state.metrics.adaptiveRenderScale, renderScale: state.metrics.renderScale,
          drawingBufferWidth: state.metrics.drawingBufferWidth, drawingBufferHeight: state.metrics.drawingBufferHeight,
        },
      };
    };
    const physicsSummary = async () => evaluate(`(() => {
      const game = window.__squishGame;
      const p = game.physics;
      let minHeight = Infinity, maxHeight = -Infinity, maxMix = 0, attached = 0, moved = 0;
      let maxParticleDrift = 0, maxOffset = 0, maxSpeed = 0;
      for (let i = 0; i < p.heightField.length; i++) {
        const h = p.heightField[i];
        if (h < minHeight) minHeight = h;
        if (h > maxHeight) maxHeight = h;
        if (p.mix[i] > maxMix) maxMix = p.mix[i];
        if (i < p.shardAttached.length && p.shardAttached[i] === 1) attached++;
        const speed = Math.abs(p.heightVelocity[i]);
        if (speed > maxSpeed) maxSpeed = speed;
      }
      for (let i = 0; i < p.nodeCount; i++) {
        const r = Math.hypot(p.offsetX[i], p.offsetY[i]);
        if (r > maxOffset) maxOffset = r;
      }
      for (let i = 0; i < p.particleCount; i++) {
        const dx = p.particleX[i] - p.particleHomeX[i];
        const dy = p.particleY[i] - p.particleHomeY[i];
        const drift = Math.hypot(dx, dy);
        if (drift > maxParticleDrift) maxParticleDrift = drift;
        if (dx !== 0 || dy !== 0) moved++;
      }
      return {
        tier: game.metrics.qualityTier, columns: p.nx, rows: p.ny,
        step: p.stepIndex, timeSec: p.timeSec, detached: p.detachedCount, eventCount: p.eventCount,
        shardCount: p.shardCount, attached, particleCount: p.particleCount, particlesMoved: moved,
        maxParticleDrift, minHeight, maxHeight, maxHeightDeviation: p.getMaxHeightDeviation(),
        maxOffset, maxMix, maxSpeed, maxPenetration: p.getMaxWallPenetration(), volumeError: p.volumeError,
      };
    })()`);
    // Skip cold-start frames: wait until at least 20 rAF frames and one real
    // FPS window have completed, and the 4 Hz DOM HUD has caught up. Capture
    // the intact high tier before the slow software renderer triggers fallback.
    let previewState = null;
    for (let attempt = 0; attempt < 80; attempt++) {
      const state = await snapshot();
      if (process.env.MEASURE_DEBUG && attempt % 8 === 0) console.error('[preview]', JSON.stringify({ tier: state.metrics.qualityTier, frames: state.metrics.frameCount, fps: state.metrics.fps, detached: state.metrics.shardsDetached, runtimeErrors: runtimeErrors.slice(-2), overlay: (state.domOverlay || '').slice(0, 80) }));
      if (state.metrics.qualityTier === 'high' && state.metrics.frameCount >= 20 && state.metrics.fps >= 20
          && state.metrics.shardsDetached === 0 && /FPS\n(?!0\.0|1\.)/.test(state.domOverlay)) {
        previewState = state;
        break;
      }
      await sleep(35);
    }
    if (!previewState) throw new Error('Game did not complete a warm high-tier preview window before fallback');
    const highShot = await send('Page.captureScreenshot', { format: 'png', fromSurface: true });
    writeFileSync(SCREENSHOT, Buffer.from(highShot.data, 'base64'));
    await recordShot('preview', await snapshot());
    await sleep(350);
    const samples = [];
    const samplingStartedAt = Date.now();
    for (let index = 0; index < 16; index++) {
      const state = await snapshot();
      samples.push({ fps: state.metrics.fps, frameMsAvg: state.metrics.frameMsAvg, frameMsMax: state.metrics.frameMsMax,
        frameCount: state.metrics.frameCount, drawCalls: state.metrics.drawCalls, triangles: state.metrics.triangles,
        tier: state.metrics.qualityTier, grid: `${state.metrics.gridColumns}x${state.metrics.gridRows}`,
        particles: state.metrics.particleCount, capacity: state.metrics.particleCapacity,
        physicsStepMsAvg: state.metrics.physicsStepMsAvg, atMs: Date.now() - samplingStartedAt });
      await sleep(420);
      const mediumSamples = samples.filter((sample) => sample.tier === 'medium').length;
      const highSamples = samples.filter((sample) => sample.tier === 'high').length;
      if (mediumSamples >= 4 && highSamples >= 1) break;
    }
    const beforePhysics = await physicsSummary();
    let before = await snapshot();
    const softwareRenderer = /swiftshader|llvmpipe|software/i.test(String(before.gl.renderer));
    if (softwareRenderer && before.metrics.qualityTier !== 'medium') {
      // A slow software stack must exercise the automatic fallback before gameplay checks.
      await sleep(1800);
      before = await snapshot();
    }
    const autoDowngradeObserved = samples.some((sample) => sample.tier === 'medium') || before.metrics.qualityTier === 'medium';
    let forcedFallback = false;
    if (before.metrics.qualityTier === 'high') {
      // On hardware that holds >=48 FPS the governor rightly stays high; still cover the medium path.
      forcedFallback = await evaluate('window.__squishGame.downgradeQuality()');
      await sleep(120);
      before = await snapshot();
    }
    const touch = (type, points) => send('Input.dispatchTouchEvent', {
      type, touchPoints: points.map(([x, y, id]) => ({ x, y, id, radiusX: 8, radiusY: 8, force: 1 })),
    });
    const gestureState = async () => {
      const m = (await snapshot()).metrics;
      return { lastGesture: m.lastGesture, phase: m.gesturePhase, value: m.gestureValue, secondary: m.gestureValueSecondary,
        durationMs: m.gestureDurationMs, activePointers: m.activePointers };
    };
    const gestures = {};
    await touch('touchStart', [[170, 470, 1]]);
    await sleep(80);
    gestures.singleStart = await gestureState();
    // Press in, then push the dent around: crack the blue-green shell and drive the lava.
    await touch('touchMove', [[196, 494, 1]]);
    await sleep(80);
    gestures.singleMove = await gestureState();
    for (const point of [[218, 506], [244, 496], [222, 510]]) {
      await touch('touchMove', [point.concat(1)]);
      await sleep(85);
    }
    await sleep(180);
    const singleHoldPhysics = await physicsSummary();
    const pressed = await snapshot();
    const pressShot = await send('Page.captureScreenshot', { format: 'png', fromSurface: true });
    writeFileSync(PRESS_SCREENSHOT, Buffer.from(pressShot.data, 'base64'));
    await recordShot('press', pressed);
    gestures.singleHold = {
      activePointers: pressed.metrics.activePointers,
      lastGesture: pressed.metrics.lastGesture,
      physicsSteps: pressed.metrics.physicsSteps,
      physicsVolumeError: pressed.metrics.physicsVolumeError,
      shardsDetached: pressed.metrics.shardsDetached,
      glError: pressed.gl.error,
      physics: singleHoldPhysics,
    };
    await touch('touchEnd', []);
    await sleep(70);
    gestures.singleEnd = await gestureState();
    await sleep(260);
    const reboundPhysics = await physicsSummary();

    // Two fingers squeeze inward (central bulge), then pull apart (tension + shard release).
    await touch('touchStart', [[120, 486, 11], [320, 486, 12]]);
    await sleep(90);
    gestures.pinchStart = await gestureState();
    await touch('touchMove', [[173, 480, 11], [267, 492, 12]]);
    await sleep(170);
    gestures.pinchInward = await gestureState();
    const squeezePhysics = await physicsSummary();
    await touch('touchMove', [[96, 468, 11], [348, 492, 12]]);
    await sleep(210);
    gestures.pinchMove = await gestureState();
    const afterPinchMove = await snapshot();
    const pinchPhysics = await physicsSummary();
    await sleep(80);
    const pinchShotState = await snapshot();
    const screenshotResult = await send('Page.captureScreenshot', { format: 'png', fromSurface: true });
    writeFileSync(PINCH_SCREENSHOT, Buffer.from(screenshotResult.data, 'base64'));
    await recordShot('pinch', pinchShotState);
    await touch('touchEnd', []);
    await sleep(120);
    gestures.afterRelease = await gestureState();
    const afterPinchRelease = await physicsSummary();
    const beforeReset = await snapshot();
    const beforeResetPhysics = await physicsSummary();

    // Hit the real in-canvas pill with a synthetic touch at its measured screen-space centre.
    const safeBottom = await evaluate('window.__squishGame.bridge.getViewport().safeAreaBottom');
    const compact = VIEWPORT.width <= 640;
    const buttonWidth = Math.min(132, Math.max(110, VIEWPORT.width * 0.28));
    const buttonHeight = buttonWidth * 160 / 384;
    const resetX = VIEWPORT.width * 0.5;
    const resetY = VIEWPORT.height - Math.max(compact ? 18 : 26, Number(safeBottom) + 12) - buttonHeight / 2;
    const resetHit = await evaluate(`window.__squishGame.bagRenderer.hitTestResetButton(${resetX / VIEWPORT.width}, ${resetY / VIEWPORT.height})`);
    const resetElement = await evaluate(`(()=>{const el=document.elementFromPoint(${resetX}, ${resetY}); return el ? el.tagName + '.' + el.className : 'none';})()`);
    const resetTouchId = 77;
    await touch('touchStart', [[resetX, resetY, resetTouchId]]);
    await sleep(95);
    const whileResetHeld = await snapshot();
    await touch('touchEnd', []);
    await sleep(110);
    const resetSnapshot = await snapshot();
    const resetPhysics = await physicsSummary();
    await sleep(220);
    const resetShot = await send('Page.captureScreenshot', { format: 'png', fromSurface: true });
    writeFileSync(RESET_SCREENSHOT, Buffer.from(resetShot.data, 'base64'));
    const afterReset = await snapshot();
    await recordShot('reset', afterReset);
    // The production-like clean preview is a separate URL mode, not a CSS
    // overlay applied to the evidence image. Confirm the debug DOM is absent.
    await send('Page.navigate', { url: `http://127.0.0.1:${address.port}/?clean=1` });
    await sleep(420);
    let cleanReady = false;
    for (let attempt = 0; attempt < 100; attempt++) {
      try {
        cleanReady = await evaluate('Boolean(window.__squishGame && window.__squishGame.isRunning && window.__squishOverlay === null)');
        if (cleanReady) break;
      } catch { /* old execution context is being replaced */ }
      await sleep(100);
    }
    await grantUserActivation();
    const cleanState = cleanReady ? JSON.parse(await evaluate(`JSON.stringify({
      overlayExposed: window.__squishOverlay,
      hudNodes: document.querySelectorAll('.hud').length,
      metrics: window.__squishGame.metrics,
    })`)) : null;
    if (cleanState) {
      await sleep(160);
      const cleanShot = await send('Page.captureScreenshot', { format: 'png', fromSurface: true });
      writeFileSync(CLEAN_SCREENSHOT, Buffer.from(cleanShot.data, 'base64'));
    }
    const cleanPreviewReady = cleanState?.overlayExposed === null && cleanState?.hudNodes === 0;

    // ---------------- M3: collection drawer, reward-gated unlock, reload persistence ----------------
    const uiRect = async (expression) => {
      const raw = await evaluate(`(()=>{const r=${expression}; return r ? JSON.stringify({ x: r.x + r.w / 2, y: r.y + r.h / 2, w: r.w, h: r.h }) : '';})()`);
      return raw ? JSON.parse(raw) : null;
    };
    const tapAt = async (x, y, id = 91) => {
      await touch('touchStart', [[x, y, id]]);
      await sleep(75);
      await touch('touchEnd', []);
      await sleep(260);
    };
    const m3Expression = `JSON.stringify((()=>{const g=window.__squishGame; const p=g.progressSnapshot; const d=g.diagnostics(); const ui=g.ui; return {
      catalogOpen: ui.isCatalogOpen, openDialog: ui.openDialog ? { kind: ui.openDialog.kind, skuId: ui.openDialog.skuId, confirmLabel: ui.openDialog.confirmLabel } : null,
      unlocked: Array.from(p.unlockedSkuIds), selected: p.selectedSkuId, muted: p.muted, haptics: p.hapticsEnabled, audioStyle: p.audioStyle,
      skuId: g.metrics.skuId, cards: (ui.rectCards || []).length, runtimeErrors: d.runtimeErrors ?? null,
      target: d.target, audioConfigured: Boolean(d.audio), collected: g.catalogCards().filter((card) => card.unlocked).length,
      audio: d.audio ? { available: d.audio.available, contextState: d.audio.contextState, unlocked: d.audio.unlocked, phase: d.audio.phase, audioStyle: d.audio.audioStyle, calibrationVersion: d.audio.calibrationVersion } : null,
      shape: g.physics.bodyShape ?? null, shapeExponent: g.physics.bodyExponent ?? null, shapeTaper: g.physics.bodyTaper ?? null,
      total: g.catalogCards().length,
      shardsTotal: g.metrics.shardsTotal, shardsDetached: g.metrics.shardsDetached,
      activePointers: g.metrics.activePointers, lastGesture: g.metrics.lastGesture,
      gestureValue: g.metrics.gestureValue, drawCalls: g.metrics.drawCalls,
      audioBackend: g.metrics.audioBackend, effectiveRenderDpr: g.metrics.effectiveRenderDpr,
      frameTimeP50Ms: g.metrics.frameTimeP50Ms, frameTimeP95Ms: g.metrics.frameTimeP95Ms,
      adaptiveRenderScale: g.metrics.adaptiveRenderScale, renderScale: g.metrics.renderScale,
      drawingBufferWidth: g.metrics.drawingBufferWidth, drawingBufferHeight: g.metrics.drawingBufferHeight,
    };})())`;
    const m3State = async () => JSON.parse(await evaluate(m3Expression));
    const m3 = { screenshots: {}, steps: {} };
    const m3CatalogRect = await uiRect('window.__squishGame.ui.rectCatalog');
    if (m3CatalogRect) await tapAt(m3CatalogRect.x, m3CatalogRect.y, 101);
    m3.steps.catalog = await m3State();
    if (m3.steps.catalog.catalogOpen) {
      const catalogImage = await send('Page.captureScreenshot', { format: 'png', fromSurface: true });
      writeFileSync(CATALOG_SCREENSHOT, Buffer.from(catalogImage.data, 'base64'));
      m3.screenshots.catalog = CATALOG_SCREENSHOT;
    }
    const m3Locked = JSON.parse(await evaluate(`(()=>{const g=window.__squishGame; const u=g.progressSnapshot.unlockedSkuIds; const c=(g.ui.rectCards || []).find((entry) => !u.includes(entry.id) && g.catalogCards().find((card) => card.id === entry.id)?.tier !== 'free'); return JSON.stringify(c ? { id: c.id, x: c.rect.x + c.rect.w / 2, y: c.rect.y + c.rect.h / 2 } : null);})()`));
    m3.targetCardId = m3Locked?.id ?? null;
    if (m3Locked) await tapAt(m3Locked.x, m3Locked.y, 102);
    await sleep(520);
    m3.steps.lockedCardTap = await m3State();
    if (m3.steps.lockedCardTap.openDialog) {
      const dialogImage = await send('Page.captureScreenshot', { format: 'png', fromSurface: true });
      writeFileSync(DIALOG_SCREENSHOT, Buffer.from(dialogImage.data, 'base64'));
      m3.screenshots.dialog = DIALOG_SCREENSHOT;
      const m3Confirm = await uiRect('window.__squishGame.ui.rectConfirm');
      if (m3Confirm) await tapAt(m3Confirm.x, m3Confirm.y, 103);
      await sleep(900);
      m3.steps.unlocked = await m3State();
      const unlockedImage = await send('Page.captureScreenshot', { format: 'png', fromSurface: true });
      writeFileSync(UNLOCKED_SCREENSHOT, Buffer.from(unlockedImage.data, 'base64'));
      m3.screenshots.unlocked = UNLOCKED_SCREENSHOT;
    }
    // Reload the same URL and confirm the unlock and selected SKU were persisted.
    await send('Page.navigate', { url: `http://127.0.0.1:${address.port}/?clean=1` });
    await sleep(500);
    let m3Reloaded = false;
    for (let attempt = 0; attempt < 80; attempt++) {
      try {
        m3Reloaded = await evaluate('Boolean(window.__squishGame && window.__squishGame.isRunning)');
        if (m3Reloaded) break;
      } catch { /* navigation in flight */ }
      await sleep(100);
    }
    await grantUserActivation();
    await sleep(650);
    m3.steps.afterReload = await m3State();
    // Switch across three genuinely different materials: crispy shell (already
    // selected after reload), creamy no-shell soft body, and a mix-in subpackage.
    const switchToSku = async (id, touchId) => {
      const catalogRect = await uiRect('window.__squishGame.ui.rectCatalog');
      if (!catalogRect) return null;
      await tapAt(catalogRect.x, catalogRect.y, touchId);
      const cardPoint = JSON.parse(await evaluate(`(()=>{const c=(window.__squishGame.ui.rectCards || []).find((entry) => entry.id === '${id}'); return JSON.stringify(c ? { x: c.rect.x + c.rect.w / 2, y: c.rect.y + c.rect.h / 2 } : null);})()`));
      if (!cardPoint) return null;
      await tapAt(cardPoint.x, cardPoint.y, touchId + 1);
      for (let attempt = 0; attempt < 90; attempt++) {
        const s = JSON.parse(await evaluate(`(()=>{const g=window.__squishGame; const m=g.metrics; return JSON.stringify({ skuId: m.skuId, catalogOpen: g.ui.isCatalogOpen, openDialog: g.ui.openDialog ? g.ui.openDialog.kind : null, shardsTotal: m.shardsTotal, shardsDetached: m.shardsDetached, drawCalls: m.drawCalls, activePointers: m.activePointers, lastGesture: m.lastGesture, gestureValue: m.gestureValue, audio: (()=>{const a=g.diagnostics().audio; return a ? { available: a.available, contextState: a.contextState, unlocked: a.unlocked, phase: a.phase } : null;})(), unlocked: Array.from(g.progressSnapshot.unlockedSkuIds), selected: g.progressSnapshot.selectedSkuId });})()`));
        if (s.skuId === id && s.catalogOpen === false && s.openDialog === null) return s;
        await sleep(100);
      }
      return null;
    };
    const m3SoftSwitch = await switchToSku('pure_milk_brick', 112);
    m3.steps.softSwitch = m3SoftSwitch;
    if (m3SoftSwitch) {
      // Let the 1.4 s "开捏" toast clear before capturing the rest seal.
      await sleep(1550);
      const sealImage = await send('Page.captureScreenshot', { format: 'png', fromSurface: true });
      writeFileSync(BRICK_SEAL_SCREENSHOT, Buffer.from(sealImage.data, 'base64'));
      m3.screenshots.brickSeal = BRICK_SEAL_SCREENSHOT;
      await touch('touchStart', [[115, 505, 113], [315, 505, 114]]);
      await sleep(140);
      await touch('touchMove', [[70, 505, 113], [360, 505, 114]]);
      await sleep(240);
      m3.steps.softPinch = await m3State();
      const softImage = await send('Page.captureScreenshot', { format: 'png', fromSurface: true });
      writeFileSync(SOFT_SCREENSHOT, Buffer.from(softImage.data, 'base64'));
      writeFileSync(BRICK_SCREENSHOT, Buffer.from(softImage.data, 'base64'));
      m3.screenshots.soft = SOFT_SCREENSHOT;
      m3.screenshots.brick = BRICK_SCREENSHOT;
      await touch('touchEnd', []);
      await sleep(420);
    }
    const m41 = { screenshots: {}, steps: {} };
    const m3MixSwitch = await switchToSku('boba_milk_tea', 116);
    m3.steps.mixSwitch = m3MixSwitch;
    if (m3MixSwitch) {
      await sleep(1050);
      const mixImage = await send('Page.captureScreenshot', { format: 'png', fromSurface: true });
      writeFileSync(MIX_SCREENSHOT, Buffer.from(mixImage.data, 'base64'));
      writeFileSync(CUP_SCREENSHOT, Buffer.from(mixImage.data, 'base64'));
      m3.screenshots.mix = MIX_SCREENSHOT;
      m3.screenshots.cup = CUP_SCREENSHOT;
    }
    // ---------------- M4.1: four-prototype silhouettes, feel and sound A/B ----------------
    const m41Physics = async () => evaluate(`(() => {
      const g = window.__squishGame; const p = g.physics; let minH = Infinity, maxH = -Infinity;
      for (let i = 0; i < p.heightField.length; i++) { const h = p.heightField[i]; if (h < minH) minH = h; if (h > maxH) maxH = h; }
      let moved = 0; for (let i = 0; i < p.nodeCount; i++) { if (p.flowX[i] !== 0 || p.flowY[i] !== 0) moved++; }
      return JSON.stringify({ shape: p.bodyShape, exponent: p.bodyExponent, taper: p.bodyTaper, minH, maxH, maxOffset: p.getMaxOffset(), moved, shardsDetached: p.detachedCount, volumeError: p.volumeError });
    })()`).then((raw) => JSON.parse(raw));
    m41.steps.cup = await m41Physics().catch(() => null);
    const mochiSwitch = await switchToSku('red_bean_mochi', 120);
    m41.steps.mochiSwitch = mochiSwitch;
    if (mochiSwitch) {
      await sleep(900);
      m41.steps.mochiRest = await m41Physics();
      await touch('touchStart', [[125, 520, 122], [305, 520, 123]]);
      await sleep(130);
      await touch('touchMove', [[75, 520, 122], [355, 520, 123]]);
      await sleep(320);
      m41.steps.mochiPinch = await m41Physics();
      const mochiShot = await send('Page.captureScreenshot', { format: 'png', fromSurface: true });
      writeFileSync(MOCHI_SCREENSHOT, Buffer.from(mochiShot.data, 'base64'));
      m41.screenshots.mochi = MOCHI_SCREENSHOT;
      await touch('touchEnd', []);
      await sleep(380);
    }
    // Sound style chip: default is silky (M4.1); toggling selects legacy, persists across reload, then returns to silky.
    const m41OpenCatalog = await uiRect('window.__squishGame.ui.rectCatalog');
    if (m41OpenCatalog) await tapAt(m41OpenCatalog.x, m41OpenCatalog.y, 124);
    m41.steps.soundBefore = await m3State();
    const m41AudioRect = await uiRect('window.__squishGame.ui.rectAudio');
    m41.steps.audioRect = m41AudioRect;
    if (m41AudioRect) {
      await tapAt(m41AudioRect.x, m41AudioRect.y, 125);
      m41.steps.soundToggled = await m3State();
      await sleep(300);
      const audioShot = await send('Page.captureScreenshot', { format: 'png', fromSurface: true });
      m41.screenshots.audio = join(REPORT_DIR, 'web-audio-style.png');
      writeFileSync(m41.screenshots.audio, Buffer.from(audioShot.data, 'base64'));
      const m41Close = await uiRect('window.__squishGame.ui.rectClose');
      if (m41Close) await tapAt(m41Close.x, m41Close.y, 126);
      await sleep(350);
      await send('Page.navigate', { url: `http://127.0.0.1:${address.port}/?clean=1` });
      await sleep(500);
      let audioReloadReady = false;
      for (let attempt = 0; attempt < 80; attempt++) {
        try {
          audioReloadReady = await evaluate('Boolean(window.__squishGame && window.__squishGame.isRunning)');
          if (audioReloadReady) break;
        } catch { /* navigation in flight */ }
        await sleep(100);
      }
      await grantUserActivation();
      await sleep(450);
      m41.steps.soundReloaded = await m3State();
      // Restore the default silky preference through the same chip.
      const m41OpenAgain = await uiRect('window.__squishGame.ui.rectCatalog');
      if (m41OpenAgain) await tapAt(m41OpenAgain.x, m41OpenAgain.y, 127);
      const m41AudioAgain = await uiRect('window.__squishGame.ui.rectAudio');
      if (m41AudioAgain) await tapAt(m41AudioAgain.x, m41AudioAgain.y, 128);
      m41.steps.soundRestored = await m3State();
      const m41CloseAgain = await uiRect('window.__squishGame.ui.rectClose');
      if (m41CloseAgain) await tapAt(m41CloseAgain.x, m41CloseAgain.y, 129);
    }
    // Haptics toggle off and back on.
    const m3Haptics = await uiRect('window.__squishGame.ui.rectHaptics');
    if (m3Haptics) { await tapAt(m3Haptics.x, m3Haptics.y, 104); m3.steps.hapticsOff = await m3State(); await tapAt(m3Haptics.x, m3Haptics.y, 105); m3.steps.hapticsOn = await m3State(); }
    // Open drawer, mute and unmute.
    const m3CatalogAgain = await uiRect('window.__squishGame.ui.rectCatalog');
    if (m3CatalogAgain) await tapAt(m3CatalogAgain.x, m3CatalogAgain.y, 106);
    const m3Mute = await uiRect('window.__squishGame.ui.rectMute');
    if (m3Mute) { await tapAt(m3Mute.x, m3Mute.y, 107); m3.steps.muted = await m3State(); await tapAt(m3Mute.x, m3Mute.y, 108); m3.steps.unmuted = await m3State(); }
    // DIY bagger dialog and apply.
    const m3Diy = await uiRect('window.__squishGame.ui.rectDiy');
    if (m3Diy) await tapAt(m3Diy.x, m3Diy.y, 109);
    m3.steps.diyDialog = await m3State();
    if (m3.steps.diyDialog.openDialog) {
      await sleep(950);
      const diyImage = await send('Page.captureScreenshot', { format: 'png', fromSurface: true });
      writeFileSync(DIY_SCREENSHOT, Buffer.from(diyImage.data, 'base64'));
      m3.screenshots.diy = DIY_SCREENSHOT;
      const m3Apply = await uiRect('window.__squishGame.ui.rectDiyApply');
      if (m3Apply) await tapAt(m3Apply.x, m3Apply.y, 110);
      m3.steps.diyApplied = await m3State();
    }
    const m3Checks = {
      catalogOpens: m3.steps.catalog.catalogOpen === true && m3.steps.catalog.cards === 12 && m3.steps.catalog.total === 12,
      catalogReportsLockedAndUnlocked: m3.steps.catalog.collected === 2 && m3.steps.catalog.unlocked.length === 2,
      lockedCardOpensRewardDialog: Boolean(m3.targetCardId) && m3.steps.lockedCardTap.openDialog?.kind === 'confirm' && m3.steps.lockedCardTap.openDialog?.skuId === m3.targetCardId,
      unlockGrantsSkuAndSelectsIt: Boolean(m3.targetCardId) && m3.steps.unlocked?.unlocked.includes(m3.targetCardId) === true && m3.steps.unlocked?.selected === m3.targetCardId && m3.steps.unlocked?.skuId === m3.targetCardId && m3.steps.unlocked?.catalogOpen === false && m3.steps.unlocked?.openDialog === null,
      unlockSurvivesReload: m3Reloaded && Boolean(m3.targetCardId) && m3.steps.afterReload?.unlocked.includes(m3.targetCardId) === true && m3.steps.afterReload?.selected === m3.targetCardId && m3.steps.afterReload?.skuId === m3.targetCardId && m3.steps.afterReload?.collected === 3,
      hapticsTogglePersistsInProgress: m3.steps.hapticsOff?.haptics === false && m3.steps.hapticsOn?.haptics === true,
      muteToggleSwitchesProgress: m3.steps.muted?.muted === true && m3.steps.unmuted?.muted === false,
      diyDialogOpensAndApplies: m3.steps.diyDialog?.openDialog?.kind === 'diy' && m3.steps.diyApplied?.catalogOpen === false && m3.steps.diyApplied?.openDialog === null,
      threeMaterialSkusSwitchedInBrowser: m3.steps.afterReload?.skuId === m3.targetCardId
        && m3SoftSwitch?.skuId === 'pure_milk_brick' && m3SoftSwitch?.shardsTotal === 0
        && m3MixSwitch?.skuId === 'boba_milk_tea' && m3MixSwitch?.shardsTotal === 0
        && new Set(['lava_fried_egg', 'pure_milk_brick', 'boba_milk_tea']).size === 3,
      softSquishyDeformsUnderPinch: m3.steps.softPinch?.skuId === 'pure_milk_brick'
        && m3.steps.softPinch?.activePointers === 2 && m3.steps.softPinch?.gestureValue > 1
        && m3.steps.softPinch?.shardsDetached === 0,
      subpackageSkuRendersWithoutErrors: m3MixSwitch?.skuId === 'boba_milk_tea'
        && m3MixSwitch?.unlocked.includes('lava_fried_egg') === true && m3MixSwitch?.catalogOpen === false
        && m3MixSwitch?.audio?.available === true && runtimeErrors.length === 0,
      audioContextRunningAfterGesture: m3.steps.softPinch?.audio?.contextState === 'running'
        && m3.steps.mixSwitch?.audio?.contextState === 'running'
        && m3.steps.mixSwitch?.audio?.unlocked === true,
    };
    const m41Checks = {
      fourPrototypeSilhouettesDataDriven: before.shape === 'egg'
        && m41.steps.soundBefore?.shape === 'mochi'
        && m41.steps.soundBefore?.shapeExponent === 1.8
        && m41.steps.mochiPinch?.shape === 'mochi'
        && m3.steps.softPinch?.shape === 'brick'
        && m41.steps.cup?.shape === 'cup'
        && m41.steps.cup?.taper > 0.1,
      mochiPinchMovesAndVolumeSafe: m41.steps.mochiRest?.maxOffset === 0
        && m41.steps.mochiPinch?.maxOffset > 0.05
        && m41.steps.mochiPinch?.moved > 100
        && m41.steps.mochiPinch?.shardsDetached === 0
        && Math.abs(m41.steps.mochiPinch?.volumeError ?? 1) < 1e-5,
      soundStyleDefaultsSilkyAndTogglesToLegacy: m41.steps.soundBefore?.audioStyle === 'silky'
        && m41.steps.soundBefore?.audio?.audioStyle === 'silky'
        && m41.steps.soundBefore?.audio?.calibrationVersion === 'm41-silky-2'
        && m41.steps.soundToggled?.audioStyle === 'legacy'
        && m41.steps.soundToggled?.audio?.audioStyle === 'legacy'
        && m41.steps.soundToggled?.audio?.calibrationVersion === 'm0-contract-1',
      soundStylePersistsAcrossReloadAndRestores: m41.steps.soundReloaded?.audioStyle === 'legacy'
        && m41.steps.soundReloaded?.audio?.calibrationVersion === 'm0-contract-1'
        && m41.steps.soundRestored?.audioStyle === 'silky'
        && m41.steps.soundRestored?.audio?.calibrationVersion === 'm41-silky-2',
    };
    // M4: opt-in stage-2 adaptive render-scale regression. Default product builds keep it off;
    // this pageload explicitly enables the configuration switch (`?adaptiveDpr=1`) and samples
    // the downward-only ladder while the software renderer is genuinely slow.
    const adaptiveProbe = { enabled: null, samples: [], observed: { s085: false, s07: false, medium: false } };
    await send('Page.navigate', { url: `http://127.0.0.1:${address.port}/?clean=1&adaptiveDpr=1` });
    await sleep(500);
    let adaptiveReady = false;
    for (let attempt = 0; attempt < 80; attempt++) {
      try {
        adaptiveReady = await evaluate('Boolean(window.__squishGame && window.__squishGame.isRunning)');
        if (adaptiveReady) break;
      } catch { /* navigation in flight */ }
      await sleep(100);
    }
    await grantUserActivation();
    if (adaptiveReady) {
      const adaptiveStartedAt = Date.now();
      let saw085 = false;
      let saw07 = false;
      let sawMedium = false;
      for (let i = 0; i < 24; i++) {
        let probeState = null;
        try {
          probeState = JSON.parse(await evaluate(`(()=>{const g=window.__squishGame; const m=g.metrics; return JSON.stringify({tier:m.qualityTier, adaptive:m.adaptiveRenderScale, renderScale:m.renderScale, dpr:m.effectiveRenderDpr, buffer:[m.drawingBufferWidth,m.drawingBufferHeight], drawCalls:m.drawCalls, fps:m.fps, frameP50:m.frameTimeP50Ms, frameP95:m.frameTimeP95Ms, audioBackend:m.audioBackend});})()`));
        } catch { /* context swap */ }
        if (probeState) {
          adaptiveProbe.enabled = probeState.adaptive;
          adaptiveProbe.samples.push({ tMs: Date.now() - adaptiveStartedAt, ...probeState });
          if (probeState.renderScale === 0.85) saw085 = true;
          if (probeState.renderScale === 0.7) saw07 = true;
          if (probeState.tier === 'medium') sawMedium = true;
        }
        if (sawMedium) break;
        await sleep(700);
      }
      adaptiveProbe.observed = { s085: saw085, s07: saw07, medium: sawMedium };
    }
    const adaptiveScaleSeq = adaptiveProbe.samples.map((sample) => sample.renderScale).filter((value, index, list) => index === 0 || value !== list[index - 1]);
    const adaptiveNonIncreasing = adaptiveScaleSeq.every((value, index) => index === 0 || value <= adaptiveScaleSeq[index - 1]);
    const adaptiveDrawCallsOk = adaptiveProbe.samples.every((sample) => sample.drawCalls <= 16);
    const finalAdaptiveSample = adaptiveProbe.samples[adaptiveProbe.samples.length - 1] ?? null;
    // At the 0.7 floor either the software renderer recovers and the high tier stays
    // permanently at 0.7 (never climbing back), or — if still slow — the last resort
    // high→medium tier downgrade happens. Both satisfy the priority order.
    const floorSamples = adaptiveProbe.samples.filter((sample) => sample.renderScale === 0.7);
    const adaptiveRecoveredAtFloor = adaptiveProbe.observed.medium === true
      || (finalAdaptiveSample !== null && finalAdaptiveSample.tier === 'high'
        && finalAdaptiveSample.renderScale === 0.7 && floorSamples.length >= 3);
    const m4Checks = {
      metricsExposeDprBufferAndPercentiles: before.metrics.adaptiveRenderScale === false
        && before.metrics.renderScale === 1
        && before.metrics.effectiveRenderDpr === before.metrics.pixelRatio
        && before.metrics.effectiveRenderDpr <= 1.5 + 1e-6
        && before.metrics.drawingBufferWidth === before.gl.drawingBufferSize[0]
        && before.metrics.drawingBufferHeight === before.gl.drawingBufferSize[1]
        && m3.steps.softPinch?.frameTimeP50Ms > 0
        && m3.steps.softPinch?.frameTimeP95Ms >= m3.steps.softPinch?.frameTimeP50Ms
        && m3.steps.softPinch?.adaptiveRenderScale === false
        && m3.steps.softPinch?.renderScale === 1
        && m3.steps.softPinch?.effectiveRenderDpr > 0
        && m3.steps.softPinch?.effectiveRenderDpr <= 1.5 + 1e-6,
      audioBackendTracksEngine: before.metrics.audioBackend !== '未启用'
        && m3.steps.softPinch?.audioBackend?.startsWith('运行中') === true
        && m3.steps.afterReload?.audioBackend !== '未启用',
      // The canvas-native header spans CSS y=10..46. QA cards must sit below it
      // (not merely be transparent) and still fit inside the viewport.
      debugCardsClearCanvasHeader: before.debugCards !== null
        && before.debugCards.top >= 50
        && before.debugCards.bottom <= before.debugCards.viewportHeight
        && before.debugCards.brand !== null
        && before.debugCards.telemetry !== null
        && before.debugCards.brand.top >= 50
        && before.debugCards.telemetry.top >= 50,
      hudShowsAudioAndRenderTelemetry: /(?:^|\n)AUDIO\n/.test(afterReset.domOverlay)
        && /(?:^|\n)RENDER\n/.test(afterReset.domOverlay)
        && /p50\s+\d/.test(afterReset.domOverlay),
      adaptiveRenderScaleOptInLadder: adaptiveProbe.enabled === true
        && adaptiveProbe.samples.length > 0
        && adaptiveProbe.samples.every((sample) => sample.adaptive === true)
        && adaptiveProbe.observed.s085 && adaptiveProbe.observed.s07
        && adaptiveNonIncreasing
        && adaptiveScaleSeq.indexOf(0.85) < adaptiveScaleSeq.indexOf(0.7)
        && adaptiveProbe.samples.every((sample) => sample.dpr > 0 && sample.dpr <= 1.5 + 1e-6)
        && adaptiveDrawCallsOk
        && adaptiveRecoveredAtFloor,
    };
    let recording = null;
    if (process.env.MEASURE_RECORD === '1') {
      // A second, clean pass captures the actual WebGL2 canvas and real touch
      // choreography as DevTools screencast frames, then muxes them at their
      // original cadence. Performance sampling above is never polluted by video.
      const framesDir = mkdtempSync(join(tmpdir(), 'squish-record-'));
      const frameTimes = [];
      let frameIndex = 0;
      devtools.setScreencastHandler((frame) => {
        const file = `frame-${String(frameIndex++).padStart(6, '0')}.jpg`;
        writeFileSync(join(framesDir, file), Buffer.from(frame.data, 'base64'));
        frameTimes.push(typeof frame.timestamp === 'number' ? frame.timestamp : frame.metadata.timestamp);
        void send('Page.screencastFrameAck', { sessionId: frame.sessionId }).catch(() => {});
      });
      await send('Page.startScreencast', {
        format: 'jpeg', quality: 84, maxWidth: VIEWPORT.width, maxHeight: VIEWPORT.height, everyNthFrame: 1,
      });
      await sleep(620);
      await touch('touchStart', [[190, 520, 21]]);
      await sleep(150);
      for (const [x, y] of [[196, 494], [218, 506], [244, 496], [222, 510], [264, 526], [238, 548], [190, 530]]) {
        await touch('touchMove', [[x, y, 21]]);
        await sleep(130);
      }
      await sleep(330);
      await touch('touchEnd', []);
      await sleep(430);
      await touch('touchStart', [[120, 486, 31], [320, 486, 32]]);
      await sleep(140);
      await touch('touchMove', [[173, 480, 31], [267, 492, 32]]);
      await sleep(300);
      await touch('touchMove', [[96, 468, 31], [348, 492, 32]]);
      await sleep(460);
      await touch('touchMove', [[158, 478, 31], [290, 488, 32]]);
      await sleep(260);
      await touch('touchEnd', []);
      await sleep(480);
      await touch('touchStart', [[resetX, resetY, 41]]);
      await sleep(190);
      await touch('touchEnd', []);
      await sleep(820);
      await send('Page.stopScreencast');
      devtools.setScreencastHandler(null);
      await sleep(160);
      let playlist = 'ffconcat version 1.0\n';
      for (let i = 0; i < frameTimes.length; i++) {
        const next = i + 1 < frameTimes.length ? frameTimes[i + 1] : frameTimes[i] + 0.08;
        playlist += `file 'frame-${String(i).padStart(6, '0')}.jpg'\nduration ${Math.max(0.008, next - frameTimes[i]).toFixed(5)}\n`;
      }
      if (frameTimes.length > 0) playlist += `file 'frame-${String(frameTimes.length - 1).padStart(6, '0')}.jpg'\n`;
      writeFileSync(join(framesDir, 'frames.ffconcat'), playlist);
      const ffmpeg = [process.env.FFMPEG_PATH, '/opt/homebrew/bin/ffmpeg', '/usr/local/bin/ffmpeg', '/usr/bin/ffmpeg'].find((path) => path && existsSync(path));
      if (!ffmpeg) throw new Error('MEASURE_RECORD=1 requires ffmpeg; set FFMPEG_PATH or install ffmpeg');
      const encoded = spawnSync(ffmpeg, [
        '-y', '-hide_banner', '-loglevel', 'error', '-f', 'concat', '-safe', '0', '-i', 'frames.ffconcat',
        '-vf', 'fps=30,format=yuv420p', '-c:v', 'libvpx-vp9', '-crf', '35', '-b:v', '0', '-row-mt', '1',
        '-deadline', 'good', '-cpu-used', '2', '-an', PLAYTHROUGH_VIDEO,
      ], { cwd: framesDir, encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 });
      if (encoded.status !== 0 || !existsSync(PLAYTHROUGH_VIDEO)) {
        throw new Error(`ffmpeg playthrough encode failed (${encoded.status}): ${encoded.stderr?.slice(-1200)}`);
      }
      const durationSec = frameTimes.length > 1 ? frameTimes[frameTimes.length - 1] - frameTimes[0] : 0;
      recording = { path: PLAYTHROUGH_VIDEO, frames: frameTimes.length, durationSec, bytes: statSync(PLAYTHROUGH_VIDEO).size };
      rmSync(framesDir, { recursive: true, force: true });
    }
    const physicsStages = {
      baseline: beforePhysics,
      singlePress: singleHoldPhysics,
      afterSingleRelease: reboundPhysics,
      pinchInward: squeezePhysics,
      pinchStretched: pinchPhysics,
      afterPinchRelease,
      beforeReset: beforeResetPhysics,
      afterReset: resetPhysics,
    };
    const fps = samples.map((sample) => sample.fps).sort((a, b) => a - b);
    const median = (values) => {
      const sorted = values.slice().sort((a, b) => a - b);
      if (sorted.length === 0) return null;
      const mid = sorted.length >> 1;
      return sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
    };
    const highSamples = samples.filter((sample) => sample.tier === 'high');
    const mediumSamples = samples.filter((sample) => sample.tier === 'medium');
    const steadySamples = samples.filter((sample) => sample.fps > 0);
    const transitionIndex = samples.findIndex((sample) => sample.tier === 'medium');
    const preTransitionFps = transitionIndex > 0
      ? median(samples.slice(0, transitionIndex).filter((sample) => sample.fps > 0).map((sample) => sample.fps))
      : null;
    const transitionSmooth = transitionIndex <= 0 || preTransitionFps === null
      ? true
      : samples[transitionIndex].fps >= preTransitionFps * 0.7;
    const performanceFor = (group) => ({
      sampleCount: group.length,
      fpsMedian: median(group.filter((sample) => sample.fps > 0).map((sample) => sample.fps)),
      frameMsAvgMedian: median(group.filter((sample) => sample.fps > 0).map((sample) => sample.frameMsAvg)),
      drawCallsMax: group.length ? Math.max(...group.map((sample) => sample.drawCalls)) : null,
      trianglesMax: group.length ? Math.max(...group.map((sample) => sample.triangles)) : null,
      physicsStepMsAvgMax: group.length ? Math.max(...group.map((sample) => sample.physicsStepMsAvg)) : null,
    });
    const dprWithinCap = before.metrics.pixelRatio > 0 && before.metrics.pixelRatio <= 1.5 + 1e-6
      && before.gl.drawingBufferSize[0] <= Math.ceil(before.canvas.cssWidth * 1.5) + 1
      && before.gl.drawingBufferSize[1] <= Math.ceil(before.canvas.cssHeight * 1.5) + 1;
    const highTierBudget = highSamples.length > 0 && highSamples.every((sample) => sample.grid === '48x48' && sample.capacity === 180 && sample.particles <= 180 && sample.drawCalls <= 16);
    const mediumTierBudget = before.metrics.qualityTier === 'medium' && before.metrics.gridColumns === 36 && before.metrics.gridRows === 36
      && before.metrics.particleCapacity === 90 && before.metrics.particleCount <= 90
      && mediumSamples.every((sample) => sample.grid === '36x36' && sample.capacity === 90 && sample.particles <= 90 && sample.drawCalls <= 16);
    const volumeStages = [singleHoldPhysics, reboundPhysics, squeezePhysics, pinchPhysics, afterPinchRelease, beforeResetPhysics];
    const resetPreservedTier = resetSnapshot.metrics.qualityTier === beforeReset.metrics.qualityTier
      && resetSnapshot.metrics.pixelRatio === beforeReset.metrics.pixelRatio
      && resetSnapshot.metrics.qualityTier === 'medium';
    const shotFps = (name) => Number.parseFloat(screenshotTelemetry[name]?.hud.fps ?? 'NaN');
    const previewWarmedUp = screenshotTelemetry.preview.metrics.frameCount >= 20
      && screenshotTelemetry.preview.metrics.fps >= 20
      && shotFps('preview') >= 20
      && screenshotTelemetry.preview.metrics.shardsDetached === 0
      && screenshotTelemetry.preview.hud.shell === '0 / 64';
    const gestureScreenshotsReal = screenshotTelemetry.press.metrics.activePointers === 1
      && screenshotTelemetry.press.metrics.shardsDetached > 0
      && shotFps('press') >= 20
      && screenshotTelemetry.pinch.metrics.activePointers === 2
      && screenshotTelemetry.pinch.metrics.shardsDetached > screenshotTelemetry.press.metrics.shardsDetached
      && shotFps('pinch') >= 20
      && afterReset.metrics.resetCount === 1 && afterReset.metrics.shardsDetached === 0
      && shotFps('reset') >= 20;
    const checks = {
      webgl2: before.webgl2 && before.diagnostics.renderer === 'WebGL2',
      glNoError: [before, afterPinchMove, whileResetHeld, resetSnapshot, afterReset].every((state) => state.gl.error === 0),
      targetWeb: before.metrics.target === 'web',
      bootErrorHidden: before.bootErrorHidden === true,
      noRuntimeErrors: runtimeErrors.length === 0,
      singleStart: gestures.singleStart.lastGesture === '单指按下' && gestures.singleStart.activePointers === 1,
      singleMove: gestures.singleMove.lastGesture === '单指移动' && gestures.singleMove.activePointers === 1 && gestures.singleMove.value > 0,
      singleEnd: gestures.singleEnd.lastGesture === '单指抬起' && gestures.singleEnd.activePointers === 0,
      pinchStart: gestures.pinchStart.lastGesture === '双指捏合开始' && gestures.pinchStart.activePointers === 2,
      pinchInward: gestures.pinchInward.lastGesture === '双指捏合移动' && gestures.pinchInward.activePointers === 2 && gestures.pinchInward.value < 1,
      pinchMove: gestures.pinchMove.lastGesture === '双指捏合移动' && gestures.pinchMove.activePointers === 2 && gestures.pinchMove.value > 1,
      pinchRelease: gestures.afterRelease.activePointers === 0 && gestures.afterRelease.lastGesture === '单指抬起',
      drawCallsWithinM1Budget: samples.every((sample) => sample.drawCalls > 0 && sample.drawCalls <= 16) && afterReset.metrics.drawCalls <= 16,
      dprCappedAt1_5: dprWithinCap,
      highTier48x48_180: highTierBudget,
      mediumTier36x36_90: mediumTierBudget,
      autoDowngradeOnSlowSoftware: softwareRenderer ? autoDowngradeObserved : true,
      smoothTierTransition: transitionSmooth && (!softwareRenderer || !autoDowngradeObserved || (before.metrics.pixelRatio <= 1.5 && before.metrics.qualityTier === 'medium')),
      volumeConservedBelow3Percent: volumeStages.every((stage) => Math.abs(stage.volumeError) < 0.03),
      shellFracturesUnderLoad: singleHoldPhysics.detached > 0 && pinchPhysics.detached >= singleHoldPhysics.detached,
      lavaFlowsFromPressure: singleHoldPhysics.maxMix > 0.0001 && singleHoldPhysics.maxOffset > 0.001 && singleHoldPhysics.maxParticleDrift > 0.0001,
      contactDeformsGel: singleHoldPhysics.maxHeightDeviation > 0.05 && squeezePhysics.maxHeightDeviation > 0.02 && pinchPhysics.maxOffset > 0.001,
      shardsAndParticlesInsideSdf: volumeStages.every((stage) => stage.maxPenetration <= 0.001) && resetPhysics.maxPenetration <= 0.001,
      resetHitTest: resetHit === true,
      resetPointerCaptured: whileResetHeld.metrics.activePointers === 1
        && whileResetHeld.metrics.resetCount === beforeReset.metrics.resetCount
        && whileResetHeld.metrics.lastGesture !== '单指按下',
      resetTriggeredOnRelease: resetSnapshot.metrics.resetCount === beforeReset.metrics.resetCount + 1
        && resetSnapshot.metrics.lastResetAtStep >= beforeResetPhysics.step
        && resetSnapshot.metrics.physicsSteps < resetSnapshot.metrics.lastResetAtStep
        && resetSnapshot.metrics.activePointers === 0
        && resetSnapshot.metrics.lastGesture === '等待触控',
      resetRestoresFourLayers: resetPhysics.detached === 0 && resetPhysics.eventCount === 0
        && resetPhysics.attached === resetPhysics.shardCount && resetPhysics.shardCount === 64
        && resetPhysics.particleCount === 90
        && resetPhysics.maxHeightDeviation < 0.0001 && resetPhysics.maxOffset < 0.0001
        && resetPhysics.maxMix < 0.000001 && resetPhysics.maxParticleDrift < 0.001
        && resetPhysics.maxSpeed < 0.02
        && Math.abs(resetPhysics.volumeError) < 0.00001,
      resetPreservesTierAndDpr: resetPreservedTier,
      cleanPreviewHidesDebugHud: cleanPreviewReady,
      noConsoleErrors: consoleMessages.filter((entry) => entry.level === 'error').length === 0,
      noAutoplayWarnings: consoleMessages.filter((entry) => /autoplay/i.test(entry.text)).length === 0,
      recordingCapturedWhenRequested: process.env.MEASURE_RECORD !== '1' || (recording !== null && recording.frames > 20 && recording.bytes > 10000),
      previewScreenshotSkipsColdStart: previewWarmedUp,
      pressureScreenshotsUseLiveGestures: gestureScreenshotsReal,
      ...m3Checks,
      ...m4Checks,
      ...m41Checks,
    };
    report = {
      ok: Object.values(checks).every(Boolean),
      measuredAt: new Date().toISOString(),
      environment: { platform: process.platform, arch: process.arch, node: process.version, chromePath, userAgent: before.userAgent, renderer: before.gl.renderer },
      viewport: VIEWPORT,
      softwareRenderer, autoDowngradeObserved, forcedFallback,
      checks,
      samples,
      summary: {
        fpsMedian: median(steadySamples.map((sample) => sample.fps)), fpsMin: fps[0], fpsMax: fps[fps.length - 1],
        frameMsAvgMedian: median(steadySamples.map((sample) => sample.frameMsAvg)),
        drawCalls: Math.max(...samples.map((sample) => sample.drawCalls)),
        triangles: Math.max(...samples.map((sample) => sample.triangles)),
        rAFframesObserved: samples[samples.length - 1].frameCount - samples[0].frameCount,
        performanceByTier: { high: performanceFor(highSamples), medium: performanceFor(mediumSamples) },
        preTransitionFpsMedian: preTransitionFps,
        transitionSample: transitionIndex > 0 ? samples[transitionIndex] : null,
      },
      gl: before.gl, canvas: before.canvas, diagnostics: before.diagnostics,
      gestures, physicsStages, runtimeErrors,
      consoleMessages,
      resetProbe: { x: resetX, y: resetY, width: buttonWidth, height: buttonHeight, hit: resetHit, elementAtPoint: resetElement,
        whileHeld: whileResetHeld.metrics, afterRelease: resetSnapshot.metrics },
      screenshots: { high: SCREENSHOT, press: PRESS_SCREENSHOT, pinch: PINCH_SCREENSHOT, reset: RESET_SCREENSHOT, clean: CLEAN_SCREENSHOT },
      screenshot: SCREENSHOT, pressScreenshot: PRESS_SCREENSHOT, pinchScreenshot: PINCH_SCREENSHOT, resetScreenshot: RESET_SCREENSHOT, cleanScreenshot: CLEAN_SCREENSHOT,
      recording,
      screenshotTelemetry,
      m3,
      m4: { metrics: { qualityTier: before.metrics.qualityTier, effectiveRenderDpr: before.metrics.effectiveRenderDpr, drawingBuffer:[before.metrics.drawingBufferWidth, before.metrics.drawingBufferHeight], audioBackend: before.metrics.audioBackend, adaptiveRenderScale: before.metrics.adaptiveRenderScale }, debugCards: before.debugCards, adaptiveProbe, adaptiveRecoveredAtFloor },
      m41: { steps: m41.steps, screenshots: m41.screenshots, checks: m41Checks },
      domOverlay: afterPinchMove.domOverlay,
      resetDomOverlay: afterReset.domOverlay,
    };
    writeFileSync(REPORT, JSON.stringify(report, null, 2));
    process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
    if (!report.ok) process.exitCode = 1;
  } finally {
    try { socket?.close(); } catch { /* already closed */ }
    if (chrome.exitCode === null) {
      chrome.kill('SIGTERM');
      await Promise.race([new Promise((done) => chrome.once('exit', done)), sleep(1500)]);
      if (chrome.exitCode === null) chrome.kill('SIGKILL');
    }
    await new Promise((done) => server.close(done));
    rmSync(profile, { recursive: true, force: true });
  }
}

main().catch((error) => {
  process.stderr.write(`[measure:web] ${error.stack ?? error}\n`);
  process.exitCode = 1;
});

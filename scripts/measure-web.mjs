#!/usr/bin/env node
/**
 * Real-browser acceptance probe for dist/web. Uses only Node built-ins:
 * a local static server, headless Chrome and the DevTools protocol.
 * CHROME_PATH may point at any recent Chrome/Chromium binary.
 */
import http from 'node:http';
import net from 'node:net';
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { dirname, extname, join, resolve, sep } from 'node:path';

const ROOT = resolve(import.meta.dirname, '..');
const WEB_ROOT = join(ROOT, 'dist', 'web');
const REPORT_DIR = join(ROOT, 'dist', '_reports');
const SCREENSHOT = join(REPORT_DIR, 'web-preview.png');
const PRESS_SCREENSHOT = join(REPORT_DIR, 'web-press.png');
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
    } else if (packet.method === 'Log.entryAdded' && packet.params.entry.level === 'error') {
      runtimeErrors.push(`${packet.params.entry.text} (${packet.params.entry.url ?? 'page'})`);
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
  return { socket, send, runtimeErrors };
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
    const { send, runtimeErrors } = devtools;
    await send('Page.enable');
    await send('Runtime.enable');
    await send('Log.enable');
    await send('Emulation.setDeviceMetricsOverride', VIEWPORT);
    await send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 });
    await send('Page.navigate', { url: `http://127.0.0.1:${address.port}/` });
    const evaluate = async (expression) => {
      const result = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
      if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description ?? result.exceptionDetails.text);
      return result.result.value;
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
    const snapshotExpression = `(() => {
      const game = window.__squishGame;
      const renderer = game.stageRenderer.renderer;
      const gl = renderer.getContext();
      const debug = gl.getExtension('WEBGL_debug_renderer_info');
      return JSON.stringify({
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
        bootErrorHidden: document.getElementById('boot-error')?.hidden ?? null,
        webgl2: renderer.capabilities.isWebGL2,
        userAgent: navigator.userAgent,
      });
    })()`;
    const snapshot = async () => JSON.parse(await evaluate(snapshotExpression));
    await sleep(1800);
    const samples = [];
    for (let index = 0; index < 6; index++) {
      const state = await snapshot();
      samples.push({ fps: state.metrics.fps, frameMsAvg: state.metrics.frameMsAvg, frameMsMax: state.metrics.frameMsMax,
        frameCount: state.metrics.frameCount, drawCalls: state.metrics.drawCalls, triangles: state.metrics.triangles });
      await sleep(550);
    }
    const before = await snapshot();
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
    await sleep(70);
    gestures.singleStart = await gestureState();
    await touch('touchMove', [[208, 500, 1]]);
    await sleep(70);
    gestures.singleMove = await gestureState();
    const pressed = await snapshot();
    const pressShot = await send('Page.captureScreenshot', { format: 'png', fromSurface: true });
    writeFileSync(PRESS_SCREENSHOT, Buffer.from(pressShot.data, 'base64'));
    gestures.singleHold = {
      activePointers: pressed.metrics.activePointers,
      physicsSteps: pressed.metrics.physicsSteps,
      physicsVolumeError: pressed.metrics.physicsVolumeError,
      shardsDetached: pressed.metrics.shardsDetached,
      glError: pressed.gl.error,
    };
    await touch('touchEnd', []);
    await sleep(70);
    gestures.singleEnd = await gestureState();
    await touch('touchStart', [[160, 470, 11], [270, 470, 12]]);
    await sleep(70);
    gestures.pinchStart = await gestureState();
    await touch('touchMove', [[118, 462, 11], [312, 478, 12]]);
    await sleep(160);
    gestures.pinchMove = await gestureState();
    const afterPinchMove = await snapshot();
    await sleep(220);
    const screenshotResult = await send('Page.captureScreenshot', { format: 'png', fromSurface: true });
    writeFileSync(SCREENSHOT, Buffer.from(screenshotResult.data, 'base64'));
    await touch('touchEnd', []);
    await sleep(100);
    gestures.afterRelease = await gestureState();
    const fps = samples.map((sample) => sample.fps).sort((a, b) => a - b);
    const checks = {
      webgl2: before.webgl2 && before.diagnostics.renderer === 'WebGL2',
      glNoError: before.gl.error === 0 && afterPinchMove.gl.error === 0,
      targetWeb: before.metrics.target === 'web',
      bootErrorHidden: before.bootErrorHidden === true,
      noRuntimeErrors: runtimeErrors.length === 0,
      singleStart: gestures.singleStart.lastGesture === '单指按下' && gestures.singleStart.activePointers === 1,
      singleMove: gestures.singleMove.lastGesture === '单指移动' && gestures.singleMove.activePointers === 1 && gestures.singleMove.value > 0,
      singleEnd: gestures.singleEnd.lastGesture === '单指抬起' && gestures.singleEnd.activePointers === 0,
      pinchStart: gestures.pinchStart.lastGesture === '双指捏合开始' && gestures.pinchStart.activePointers === 2,
      pinchMove: gestures.pinchMove.lastGesture === '双指捏合移动' && gestures.pinchMove.activePointers === 2 && gestures.pinchMove.value > 1,
      pinchRelease: gestures.afterRelease.activePointers === 0 && gestures.afterRelease.lastGesture === '单指抬起',
      drawCallsWithinBudget: samples.every((sample) => sample.drawCalls > 0 && sample.drawCalls <= 18),
    };
    report = {
      ok: Object.values(checks).every(Boolean),
      measuredAt: new Date().toISOString(),
      environment: { platform: process.platform, arch: process.arch, node: process.version, chromePath, userAgent: before.userAgent },
      viewport: VIEWPORT,
      checks,
      samples,
      summary: {
        fpsMedian: (fps[2] + fps[3]) / 2, fpsMin: fps[0], fpsMax: fps[fps.length - 1],
        frameMsAvgMedian: samples.map((sample) => sample.frameMsAvg).sort((a, b) => a - b)[3],
        drawCalls: Math.max(...samples.map((sample) => sample.drawCalls)),
        triangles: Math.max(...samples.map((sample) => sample.triangles)),
        rAFframesObserved: samples[samples.length - 1].frameCount - samples[0].frameCount,
      },
      gl: before.gl, canvas: before.canvas, diagnostics: before.diagnostics,
      gestures, runtimeErrors, screenshot: SCREENSHOT, pressScreenshot: PRESS_SCREENSHOT,
      domOverlay: afterPinchMove.domOverlay,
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

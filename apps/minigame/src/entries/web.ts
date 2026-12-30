import { Game } from '../app/Game';
import { createBridge } from '../platform';
import { DomDebugOverlay } from '../ui/DomDebugOverlay';
import { resolveGameFeatureFlags } from '../app/featureFlags';

function showBootError(error: unknown): void {
  const panel = document.getElementById('boot-error');
  const detail = document.getElementById('boot-error-detail');
  if (panel) panel.hidden = false;
  if (detail) detail.textContent = `WebGL2 预览初始化失败：${error instanceof Error ? error.message : String(error)}`;
}

try {
  const game = new Game(createBridge(), resolveGameFeatureFlags(window.location.search));
  // The product surface is the WebGL canvas plus its in-game UI texture.
  // The developer HUD is opt-in (`?debug=1`) so it never overlaps the header,
  // coach pill or drawer; `?clean=1` stays a valid alias for the clean surface.
  const debugMode = new URLSearchParams(window.location.search).has('debug');
  const overlay = debugMode ? new DomDebugOverlay(game) : null;
  game.start();
  // Expose diagnostics for real-browser acceptance measurements.
  (window as unknown as { __squishGame?: Game }).__squishGame = game;
  (window as unknown as { __squishOverlay?: DomDebugOverlay | null }).__squishOverlay = overlay;
} catch (error) {
  showBootError(error);
  throw error;
}

import { Game } from '../app/Game';
import { DEFAULT_SKU_ID, getMainPackageSku } from '../config/mainCatalog';
import { createBridge } from '../platform';
import { DomDebugOverlay } from '../ui/DomDebugOverlay';

function showBootError(error: unknown): void {
  const panel = document.getElementById('boot-error');
  const detail = document.getElementById('boot-error-detail');
  if (panel) panel.hidden = false;
  if (detail) detail.textContent = `WebGL2 预览初始化失败：${error instanceof Error ? error.message : String(error)}`;
}

try {
  const game = new Game(createBridge());
  // Normal preview carries the developer HUD and live coach. `?clean=1`
  // hides that whole HTML layer and leaves only the canvas + in-game pill.
  const cleanMode = new URLSearchParams(window.location.search).has('clean');
  const overlay = cleanMode ? null : new DomDebugOverlay(game, getMainPackageSku(DEFAULT_SKU_ID));
  game.start();
  // Expose diagnostics for real-browser acceptance measurements.
  (window as unknown as { __squishGame?: Game }).__squishGame = game;
  (window as unknown as { __squishOverlay?: DomDebugOverlay | null }).__squishOverlay = overlay;
} catch (error) {
  showBootError(error);
  throw error;
}

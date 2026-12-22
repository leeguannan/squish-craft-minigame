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
  const overlay = new DomDebugOverlay(game, getMainPackageSku(DEFAULT_SKU_ID));
  game.start();
  // Expose read-only diagnostics for browser-based M0 acceptance measurements.
  (window as unknown as { __squishGame?: Game }).__squishGame = game;
  (window as unknown as { __squishOverlay?: DomDebugOverlay }).__squishOverlay = overlay;
} catch (error) {
  showBootError(error);
  throw error;
}

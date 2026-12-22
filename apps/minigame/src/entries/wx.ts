import { Game } from '../app/Game';
import { createBridge } from '../platform';

/**
 * WeChat Mini Game entry. No DOM, document or window is referenced: canvas,
 * timing, touch, lifecycle and audio all arrive through IPlatformBridge.
 */
const game = new Game(createBridge());
game.start();
(globalThis as unknown as { __squishGame?: Game }).__squishGame = game;

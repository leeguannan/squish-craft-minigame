import { Game } from '../app/Game';
import { createBridge } from '../platform';

/** Non-DOM target entry: every host capability arrives through IPlatformBridge. */
const game = new Game(createBridge());
game.start();
(globalThis as unknown as { __squishGame?: Game }).__squishGame = game;

import type { BridgeCreateOptions, IPlatformBridge, PlatformTarget } from '../bridge';
import { QuickGameBridge } from '../quickgame';

export const TARGET: PlatformTarget = 'harmony';

export function createPlatformBridge(options: BridgeCreateOptions = {}): IPlatformBridge {
  return new QuickGameBridge('harmony', options);
}

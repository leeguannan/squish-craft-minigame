import type { BridgeCreateOptions, IPlatformBridge, PlatformTarget } from '../bridge';
import { QuickGameBridge } from '../quickgame';

export const TARGET: PlatformTarget = 'xiaomi';

export function createPlatformBridge(options: BridgeCreateOptions = {}): IPlatformBridge {
  return new QuickGameBridge('xiaomi', options);
}

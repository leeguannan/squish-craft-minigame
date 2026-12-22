import type { BridgeCreateOptions, IPlatformBridge, PlatformTarget } from '../bridge';
import { WebBridge } from '../web';

export const TARGET: PlatformTarget = 'web';

export function createPlatformBridge(options: BridgeCreateOptions = {}): IPlatformBridge {
  return new WebBridge(options);
}

import type { BridgeCreateOptions, IPlatformBridge, PlatformTarget } from '../bridge';
import { DouyinBridge } from '../douyin';

export const TARGET: PlatformTarget = 'tt';

export function createPlatformBridge(options: BridgeCreateOptions = {}): IPlatformBridge {
  return new DouyinBridge(options);
}

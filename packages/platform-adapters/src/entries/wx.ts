import type { BridgeCreateOptions, IPlatformBridge, PlatformTarget } from '../bridge';
import { WeChatBridge } from '../wechat';

export const TARGET: PlatformTarget = 'wx';

export function createPlatformBridge(options: BridgeCreateOptions = {}): IPlatformBridge {
  return new WeChatBridge(options);
}

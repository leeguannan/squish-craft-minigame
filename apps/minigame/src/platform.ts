import type { BridgeCreateOptions, IPlatformBridge } from '@squish-craft/platform-adapters';
import { createPlatformBridge } from '@squish-craft/platform-adapters/target';

/**
 * The `target` package export is resolved at build time: Vite takes its
 * `default` (web), while the wx bundle enables the `squish-wx` condition.
 * Only the selected adapter module enters the module graph, so the other
 * platform and its host globals are absent from the emitted bundle.
 */
export function createBridge(options: BridgeCreateOptions = {}): IPlatformBridge {
  return createPlatformBridge(options);
}

export const TARGET_PLATFORM: 'web' | 'wx' | 'tt' | 'harmony' | 'xiaomi' = __TARGET_PLATFORM__;

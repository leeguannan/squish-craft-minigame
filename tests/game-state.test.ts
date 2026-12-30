import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createDefaultProgress,
  evaluateInterstitial,
  evaluateRewarded,
  INTERSTITIAL_MIN_INTERVAL_MS,
  NEW_USER_GRACE_MS,
  parseProgress,
  recordInterstitialShown,
  recordKnead,
  serializeProgress,
  setPreferences,
  unlockSku,
  isSkuUnlocked,
  selectSku,
} from '../packages/game-state/src/index';

const FREE = ['salted_egg_lava', 'pure_milk_brick'] as const;
const VALID = ['salted_egg_lava', 'pure_milk_brick', 'lava_fried_egg', 'crispy_apple_tart'] as const;
const T0 = Date.UTC(2026, 11, 30, 8, 0, 0);
const OPTIONS = { nowMs: T0, validSkuIds: VALID, freeSkuIds: FREE };

function playedProgress(nowMs: number) {
  let p = createDefaultProgress(nowMs - NEW_USER_GRACE_MS, FREE, 'salted_egg_lava');
  p = recordKnead(p, 'salted_egg_lava', 7000);
  p = recordKnead(p, 'pure_milk_brick', 7000);
  p = unlockSku(p, 'lava_fried_egg');
  p = recordKnead(p, 'lava_fried_egg', 7000);
  return p;
}

test('default progress starts with both main-package SKUs unlocked and the first selected', () => {
  const p = createDefaultProgress(T0, FREE);
  assert.deepEqual(p.unlockedSkuIds, ['salted_egg_lava', 'pure_milk_brick']);
  assert.equal(p.selectedSkuId, 'salted_egg_lava');
  assert.equal(p.muted, false);
  assert.equal(p.hapticsEnabled, true);
  assert.equal(p.firstSeenAtMs, T0);
  assert.equal(isSkuUnlocked(p, 'lava_fried_egg', FREE), false);
});

test('corrupt or version-mismatched saves fall back safely instead of throwing', () => {
  for (const raw of ['not json', '{}', '[]', '{"version":99}', null, '']) {
    const p = parseProgress(raw as string | null, OPTIONS);
    assert.equal(p.version, 1);
    assert.deepEqual(p.unlockedSkuIds, ['salted_egg_lava', 'pure_milk_brick']);
    assert.equal(p.firstSeenAtMs, T0);
  }
});

test('parser keeps only valid unlocked IDs, restores free SKUs and clamps future timestamps', () => {
  const raw = JSON.stringify({
    version: 1,
    unlockedSkuIds: ['crispy_apple_tart', 'unknown', 'crispy_apple_tart'],
    muted: true,
    hapticsEnabled: 'yes',
    firstSeenAtMs: T0 + 9_999_999,
    totalKneadMs: -4,
    playedSkuIds: ['pure_milk_brick', 'bogus'],
    lastInterstitialAtMs: T0 + 5000,
    interstitialDay: '2026-12-30',
    interstitialCountToday: 2.9,
    selectedSkuId: 'lava_fried_egg',
  });
  const p = parseProgress(raw, OPTIONS);
  assert.deepEqual(p.unlockedSkuIds, ['salted_egg_lava', 'pure_milk_brick', 'crispy_apple_tart']);
  assert.equal(p.muted, true);
  assert.equal(p.hapticsEnabled, true);
  assert.equal(p.firstSeenAtMs, T0);
  assert.equal(p.lastInterstitialAtMs, T0);
  assert.equal(p.playedSkuIds[0], 'pure_milk_brick');
  assert.equal(p.playedSkuIds.length, 1);
  assert.equal(p.interstitialCountToday, 2);
  // The stored selection is locked, so it cannot be restored as the selected SKU.
  assert.equal(p.selectedSkuId, 'salted_egg_lava');
});

test('serialize/parse round-trips progress and preference changes are immutable', () => {
  let p = createDefaultProgress(T0, FREE);
  p = unlockSku(p, 'lava_fried_egg');
  p = selectSku(p, 'lava_fried_egg', true);
  assert.equal(selectSku(p, 'crispy_apple_tart', false).selectedSkuId, 'lava_fried_egg');
  p = setPreferences(p, { muted: true, hapticsEnabled: false });
  const restored = parseProgress(serializeProgress(p), { ...OPTIONS, validSkuIds: VALID });
  assert.deepEqual(restored.unlockedSkuIds, p.unlockedSkuIds);
  assert.equal(restored.selectedSkuId, 'lava_fried_egg');
  assert.equal(restored.muted, true);
  assert.equal(restored.hapticsEnabled, false);
});

test('interstitial is blocked during kneading and across the whole ten-minute new-user window', () => {
  const p = playedProgress(T0);
  assert.deepEqual(evaluateInterstitial({ progress: p, nowMs: T0, kneading: true, lastReleaseAtMs: 0 }), { allowed: false, reason: 'kneading' });
  assert.deepEqual(
    evaluateInterstitial({ progress: { ...p, firstSeenAtMs: T0 }, nowMs: T0 + NEW_USER_GRACE_MS - 1, kneading: false, lastReleaseAtMs: 0 }),
    { allowed: false, reason: 'new_user_grace' },
  );
  const fresh = createDefaultProgress(T0, FREE);
  assert.equal(evaluateInterstitial({ progress: fresh, nowMs: T0, kneading: false, lastReleaseAtMs: 0 }).reason, 'new_user_grace');
  const shortPlay = recordKnead(createDefaultProgress(T0 - NEW_USER_GRACE_MS, FREE), 'salted_egg_lava', 19_999);
  assert.equal(evaluateInterstitial({ progress: shortPlay, nowMs: T0, kneading: false, lastReleaseAtMs: 0 }).reason, 'not_enough_play');
  const twoSkus = recordKnead(recordKnead(createDefaultProgress(T0 - NEW_USER_GRACE_MS, FREE), 'salted_egg_lava', 10_000), 'pure_milk_brick', 10_000);
  assert.equal(evaluateInterstitial({ progress: twoSkus, nowMs: T0, kneading: false, lastReleaseAtMs: 0 }).reason, 'not_enough_play');
});

test('interstitial allows after three SKUs and twenty seconds, then enforces release, cooldown, day and daily caps', () => {
  const p = playedProgress(T0);
  assert.deepEqual(evaluateInterstitial({ progress: p, nowMs: T0, kneading: false, lastReleaseAtMs: T0 - 1000 }), { allowed: false, reason: 'post_release_guard' });
  const allowed = evaluateInterstitial({ progress: p, nowMs: T0, kneading: false, lastReleaseAtMs: T0 - 20_000 });
  assert.deepEqual(allowed, { allowed: true, reason: 'allowed' });

  let shown = recordInterstitialShown(p, T0);
  assert.equal(shown.interstitialCountToday, 1);
  assert.equal(evaluateInterstitial({ progress: shown, nowMs: T0 + INTERSTITIAL_MIN_INTERVAL_MS - 1, kneading: false, lastReleaseAtMs: 0 }).reason, 'cooldown');
  assert.equal(evaluateInterstitial({ progress: shown, nowMs: T0 + INTERSTITIAL_MIN_INTERVAL_MS, kneading: false, lastReleaseAtMs: 0 }).allowed, true);

  // Four more on the same day reach the cap of five; sixth is denied.
  let t = T0;
  for (let i = 0; i < 4; i++) {
    t += INTERSTITIAL_MIN_INTERVAL_MS;
    shown = recordInterstitialShown(shown, t);
  }
  assert.equal(shown.interstitialCountToday, 5);
  assert.equal(evaluateInterstitial({ progress: shown, nowMs: t + INTERSTITIAL_MIN_INTERVAL_MS, kneading: false, lastReleaseAtMs: 0 }).reason, 'daily_limit');
  // Next UTC day the counter starts from one again.
  const nextDay = recordInterstitialShown(shown, t + 24 * 3600 * 1000);
  assert.equal(nextDay.interstitialCountToday, 1);
  assert.equal(nextDay.interstitialDay, '2026-12-31');
});

test('rewarded video requires an idle, non-kneading session with a filled placement', () => {
  assert.equal(evaluateRewarded({ kneading: false, busy: false, available: true }).allowed, true);
  assert.equal(evaluateRewarded({ kneading: true, busy: false, available: true }).reason, 'kneading');
  assert.equal(evaluateRewarded({ kneading: false, busy: true, available: true }).reason, 'busy');
  assert.equal(evaluateRewarded({ kneading: false, busy: false, available: false }).reason, 'no_fill');
});

test('recordKnead accumulates milliseconds and marks a SKU as played once', () => {
  let p = createDefaultProgress(T0, FREE);
  p = recordKnead(p, 'salted_egg_lava', 1200);
  p = recordKnead(p, 'salted_egg_lava', 300);
  p = recordKnead(p, 'salted_egg_lava', -100);
  p = recordKnead(p, 'pure_milk_brick', Number.NaN);
  assert.equal(p.totalKneadMs, 1500);
  assert.deepEqual(p.playedSkuIds, ['salted_egg_lava']);
  assert.equal(recordKnead(p, '', 100).totalKneadMs, 1500);
});

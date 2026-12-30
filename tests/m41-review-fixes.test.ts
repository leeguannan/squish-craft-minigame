import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import {
  SEAL_FRAME_SIZE,
  SEAL_GLYPH_BOX_FACTOR,
  TITLE_BASELINE_Y,
  layoutSealGlyphs,
  sealCenterYFor,
  titleFontSizeFor,
} from '../apps/minigame/src/render/PrintSeal';
import { HEADER_HEIGHT, headerTopFor } from '../apps/minigame/src/ui/safeLayout';
import { normalizeMenuButtonRect } from '../packages/platform-adapters/src/bridge';
import { WeChatBridge } from '../packages/platform-adapters/src/wechat';
import { DouyinBridge } from '../packages/platform-adapters/src/douyin';

const skuRoot = fileURLToPath(new URL('../apps/minigame/assets/skus/', import.meta.url));

interface VisualRaw {
  readonly visual: { readonly printTitle: string; readonly sealText: string };
}

function assertSealInsideFrame(text: string, sealSize = SEAL_FRAME_SIZE): ReturnType<typeof layoutSealGlyphs> {
  const layout = layoutSealGlyphs(text, sealSize);
  assert.equal(layout.glyphs.map((g) => g.char).join(''), Array.from(text.trim()).join(''));
  assert.ok(layout.fontSize > 0);
  for (const glyph of layout.glyphs) {
    assert.ok(
      Math.abs(glyph.x) + (layout.fontSize * SEAL_GLYPH_BOX_FACTOR) / 2 <= layout.innerHalf + 1e-9,
      `glyph ${glyph.char} must stay inside the horizontal inner ring for "${text}"`,
    );
    assert.ok(
      Math.abs(glyph.y) + (layout.fontSize * SEAL_GLYPH_BOX_FACTOR) / 2 <= layout.innerHalf + 1e-9,
      `glyph ${glyph.char} must stay inside the vertical inner ring for "${text}"`,
    );
  }
  return layout;
}

test('every SKU seal stays inside its inner ring and clear of the Chinese title', () => {
  const ids = readdirSync(skuRoot, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .sort();
  assert.equal(ids.length, 12);
  for (const id of ids) {
    const raw = JSON.parse(readFileSync(`${skuRoot}${id}/manifest.json`, 'utf8')) as VisualRaw;
    const layout = assertSealInsideFrame(raw.visual.sealText);
    const titleSize = titleFontSizeFor(raw.visual.printTitle);
    const titleBottom = TITLE_BASELINE_Y + titleSize * 0.5 + 4;
    const sealTop = sealCenterYFor(raw.visual.printTitle, SEAL_FRAME_SIZE) - SEAL_FRAME_SIZE / 2;
    assert.ok(sealTop >= titleBottom + 10 - 1e-9, `${id} seal clears the title by at least 10 px`);
    if (id === 'pure_milk_brick') {
      assert.equal(raw.visual.sealText, 'Q弹回正');
      assert.equal(layout.glyphs.length, 4);
      assert.equal(layout.columns, 2);
      assert.equal(layout.rows, 2);
      assert.ok(layout.glyphs.every((glyph) => Math.abs(glyph.x) > 1 && Math.abs(glyph.y) > 1), 'two-by-two grid is used');
    }
  }
});

test('seal layout scales generically for any 1..20 characters without leaving the frame', () => {
  for (let count = 1; count <= 20; count++) {
    const layout = assertSealInsideFrame('捏'.repeat(count));
    assert.equal(layout.glyphs.length, count);
    assert.equal(layout.columns, count <= 3 ? 1 : 2);
    assert.equal(layout.rows, count <= 3 ? count : Math.ceil(count / 2));
    if (count > 1) {
      const positions = new Set(layout.glyphs.map((glyph) => `${glyph.x.toFixed(4)},${glyph.y.toFixed(4)}`));
      assert.equal(positions.size, count, 'no two glyphs overlap');
    }
  }
  assert.deepEqual(layoutSealGlyphs('   ').glyphs.length, 0);
});

test('headerTopFor keeps the HUD below the WeChat/Douyin capsule and never below the top safe area', () => {
  assert.equal(headerTopFor(0, 430, 932, null), 10);
  assert.equal(headerTopFor(44, 375, 667, null), 54);
  const capsule = { left: 281, top: 48, right: 368, bottom: 80 };
  const top = headerTopFor(44, 375, 667, capsule);
  assert.equal(top, 90);
  assert.ok(top >= capsule.bottom + 10);
  assert.ok(top + HEADER_HEIGHT > capsule.bottom);
  assert.equal(headerTopFor(0, 375, 667, { left: 281, top: 250, right: 368, bottom: 290 }), 10, 'a rect below the header band is ignored');
  assert.equal(headerTopFor(0, 375, 667, { left: Number.NaN, top: 48, right: 368, bottom: 80 }), 10);
  assert.equal(headerTopFor(0, 375, 667, { left: 281, top: 80, right: 368, bottom: 40 }), 10);
  assert.equal(headerTopFor(0, 375, 667, { left: 281, top: 60, right: 368, bottom: 400 }), 410, 'a capsule with the same x-band reserves it fully');
  assert.equal(headerTopFor(0, 375, 667, { left: 281, top: 60, right: 368, bottom: 665 }), 667 - HEADER_HEIGHT - 4);
});

test('normalizeMenuButtonRect and the WeChat/Douyin bridges read fresh capsule geometry', () => {
  assert.deepEqual(normalizeMenuButtonRect({ left: -10, top: 8, right: 999, bottom: 80 }, 375, 667), { left: 0, top: 8, right: 375, bottom: 80 });
  assert.equal(normalizeMenuButtonRect({ left: Number.NaN, top: 8, right: 10, bottom: 20 }, 375, 667), undefined);
  assert.equal(normalizeMenuButtonRect({ left: 20, top: 8, right: 20, bottom: 20 }, 375, 667), undefined);
  assert.equal(normalizeMenuButtonRect(null, 375, 667), undefined);

  const info = { windowWidth: 375, windowHeight: 667, pixelRatio: 3, statusBarHeight: 44, safeArea: { top: 44, bottom: 647 } };
  let capsule = { left: 281, top: 48, right: 368, bottom: 80 };
  const host = {
    getWindowInfo: () => info,
    getMenuButtonBoundingClientRect: () => capsule,
  };
  const wx = new WeChatBridge({ host, global: {} });
  const wxFirst = wx.getViewport();
  assert.deepEqual(wxFirst.menuButtonRect, { left: 281, top: 48, right: 368, bottom: 80 });
  assert.equal(wxFirst.safeAreaTop, 44);
  assert.equal(wxFirst.safeAreaBottom, 20);
  assert.ok(headerTopFor(wxFirst.safeAreaTop, wxFirst.width, wxFirst.height, wxFirst.menuButtonRect) >= 90);
  capsule = { left: 276, top: 46, right: 363, bottom: 78 };
  assert.deepEqual(wx.getViewport().menuButtonRect, { left: 276, top: 46, right: 363, bottom: 78 }, 'bridge reads the capsule again on every viewport query');

  const tt = new DouyinBridge({
    host: {
      getWindowInfo: () => info,
      getMenuButtonBoundingClientRect: () => capsule,
    },
    global: {},
  });
  assert.deepEqual(tt.getViewport().menuButtonRect, { left: 276, top: 46, right: 363, bottom: 78 });
  assert.ok(headerTopFor(tt.getViewport().safeAreaTop, 375, 667, tt.getViewport().menuButtonRect) >= 88);
});

test('player-facing sound labels read 轻柔 / 标准 while the saved legacy key stays compatible', () => {
  const uiSource = readFileSync(fileURLToPath(new URL('../apps/minigame/src/ui/GameUi.ts', import.meta.url)), 'utf8');
  const gameSource = readFileSync(fileURLToPath(new URL('../apps/minigame/src/app/Game.ts', import.meta.url)), 'utf8');
  assert.match(uiSource, /legacy \? '声音 · 标准' : '声音 · 轻柔'/);
  assert.match(gameSource, /'声音已切换 · 标准'/);
  assert.equal(uiSource.includes('声音 · 旧版'), false);
  assert.equal(gameSource.includes('声音已切换 · 旧版'), false);
});

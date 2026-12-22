import type { Game } from '../app/Game';
import type { SkuManifest } from '@squish-craft/sku-schema';

function element<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className?: string,
  text?: string,
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className !== undefined) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function telemetryRow(parent: HTMLElement, label: string): HTMLElement {
  const row = element('div', 'telemetry__row');
  row.append(element('span', undefined, label));
  const value = element('span', 'telemetry__value', '—');
  row.append(value);
  parent.append(row);
  return value;
}

/**
 * Browser-only debug chrome. It polls the preallocated telemetry at 4 Hz, so
 * DOM writes and string formatting never occur inside the rAF hot path.
 */
export class DomDebugOverlay {
  readonly root: HTMLElement;
  private readonly timer: ReturnType<typeof setInterval>;
  private readonly fpsValue: HTMLElement;
  private readonly frameValue: HTMLElement;
  private readonly stepValue: HTMLElement;
  private readonly drawValue: HTMLElement;
  private readonly shardValue: HTMLElement;
  private readonly gestureTitle: HTMLElement;
  private readonly gestureDetail: HTMLElement;
  private readonly game: Game;

  constructor(game: Game, sku: SkuManifest) {
    this.game = game;
    const root = element('div', 'hud');
    root.setAttribute('aria-hidden', 'true');
    this.root = root;

    const top = element('div', 'hud__top');
    const brand = element('div', 'brand');
    brand.append(element('span', 'brand__mark', '捏'));
    const brandCopy = element('div');
    brandCopy.append(
      element('p', 'brand__eyebrow', 'SQUISHCRAFT · M1 LIVE'),
      element('h1', 'brand__title', '捏捏工坊'),
      element('p', 'brand__sub', `${sku.name} ${sku.englishLabel} · ${sku.stampText}`),
    );
    brand.append(brandCopy);
    top.append(brand);

    const telemetry = element('div', 'telemetry');
    this.fpsValue = telemetryRow(telemetry, 'FPS');
    this.frameValue = telemetryRow(telemetry, 'FRAME');
    this.stepValue = telemetryRow(telemetry, 'PHYSICS');
    this.drawValue = telemetryRow(telemetry, 'DRAW CALLS');
    this.shardValue = telemetryRow(telemetry, 'SHELL');
    top.append(telemetry);

    const bottom = element('div', 'hud__bottom');
    const hints = element('div', 'hints');
    for (const label of ['单指 · 按压 / 推挤', '双指 · 捏合 / 拉伸']) {
      const hint = element('span', 'hint');
      hint.append(element('span', 'hint__dot'), document.createTextNode(label));
      hints.append(hint);
    }
    const gesture = element('div', 'gesture');
    gesture.append(element('span', undefined, '手势派发器 · LIVE'));
    this.gestureTitle = element('strong', undefined, '等待触控');
    this.gestureDetail = element('span', undefined, 'POINTERS 0');
    gesture.append(this.gestureTitle, this.gestureDetail);
    bottom.append(hints, gesture);
    root.append(top, bottom);
    document.body.append(root);

    this.timer = setInterval(this.refresh, 250);
    this.refresh();
  }

  dispose(): void {
    clearInterval(this.timer);
    this.root.remove();
  }

  private readonly refresh = (): void => {
    const m = this.game.metrics;
    this.root.dataset.quality = m.qualityTier;
    this.fpsValue.textContent = m.fps > 0 ? m.fps.toFixed(1) : '采样中';
    this.fpsValue.classList.toggle('telemetry__value--good', m.fps >= 58);
    this.frameValue.textContent = m.fps > 0 ? `${m.frameMsAvg.toFixed(2)} ms` : '—';
    this.stepValue.textContent = m.fps > 0 ? `${m.physicsStepMsAvg.toFixed(2)} ms · ${m.gridColumns}×${m.gridRows} ${m.qualityTier === 'high' ? 'H' : 'M'}` : '—';
    this.drawValue.textContent = m.drawCalls > 0 ? `${m.drawCalls} · ${m.triangles} tris` : '—';
    this.shardValue.textContent = `${m.shardsDetached} / ${m.shardsTotal}`;
    this.gestureTitle.textContent = m.lastGesture;
    const value = m.lastGesture.includes('双指') ? `scale ${m.gestureValue.toFixed(3)} · v ${m.gestureValueSecondary.toFixed(2)}` : `vx ${m.gestureValue.toFixed(2)} · vy ${m.gestureValueSecondary.toFixed(2)}`;
    this.gestureDetail.textContent = `POINTERS ${m.activePointers} · ${value}`;
  };
}

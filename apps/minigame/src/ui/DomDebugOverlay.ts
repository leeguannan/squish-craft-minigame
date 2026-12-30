import type { Game } from '../app/Game';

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
 * Browser-only debug chrome. It polls preallocated telemetry at 4 Hz; DOM
 * formatting never enters the rAF hot path. `?clean=1` omits this whole layer.
 */
export class DomDebugOverlay {
  readonly root: HTMLElement;
  private readonly timer: ReturnType<typeof setInterval>;
  private readonly fpsValue: HTMLElement;
  private readonly frameValue: HTMLElement;
  private readonly stepValue: HTMLElement;
  private readonly drawValue: HTMLElement;
  private readonly shardValue: HTMLElement;
  private readonly audioValue: HTMLElement;
  private readonly renderValue: HTMLElement;
  private readonly coachTitle: HTMLElement;
  private readonly coachStep: HTMLElement;
  private readonly coachProgress: HTMLElement;
  private readonly gestureDetail: HTMLElement;
  private readonly game: Game;

  constructor(game: Game) {
    this.game = game;
    const root = element('div', 'hud');
    root.setAttribute('aria-hidden', 'true');
    this.root = root;

    const top = element('div', 'hud__top');
    const brand = element('div', 'brand');
    brand.append(element('span', 'brand__mark', '捏'));
    const brandCopy = element('div');
    brandCopy.append(
      element('p', 'brand__eyebrow', 'SQUISHCRAFT · M4 LIVE'),
      element('h1', 'brand__title', '捏捏工坊'),
      element('p', 'brand__sub', 'BAG COLLECTION · DIY · ASMR'),
    );
    brand.append(brandCopy);
    top.append(brand);

    const telemetry = element('div', 'telemetry');
    this.fpsValue = telemetryRow(telemetry, 'FPS');
    this.frameValue = telemetryRow(telemetry, 'FRAME');
    this.stepValue = telemetryRow(telemetry, 'PHYSICS');
    this.drawValue = telemetryRow(telemetry, 'DRAW CALLS');
    this.shardValue = telemetryRow(telemetry, 'SHELL');
    this.audioValue = telemetryRow(telemetry, 'AUDIO');
    this.renderValue = telemetryRow(telemetry, 'RENDER');
    top.append(telemetry);

    // A quiet, changing coach line sits above the in-canvas reset pill.
    const bottom = element('div', 'hud__bottom');
    const coach = element('div', 'coach');
    const coachTop = element('div', 'coach__meta');
    coachTop.append(element('span', 'coach__dot'), (this.coachStep = element('span', undefined, 'STEP 01 / 04')));
    this.coachProgress = element('span', 'coach__progress', '○ ○ ○ ○');
    coachTop.append(this.coachProgress);
    this.coachTitle = element('p', 'coach__title', game.manifest.guidance.initial);
    this.gestureDetail = element('p', 'coach__hint', '单指 · 按压推挤   /   双指 · 捏合拉伸   /   重捏 · 复原');
    coach.append(coachTop, this.coachTitle, this.gestureDetail);
    bottom.append(coach);
    root.append(top, bottom);
    document.body.append(root);

    this.timer = setInterval(this.refresh, 250);
    this.refresh();
  }

  dispose(): void {
    clearInterval(this.timer);
    this.root.remove();
  }

  private stageIndex(maxMix: number): number {
    const p = this.game.physics;
    if (p.detachedCount === 0) return 0;
    if (maxMix < 0.32) return 1;
    if (p.detachedCount < p.shardCount * 0.78) return 2;
    return 3;
  }

  private readonly refresh = (): void => {
    const m = this.game.metrics;
    this.root.dataset.quality = m.qualityTier;
    this.fpsValue.textContent = m.fps > 0 ? m.fps.toFixed(1) : '采样中';
    this.fpsValue.classList.toggle('telemetry__value--good', m.fps >= 58);
    this.frameValue.textContent = m.fps > 0 ? `${m.frameMsAvg.toFixed(2)} ms · p50 ${m.frameTimeP50Ms.toFixed(1)} / p95 ${m.frameTimeP95Ms.toFixed(1)}` : '—';
    this.stepValue.textContent = m.fps > 0 ? `${m.physicsStepMsAvg.toFixed(2)} ms · ${m.gridColumns}×${m.gridRows} ${m.qualityTier === 'high' ? 'H' : 'M'}` : '—';
    this.drawValue.textContent = m.drawCalls > 0 ? `${m.drawCalls} · ${m.triangles} tris` : '—';
    this.shardValue.textContent = `${m.shardsDetached} / ${m.shardsTotal}`;
    this.audioValue.textContent = m.audioBackend;
    const buffer = this.root.dataset.buffer = `${m.drawingBufferWidth}×${m.drawingBufferHeight}`;
    this.renderValue.dataset.buffer = buffer;
    this.renderValue.textContent = `${m.effectiveRenderDpr.toFixed(2)}× DPR · ${m.qualityTier === 'high' ? 'H' : 'M'}${m.adaptiveRenderScale ? ` · scale ${m.renderScale.toFixed(2)}` : ' · 固定 DPR'}`;

    let maxMix = 0;
    const mix = this.game.physics.mix;
    for (let i = 0; i < mix.length; i++) {
      const value = mix[i] ?? 0;
      if (value > maxMix) maxMix = value;
    }
    const stage = this.stageIndex(maxMix);
    const guidance = this.game.manifest.guidance;
    this.coachTitle.textContent = stage === 0 ? guidance.initial : stage === 1 ? guidance.cracked : stage === 2 ? guidance.kneading : guidance.mastered;
    this.coachStep.textContent = `STEP 0${stage + 1} / 04`;
    this.coachProgress.textContent = stage === 0 ? '● ○ ○ ○' : stage === 1 ? '● ● ○ ○' : stage === 2 ? '● ● ● ○' : '● ● ● ●';
    this.root.dataset.stage = String(stage);
    const brandSub = this.root.querySelector('.brand__sub');
    if (brandSub) brandSub.textContent = `${this.game.manifest.name} · ${this.game.manifest.englishLabel} · ${this.game.manifest.stampText}`;
  };
}

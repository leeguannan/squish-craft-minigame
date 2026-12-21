import type { MonetizationTier, SkuCategory, SkuItem } from '../types/workbench';

export interface NewSkuDraft {
  id: string;
  name: string;
  englishLabel: string;
  stampText: string;
  category: SkuCategory;
  monetizationTier: MonetizationTier;
  hasCrust: boolean;
  crustFractureThreshold: number;
  viscosity: number;
  elasticity: number;
  reboundHalfLifeSec: number;
  stretchCohesion: number;
  colorMixRate: number;
  particleType: string;
  particleCount: number;
  audioProfile: string;
  guidanceInitial: string;
  guidanceFollowUp: string;
  bundleBudgetKb: number;
}

export interface SkuValidationResult {
  valid: boolean;
  errors: string[];
  warnings: string[];
}

export const MAX_SKU_BUNDLE_KB = 350;
export const MAX_PARTICLE_COUNT = 200;

export function validateSkuDraft(
  draft: NewSkuDraft,
  existingIds: string[]
): SkuValidationResult {
  const errors: string[] = [];
  const warnings: string[] = [];

  const cleanId = draft.id.trim();
  if (!cleanId) {
    errors.push('SKU 唯一标识（id）不能为空。');
  } else if (!/^[a-z0-9_]{3,36}$/.test(cleanId)) {
    errors.push('SKU 标识仅允许 3–36 位小写字母、数字和下划线（如 durian_puff）。');
  } else if (existingIds.includes(cleanId)) {
    errors.push(`SKU 标识 "${cleanId}" 已存在，请更换唯一标识。`);
  }

  if (!draft.name.trim()) {
    errors.push('中文品名不能为空。');
  } else if (draft.name.trim().length > 10) {
    errors.push('中文品名请控制在 10 字以内，以适配透明袋面丝印排版。');
  }

  if (!draft.englishLabel.trim()) {
    errors.push('英文袋面副标不能为空（如 DURIAN PUFF）。');
  }

  if (!draft.stampText.trim() || draft.stampText.trim().length > 3) {
    errors.push('红色手作印章文案需为 1–3 个字（如：流心、脆壳、爆汁）。');
  }

  if (!draft.guidanceInitial.trim()) {
    errors.push('初始手势引导文案不能为空。');
  }

  if (!draft.audioProfile.trim()) {
    errors.push('必须指定物理声学配置档案（audioProfile）。');
  }

  if (draft.hasCrust) {
    if (draft.crustFractureThreshold < 0.1 || draft.crustFractureThreshold > 1.0) {
      errors.push('开启脆壳时，断裂阈值（crustFractureThreshold）必须在 0.10–1.00 之间。');
    }
  } else if (draft.crustFractureThreshold !== 0) {
    warnings.push('未开启脆壳层，已建议将断裂阈值归零以保持配置整洁。');
  }

  const unitParams: Array<[string, number]> = [
    ['粘滞度 viscosity', draft.viscosity],
    ['弹性 elasticity', draft.elasticity],
    ['拉丝度 stretchCohesion', draft.stretchCohesion],
    ['混色速率 colorMixRate', draft.colorMixRate],
  ];
  for (const [label, value] of unitParams) {
    if (!Number.isFinite(value) || value < 0 || value > 1) {
      errors.push(`${label} 必须在 0.00–1.00 之间。`);
    }
  }

  if (draft.reboundHalfLifeSec < 0.2 || draft.reboundHalfLifeSec > 5.0) {
    errors.push('回弹半衰期（reboundHalfLifeSec）必须在 0.2–5.0 秒之间。');
  }

  if (draft.particleCount < 0 || draft.particleCount > MAX_PARTICLE_COUNT) {
    errors.push(`袋内装饰微粒数量不得超过 ${MAX_PARTICLE_COUNT} 颗（保证单 InstancedMesh 60fps）。`);
  }

  if (draft.bundleBudgetKb <= 0 || draft.bundleBudgetKb > MAX_SKU_BUNDLE_KB) {
    errors.push(`单款 SKU 增量包体预算不得超过 ${MAX_SKU_BUNDLE_KB} KB 红线。`);
  } else if (draft.bundleBudgetKb > 300) {
    warnings.push('包体预算接近 350 KB 红线，建议对贴图启用 WebP/ASTC 压缩。');
  }

  return {
    valid: errors.length === 0,
    errors,
    warnings,
  };
}

export function buildSkuManifestJson(sku: SkuItem): string {
  const manifest = {
    schemaVersion: '1.0.0',
    id: sku.id,
    index: sku.index,
    name: sku.name,
    englishLabel: sku.englishLabel,
    stampText: sku.stampText,
    category: sku.category,
    monetizationTier: sku.monetizationTier,
    bagStyle: {
      widthRatio: 0.78,
      heightRatio: 0.62,
      sealPattern: 'serrated_clear',
      wrinkleIntensity: sku.hasCrust ? 0.85 : 0.72,
    },
    physics: {
      hasCrust: sku.hasCrust,
      crustShardCount: sku.hasCrust ? 64 : 0,
      crustFractureThreshold: sku.hasCrust ? sku.crustFractureThreshold : 0,
      viscosity: sku.viscosity,
      elasticity: sku.elasticity,
      reboundHalfLifeSec: sku.reboundHalfLifeSec,
      stretchCohesion: sku.stretchCohesion,
      colorMixRate: sku.colorMixRate,
    },
    particles: {
      type: sku.particleType,
      count: sku.particleCount,
      instancedMeshLimit: MAX_PARTICLE_COUNT,
    },
    audio: {
      profile: sku.audioProfile,
      bagCrinkleSynth: 'opp_crisp_v1',
      hapticEnabled: true,
    },
    guidance: {
      initial: sku.guidanceInitial,
      followUp: sku.guidanceFollowUp,
    },
    bundleBudgetKb: sku.bundleBudgetKb,
  };

  return JSON.stringify(manifest, null, 2);
}

export function buildSingleSkuAgentPrompt(sku: SkuItem): string {
  return [
    `# 扩展 SKU 接入任务：${sku.name}（\`${sku.id}\`）`,
    '',
    '请严格按照数据驱动扩展规范，在不修改 `packages/physics-core` 与渲染主循环逻辑的前提下，新增以下袋装捏捏乐 SKU：',
    '',
    '1. 在 `apps/minigame/assets/skus/' + sku.id + '/manifest.json` 写入下方已通过校验的配置清单；',
    '2. 生成对应透明袋丝印文字贴图（含中文品名、英文副标、红色手作印章）与基础材质贴图，确保总增量包体 ≤ `' +
      sku.bundleBudgetKb +
      ' KB`；',
    '3. 若 `hasCrust = true`，通过离线工具预生成 64 块 Voronoi 碎片顶点数据；',
    '4. 运行 `npm run test` 验证 SKU Schema 校验器与物理边界单测全部通过。',
    '',
    '```json',
    buildSkuManifestJson(sku),
    '```',
  ].join('\n');
}

import { useMemo, useState } from 'react';
import { Check, Copy, Plus, Search, X } from 'lucide-react';
import { CATEGORY_META, MONETIZATION_LABELS } from '../data/projectData';
import {
  buildSingleSkuAgentPrompt,
  buildSkuManifestJson,
  validateSkuDraft,
  type NewSkuDraft,
} from '../lib/skuSchema';
import { copyTextToClipboard } from '../lib/exportUtils';
import type { MonetizationTier, SkuCategory, SkuItem } from '../types/workbench';

interface SkuBlueprintViewProps {
  skus: SkuItem[];
  onAddSku: (newSku: SkuItem) => void;
}

const EMPTY_DRAFT: NewSkuDraft = {
  id: '',
  name: '',
  englishLabel: '',
  stampText: '',
  category: 'crispy',
  monetizationTier: 'rewarded_ad',
  hasCrust: true,
  crustFractureThreshold: 0.4,
  viscosity: 0.38,
  elasticity: 0.35,
  reboundHalfLifeSec: 1.8,
  stretchCohesion: 0.45,
  colorMixRate: 0.5,
  particleType: '糖霜晶粒',
  particleCount: 90,
  audioProfile: 'sugar_crack + soft_squelch',
  guidanceInitial: '',
  guidanceFollowUp: '双指慢慢挤压推开内芯',
  bundleBudgetKb: 240,
};

export function SkuBlueprintView({ skus, onAddSku }: SkuBlueprintViewProps) {
  const [categoryFilter, setCategoryFilter] = useState<'all' | SkuCategory>('all');
  const [searchText, setSearchText] = useState<string>('');
  const [selectedSkuId, setSelectedSkuId] = useState<string>(skus[0]?.id ?? '');
  const [showCreateForm, setShowCreateForm] = useState<boolean>(false);
  const [draft, setDraft] = useState<NewSkuDraft>(EMPTY_DRAFT);
  const [formErrors, setFormErrors] = useState<string[]>([]);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  const filteredSkus = useMemo(() => {
    const q = searchText.trim().toLowerCase();
    return skus.filter((sku) => {
      if (categoryFilter !== 'all' && sku.category !== categoryFilter) return false;
      if (!q) return true;
      return (
        sku.name.toLowerCase().includes(q) ||
        sku.englishLabel.toLowerCase().includes(q) ||
        sku.id.toLowerCase().includes(q) ||
        sku.particleType.toLowerCase().includes(q)
      );
    });
  }, [skus, categoryFilter, searchText]);

  const activeSku = useMemo(
    () => skus.find((s) => s.id === selectedSkuId) ?? filteredSkus[0] ?? skus[0],
    [skus, selectedSkuId, filteredSkus]
  );

  const manifestJson = useMemo(
    () => (activeSku ? buildSkuManifestJson(activeSku) : ''),
    [activeSku]
  );

  const handleCopyText = async (key: string, text: string) => {
    const ok = await copyTextToClipboard(text);
    if (ok) {
      setCopiedKey(key);
      window.setTimeout(() => setCopiedKey(null), 2000);
    }
  };

  const handleSubmitNewSku = (e: React.FormEvent) => {
    e.preventDefault();
    const validation = validateSkuDraft(
      draft,
      skus.map((s) => s.id)
    );
    if (!validation.valid) {
      setFormErrors(validation.errors);
      return;
    }

    const categoryPalettes: Record<SkuCategory, SkuItem['palette']> = {
      crispy: { primary: '#D97742', core: '#FDE047', accent: '#7C2D12' },
      creamy: { primary: '#EDE9DF', core: '#FFFFFF', accent: '#C8BFA8' },
      fruity: { primary: '#E15A3E', core: '#FCA5A5', accent: '#15803D' },
      mixin: { primary: '#634133', core: '#6EE7B7', accent: '#1E293B' },
    };

    const created: SkuItem = {
      id: draft.id.trim(),
      index: skus.length + 1,
      name: draft.name.trim(),
      englishLabel: draft.englishLabel.trim().toUpperCase(),
      stampText: draft.stampText.trim(),
      category: draft.category,
      monetizationTier: draft.monetizationTier,
      wave: 'Custom',
      hasCrust: draft.hasCrust,
      crustFractureThreshold: draft.hasCrust ? draft.crustFractureThreshold : 0,
      viscosity: draft.viscosity,
      elasticity: draft.elasticity,
      reboundHalfLifeSec: draft.reboundHalfLifeSec,
      stretchCohesion: draft.stretchCohesion,
      colorMixRate: draft.colorMixRate,
      particleType: draft.particleType.trim() || '无颗粒',
      particleCount: draft.particleCount,
      audioProfile: draft.audioProfile.trim(),
      guidanceInitial: draft.guidanceInitial.trim(),
      guidanceFollowUp: draft.guidanceFollowUp.trim() || '双指揉捏感受材质回弹',
      bundleBudgetKb: draft.bundleBudgetKb,
      palette: categoryPalettes[draft.category],
    };

    onAddSku(created);
    setSelectedSkuId(created.id);
    setDraft(EMPTY_DRAFT);
    setFormErrors([]);
    setShowCreateForm(false);
    setCategoryFilter('all');
  };

  return (
    <div className="space-y-6">
      {/* Toolbar */}
      <div className="bg-white border border-slate-200 rounded-lg p-4 flex flex-wrap items-center justify-between gap-4">
        <div
          role="tablist"
          aria-label="捏捏乐分类筛选"
          className="flex flex-wrap items-center gap-1 p-1 bg-slate-100 rounded-md"
        >
          <button
            type="button"
            role="tab"
            aria-selected={categoryFilter === 'all'}
            onClick={() => setCategoryFilter('all')}
            className={`px-3 py-1.5 text-xs font-medium rounded transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
              categoryFilter === 'all'
                ? 'bg-white text-slate-900 shadow-xs'
                : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            全部 ({skus.length})
          </button>
          {(['crispy', 'creamy', 'fruity', 'mixin'] as SkuCategory[]).map((cat) => {
            const count = skus.filter((s) => s.category === cat).length;
            const active = categoryFilter === cat;
            return (
              <button
                key={cat}
                type="button"
                role="tab"
                aria-selected={active}
                onClick={() => setCategoryFilter(cat)}
                className={`px-3 py-1.5 text-xs font-medium rounded transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                  active
                    ? 'bg-white text-slate-900 shadow-xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                {CATEGORY_META[cat].label} ({count})
              </button>
            );
          })}
        </div>

        <div className="flex items-center gap-3 flex-1 sm:flex-initial justify-end">
          <div className="relative w-full sm:w-56">
            <Search
              className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none"
              aria-hidden="true"
            />
            <input
              type="search"
              value={searchText}
              onChange={(e) => setSearchText(e.target.value)}
              placeholder="搜索品名 / 颗粒 / ID..."
              aria-label="搜索 SKU"
              className="w-full pl-8 pr-3 py-1.5 text-xs bg-slate-50 border border-slate-200 rounded-md text-slate-800 placeholder:text-slate-400 focus:outline-none focus:border-teal-600 focus:bg-white"
            />
          </div>
          <button
            type="button"
            onClick={() => {
              setShowCreateForm((prev) => !prev);
              setFormErrors([]);
            }}
            className="inline-flex items-center gap-1.5 px-3.5 py-1.5 text-xs font-medium text-white bg-teal-700 rounded-md hover:bg-teal-800 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            {showCreateForm ? (
              <>
                <X className="w-3.5 h-3.5" aria-hidden="true" />
                收起表单
              </>
            ) : (
              <>
                <Plus className="w-3.5 h-3.5" aria-hidden="true" />
                新增扩展 SKU
              </>
            )}
          </button>
        </div>
      </div>

      {/* Create Custom Extensible SKU Panel */}
      {showCreateForm && (
        <form
          onSubmit={handleSubmitNewSku}
          noValidate
          className="bg-white border border-slate-200 rounded-lg p-6 space-y-5"
        >
          <div>
            <h2 className="text-base font-semibold text-slate-900">
              新增可扩展捏捏乐 SKU（数据驱动 Schema 实时校验）
            </h2>
            <p className="text-xs text-slate-500 mt-0.5">
              验证通过后自动加入图鉴蓝图并生成标准 manifest.json 与 Agent 接入指令，无需修改核心物理引擎代码
            </p>
          </div>

          {formErrors.length > 0 && (
            <div
              role="alert"
              className="bg-red-50 border border-red-200 rounded-md p-4 text-xs text-red-800 space-y-1"
            >
              <div className="font-semibold">Schema 校验未通过，请修正以下项：</div>
              <ul className="list-disc pl-4 space-y-0.5">
                {formErrors.map((err, i) => (
                  <li key={i}>{err}</li>
                ))}
              </ul>
            </div>
          )}

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
            <div>
              <label htmlFor="sku-id" className="block text-xs font-medium text-slate-700 mb-1">
                SKU 唯一标识 *
              </label>
              <input
                id="sku-id"
                type="text"
                value={draft.id}
                onChange={(e) => setDraft({ ...draft, id: e.target.value })}
                placeholder="如 tanghulu_ice"
                className="w-full px-3 py-1.5 text-xs font-mono border border-slate-200 rounded-md focus:outline-none focus:border-teal-600"
              />
            </div>
            <div>
              <label htmlFor="sku-name" className="block text-xs font-medium text-slate-700 mb-1">
                中文品名 *
              </label>
              <input
                id="sku-name"
                type="text"
                value={draft.name}
                onChange={(e) => setDraft({ ...draft, name: e.target.value })}
                placeholder="如 冰脆糖葫芦"
                className="w-full px-3 py-1.5 text-xs border border-slate-200 rounded-md focus:outline-none focus:border-teal-600"
              />
            </div>
            <div>
              <label htmlFor="sku-en" className="block text-xs font-medium text-slate-700 mb-1">
                透明袋英文副标 *
              </label>
              <input
                id="sku-en"
                type="text"
                value={draft.englishLabel}
                onChange={(e) => setDraft({ ...draft, englishLabel: e.target.value })}
                placeholder="如 CANDIED HAW"
                className="w-full px-3 py-1.5 text-xs font-mono border border-slate-200 rounded-md focus:outline-none focus:border-teal-600"
              />
            </div>
            <div>
              <label htmlFor="sku-stamp" className="block text-xs font-medium text-slate-700 mb-1">
                红章文案（1–3字）*
              </label>
              <input
                id="sku-stamp"
                type="text"
                value={draft.stampText}
                onChange={(e) => setDraft({ ...draft, stampText: e.target.value })}
                placeholder="如 冰脆"
                className="w-full px-3 py-1.5 text-xs border border-slate-200 rounded-md focus:outline-none focus:border-teal-600"
              />
            </div>

            <div>
              <label htmlFor="sku-cat" className="block text-xs font-medium text-slate-700 mb-1">
                所属分类
              </label>
              <select
                id="sku-cat"
                value={draft.category}
                onChange={(e) => setDraft({ ...draft, category: e.target.value as SkuCategory })}
                className="w-full px-3 py-1.5 text-xs border border-slate-200 rounded-md bg-white focus:outline-none focus:border-teal-600"
              >
                <option value="crispy">脆皮（破壳流心）</option>
                <option value="creamy">奶糯（慢回弹）</option>
                <option value="fruity">果香（爆汁拉丝）</option>
                <option value="mixin">混搭（双色拌匀）</option>
              </select>
            </div>
            <div>
              <label htmlFor="sku-tier" className="block text-xs font-medium text-slate-700 mb-1">
                商业化解锁方式
              </label>
              <select
                id="sku-tier"
                value={draft.monetizationTier}
                onChange={(e) =>
                  setDraft({ ...draft, monetizationTier: e.target.value as MonetizationTier })
                }
                className="w-full px-3 py-1.5 text-xs border border-slate-200 rounded-md bg-white focus:outline-none focus:border-teal-600"
              >
                <option value="free">免费直玩</option>
                <option value="rewarded_ad">激励视频解锁</option>
                <option value="share_or_ad">分享或广告解锁</option>
                <option value="season_box">赛季盲盒限定</option>
              </select>
            </div>
            <div>
              <label htmlFor="sku-budget" className="block text-xs font-medium text-slate-700 mb-1">
                增量包体预算（KB ≤ 350）
              </label>
              <input
                id="sku-budget"
                type="number"
                value={draft.bundleBudgetKb}
                onChange={(e) => setDraft({ ...draft, bundleBudgetKb: Number(e.target.value) })}
                className="w-full px-3 py-1.5 text-xs font-mono border border-slate-200 rounded-md focus:outline-none focus:border-teal-600"
              />
            </div>
            <div>
              <label htmlFor="sku-particles" className="block text-xs font-medium text-slate-700 mb-1">
                袋内颗粒数量（≤ 200）
              </label>
              <input
                id="sku-particles"
                type="number"
                value={draft.particleCount}
                onChange={(e) => setDraft({ ...draft, particleCount: Number(e.target.value) })}
                className="w-full px-3 py-1.5 text-xs font-mono border border-slate-200 rounded-md focus:outline-none focus:border-teal-600"
              />
            </div>

            <div className="sm:col-span-2">
              <label htmlFor="sku-guidance" className="block text-xs font-medium text-slate-700 mb-1">
                S0 初始手势引导文案 *
              </label>
              <input
                id="sku-guidance"
                type="text"
                value={draft.guidanceInitial}
                onChange={(e) => setDraft({ ...draft, guidanceInitial: e.target.value })}
                placeholder="如 捏裂晶莹糖衣，挤出酸甜山楂果泥"
                className="w-full px-3 py-1.5 text-xs border border-slate-200 rounded-md focus:outline-none focus:border-teal-600"
              />
            </div>
            <div className="sm:col-span-2">
              <label htmlFor="sku-audio" className="block text-xs font-medium text-slate-700 mb-1">
                ASMR 声学配置 *
              </label>
              <input
                id="sku-audio"
                type="text"
                value={draft.audioProfile}
                onChange={(e) => setDraft({ ...draft, audioProfile: e.target.value })}
                placeholder="如 sugar_glass_crack + berry_squelch"
                className="w-full px-3 py-1.5 text-xs font-mono border border-slate-200 rounded-md focus:outline-none focus:border-teal-600"
              />
            </div>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-4 pt-2 border-t border-slate-100">
            <label className="inline-flex items-center gap-2 text-xs text-slate-700 cursor-pointer">
              <input
                type="checkbox"
                checked={draft.hasCrust}
                onChange={(e) =>
                  setDraft({
                    ...draft,
                    hasCrust: e.target.checked,
                    crustFractureThreshold: e.target.checked ? 0.4 : 0,
                  })
                }
                className="h-4 w-4 rounded border-slate-300 accent-teal-700"
              />
              <span>包含 Voronoi 脆壳断裂层（fractureThreshold = {draft.crustFractureThreshold}）</span>
            </label>

            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => {
                  setShowCreateForm(false);
                  setFormErrors([]);
                }}
                className="px-3.5 py-1.5 text-xs font-medium text-slate-600 border border-slate-200 rounded-md hover:bg-slate-50 cursor-pointer"
              >
                取消
              </button>
              <button
                type="submit"
                className="px-4 py-1.5 text-xs font-medium text-white bg-teal-700 rounded-md hover:bg-teal-800 cursor-pointer"
              >
                校验并加入图鉴蓝图
              </button>
            </div>
          </div>
        </form>
      )}

      {/* Main Split: SKU Table + Right Manifest Inspector */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        <div className="lg:col-span-7 bg-white border border-slate-200 rounded-lg overflow-hidden">
          {filteredSkus.length === 0 ? (
            <div className="py-12 px-6 text-center">
              <p className="text-sm text-slate-600">未找到匹配的捏捏乐 SKU 规格。</p>
              <button
                type="button"
                onClick={() => {
                  setCategoryFilter('all');
                  setSearchText('');
                }}
                className="mt-3 px-3 py-1.5 text-xs font-medium text-teal-700 border border-teal-200 rounded-md hover:bg-teal-50 cursor-pointer"
              >
                重置筛选
              </button>
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="border-b border-slate-200 bg-slate-50/70 text-xs font-medium text-slate-500">
                    <th className="py-3 px-4 whitespace-nowrap">#</th>
                    <th className="py-3 px-3">品名与透明袋印章</th>
                    <th className="py-3 px-3 whitespace-nowrap">分类</th>
                    <th className="py-3 px-3 whitespace-nowrap text-right">脆壳 / 粘滞 / 回弹</th>
                    <th className="py-3 px-3 whitespace-nowrap">变现策略</th>
                    <th className="py-3 px-4 whitespace-nowrap text-right">包体</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 text-xs">
                  {filteredSkus.map((sku) => {
                    const isSelected = activeSku?.id === sku.id;
                    return (
                      <tr
                        key={sku.id}
                        className={`transition-colors ${
                          isSelected ? 'bg-teal-50/60' : 'hover:bg-slate-50'
                        }`}
                      >
                        <td className="py-3 px-4 font-mono text-slate-400 tabular-nums whitespace-nowrap">
                          {String(sku.index).padStart(2, '0')}
                        </td>
                        <td className="py-3 px-3">
                          <button
                            type="button"
                            onClick={() => setSelectedSkuId(sku.id)}
                            className="text-left group cursor-pointer"
                          >
                            <div className="flex items-center gap-2">
                              <span
                                className="inline-block w-3 h-3 rounded-xs border border-slate-300 shrink-0"
                                style={{
                                  background: `linear-gradient(135deg, ${sku.palette.primary} 50%, ${sku.palette.core} 50%)`,
                                }}
                                aria-hidden="true"
                              />
                              <span className="font-semibold text-slate-900 group-hover:text-teal-800">
                                {sku.name}
                              </span>
                              <span className="text-slate-400">·</span>
                              <span className="text-slate-500">{sku.stampText}</span>
                            </div>
                            <div className="font-mono text-[11px] text-slate-400 mt-0.5 pl-5">
                              {sku.id}
                            </div>
                          </button>
                        </td>
                        <td className="py-3 px-3 text-slate-600 whitespace-nowrap">
                          {CATEGORY_META[sku.category].label}
                        </td>
                        <td className="py-3 px-3 text-right font-mono tabular-nums text-slate-600 whitespace-nowrap">
                          {sku.hasCrust ? sku.crustFractureThreshold.toFixed(2) : '无壳'} /{' '}
                          {sku.viscosity.toFixed(2)} / {sku.reboundHalfLifeSec.toFixed(1)}s
                        </td>
                        <td className="py-3 px-3 text-slate-600 whitespace-nowrap">
                          {MONETIZATION_LABELS[sku.monetizationTier]}
                        </td>
                        <td className="py-3 px-4 text-right font-mono tabular-nums text-slate-600 whitespace-nowrap">
                          {sku.bundleBudgetKb} KB
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </div>

        {/* Right Manifest Inspector */}
        {activeSku && (
          <aside className="lg:col-span-5 bg-white border border-slate-200 rounded-lg overflow-hidden lg:sticky lg:top-20">
            <div className="p-5 border-b border-slate-200">
              <div className="flex items-start justify-between gap-3">
                <div>
                  <div className="text-xs text-slate-500">
                    {String(activeSku.index).padStart(2, '0')} ·{' '}
                    {CATEGORY_META[activeSku.category].label} · {activeSku.wave}
                  </div>
                  <h2 className="text-lg font-semibold text-slate-900 mt-0.5">
                    {activeSku.name}
                  </h2>
                  <div className="text-xs font-mono text-slate-500 mt-0.5">
                    {activeSku.englishLabel} · 印章「{activeSku.stampText}」
                  </div>
                </div>
                <span
                  className="w-10 h-10 rounded-md border border-slate-200 shrink-0"
                  style={{
                    background: `radial-gradient(circle at 35% 35%, ${activeSku.palette.core}, ${activeSku.palette.primary})`,
                  }}
                  aria-hidden="true"
                />
              </div>

              <div className="mt-4 grid grid-cols-2 gap-x-4 gap-y-2 text-xs pt-4 border-t border-slate-100">
                <div>
                  <span className="text-slate-500">初始引导：</span>
                  <span className="text-slate-800">{activeSku.guidanceInitial}</span>
                </div>
                <div>
                  <span className="text-slate-500">袋内颗粒：</span>
                  <span className="text-slate-800">
                    {activeSku.particleType} ({activeSku.particleCount})
                  </span>
                </div>
                <div className="col-span-2">
                  <span className="text-slate-500">声学通道：</span>
                  <code className="font-mono text-[11px] text-slate-700">
                    {activeSku.audioProfile}
                  </code>
                </div>
              </div>

              <div className="mt-4 flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={() => handleCopyText('manifest', manifestJson)}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-200 rounded-md hover:bg-slate-50 cursor-pointer whitespace-nowrap"
                >
                  {copiedKey === 'manifest' ? (
                    <>
                      <Check className="w-3.5 h-3.5 text-emerald-600" aria-hidden="true" />
                      已复制 JSON
                    </>
                  ) : (
                    <>
                      <Copy className="w-3.5 h-3.5" aria-hidden="true" />
                      复制 manifest.json
                    </>
                  )}
                </button>
                <button
                  type="button"
                  onClick={() =>
                    handleCopyText('sku-prompt', buildSingleSkuAgentPrompt(activeSku))
                  }
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-white bg-teal-700 rounded-md hover:bg-teal-800 cursor-pointer whitespace-nowrap"
                >
                  {copiedKey === 'sku-prompt' ? (
                    <>
                      <Check className="w-3.5 h-3.5" aria-hidden="true" />
                      已复制单款开发指令
                    </>
                  ) : (
                    <>
                      <Copy className="w-3.5 h-3.5" aria-hidden="true" />
                      复制单款接入指令给 Agent
                    </>
                  )}
                </button>
              </div>
            </div>

            <div className="p-5 bg-slate-950 text-slate-100 max-h-[420px] overflow-y-auto">
              <pre className="text-[11px] font-mono leading-relaxed">{manifestJson}</pre>
            </div>
          </aside>
        )}
      </div>
    </div>
  );
}

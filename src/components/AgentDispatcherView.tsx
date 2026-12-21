import { useEffect, useMemo, useState } from 'react';
import { Check, Copy, Download, RotateCcw } from 'lucide-react';
import { GUARDRAIL_RULES, MILESTONES, TARGET_PLATFORMS } from '../data/projectData';
import {
  buildAgentTaskPrompt,
  estimateTokenCount,
  getEngineTrackSummary,
} from '../lib/promptBuilder';
import { copyTextToClipboard, downloadTextFile } from '../lib/exportUtils';
import type { EngineTrack, MilestoneId, SkuItem, TargetPlatform } from '../types/workbench';

interface AgentDispatcherViewProps {
  selectedMilestoneId: MilestoneId;
  onSelectMilestoneId: (id: MilestoneId) => void;
  engineTrack: EngineTrack;
  onSelectEngineTrack: (track: EngineTrack) => void;
  targetPlatforms: TargetPlatform[];
  onChangeTargetPlatforms: (platforms: TargetPlatform[]) => void;
  repoUrl: string;
  onChangeRepoUrl: (url: string) => void;
  skus: SkuItem[];
}

export function AgentDispatcherView({
  selectedMilestoneId,
  onSelectMilestoneId,
  engineTrack,
  onSelectEngineTrack,
  targetPlatforms,
  onChangeTargetPlatforms,
  repoUrl,
  onChangeRepoUrl,
  skus,
}: AgentDispatcherViewProps) {
  const activeMilestone = useMemo(
    () => MILESTONES.find((m) => m.id === selectedMilestoneId) ?? MILESTONES[0],
    [selectedMilestoneId]
  );

  const [enabledRuleIds, setEnabledRuleIds] = useState<string[]>(() =>
    GUARDRAIL_RULES.filter((r) => r.defaultEnabled).map((r) => r.id)
  );
  const [selectedSkuIds, setSelectedSkuIds] = useState<string[]>(
    () => activeMilestone.recommendedSkus
  );
  const [customDirectives, setCustomDirectives] = useState<string>('');
  const [includeReportTemplate, setIncludeReportTemplate] = useState<boolean>(true);
  const [copied, setCopied] = useState<boolean>(false);

  useEffect(() => {
    setSelectedSkuIds(activeMilestone.recommendedSkus);
  }, [activeMilestone]);

  const toggleRule = (ruleId: string) => {
    setEnabledRuleIds((prev) =>
      prev.includes(ruleId) ? prev.filter((id) => id !== ruleId) : [...prev, ruleId]
    );
  };

  const toggleSku = (skuId: string) => {
    setSelectedSkuIds((prev) =>
      prev.includes(skuId) ? prev.filter((id) => id !== skuId) : [...prev, skuId]
    );
  };

  const activeRules = useMemo(
    () => GUARDRAIL_RULES.filter((r) => enabledRuleIds.includes(r.id)),
    [enabledRuleIds]
  );

  const selectedSkus = useMemo(
    () => skus.filter((s) => selectedSkuIds.includes(s.id)),
    [skus, selectedSkuIds]
  );

  const togglePlatform = (platformId: TargetPlatform) => {
    if (targetPlatforms.includes(platformId)) {
      if (targetPlatforms.length === 1) return; // Always keep at least 1 platform selected
      onChangeTargetPlatforms(targetPlatforms.filter((p) => p !== platformId));
    } else {
      onChangeTargetPlatforms([...targetPlatforms, platformId]);
    }
  };

  const compiledPrompt = useMemo(
    () =>
      buildAgentTaskPrompt({
        milestone: activeMilestone,
        engineTrack,
        targetPlatforms,
        activeRules,
        selectedSkus,
        customDirectives,
        repoUrl,
        includeReportTemplate,
      }),
    [
      activeMilestone,
      engineTrack,
      targetPlatforms,
      activeRules,
      selectedSkus,
      customDirectives,
      repoUrl,
      includeReportTemplate,
    ]
  );

  const tokenEstimate = useMemo(() => estimateTokenCount(compiledPrompt), [compiledPrompt]);
  const engineSummary = useMemo(() => getEngineTrackSummary(engineTrack), [engineTrack]);

  const handleCopyPrompt = async () => {
    const ok = await copyTextToClipboard(compiledPrompt);
    if (ok) {
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2200);
    }
  };

  const handleDownloadPrompt = () => {
    downloadTextFile(`agent-task-${activeMilestone.id.toLowerCase()}.md`, compiledPrompt);
  };

  const handleResetDefaults = () => {
    setEnabledRuleIds(GUARDRAIL_RULES.filter((r) => r.defaultEnabled).map((r) => r.id));
    setSelectedSkuIds(activeMilestone.recommendedSkus);
    setCustomDirectives('');
    setIncludeReportTemplate(true);
  };

  return (
    <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
      {/* Left Configuration Column */}
      <div className="lg:col-span-6 space-y-6">
        {/* Step 1: Milestone & Engine Selection */}
        <section className="bg-white border border-slate-200 rounded-lg p-6 space-y-5">
          <div>
            <h2 className="text-base font-semibold text-slate-900">1. 选择开发里程碑与引擎路线</h2>
            <p className="text-xs text-slate-500 mt-1">
              每次仅向 Coding Agent 派发单一里程碑，严格控制变更范围与审核成本
            </p>
          </div>

          {/* Milestone Segmented Buttons */}
          <div>
            <div className="text-xs font-medium text-slate-700 mb-2">目标里程碑</div>
            <div className="grid grid-cols-5 gap-1.5 p-1 bg-slate-100 rounded-md">
              {MILESTONES.map((ms) => {
                const selected = ms.id === activeMilestone.id;
                return (
                  <button
                    key={ms.id}
                    type="button"
                    onClick={() => onSelectMilestoneId(ms.id)}
                    className={`py-2 px-2 text-xs font-medium rounded transition-colors whitespace-nowrap cursor-pointer ${
                      selected
                        ? 'bg-white text-teal-800 shadow-xs font-semibold'
                        : 'text-slate-600 hover:text-slate-900'
                    }`}
                  >
                    {ms.id}
                  </button>
                );
              })}
            </div>
            <p className="mt-2.5 text-xs text-slate-600 leading-relaxed">
              <span className="font-semibold text-slate-900">{activeMilestone.shortTitle}：</span>
              {activeMilestone.summary}
            </p>
          </div>

          {/* Target Distribution Platforms */}
          <div>
            <div className="text-xs font-medium text-slate-700 mb-2">
              目标分发平台（一套核心代码 + IPlatformBridge 多端构建）
            </div>
            <div className="grid grid-cols-2 gap-2">
              {TARGET_PLATFORMS.map((platform) => {
                const checked = targetPlatforms.includes(platform.id);
                return (
                  <label
                    key={platform.id}
                    className={`flex items-start gap-2.5 p-2.5 rounded-md border text-xs cursor-pointer transition-colors ${
                      checked
                        ? 'border-teal-600 bg-teal-50/50'
                        : 'border-slate-200 bg-white hover:bg-slate-50'
                    }`}
                  >
                    <input
                      type="checkbox"
                      checked={checked}
                      onChange={() => togglePlatform(platform.id)}
                      className="mt-0.5 h-3.5 w-3.5 rounded border-slate-300 accent-teal-700"
                    />
                    <div className="min-w-0">
                      <div className="font-semibold text-slate-900">
                        {platform.name}{' '}
                        <span className="font-mono font-normal text-[11px] text-slate-500">
                          {platform.namespace}
                        </span>
                      </div>
                      <div className="text-[11px] text-slate-500 mt-0.5 truncate">
                        {platform.packageSpec}
                      </div>
                    </div>
                  </label>
                );
              })}
            </div>
          </div>

          {/* Engine Track */}
          <div>
            <div className="text-xs font-medium text-slate-700 mb-2">跨平台引擎技术路线</div>
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
              <button
                type="button"
                onClick={() => onSelectEngineTrack('threejs-multi')}
                className={`text-left p-3 rounded-md border transition-colors cursor-pointer ${
                  engineTrack === 'threejs-multi'
                    ? 'border-teal-600 bg-teal-50/50'
                    : 'border-slate-200 bg-white hover:bg-slate-50'
                }`}
              >
                <div className="text-xs font-semibold text-slate-900">
                  Three.js 多端（主推）
                </div>
                <div className="text-[11px] text-slate-500 mt-1">
                  ≤ 2.8MB 秒开 · 最适合 AI Agent 全流程代码与单测
                </div>
              </button>

              <button
                type="button"
                onClick={() => onSelectEngineTrack('cocos-multi')}
                className={`text-left p-3 rounded-md border transition-colors cursor-pointer ${
                  engineTrack === 'cocos-multi'
                    ? 'border-teal-600 bg-teal-50/50'
                    : 'border-slate-200 bg-white hover:bg-slate-50'
                }`}
              >
                <div className="text-xs font-semibold text-slate-900">
                  Cocos 3.8+（备选）
                </div>
                <div className="text-[11px] text-slate-500 mt-1">
                  官方一键导微信/抖音/鸿蒙/小米 · 可视化 UI 编辑器
                </div>
              </button>

              <button
                type="button"
                onClick={() => onSelectEngineTrack('tuanjie-multi')}
                className={`text-left p-3 rounded-md border transition-colors cursor-pointer ${
                  engineTrack === 'tuanjie-multi'
                    ? 'border-teal-600 bg-teal-50/50'
                    : 'border-slate-200 bg-white hover:bg-slate-50'
                }`}
              >
                <div className="text-xs font-semibold text-slate-900">
                  团结引擎（重度 3D）
                </div>
                <div className="text-[11px] text-slate-500 mt-1">
                  微信/抖音/鸿蒙导出 · 包体偏重，快游戏需审慎裁剪
                </div>
              </button>
            </div>
            <p className="mt-2 text-[11px] text-slate-500">{engineSummary.stack}</p>
          </div>

          {/* GitHub Repo URL */}
          <div>
            <label htmlFor="github-repo-input" className="block text-xs font-medium text-slate-700 mb-1.5">
              GitHub 仓库地址（可选，自动写入任务指令上下文）
            </label>
            <input
              id="github-repo-input"
              type="url"
              value={repoUrl}
              onChange={(e) => onChangeRepoUrl(e.target.value)}
              placeholder="https://github.com/your-org/squish-craft-minigame"
              className="w-full px-3 py-2 text-xs font-mono bg-white border border-slate-200 rounded-md text-slate-800 placeholder:text-slate-400 focus:outline-none focus:border-teal-600"
            />
          </div>
        </section>

        {/* Step 2: Guardrail Rules */}
        <section className="bg-white border border-slate-200 rounded-lg p-6 space-y-4">
          <div className="flex items-center justify-between gap-2">
            <div>
              <h2 className="text-base font-semibold text-slate-900">
                2. 架构红线与约束条款（{activeRules.length}/{GUARDRAIL_RULES.length}）
              </h2>
              <p className="text-xs text-slate-500 mt-0.5">
                勾选后将作为硬性边界写入 Agent 指令单
              </p>
            </div>
            <button
              type="button"
              onClick={handleResetDefaults}
              className="inline-flex items-center gap-1 text-xs text-slate-500 hover:text-slate-800 cursor-pointer whitespace-nowrap"
            >
              <RotateCcw className="w-3.5 h-3.5" aria-hidden="true" />
              恢复默认
            </button>
          </div>

          <div className="divide-y divide-slate-100 border-t border-slate-100">
            {GUARDRAIL_RULES.map((rule) => {
              const checked = enabledRuleIds.includes(rule.id);
              return (
                <label
                  key={rule.id}
                  className="flex items-start gap-3 py-3 cursor-pointer hover:bg-slate-50/60"
                >
                  <input
                    type="checkbox"
                    checked={checked}
                    onChange={() => toggleRule(rule.id)}
                    className="mt-0.5 h-4 w-4 rounded border-slate-300 accent-teal-700 focus:ring-teal-600"
                  />
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2 text-xs">
                      <span className="font-semibold text-slate-900">{rule.title}</span>
                      <span className="text-slate-400">·</span>
                      <span className="text-slate-500">{rule.category}</span>
                    </div>
                    <p className="text-xs text-slate-500 mt-0.5 leading-relaxed">{rule.detail}</p>
                  </div>
                </label>
              );
            })}
          </div>
        </section>

        {/* Step 3: SKU Scope & Custom Directives */}
        <section className="bg-white border border-slate-200 rounded-lg p-6 space-y-5">
          <div>
            <h2 className="text-base font-semibold text-slate-900">
              3. 本阶段纳入的 SKU 标杆与补充要求
            </h2>
            <p className="text-xs text-slate-500 mt-0.5">
              已选 {selectedSkus.length} 款，勾选后会自动将其物理/声学参数表注入指令单
            </p>
          </div>

          <div className="grid grid-cols-2 sm:grid-cols-3 gap-2 max-h-48 overflow-y-auto pr-1">
            {skus.map((sku) => {
              const checked = selectedSkuIds.includes(sku.id);
              return (
                <label
                  key={sku.id}
                  className={`flex items-center gap-2 px-2.5 py-2 rounded border text-xs cursor-pointer transition-colors ${
                    checked
                      ? 'border-teal-600 bg-teal-50/50 text-slate-900 font-medium'
                      : 'border-slate-200 bg-white text-slate-600 hover:bg-slate-50'
                  }`}
                >
                  <input
                    type="checkbox"
                    checked={checked}
                    onChange={() => toggleSku(sku.id)}
                    className="h-3.5 w-3.5 rounded border-slate-300 accent-teal-700"
                  />
                  <span className="truncate">{sku.name}</span>
                </label>
              );
            })}
          </div>

          <div>
            <label
              htmlFor="custom-directives-textarea"
              className="block text-xs font-medium text-slate-700 mb-1.5"
            >
              补充产品或架构师自定义指令（实时追加至 Prompt）
            </label>
            <textarea
              id="custom-directives-textarea"
              rows={3}
              value={customDirectives}
              onChange={(e) => setCustomDirectives(e.target.value)}
              placeholder="例如：首期优先把流心咸鸭蛋的青壳碎裂手感和声音做到极致，蛋黄推开时边缘要有一点油润反光..."
              className="w-full px-3 py-2 text-xs bg-white border border-slate-200 rounded-md text-slate-800 placeholder:text-slate-400 focus:outline-none focus:border-teal-600 leading-relaxed"
            />
          </div>

          <label className="flex items-center gap-2.5 text-xs text-slate-700 cursor-pointer">
            <input
              type="checkbox"
              checked={includeReportTemplate}
              onChange={(e) => setIncludeReportTemplate(e.target.checked)}
              className="h-4 w-4 rounded border-slate-300 accent-teal-700"
            />
            <span>强制要求 Agent 完成后停止开发并按标准模板输出《阶段性汇报》</span>
          </label>
        </section>
      </div>

      {/* Right Live Compiled Prompt Output */}
      <div className="lg:col-span-6 lg:sticky lg:top-20">
        <section className="bg-white border border-slate-200 rounded-lg overflow-hidden">
          <div className="px-5 py-4 border-b border-slate-200 flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 className="text-sm font-semibold text-slate-900">
                实时生成的 Agent 开发任务单（{activeMilestone.id}）
              </h2>
              <div className="text-xs text-slate-500 mt-0.5 font-mono tabular-nums">
                {compiledPrompt.length} 字符 · 约 {tokenEstimate} tokens · 分支{' '}
                {activeMilestone.branchName}
              </div>
            </div>

            <div className="flex items-center gap-2 shrink-0">
              <button
                type="button"
                onClick={handleDownloadPrompt}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-200 rounded-md hover:bg-slate-50 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
              >
                <Download className="w-3.5 h-3.5" aria-hidden="true" />
                下载 .md
              </button>
              <button
                type="button"
                onClick={handleCopyPrompt}
                className="inline-flex items-center gap-1.5 px-3.5 py-1.5 text-xs font-medium text-white bg-teal-700 rounded-md hover:bg-teal-800 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
              >
                {copied ? (
                  <>
                    <Check className="w-3.5 h-3.5" aria-hidden="true" />
                    已复制给 Agent
                  </>
                ) : (
                  <>
                    <Copy className="w-3.5 h-3.5" aria-hidden="true" />
                    一键复制给 Agent
                  </>
                )}
              </button>
            </div>
          </div>

          <div className="p-5 bg-slate-950 text-slate-100 max-h-[72vh] overflow-y-auto">
            <pre
              data-testid="compiled-agent-prompt"
              className="text-xs font-mono whitespace-pre-wrap leading-relaxed"
            >
              {compiledPrompt}
            </pre>
          </div>
        </section>
      </div>
    </div>
  );
}

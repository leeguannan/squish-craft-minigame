import { useMemo, useState } from 'react';
import { Check, Copy, FileText, Trash2 } from 'lucide-react';
import { MILESTONES, REVIEW_GATES, SAMPLE_AGENT_REPORT } from '../data/projectData';
import {
  buildArchitectFeedbackPrompt,
  evaluateMilestoneReview,
  getNextMilestoneId,
} from '../lib/reviewEngine';
import { copyTextToClipboard } from '../lib/exportUtils';
import type {
  GateCheckStatus,
  MilestoneId,
  MilestoneReviewRecord,
} from '../types/workbench';

interface ReviewWorkbenchViewProps {
  reviewRecords: MilestoneReviewRecord[];
  onSaveReviewRecord: (record: MilestoneReviewRecord) => void;
  onDeleteReviewRecord: (id: string) => void;
  onDispatchNextMilestone: (milestoneId: MilestoneId) => void;
}

function createInitialGateStatuses(): Record<string, GateCheckStatus> {
  const map: Record<string, GateCheckStatus> = {};
  for (const gate of REVIEW_GATES) {
    map[gate.id] = 'pending';
  }
  return map;
}

export function ReviewWorkbenchView({
  reviewRecords,
  onSaveReviewRecord,
  onDeleteReviewRecord,
  onDispatchNextMilestone,
}: ReviewWorkbenchViewProps) {
  const [milestoneId, setMilestoneId] = useState<MilestoneId>('M1');
  const [prReference, setPrReference] = useState<string>('');
  const [agentReport, setAgentReport] = useState<string>('');
  const [architectNotes, setArchitectNotes] = useState<string>('');
  const [gateStatuses, setGateStatuses] = useState<Record<string, GateCheckStatus>>(
    createInitialGateStatuses
  );
  const [formError, setFormError] = useState<string>('');
  const [copiedFeedback, setCopiedFeedback] = useState<boolean>(false);
  const [savedBanner, setSavedBanner] = useState<boolean>(false);

  const activeMilestone = useMemo(
    () => MILESTONES.find((m) => m.id === milestoneId) ?? MILESTONES[0],
    [milestoneId]
  );

  const evaluation = useMemo(
    () => evaluateMilestoneReview(REVIEW_GATES, gateStatuses),
    [gateStatuses]
  );

  const generatedFeedback = useMemo(
    () =>
      buildArchitectFeedbackPrompt({
        milestone: activeMilestone,
        prReference,
        evaluation,
        architectNotes,
      }),
    [activeMilestone, prReference, evaluation, architectNotes]
  );

  const setGateStatus = (gateId: string, status: GateCheckStatus) => {
    setGateStatuses((prev) => ({ ...prev, [gateId]: status }));
  };

  const handlePassAllGates = () => {
    const next: Record<string, GateCheckStatus> = {};
    for (const gate of REVIEW_GATES) next[gate.id] = 'passed';
    setGateStatuses(next);
  };

  const handleLoadSampleReport = () => {
    setMilestoneId('M1');
    setPrReference('PR #4 · milestone/m1-physics-core');
    setAgentReport(SAMPLE_AGENT_REPORT);
    setArchitectNotes(
      '单步物理耗时 1.65ms 与 Draw Calls 12 表现优秀。关于边缘脆壳重叠问题：请在 M2 加入轻量化碎片分离冲量，但禁止超过每帧 0.2ms 预算。'
    );
    const sampleStatuses: Record<string, GateCheckStatus> = {};
    for (const gate of REVIEW_GATES) sampleStatuses[gate.id] = 'passed';
    setGateStatuses(sampleStatuses);
    setFormError('');
  };

  const handleSaveRecord = (e: React.FormEvent) => {
    e.preventDefault();
    if (!agentReport.trim()) {
      setFormError('请先粘贴 Agent 提交的《阶段性汇报》内容，再归档本次架构审核记录。');
      return;
    }
    setFormError('');

    const record: MilestoneReviewRecord = {
      id: `rev-${Date.now()}`,
      milestoneId,
      submittedAt: new Date().toLocaleString('zh-CN', { hour12: false }),
      prReference: prReference.trim() || activeMilestone.branchName,
      agentReport: agentReport.trim(),
      architectNotes: architectNotes.trim(),
      gateStatuses: { ...gateStatuses },
      verdict: evaluation.verdict,
      generatedFeedback,
    };

    onSaveReviewRecord(record);
    setSavedBanner(true);
    window.setTimeout(() => setSavedBanner(false), 2500);
  };

  const handleCopyFeedback = async () => {
    const ok = await copyTextToClipboard(generatedFeedback);
    if (ok) {
      setCopiedFeedback(true);
      window.setTimeout(() => setCopiedFeedback(false), 2200);
    }
  };

  const verdictTone =
    evaluation.verdict === 'approved'
      ? 'text-emerald-800 bg-emerald-50 border-emerald-200'
      : evaluation.verdict === 'blocked'
        ? 'text-red-800 bg-red-50 border-red-200'
        : evaluation.verdict === 'changes_requested'
          ? 'text-amber-800 bg-amber-50 border-amber-200'
          : 'text-slate-700 bg-slate-50 border-slate-200';

  const nextMilestone = getNextMilestoneId(milestoneId);

  return (
    <div className="space-y-6">
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        {/* Left: Report Intake & Gate Checklist */}
        <form onSubmit={handleSaveRecord} noValidate className="lg:col-span-7 space-y-6">
          <section className="bg-white border border-slate-200 rounded-lg p-6 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <h2 className="text-base font-semibold text-slate-900">
                  1. 接收 Agent 阶段性汇报与 PR 信息
                </h2>
                <p className="text-xs text-slate-500 mt-0.5">
                  粘贴 Coding Agent 在 GitHub PR 中输出的阶段性汇报，对照门禁逐项审查
                </p>
              </div>
              <button
                type="button"
                onClick={handleLoadSampleReport}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-teal-700 bg-teal-50/70 border border-teal-200 rounded-md hover:bg-teal-50 cursor-pointer whitespace-nowrap"
              >
                <FileText className="w-3.5 h-3.5" aria-hidden="true" />
                载入 M1 示例汇报
              </button>
            </div>

            {formError && (
              <div
                role="alert"
                className="bg-red-50 border border-red-200 rounded-md px-4 py-3 text-xs text-red-800"
              >
                {formError}
              </div>
            )}

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div>
                <label
                  htmlFor="review-milestone-select"
                  className="block text-xs font-medium text-slate-700 mb-1.5"
                >
                  当前审核里程碑
                </label>
                <select
                  id="review-milestone-select"
                  value={milestoneId}
                  onChange={(e) => setMilestoneId(e.target.value as MilestoneId)}
                  className="w-full px-3 py-2 text-xs border border-slate-200 rounded-md bg-white focus:outline-none focus:border-teal-600"
                >
                  {MILESTONES.map((ms) => (
                    <option key={ms.id} value={ms.id}>
                      {ms.id} · {ms.shortTitle}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label
                  htmlFor="review-pr-input"
                  className="block text-xs font-medium text-slate-700 mb-1.5"
                >
                  GitHub PR / Commit 编号
                </label>
                <input
                  id="review-pr-input"
                  type="text"
                  value={prReference}
                  onChange={(e) => setPrReference(e.target.value)}
                  placeholder="例如 PR #4 · commit 8f2a9c1"
                  className="w-full px-3 py-2 text-xs font-mono border border-slate-200 rounded-md focus:outline-none focus:border-teal-600"
                />
              </div>
            </div>

            <div>
              <label
                htmlFor="agent-report-textarea"
                className="block text-xs font-medium text-slate-700 mb-1.5"
              >
                Agent 提交的阶段性汇报正文 *
              </label>
              <textarea
                id="agent-report-textarea"
                rows={7}
                value={agentReport}
                onChange={(e) => setAgentReport(e.target.value)}
                placeholder="在此粘贴 Agent 输出的《阶段性汇报》（包含交付摘要、自检勾选、FPS/内存/主包实测数据、已知风险）..."
                className="w-full px-3 py-2 text-xs font-mono border border-slate-200 rounded-md text-slate-800 placeholder:text-slate-400 focus:outline-none focus:border-teal-600 leading-relaxed"
              />
            </div>
          </section>

          {/* Gate Checklist */}
          <section className="bg-white border border-slate-200 rounded-lg p-6 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h2 className="text-base font-semibold text-slate-900">
                  2. 架构师硬性门禁检查表（{evaluation.passedCount}/{REVIEW_GATES.length} 通过）
                </h2>
                <p className="text-xs text-slate-500 mt-0.5">
                  任意“阻断红线”标为不通过将自动判为红线阻塞并生成重构指令
                </p>
              </div>
              <button
                type="button"
                onClick={handlePassAllGates}
                className="text-xs font-medium text-teal-700 hover:text-teal-900 cursor-pointer whitespace-nowrap"
              >
                全部标记通过
              </button>
            </div>

            <div className="divide-y divide-slate-100 border-t border-slate-100">
              {REVIEW_GATES.map((gate) => {
                const status = gateStatuses[gate.id] ?? 'pending';
                return (
                  <div
                    key={gate.id}
                    className="py-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
                  >
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-2 text-xs">
                        <span className="font-semibold text-slate-900">{gate.label}</span>
                        <span className="text-slate-400">·</span>
                        <span className={gate.blocking ? 'text-red-700 font-medium' : 'text-slate-500'}>
                          {gate.blocking ? '阻断红线' : '体验规范'}
                        </span>
                      </div>
                      <p className="text-xs text-slate-500 mt-0.5">{gate.criterion}</p>
                    </div>

                    <div
                      role="group"
                      aria-label={`${gate.label} 审核状态`}
                      className="inline-flex items-center p-0.5 bg-slate-100 rounded-md shrink-0 self-start sm:self-center"
                    >
                      {(
                        [
                          ['passed', '通过'],
                          ['failed', '不通过'],
                          ['pending', '待核验'],
                        ] as Array<[GateCheckStatus, string]>
                      ).map(([val, text]) => {
                        const active = status === val;
                        const activeStyle =
                          val === 'passed'
                            ? 'bg-emerald-700 text-white'
                            : val === 'failed'
                              ? 'bg-red-700 text-white'
                              : 'bg-white text-slate-900 shadow-xs';
                        return (
                          <button
                            key={val}
                            type="button"
                            onClick={() => setGateStatus(gate.id, val)}
                            className={`px-2.5 py-1 text-[11px] font-medium rounded transition-colors whitespace-nowrap cursor-pointer ${
                              active ? activeStyle : 'text-slate-600 hover:text-slate-900'
                            }`}
                          >
                            {text}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                );
              })}
            </div>

            <div className="pt-2">
              <label
                htmlFor="architect-notes-textarea"
                className="block text-xs font-medium text-slate-700 mb-1.5"
              >
                架构师补充批注与下一步技术指导
              </label>
              <textarea
                id="architect-notes-textarea"
                rows={3}
                value={architectNotes}
                onChange={(e) => setArchitectNotes(e.target.value)}
                placeholder="写明对本次代码实现的具体点评、性能调优要求或对 Agent 提问的裁决结果..."
                className="w-full px-3 py-2 text-xs border border-slate-200 rounded-md text-slate-800 placeholder:text-slate-400 focus:outline-none focus:border-teal-600 leading-relaxed"
              />
            </div>

            <div className="flex flex-wrap items-center justify-between gap-3 pt-2 border-t border-slate-100">
              <div className="text-xs text-slate-500">
                {savedBanner ? (
                  <span className="text-emerald-700 font-medium">
                    已归档至下方审核历史（本地持久化）
                  </span>
                ) : (
                  <span>保存后自动同步更新首页里程碑进度表</span>
                )}
              </div>
              <button
                type="submit"
                className="px-4 py-2 text-xs font-medium text-white bg-teal-700 rounded-md hover:bg-teal-800 transition-colors cursor-pointer whitespace-nowrap"
              >
                保存本次阶段审核记录
              </button>
            </div>
          </section>
        </form>

        {/* Right: Live Verdict & Generated Feedback Prompt */}
        <div className="lg:col-span-5 lg:sticky lg:top-20 space-y-4">
          <section className="bg-white border border-slate-200 rounded-lg overflow-hidden">
            <div className="p-5 border-b border-slate-200 space-y-3">
              <div className="flex items-center justify-between gap-2">
                <h2 className="text-sm font-semibold text-slate-900">
                  实时审核结论与下一步指令
                </h2>
                <span className="font-mono text-xs text-slate-500 tabular-nums">
                  通过 {evaluation.passedCount} / 失败 {evaluation.failedCount} / 待查{' '}
                  {evaluation.pendingCount}
                </span>
              </div>

              <div
                data-testid="review-verdict-banner"
                className={`px-3.5 py-2.5 rounded-md border text-xs font-semibold ${verdictTone}`}
              >
                {evaluation.verdictLabel}
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={handleCopyFeedback}
                  className="inline-flex items-center gap-1.5 px-3.5 py-1.5 text-xs font-medium text-white bg-teal-700 rounded-md hover:bg-teal-800 transition-colors cursor-pointer whitespace-nowrap"
                >
                  {copiedFeedback ? (
                    <>
                      <Check className="w-3.5 h-3.5" aria-hidden="true" />
                      已复制反馈指令
                    </>
                  ) : (
                    <>
                      <Copy className="w-3.5 h-3.5" aria-hidden="true" />
                      复制审核反馈发给 Agent
                    </>
                  )}
                </button>

                {evaluation.verdict === 'approved' && nextMilestone && (
                  <button
                    type="button"
                    onClick={() => onDispatchNextMilestone(nextMilestone)}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-teal-800 bg-teal-50 border border-teal-200 rounded-md hover:bg-teal-100 transition-colors cursor-pointer whitespace-nowrap"
                  >
                    前往派发 {nextMilestone} 指令
                  </button>
                )}
              </div>
            </div>

            <div className="p-5 bg-slate-950 text-slate-100 max-h-[54vh] overflow-y-auto">
              <pre
                data-testid="generated-feedback-prompt"
                className="text-xs font-mono whitespace-pre-wrap leading-relaxed"
              >
                {generatedFeedback}
              </pre>
            </div>
          </section>
        </div>
      </div>

      {/* Review Archive History */}
      <section className="bg-white border border-slate-200 rounded-lg overflow-hidden">
        <div className="px-6 py-4 border-b border-slate-200 flex items-center justify-between">
          <div>
            <h2 className="text-base font-semibold text-slate-900">
              历史阶段审核档案（{reviewRecords.length}）
            </h2>
            <p className="text-xs text-slate-500 mt-0.5">
              本地持久化保存每次里程碑验收结论，可随时复制归档至 GitHub PR 评论
            </p>
          </div>
        </div>

        {reviewRecords.length === 0 ? (
          <div className="py-10 px-6 text-center text-xs text-slate-500">
            暂无已归档的里程碑审核记录。填写上方阶段汇报并点击“保存本次阶段审核记录”即可沉淀历史档案。
          </div>
        ) : (
          <div className="divide-y divide-slate-100">
            {reviewRecords.map((rec) => {
              const verdictText =
                rec.verdict === 'approved'
                  ? '审核通过'
                  : rec.verdict === 'blocked'
                    ? '红线阻塞'
                    : rec.verdict === 'changes_requested'
                      ? '需返工修正'
                      : '审核进行中';
              const toneClass =
                rec.verdict === 'approved'
                  ? 'text-emerald-700'
                  : rec.verdict === 'blocked'
                    ? 'text-red-700'
                    : rec.verdict === 'changes_requested'
                      ? 'text-amber-700'
                      : 'text-slate-600';
              return (
                <div
                  key={rec.id}
                  className="px-6 py-4 flex flex-wrap items-center justify-between gap-4 hover:bg-slate-50/70"
                >
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2 text-xs">
                      <span className="font-mono font-semibold text-teal-800">
                        {rec.milestoneId}
                      </span>
                      <span className="text-slate-400">·</span>
                      <span className={`font-semibold ${toneClass}`}>{verdictText}</span>
                      <span className="text-slate-400">·</span>
                      <span className="font-mono text-slate-600">{rec.prReference}</span>
                      <span className="text-slate-400">·</span>
                      <span className="font-mono text-slate-400 tabular-nums">
                        {rec.submittedAt}
                      </span>
                    </div>
                    {rec.architectNotes && (
                      <p className="text-xs text-slate-600 mt-1 line-clamp-2">
                        {rec.architectNotes}
                      </p>
                    )}
                  </div>

                  <div className="flex items-center gap-2 shrink-0">
                    <button
                      type="button"
                      onClick={() => copyTextToClipboard(rec.generatedFeedback)}
                      className="px-2.5 py-1 text-xs font-medium text-slate-700 border border-slate-200 rounded hover:bg-white cursor-pointer"
                    >
                      复制评语
                    </button>
                    <button
                      type="button"
                      onClick={() => onDeleteReviewRecord(rec.id)}
                      aria-label={`删除 ${rec.milestoneId} 审核记录`}
                      className="p-1.5 text-slate-400 hover:text-red-600 rounded cursor-pointer"
                    >
                      <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </section>
    </div>
  );
}

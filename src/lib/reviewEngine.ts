import type {
  GateCheckStatus,
  MilestoneId,
  MilestoneSpec,
  ReviewGateItem,
  ReviewVerdict,
} from '../types/workbench';

export interface GateEvaluation {
  verdict: ReviewVerdict;
  verdictLabel: string;
  passedCount: number;
  failedCount: number;
  pendingCount: number;
  blockingFailures: ReviewGateItem[];
  nonBlockingFailures: ReviewGateItem[];
  pendingGates: ReviewGateItem[];
}

export function evaluateMilestoneReview(
  gates: ReviewGateItem[],
  statuses: Record<string, GateCheckStatus>
): GateEvaluation {
  const blockingFailures: ReviewGateItem[] = [];
  const nonBlockingFailures: ReviewGateItem[] = [];
  const pendingGates: ReviewGateItem[] = [];

  let passedCount = 0;
  let failedCount = 0;
  let pendingCount = 0;

  for (const gate of gates) {
    const status = statuses[gate.id] ?? 'pending';
    if (status === 'passed') {
      passedCount += 1;
    } else if (status === 'failed') {
      failedCount += 1;
      if (gate.blocking) {
        blockingFailures.push(gate);
      } else {
        nonBlockingFailures.push(gate);
      }
    } else {
      pendingCount += 1;
      pendingGates.push(gate);
    }
  }

  let verdict: ReviewVerdict;
  let verdictLabel: string;

  if (blockingFailures.length > 0) {
    verdict = 'blocked';
    verdictLabel = '红线阻塞（严禁合并，须优先重构）';
  } else if (nonBlockingFailures.length > 0) {
    verdict = 'changes_requested';
    verdictLabel = '需返工修正（修复体验瑕疵后复审）';
  } else if (pendingCount > 0) {
    verdict = 'incomplete';
    verdictLabel = '审核进行中（尚有待检查门禁）';
  } else {
    verdict = 'approved';
    verdictLabel = '审核通过（准予合并，可进入下一里程碑）';
  }

  return {
    verdict,
    verdictLabel,
    passedCount,
    failedCount,
    pendingCount,
    blockingFailures,
    nonBlockingFailures,
    pendingGates,
  };
}

export function getNextMilestoneId(current: MilestoneId): MilestoneId | null {
  const order: MilestoneId[] = ['M0', 'M1', 'M2', 'M3', 'M4'];
  const idx = order.indexOf(current);
  if (idx === -1 || idx >= order.length - 1) return null;
  return order[idx + 1];
}

export function buildArchitectFeedbackPrompt(params: {
  milestone: MilestoneSpec;
  prReference: string;
  evaluation: GateEvaluation;
  architectNotes: string;
}): string {
  const { milestone, prReference, evaluation, architectNotes } = params;
  const nextId = getNextMilestoneId(milestone.id);

  const lines: string[] = [
    `# 架构师阶段审核指令：${milestone.id}（${milestone.shortTitle}）`,
    '',
    `- 审核对象：${prReference.trim() || `分支 ${milestone.branchName}`}`,
    `- 审核结论：**${evaluation.verdictLabel}**`,
    `- 门禁通过情况：通过 ${evaluation.passedCount} / 未通过 ${evaluation.failedCount} / 待核验 ${evaluation.pendingCount}`,
    '',
  ];

  if (evaluation.blockingFailures.length > 0) {
    lines.push('## 一、阻断级红线问题（必须立即整改）');
    for (const gate of evaluation.blockingFailures) {
      lines.push(`- [阻断] **${gate.label}**：未达标，请对照标准整改——${gate.criterion}`);
    }
    lines.push('');
  }

  if (evaluation.nonBlockingFailures.length > 0) {
    lines.push(
      `## ${evaluation.blockingFailures.length > 0 ? '二' : '一'}、体验与规范整改清单`
    );
    for (const gate of evaluation.nonBlockingFailures) {
      lines.push(`- [返工] **${gate.label}**：${gate.criterion}`);
    }
    lines.push('');
  }

  if (architectNotes.trim()) {
    lines.push('## 架构师具体批注与指导意见', architectNotes.trim(), '');
  }

  lines.push('## 下一步执行指令');
  if (evaluation.verdict === 'approved') {
    lines.push(
      `1. 允许将 \`${milestone.branchName}\` 合并至主干 \`main\` 并打上标签 \`v0.${milestone.id.slice(1)}\`；`,
      nextId
        ? `2. 请立即领取下一里程碑 **${nextId}** 的任务指令单，创建新分支开始开发。`
        : '2. 全部 M0–M4 里程碑已通过验收，可以提审微信小游戏体验版并启动灰度放量！'
    );
  } else if (evaluation.verdict === 'blocked') {
    lines.push(
      '1. **立即暂停任何新功能与新 SKU 开发**，保持在当前分支针对上述阻断红线进行架构重构；',
      '2. 修复完成后重新运行单元测试与真机性能/包体统计，提交增量《阶段性汇报》申请复审。'
    );
  } else if (evaluation.verdict === 'changes_requested') {
    lines.push(
      '1. 请在当前分支按整改清单逐条修复，不得破坏已通过的单元测试与包体预算；',
      '2. 补充修复前后的对比验证记录，再次提交复审。'
    );
  } else {
    lines.push('1. 请 Agent 补充尚未核验门禁项的实测日志或录屏证据，待架构师完成全部检查后签发最终结论。');
  }

  return lines.join('\n');
}

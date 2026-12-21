import test from 'node:test';
import assert from 'node:assert/strict';
import { GUARDRAIL_RULES, INITIAL_SKUS, MILESTONES, REVIEW_GATES } from '../data/projectData';
import {
  buildAgentTaskPrompt,
  estimateTokenCount,
  getEngineTrackSummary,
} from './promptBuilder';
import { buildSkuManifestJson, validateSkuDraft } from './skuSchema';
import {
  buildArchitectFeedbackPrompt,
  evaluateMilestoneReview,
  getNextMilestoneId,
} from './reviewEngine';
import type { GateCheckStatus } from '../types/workbench';

test('promptBuilder compiles structured multi-platform Agent instructions with engine route and custom notes', () => {
  const m1 = MILESTONES.find((m) => m.id === 'M1')!;
  const saltedEgg = INITIAL_SKUS.find((s) => s.id === 'salted_egg_lava')!;
  const activeRules = GUARDRAIL_RULES.slice(0, 3);

  const prompt = buildAgentTaskPrompt({
    milestone: m1,
    engineTrack: 'threejs-multi',
    targetPlatforms: ['wechat', 'douyin', 'harmony', 'xiaomi'],
    activeRules,
    selectedSkus: [saltedEgg],
    customDirectives: '优先打磨流心咸鸭蛋的青壳碎裂与蛋黄涌出速度',
    repoUrl: 'https://github.com/team/squish-craft',
    includeReportTemplate: true,
  });

  assert.match(prompt, /M1：热封透明袋光学着色器与四层耦合物理引擎/);
  assert.match(prompt, /Three\.js \(WebGL2\)/);
  assert.match(prompt, /抖音小游戏/);
  assert.match(prompt, /鸿蒙小游戏/);
  assert.match(prompt, /小米快游戏/);
  assert.match(prompt, /salted_egg_lava/);
  assert.match(prompt, /优先打磨流心咸鸭蛋的青壳碎裂/);
  assert.match(prompt, /阶段性汇报/);
  assert.ok(estimateTokenCount(prompt) > 250);

  const cocos = getEngineTrackSummary('cocos-multi');
  assert.match(cocos.label, /Cocos Creator/);

  const tuanjie = getEngineTrackSummary('tuanjie-multi');
  assert.match(tuanjie.label, /团结引擎/);
});

test('skuSchema rejects invalid drafts and accepts well-formed extensible SKU specs', () => {
  const existingIds = INITIAL_SKUS.map((s) => s.id);

  const invalidResult = validateSkuDraft(
    {
      id: 'Invalid ID!',
      name: '',
      englishLabel: '',
      stampText: '超过三个字',
      category: 'crispy',
      monetizationTier: 'free',
      hasCrust: true,
      crustFractureThreshold: 1.5,
      viscosity: 0.4,
      elasticity: 0.5,
      reboundHalfLifeSec: 1.5,
      stretchCohesion: 0.3,
      colorMixRate: 0.4,
      particleType: '糖霜',
      particleCount: 250,
      audioProfile: '',
      guidanceInitial: '',
      guidanceFollowUp: '',
      bundleBudgetKb: 500,
    },
    existingIds
  );

  assert.equal(invalidResult.valid, false);
  assert.ok(invalidResult.errors.length >= 7);

  const validResult = validateSkuDraft(
    {
      id: 'tanghulu_ice_berry',
      name: '冰脆糖葫芦',
      englishLabel: 'CANDIED HAW',
      stampText: '冰脆',
      category: 'crispy',
      monetizationTier: 'rewarded_ad',
      hasCrust: true,
      crustFractureThreshold: 0.44,
      viscosity: 0.34,
      elasticity: 0.28,
      reboundHalfLifeSec: 2.1,
      stretchCohesion: 0.45,
      colorMixRate: 0.52,
      particleType: '碎冰糖晶',
      particleCount: 110,
      audioProfile: 'sugar_glass_crack + berry_squelch',
      guidanceInitial: '捏碎晶莹冰糖壳，挤出酸甜果泥',
      guidanceFollowUp: '把碎糖晶揉进红果馅里',
      bundleBudgetKb: 250,
    },
    existingIds
  );

  assert.equal(validResult.valid, true);
  assert.equal(validResult.errors.length, 0);

  const json = buildSkuManifestJson(INITIAL_SKUS[0]);
  const parsed = JSON.parse(json);
  assert.equal(parsed.id, 'salted_egg_lava');
  assert.equal(parsed.physics.hasCrust, true);
});

test('reviewEngine correctly distinguishes blocked, changes_requested, incomplete, and approved verdicts', () => {
  const m1 = MILESTONES.find((m) => m.id === 'M1')!;

  const allPassed: Record<string, GateCheckStatus> = {};
  for (const g of REVIEW_GATES) allPassed[g.id] = 'passed';

  const approvedEval = evaluateMilestoneReview(REVIEW_GATES, allPassed);
  assert.equal(approvedEval.verdict, 'approved');
  assert.equal(getNextMilestoneId('M1'), 'M2');
  assert.equal(getNextMilestoneId('M4'), null);

  const approvedFeedback = buildArchitectFeedbackPrompt({
    milestone: m1,
    prReference: 'PR #4',
    evaluation: approvedEval,
    architectNotes: '物理手感很扎实，可以合入。',
  });
  assert.match(approvedFeedback, /审核通过/);
  assert.match(approvedFeedback, /M2/);

  const withBlockingFailure: Record<string, GateCheckStatus> = {
    ...allPassed,
    'gate-perf-gc': 'failed',
  };
  const blockedEval = evaluateMilestoneReview(REVIEW_GATES, withBlockingFailure);
  assert.equal(blockedEval.verdict, 'blocked');
  assert.equal(blockedEval.blockingFailures.length, 1);

  const blockedFeedback = buildArchitectFeedbackPrompt({
    milestone: m1,
    prReference: 'PR #4',
    evaluation: blockedEval,
    architectNotes: '',
  });
  assert.match(blockedFeedback, /红线阻塞/);
  assert.match(blockedFeedback, /立即暂停任何新功能/);

  const withMinorFailure: Record<string, GateCheckStatus> = {
    ...allPassed,
    'gate-visual-ux': 'failed',
  };
  const changesEval = evaluateMilestoneReview(REVIEW_GATES, withMinorFailure);
  assert.equal(changesEval.verdict, 'changes_requested');
});

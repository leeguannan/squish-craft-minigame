export type EngineTrack = 'threejs-multi' | 'cocos-multi' | 'tuanjie-multi';

export type TargetPlatform = 'wechat' | 'douyin' | 'harmony' | 'xiaomi';

export type SkuCategory = 'crispy' | 'creamy' | 'fruity' | 'mixin';

export type MonetizationTier = 'free' | 'rewarded_ad' | 'share_or_ad' | 'season_box';

export type MilestoneId = 'M0' | 'M1' | 'M2' | 'M3' | 'M4';

export type GateCheckStatus = 'pending' | 'passed' | 'failed';

export type ReviewVerdict = 'approved' | 'changes_requested' | 'blocked' | 'incomplete';

export interface SkuItem {
  id: string;
  index: number;
  name: string;
  englishLabel: string;
  stampText: string;
  category: SkuCategory;
  monetizationTier: MonetizationTier;
  wave: 'MVP-12' | 'Launch-24' | 'Custom';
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
  palette: {
    primary: string;
    core: string;
    accent: string;
  };
}

export interface VideoChapter {
  id: string;
  timeSec: number;
  timeLabel: string;
  title: string;
  categoryLabel: string;
  physicsHighlight: string;
  audioHighlight: string;
}

export interface GuardrailRule {
  id: string;
  category: '物理引擎' | '音频触觉' | '微信包体' | '架构边界' | '商业化合规';
  title: string;
  detail: string;
  blocking: boolean;
  defaultEnabled: boolean;
}

export interface MilestoneSpec {
  id: MilestoneId;
  shortTitle: string;
  fullTitle: string;
  summary: string;
  branchName: string;
  deliverables: string[];
  acceptanceCriteria: string[];
  recommendedSkus: string[];
  estimatedDays: string;
}

export interface ReviewGateItem {
  id: string;
  label: string;
  criterion: string;
  blocking: boolean;
}

export interface MilestoneReviewRecord {
  id: string;
  milestoneId: MilestoneId;
  submittedAt: string;
  prReference: string;
  agentReport: string;
  architectNotes: string;
  gateStatuses: Record<string, GateCheckStatus>;
  verdict: ReviewVerdict;
  generatedFeedback: string;
}

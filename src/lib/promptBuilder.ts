import { TARGET_PLATFORMS } from '../data/projectData';
import type {
  EngineTrack,
  GuardrailRule,
  MilestoneSpec,
  SkuItem,
  TargetPlatform,
} from '../types/workbench';

export interface AgentPromptOptions {
  milestone: MilestoneSpec;
  engineTrack: EngineTrack;
  targetPlatforms: TargetPlatform[];
  activeRules: GuardrailRule[];
  selectedSkus: SkuItem[];
  customDirectives: string;
  repoUrl: string;
  includeReportTemplate: boolean;
}

export function getEngineTrackSummary(track: EngineTrack): {
  label: string;
  stack: string;
  runtimeRules: string[];
} {
  if (track === 'cocos-multi') {
    return {
      label: '备选路线 B：Cocos Creator 3.8+（TypeScript 多端小游戏方案）',
      stack: 'Cocos Creator 3.8+ (TypeScript) + 共享纯 TS physics-core + 官方微信/抖音/鸿蒙/小米一键构建插件',
      runtimeRules: [
        'packages/physics-core 与 packages/sku-schema 必须保持纯 TypeScript 独立包，通过 npm workspace 引入 Cocos 工程，确保脱离编辑器仍可运行 node:test。',
        '裁剪未使用的 3D 物理/骨骼模块，确保微信/抖音/鸿蒙/小米主包均控制在 ≤ 3.0 MB。',
        '各平台广告/录屏/分享差异统一收口至 IPlatformBridge，禁止在 UI 脚本内直接判断 wx/tt/qg。',
      ],
    };
  }

  if (track === 'tuanjie-multi') {
    return {
      label: '备选路线 C：团结引擎（Tuanjie / Unity 多端导出方案）',
      stack: 'Tuanjie Engine 1.x + 微信/抖音小游戏转换插件 + OpenHarmony/HarmonyOS NEXT 导出 + C# Job/Burst',
      runtimeRules: [
        '必须启用 WASM 代码分片与首包资源 CDN 分离，严控 iOS 微信/抖音内存峰值 ≤ 220 MB（注意：小米快游戏 4MB RPK 限制对 WASM 极不友好，需单独评估裁剪）。',
        '所有物理与 SKU 配置逻辑抽离为纯 C# Domain Assembly，便于自动化 NUnit 回归测试。',
        '纹理采用 ASTC 6x6 / WebP 压缩，单款 SKU AssetBundle 增量 ≤ 350 KB。',
      ],
    };
  }

  return {
    label: '主推路线 A：Three.js (WebGL2) + 纯 TS 四层物理核 + 多端 Platform Adapter（一套代码四端构建）',
    stack: 'TypeScript + Three.js (WebGL2) + 纯逻辑 physics-core + IPlatformBridge (wx / tt / harmony / xiaomi / web)',
    runtimeRules: [
      '严格执行“一套核心代码（92% 共享）+ 薄平台适配层（8% 隔离）”：所有微信/抖音/鸿蒙/小米私有 API 收敛在 packages/platform-adapters，通过 TARGET_PLATFORM 编译期 Tree-Shaking 分包输出。',
      '全平台主包压缩体积严控 ≤ 2.8 MB（满足微信/抖音/快游戏 4MB 红线），冷启动 ≤ 2.0s，零 WASM 内存闪退风险。',
      'packages/physics-core 与 packages/sku-schema 保持纯 TypeScript，零 three/DOM/宿主依赖，必须通过 node:test 单测；主循环零帧内 GC，稳定 60 FPS。',
    ],
  };
}

export function buildAgentTaskPrompt(options: AgentPromptOptions): string {
  const {
    milestone,
    engineTrack,
    targetPlatforms,
    activeRules,
    selectedSkus,
    customDirectives,
    repoUrl,
    includeReportTemplate,
  } = options;

  const engine = getEngineTrackSummary(engineTrack);
  const effectivePlatforms =
    targetPlatforms.length > 0 ? targetPlatforms : (['wechat', 'douyin'] as TargetPlatform[]);
  const platformLines = TARGET_PLATFORMS.filter((p) => effectivePlatforms.includes(p.id))
    .map(
      (p) =>
        `- **${p.name}**（\`${p.namespace}\`）：构建形态 ${p.packageSpec}；平台特有增长点：${p.growthLever}`
    )
    .join('\n');

  const skuLines =
    selectedSkus.length > 0
      ? selectedSkus
          .map(
            (sku) =>
              `- \`${sku.id}\`（${sku.name} / ${sku.englishLabel}）：脆壳=${sku.hasCrust ? `阈值 ${sku.crustFractureThreshold}` : '无'}，粘滞=${sku.viscosity}，回弹=${sku.elasticity}（半衰期 ${sku.reboundHalfLifeSec}s），拉丝=${sku.stretchCohesion}，颗粒=${sku.particleType}(${sku.particleCount})，音频=${sku.audioProfile}，包体预算≤${sku.bundleBudgetKb}KB`
          )
          .join('\n')
      : '- 本阶段不涉及新增具体 SKU 资源，聚焦底层框架与契约。';

  const ruleLines = activeRules
    .map(
      (rule, idx) =>
        `${idx + 1}. [${rule.blocking ? '红线阻断' : '规范建议'}][${rule.category}] ${rule.title}：${rule.detail}`
    )
    .join('\n');

  const deliverableLines = milestone.deliverables.map((d, i) => `${i + 1}. ${d}`).join('\n');
  const acceptanceLines = milestone.acceptanceCriteria.map((a) => `- [ ] ${a}`).join('\n');

  const sections: string[] = [
    `# 多端小游戏开发任务指令单：${milestone.fullTitle}`,
    '',
    '你正在担任《捏捏工坊》（一次开发、多端分发小游戏）的实现工程师（Coding Agent）。本任务由产品经理与技术架构师联合下发，请严格遵循以下跨平台技术路线、架构边界与验收标准执行。',
    '',
    '## 一、项目与多端目标上下文',
    `- 目标里程碑：\`${milestone.id}\`（建议分支：\`${milestone.branchName}\`）`,
    `- 关联 GitHub 仓库：${repoUrl.trim() || '（待绑定仓库地址，请按 docs/03-AGENT-RULES-AND-BOUNDARIES.md 目录契约创建）'}`,
    '- 必读权威文档：`docs/01-PRD.md`、`docs/02-TECH-ARCHITECTURE.md`、`docs/03-AGENT-RULES-AND-BOUNDARIES.md`、`docs/04-MILESTONE-REVIEW-PROTOCOL.md`',
    '',
    '### 本次必须兼顾的目标分发平台（通过 IPlatformBridge 一套代码构建）',
    platformLines,
    '',
    '## 二、技术栈与引擎路线',
    `- 选定路线：**${engine.label}**`,
    `- 核心栈：${engine.stack}`,
    ...engine.runtimeRules.map((r) => `- ${r}`),
    '',
    '## 三、本阶段核心交付目标',
    deliverableLines,
    '',
    '## 四、本阶段涉及的 SKU 物理/声学参数清单',
    skuLines,
    '',
    '## 五、不可逾越的架构红线与规则约束',
    ruleLines || '- 请遵循仓库根目录下 AGENTS.md 全部默认红线约束。',
  ];

  if (customDirectives.trim()) {
    sections.push('', '## 六、PM / 架构师本次补充指令', customDirectives.trim());
  }

  sections.push(
    '',
    `## ${customDirectives.trim() ? '七' : '六'}、验收标准（Definition of Done）`,
    acceptanceLines
  );

  if (includeReportTemplate) {
    sections.push(
      '',
      `## ${customDirectives.trim() ? '八' : '七'}、完成后必须暂停并提交《阶段性汇报》`,
      '完成本里程碑开发并自测全绿后，**请停止开发下一里程碑**，严格按以下格式输出《阶段性汇报》供架构师审核：',
      '1. 本阶段交付摘要（新建/修改目录、PR/Commit、已验证 SKU 与已通过的目标平台构建）',
      '2. 对照架构红线与 IPlatformBridge 隔离规范的自检勾选结果',
      '3. 量化实测指标（单测通过数、FPS、单步物理耗时 ms、Draw Calls、各目标平台主包体积 MB）',
      '4. 关键算法/Shader/跨端兼容权衡说明（标注与 Tech Spec 的任何偏差）',
      '5. 已知风险与待 PM/架构师拍板的问题'
    );
  }

  return sections.join('\n');
}

export function estimateTokenCount(text: string): number {
  if (!text) return 0;
  // Approximate mixed Chinese/English prompt token count
  let cjkChars = 0;
  let otherChars = 0;
  for (const ch of text) {
    if (/[\u4e00-\u9fff]/.test(ch)) {
      cjkChars += 1;
    } else {
      otherChars += 1;
    }
  }
  return Math.ceil(cjkChars * 1.45 + otherChars / 3.8);
}

export function buildGitHubStarterBundle(docs: {
  agentsMd: string;
  prdMd: string;
  techMd: string;
  rulesMd: string;
  reviewMd: string;
}): string {
  return [
    '# 《捏捏工坊》GitHub 仓库初始化全套规范文档合集',
    '',
    '> 使用说明：将以下各节内容分别保存至 GitHub 仓库对应路径，即可让 Coding Agent 按规范启动 M0–M4 开发。',
    '',
    '---',
    '## FILE: `AGENTS.md`',
    '',
    docs.agentsMd.trim(),
    '',
    '---',
    '## FILE: `docs/01-PRD.md`',
    '',
    docs.prdMd.trim(),
    '',
    '---',
    '## FILE: `docs/02-TECH-ARCHITECTURE.md`',
    '',
    docs.techMd.trim(),
    '',
    '---',
    '## FILE: `docs/03-AGENT-RULES-AND-BOUNDARIES.md`',
    '',
    docs.rulesMd.trim(),
    '',
    '---',
    '## FILE: `docs/04-MILESTONE-REVIEW-PROTOCOL.md`',
    '',
    docs.reviewMd.trim(),
    '',
  ].join('\n');
}

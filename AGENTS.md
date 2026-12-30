# AGENTS.md — 《捏捏工坊》多端小游戏开发宪章

你正在作为实现工程师（Coding Agent）开发跨平台小游戏 **《捏捏工坊》（SquishCraft）**，目标是一套核心代码构建分发至 **微信小游戏、抖音小游戏、鸿蒙小游戏与小米快游戏**。
在修改或创建任何代码前，请先阅读 `/docs/` 下的全部权威文档：

1. `docs/01-PRD.md` — 产品愿景、年轻人群解压需求、核心/扩展玩法与多端广告/抖音录屏变现体系
2. `docs/02-TECH-ARCHITECTURE.md` — 多端统一技术路线、引擎选型、四层真实物理仿真、ASMR 音频与 SKU 协议
3. `docs/03-AGENT-RULES-AND-BOUNDARIES.md` — 不可逾越的架构红线、`IPlatformBridge` 目录契约与 M0–M4 里程碑
4. `docs/04-MILESTONE-REVIEW-PROTOCOL.md` — 阶段性汇报格式与架构师审核门禁

## 绝对红线（违反即驳回）
- 严禁用静态帧动画或简单缩放冒充捏捏乐物理形变；必须实现体积守恒形变、脆壳碎裂解绑与袋壁 SDF 约束。
- `packages/physics-core` 与 `packages/sku-schema` 严禁引入 `three`、`wx`、`tt`、`qg`、`window`、`document`，必须保持纯 TypeScript 并通过 `node:test` 单测。
- 业务代码严禁散落平台私有 API（`wx.*`/`tt.*`/`qg.*`），所有平台差异必须收敛于 `packages/platform-adapters`（`IPlatformBridge`），确保一次开发多端构建。
- `requestAnimationFrame` 与 `physics.step(dt)` 严禁每帧 `new` 临时对象（零 GC 分配）。
- 音频严禁“点击即播一整段固定录音”，必须实时由触控速度、袋面应变与碎片事件调制。
- 各平台主包内部目标 ≤ `2.8 MB`（官方硬上限 `4 MB`）；单款 SKU 独立分包 ≤ `1.5 MB`（`1536 KB`）；主包 + 全部分包总计 ≤ `30 MB`（免费托管区间），仅超 30 MB 静态资源才启用自建付费 CDN，严禁远程下载 JavaScript 代码；禁止写 `if (sku.id === ...)` 硬编码分支。
- 揉捏进行中零弹窗广告；新用户前 10 分钟零插屏广告。

## 阶段性交付要求
每个里程碑开发完成后，**停止继续开发下一里程碑**，严格按照 `docs/04-MILESTONE-REVIEW-PROTOCOL.md` 输出结构化《阶段性汇报》，等待架构师审核指令后再进入下一阶段。

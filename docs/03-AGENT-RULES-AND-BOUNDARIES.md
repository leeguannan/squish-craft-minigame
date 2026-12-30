# 《捏捏工坊》Agent 开发规则、架构边界与里程碑契约

> 文档角色：产品经理 + 技术架构师联合制定的工程治理宪章  
> 适用对象：所有参与代码实现的 AI Coding Agent（Claude Code / Cursor / Codex 等）及协作开发者

---

## 1. 架构红线（Hard Boundaries — 触碰即驳回 PR）

1. **物理真实性红线**：严禁用静态帧动画、Lottie、或简单 `scaleX/scaleY` 缩放冒充捏捏乐物理效果。必须实现基于连续变形场（体积守恒）+ 碎片解绑 + 袋体边界约束的真实交互物理。
2. **核心解耦与多端隔离红线**：`packages/physics-core` 与 `packages/sku-schema` 严禁导入 `three`、`wx`、`tt`、`qg`、`window`、`document` 等宿主/渲染依赖，必须在纯 Node.js 环境下通过单元测试；业务层严禁散落 `wx.*`/`tt.*`/`qg.*` 调用，全部经由 `IPlatformBridge` 适配层隔离。
3. **零帧内分配红线**：在 `requestAnimationFrame`、`physics.step(dt)` 与 Shader uniform 更新链路中，禁止创建临时数组/对象（`new THREE.Vector3()`、`map/filter` 链式生成新数组等），全部采用模块级预分配对象池与 `Float32Array`。
4. **ASMR 声学同步红线**：严禁“手指一按就完整播一段不可打断的 MP3”。塑料袋摩擦音与流心揉捏音必须实时绑定触控速率与应变率动态调制；脆壳音效必须由真实碎片解绑事件触发并做好并发限流（同时在 `platform-adapters` 提供快游戏音频降级兼容）。
5. **多端包体统一红线**：微信/抖音/鸿蒙/小米各平台主包内部目标 ≤ `2.8 MB`（官方硬上限 `4 MB`）；单款 SKU 独立分包 ≤ `1.5 MB`（`1536 KB`）；主包 + 全部分包总计 ≤ `30 MB` 免费托管区间（仅超 30 MB 的静态资源才启用自建付费 CDN，严禁远程下载 JS 代码）；所有网络、存储、录屏与广告调用必须通过 `packages/platform-adapters` 实现按目标平台 Tree-Shaking 编译。
6. **商业化体验红线**：严禁在玩家揉捏过程中弹出插屏广告；严禁伪造广告回调跳过合规检测；新用户前 10 分钟强制免插屏。
7. **数据驱动扩展红线**：新增任何一款捏捏乐 SKU 不得在物理引擎或渲染循环里写 `if (sku.id === 'xxx')` 硬编码分支！所有差异必须通过 `sku-manifest` 参数与可插拔策略配置表达。

---

## 2. 推荐 GitHub 仓库目录结构契约（一套代码 · 多端打包）

```text
squish-craft-minigame/
├── docs/                                # 本工作台维护的权威文档（只由 PM/架构师更新）
│   ├── 01-PRD.md
│   ├── 02-TECH-ARCHITECTURE.md
│   ├── 03-AGENT-RULES-AND-BOUNDARIES.md
│   └── 04-MILESTONE-REVIEW-PROTOCOL.md
├── AGENTS.md                            # 给 Coding Agent 的项目级入口规则
├── packages/
│   ├── physics-core/                    # 纯 TS 四层物理引擎（零宿主依赖，含 node:test 单测）
│   ├── sku-schema/                      # SKU JSON 校验器、注册表与默认配方
│   ├── audio-synth/                     # 物理事件驱动的 ASMR 混音器与触觉曲线映射
│   └── platform-adapters/               # 多端统一抽象层（IPlatformBridge）
│       ├── src/bridge.ts                # 统一接口：渲染画布/音频/震动/广告/分包/分享/录屏
│       ├── src/wechat.ts                # 微信小游戏适配（wx.*）
│       ├── src/douyin.ts                # 抖音小游戏适配（tt.* + 短视频录屏裂变）
│       ├── src/harmony.ts               # 鸿蒙小游戏适配（qg.*/has.*）
│       ├── src/xiaomi.ts                # 小米快游戏适配（qg.* + 桌面快捷方式）
│       └── src/web.ts                   # 浏览器本地调试适配器
├── apps/
│   └── minigame/                        # 跨平台共享主工程（92% 业务代码）
│       ├── src/
│       │   ├── renderer/                # Three.js 木纹舞台、透明袋 Shader、碎片与微粒层
│       │   ├── monetization/            # 统一广告与频控状态机（不感知具体平台 SDK）
│       │   ├── ui/                      # 极简 HUD、捏捏图鉴、DIY 装袋机、情绪处方
│       │   └── main.ts
│       ├── assets/skus/                 # 按 SKU ID 存放的 manifest.json + 贴图 + 差分音频
│       └── targets/                     # 各平台构建模板（wx/tt game.json、harmony/xiaomi manifest.json）
└── .github/
    └── PULL_REQUEST_TEMPLATE.md         # 强制绑定阶段性汇报模板
```

---

## 3. 五阶段里程碑路线图（Milestones）

Agent 必须**严格按里程碑顺序单步推进**，每一阶段完成后停止开发并提交《阶段性汇报》，经架构师审核通过后方可领取下一阶段指令：

### M0：工程骨架、双端适配与纯物理测试底座
- **目标**：搭建 Monorepo 仓库结构、TypeScript/Vite 构建管线（Web 浏览器预览 + 微信小游戏构建配置）、`platform-adapter` 接口契约、`sku-manifest` 校验器与自动化单测脚本。
- **验收标准**：`npm run test` 全绿；`npm run build:web` 与 `npm run build:wx` 零错误；Web 预览可加载空白木纹舞台并响应单指/双指标准化输入事件。

### M1：热封透明袋与四层物理仿真核心
- **目标**：实现 `physics-core`（2.5D 体积守恒网格 + Voronoi 脆壳断裂 + 袋壁 SDF 约束 + 180 颗微粒平流）以及 Three.js 透明袋褶皱/高光/折射渲染器，交付首款标杆样板 **「流心咸鸭蛋」**。
- **验收标准**：体积守恒误差 < 3%（单测覆盖）；单指捏裂青壳、挤出流心、双指向中间挤/拉效果自然真实；无穿模；主循环 0 GC 分配；稳定 60 FPS。

### M2：物理驱动 ASMR 音频、震动反馈与四大原型标杆 SKU
- **目标**：实现 4 通道 WebAudio/微信音频调制引擎与 `wx.vibrateShort` 触觉曲线映射；通过纯配置（无引擎硬编码）交付 4 大材质原型标杆 SKU：**流心咸鸭蛋（脆皮）、纯牛奶砖（奶糯慢回弹）、爆浆烤红薯（果香拉丝）、薄荷生巧（混搭碎裂混色）**。
- **验收标准**：手指静止 80ms 内袋声平滑淡出；脆壳裂开音画同步延迟 ≤ 25ms；连续猛捏无削波爆音；4 款标杆手感与听感差异显著且均通过 Schema 校验。

### M3：图鉴系统、手势微文案、DIY 装袋机与情绪处方
- **目标**：补齐首期 12 款（并预留 24 款完整槽位），实现 4 分类图鉴 UI、4 阶段动态手势引导文案、DIY 自由装袋工坊与“每日情绪处方”推荐入口。
- **验收标准**：图鉴切换流畅无卡顿；新增 1 款测试 SKU 仅需添加目录文件与注册项（零引擎代码改动）；DIY 配方可序列化并生成分享参数。

### M4：微信小游戏分包、广告变现闭环与真机性能压测
- **目标**：完成微信分包配置、激励视频/原生模板/插屏广告接入与频控状态机、微信分享卡片（`wx.shareAppMessage`）、低端机画质自适应降级与资源内存回收。
- **验收标准**：主包 ≤ 2.8 MB、单 SKU 分包 ≤ 1.5 MB、总包 ≤ 30 MB；插屏频控单测 100% 通过（验证揉捏中不弹窗、前 10 分钟免插屏、180 秒冷却）；连续切换 20 款 SKU 无内存泄漏（WebGL Texture/Geometry 正确 `dispose`）。

---

## 4. GitHub 协作与代码提交规范

- **分支命名**：`milestone/m0-bootstrap`、`milestone/m1-physics-core`、`feat/sku-mint-choco`、`fix/audio-clipping`。
- **Commit 规范**：遵循 Conventional Commits（`feat(physics): ...`, `fix(audio): ...`, `docs(spec): ...`, `perf(renderer): ...`）。
- **PR 必含附件**：每次里程碑 PR 必须附带单元测试输出日志、包体体积统计、性能 Profiling 截图或录屏，以及符合《04-MILESTONE-REVIEW-PROTOCOL.md》的结构化阶段性汇报。

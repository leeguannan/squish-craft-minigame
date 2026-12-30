# 《捏捏工坊》多端小游戏技术架构与物理音频规范说明书（Tech Spec v1.1）

> 文档角色：技术架构师（Chief Architect）规范说明书  
> 目标分发平台：一套核心代码多端出包（微信小游戏 `wx.*` · 抖音小游戏 `tt.*` · 鸿蒙小游戏 `qg.*/has.*` · 小米快游戏 `qg.*`）  
> 核心目标：实现 **90%+ 业务/物理/渲染代码跨平台复用**，以 ≤ 2.8MB 主包（官方硬上限 4MB）与 60fps 稳定性交付真实物理与 ASMR 反馈

---

## 1. 多平台技术路线统一性分析与引擎选型拍板

### 1.1 微信 / 抖音 / 鸿蒙 / 小米能否“一套代码，一次开发，多端分发”？
**答案是肯定的：完全可以！** 四大国内主流小游戏平台在底层技术栈上高度趋同——全部以 **JavaScript/TypeScript 逻辑运行时 + WebGL/WebGL2 渲染管线 + 4MB 级首包/分包规范** 为核心。真正存在差异的仅是不到 8% 的平台宿主能力层：

| 平台 | 运行时与渲染 | 宿主 API 命名空间 | 打包产物与配置 | 平台特有能力与注意点 |
| :--- | :--- | :--- | :--- | :--- |
| **微信小游戏** | JSCore / V8 + WebGL2 | `wx.*` | `game.json` + 微信分包（主包 ≤ 4MB） | iOS 内存敏感，需严格 `dispose`；社交卡片分享 |
| **抖音小游戏** | 与微信高度兼容 + WebGL2 | `tt.*` | `game.json` + 抖音分包（主包 ≤ 4MB） | 独有 `tt.getGameRecorderManager` 短视频录屏裂变 |
| **鸿蒙小游戏** | ArkRuntime/JS + WebGL/GLES | `qg.*` / `has.*` | `manifest.json` + RPK / HAP 分包 | 需兼容 HarmonyOS NEXT 音频焦点与元服务卡片入口 |
| **小米快游戏** | 快游戏联盟 V8 + WebGL | `qg.*` | `manifest.json` + `.rpk`（主包 ≤ 4MB） | 桌面快捷方式引导 `qg.installShortcut`；对 WebAudio 需做降级兜底 |

### 1.2 三大引擎技术路线深度对比（多端分发视角）

| 评估维度 | 主推路线 A：Three.js (WebGL2) + 纯 TS 核心 + 多端 Platform Adapter | 备选路线 B：Cocos Creator 3.8+（TypeScript） | 备选路线 C：团结引擎（Tuanjie / Unity 中国版） |
| :--- | :--- | :--- | :--- |
| **多端一键出包能力** | **极佳**：同一套 Vite + Rollup 多目标构建脚本分别打包 `dist/wx`、`dist/tt`、`dist/harmony`、`dist/xiaomi`，每端仅替换薄 Adapter（300~500 行 TS） | **极佳**：官方内置微信、抖音、HarmonyOS NEXT、小米/OPPO/vivo 一键构建面板 | **支持但偏重**：官方支持微信、抖音、OpenHarmony 导出，但快游戏 RPK 生态与 4MB 首包限制极难调优 |
| **主包体积与冷启动** | **最优**：主包内部目标 ≤ `2.8 MB`，冷启动 `1.0~1.8s` 秒开，全平台零 WASM OOM | **良好**：引擎裁剪后主包 `2.0~3.2 MB`，冷启动 `1.8~2.8s` | **偏重**：WASM 运行时起步 `14~28 MB`，首屏加载慢且 iOS 易 OOM |
| **物理与音频真实感** | **高度可控**：自研 2.5D/3D 混合软体核 + Voronoi 断裂 + 自定义透明袋 Shader，性能可压至 1.8ms/帧 | **良好**：可复用同一套纯 TS `physics-core`，渲染侧接入 Cocos Mesh/Effect | **上限高**：若做全 360° 3D 体积撕裂与原生 App 同发有优势 |
| **AI Agent 协作效率** | **最高**：100% 纯代码与 JSON，支持 Node 自动化单元测试与清晰 Git diff | **中等**：场景/预制体依赖 `.scene/.prefab/.meta`，需人工配合编辑器 | **较低**：高度依赖 Unity 编辑器序列化资产，AI Agent 难以独立验证 |

### 架构师最终拍板
1. **核心原则（Core-Shell 分离）**：无论外壳渲染选哪条路线，**`packages/physics-core`、`packages/sku-schema`、`packages/audio-logic` 与 `IPlatformBridge` 接口必须保持 100% 纯 TypeScript 平台无关**，确保业务代码零重复开发。
2. **默认主推路线**：**Three.js (WebGL2) + 纯 TS 四层物理核 + 多端 Platform Adapter（微信/抖音/鸿蒙/小米统一 CLI 构建）**——兼顾四端秒开、包体最小、零编辑器黑盒、AI Agent 交付可控。
3. **备选切换路线**：若未来引入专职美术/客户端并需要所见即所得 UI 编辑器，可平移 `physics-core` 至 **Cocos Creator 3.8+**；仅当立项全 3D 原生 App 同发时启用 **团结引擎**。

---

## 2. 一次开发、多端分发的总体分层架构

```text
+-----------------------------------------------------------------------+
|  Shared Game Shell (92% 跨平台共享代码：UI / 图鉴 / DIY / 手势引导)    |
+-----------------------------------------------------------------------+
|  Platform Bridge Interface (`IPlatformBridge` — 业务层唯一平台入口)    |
|  ├── adapter-wechat  (wx.* + game.json + 微信分包 & 分享)              |
|  ├── adapter-douyin  (tt.* + game.json + 抖音自动录屏分享)             |
|  ├── adapter-harmony (qg.*/has.* + manifest.json + 鸿蒙 RPK/元服务)    |
|  ├── adapter-xiaomi  (qg.* + manifest.json + 小米快游戏 RPK & 桌面图标)|
|  └── adapter-web     (浏览器原生 WebGL2/WebAudio 本地调试与预览)       |
+-----------------------------------+-----------------------------------+
|  Rendering Engine (Three.js GLSL) |  Procedural ASMR Audio & Haptics  |
|  - 木纹舞台与柔和环境光            |  - 塑料袋摩擦连续调制器            |
|  - L0 透明热封袋光学折射与褶皱     |  - 脆壳瞬态多音池触发器            |
|  - L1 Voronoi 脆壳碎片渲染层       |  - 流心/奶糯剪切粘滞合成通道       |
|  - L2 软体核位移与法线实时重建     |  - 线性马达触觉曲线映射器          |
|  - L3 InstancedMesh 微粒渲染层     |                                   |
+-----------------------------------+-----------------------------------+
|  Pure Simulation Core (`packages/physics-core` — 零渲染/零宿主依赖)    |
|  - 多点触控手势解算器 (单指压推 / 双指捏合拉伸)                        |
|  - 2.5D 体积守恒粘弹性场 (XPBD Grid + Heightfield Fluid Advection)    |
|  - Voronoi 断裂力学解算器 (Stress Accumulation & Shard Detachment)     |
|  - 袋内边界 SDF 弹性约束 + 微粒平流与排斥                              |
+-----------------------------------------------------------------------+
|  Data-Driven SKU Registry (`sku-manifest.schema.json` + 多端分包/CDN)  |
+-----------------------------------------------------------------------+
```

**核心架构铁律**：业务层、`physics-core` 与 `sku-registry` **严禁直接调用 `wx.*`、`tt.*`、`qg.*` 或 `window/document`**，所有宿主差异（Canvas 创建、WebAudio 兼容降级、震动、分包加载、广告、分享/录屏）必须收敛于 `packages/platform-adapters`，通过构建期环境变量 `TARGET_PLATFORM=wx|tt|harmony|xiaomi|web` 实现 Tree-Shaking 精准打包。

---

## 3. 真实世界四层耦合物理系统设计

为了还原参考视频中令人惊艳的真实物理质感，每一个袋装捏捏均由 **4 个物理耦合层** 组成：

### Layer 0：热封透明塑料袋（OPP Pouch Layer）
- **物理边界约束**：定义圆角矩形弹性边界 SDF（Signed Distance Field），内部内容物撞击袋壁时，袋壁产生局部轻微外鼓（`maxBulge ≤ 6%`）并施加非线性恢复力，彻底杜绝内容物穿出袋外。
- **光学与褶皱 Shader**：
  - 实时计算手指压点与双指捏合区的二维应变张量（Strain Tensor），驱动袋面顶点微位移与**动态皱褶法线贴图（Procedural Wrinkle Normal）**，在手指捏紧处自动呈现真实放射状塑料褶皱。
  - 利用 **Fresnel 边缘高光 + 极微弱屏幕空间折射偏移（UV Distortion）** 模拟透明 OPP 膜的反光质感。
  - 袋面印刷字样与红色手作印章作为透明袋 UV 贴图的一部分，随袋面弹性网格一起轻微扭曲变形，极具实拍感。

### Layer 1：脆壳 / 巧克力脆皮 / 焦皮断裂层（Brittle Crust Fracture Layer）
- **数据结构**：每个含脆壳的 SKU 预生成 `48 ~ 84` 个 **Voronoi 多边形碎片**（离线烘焙 JSON 顶点与 UV，运行期零剖分开销）。
- **断裂力学机制**：
  - 每个碎片维护 `integrity ∈ [0, 1]`（完好度）与 `attached: boolean`（是否仍附着于主体）。
  - 当触控压力场或下层软体曲率变化超过该 SKU 的 `fractureThreshold` 时，局部区域碎片 `integrity` 快速衰减至 0，触发 `ShardDetachedEvent`（同步派发给音频引擎播放“咔嚓”声与震动引擎触发 `heavy/medium` 触觉脉冲）。
  - **解绑后行为**：脱落碎片不再静止，而是转入 2D 刚体/浮体状态——受底层软体速度场平流拖曳、产生角速度旋转与轻度缩放叠压，并被限制在塑料袋 SDF 边界内，实现“捏碎巧克力后拌进薄荷奶油”、“捏裂青壳后碎片浮在流心表面”的绝佳视觉层次！

### Layer 2：粘弹性软体与流心内核（Viscoelastic Soft-Body & Fluid Core）
采用 **48×48（移动端低配降级至 36×36）双场混合求解器**：
- **网格物理（XPBD + Heightfield Conservation）**：
  - 每个网格节点存储：高度 `h`、二维位移 `(dx, dy)`、速度 `(vx, vy)`、混合色通道权重 `mixWeight`（用于流心涌出、糖蜜抹开、薄荷与可可双色混拌）。
  - **体积守恒约束（核心真实感来源）**：单指下压时，压痕半径 `R` 内减少的高度体积 `ΔV` 必须按径向高斯权重实时补偿到周围环形隆起区；双指向内捏合时，双指连线中垂区域隆起鼓包；双指向外拉伸时，建立弹性拉丝桥接带。
- **材质参数化驱动（统一内核表达千奇百怪手感）**：

| 物理参数 | 单位/范围 | 流心咸鸭蛋 | 海盐薄巧 | 爆浆烤红薯 | 纯牛奶砖 | 薄荷生巧 |
| :--- | :--- | :---: | :---: | :---: | :---: | :---: |
| `crustFractureThreshold` | 0.1~1.0 (0=无壳) | `0.38` | `0.32` | `0.45` | `0.00` | `0.28` |
| `viscosity`（粘滞阻力） | 0.05~0.98 | `0.22`（高流心） | `0.58` | `0.48`（糖蜜粘） | `0.72` | `0.64` |
| `elasticity`（弹性恢复） | 0.0~1.0 | `0.15`（塑性摊开） | `0.42` | `0.20` | `0.85`（强回弹） | `0.18` |
| `reboundHalfLifeSec` | 0.2~4.0 s | `3.2s` | `1.5s` | `2.8s` | `1.9s`（经典慢回弹） | `3.5s` |
| `stretchCohesion`（拉丝度） | 0.0~1.0 | `0.35` | `0.25` | `0.88`（糖丝拉扯） | `0.62` | `0.40` |
| `colorMixRate`（混色速率） | 0.0~1.0 | `0.65`（黄白融合） | `0.30` | `0.55` | `0.05` | `0.78`（薄荷拌可可） |

### Layer 3：微粒与装饰填充物（Micro-Particle Layer）
- 使用单个 `THREE.InstancedMesh`（最多 `180` 颗实例，仅占 **1 个 Draw Call**）渲染袋内海盐粒、珍珠、桂花、糖珠、巧克力碎。
- 每帧仅做轻量级速度场插值平流 + 空间哈希简化的局部排斥 + 袋壁反弹，**绝对禁止每帧 `new Vector2/Vector3`**，全程使用预分配 `Float32Array` 缓冲区。

---

## 4. 真实物理驱动的 ASMR 音频与触觉引擎

### 4.1 声学设计第一原则
**严禁使用“按下播放固定 3 秒 MP3、松手停止”的粗糙做法！** 真实的 ASMR 治愈感来自“手指移动速度、按压深度、材质脆度与声音频谱的毫秒级同步”。

### 4.2 四通道物理声学混合架构（`AudioEngine` + `audio-synth` 纯策略包）

所有宿主音频对象均经 `IPlatformBridge.createAudioContext()` 获得，首次用户手势内同步懒创建；`packages/audio-synth` 只包含数据表、纯调制函数与策略状态机，不引用任何宿主全局。

1. **通道 A：塑料袋动态摩擦器（OPP Crinkle Synth）**
   - 白噪声由确定性种子在内存生成，绝不加载固定录音；`white noise → band-pass → gain` 加一路高频“空气感” high-pass。
   - 实时映射：`pointerSpeed`、`bagStrainRate` 与 `stillMs` 驱动增益、带通中心频率、滤波 Q 与播放速率；`bagGainForSpeed`、`bagFilterCutoffHz`、`bagPlaybackRateForSpeed`、`bagStillEnvelope` 均为纯函数。
   - 默认校准 `AUDIO_SYNTH_CALIBRATION_SILKY`（`m41-silky-2`）：`gain max 0.62`、`playbackRate 0.86–1.12`、`filter 650–2200 Hz`；「标准」口径 `AUDIO_SYNTH_CALIBRATION`（`m0-contract-1`，`0.75 / 0.85–1.22 / 1800–5200 Hz`）保留为显式 A/B 回退。无论哪套，静置 80 ms 内增益线性归零（68 ms 起淡出 12 ms）。
2. **通道 B：脆壳断裂瞬态池（Fracture One-Shot Pool）**
   - 监听 `SquishPhysics` 的 `drainEvents()`（`ShardDetachedEvent`），按 `manifest.audio.crustPool` 选择数据表内的脆壳 profile；`CrustVoicePool` 统一执行 **35 ms 最小间隔**与 **6 声道上限**，preallocated 槽位与确定性 PRNG 给出 ±8% 音高/衰减微差。
   - 每个声道由白噪带通（高频脆裂）+ 低频 thump 体（粉噪低通）叠加；起音/释放尾由校准控制（默认 5 ms / 46 ms）；不铺任何预录采样。无脆壳 SKU 的 `crustPool` 为 `null`，不会创建碎裂事件。
3. **通道 C：内芯粘滞/爆浆/慢回弹通道（Core Viscous Squelch）**
   - `PhysicsController.readAcoustics()` 每步输出 `coreShearEnergy`、`reboundVelocity`、`coreMix`、`squeezeRate`、`pinchSpeed`、`pinchAmount`；`SynthesisPlanner` 做一阶平滑并驱动粉噪低通+共振带通，以及 3 个预分配的低频脉冲声部（`bubblesPending`，零每帧分配）。
   - `coreMix` 越高内芯越“实”，`pinch` 与 `rebound` 提高湿润度；总增益上限默认 0.56，静置 500 ms 后内芯声归零；轻柔分支把冒泡率限制在 2–6 Hz。
   - 主总线：轻柔主增益 `0.35`、压缩器 `threshold -4 dB / knee 12 / ratio 2.5:1 / attack 15 ms / release 250 ms`；标准口径主增益 `1.0`、压缩器 `-8 dB / 20 / 3:1 / 12 ms / 220 ms`。
4. **通道 D：触觉与生命周期（Haptic + Lifecycle）**
   - 统一经 `IPlatformBridge.vibrateShort(strength)`；映射：`crustCrack → light`（冷却 140 ms）、`repinchReset → medium`（90 ms）、`strongPress → heavy`（75 ms）。Web 无 `navigator.vibrate` 或未取得用户激活时静默降级；鸿蒙/小米/抖音/微信分别走各自 `qg/tt/wx.vibrateShort`。
   - 静音开关驱动主增益；切后台/宿主音频打断标记 `graphStale` 并暂停；下次用户手势同步重建音频图并恢复；`AudioLifecycle` 纯状态机负责“锁→运行→后台/打断→恢复”的门控。

---

## 5. 可扩展 SKU 协议与微信分包架构

### 5.1 统一数据驱动 Schema（`sku-manifest.schema.json`）
新增任何一款奇趣捏捏只需在 `assets/skus/<sku_id>/` 下提交 1 份 `manifest.json` + 纹理贴图（WebP/KTX2）+ 可选差异化音频切片，引擎自动注册至图鉴与物理系统：

```json
{
  "id": "salted_egg_lava",
  "index": 1,
  "name": "流心咸鸭蛋",
  "englishLabel": "SALTED EGG",
  "stampText": "流心",
  "category": "crispy",
  "monetizationTier": "free",
  "bagStyle": {
    "widthRatio": 0.78,
    "heightRatio": 0.62,
    "sealPattern": "serrated_clear",
    "wrinkleIntensity": 0.85
  },
  "physics": {
    "hasCrust": true,
    "crustShardCount": 64,
    "crustFractureThreshold": 0.38,
    "viscosity": 0.22,
    "elasticity": 0.15,
    "reboundHalfLifeSec": 3.2,
    "stretchCohesion": 0.35,
    "colorMixRate": 0.65
  },
  "particles": {
    "type": "salt_and_sprinkles",
    "count": 110,
    "radiusPx": 4.5,
    "drag": 0.84
  },
  "audio": {
    "bagProfile": "opp_crisp_v1",
    "crustPool": "eggshell_crack",
    "coreProfile": "lava_squelch"
  },
  "guidance": {
    "initial": "捏裂青壳，挤出咸蛋黄",
    "cracked": "沿裂缝挤，把流心推开",
    "kneading": "试试双指向中间挤",
    "mastered": "尽情揉捏，随时点重捏复原"
  },
  "bundleBudgetKb": 260
}
```

### 5.2 多端包体与加载策略（M4 预算口径，2026-12-30 修订）
- **主包（内部目标 ≤ 2.8 MB，官方硬上限 4 MB）**：核心引擎、木纹舞台、透明袋通用 Shader、通用塑料袋音频、UI 框架 + 2 款首屏直玩 SKU（流心咸鸭蛋、纯牛奶砖）。
- **单 SKU 本地分包（Subpackages，单包 ≤ 1.5 MB / 1536 KB）**：每款非主包 SKU 独立分包 `sku_<id>`（`skus/<id>/manifest.json` 与后续静态资源），由图鉴按需 `loadSubpackage` 加载；下拉不预下载，切换时释放旧 SKU 资源。
- **总包预算（主包 + 全部分包 ≤ 30 MB 免费托管区间）**：`scripts/build-game.mjs` 对五端构建逐项校验主包 ≤ 2.8 MB、单 SKU 分包 ≤ 1536 KB、总包 ≤ 30 MB；仅当静态资源超过 30 MB 时才启用自建付费 CDN 托管静态资源，**严禁远程下载或动态执行 JavaScript 代码**，分包只允许承载数据与静态资源。

---

## 6. 性能与质量红线预算

| 指标项 | 硬性红线（超出即打回返工） | 目标值 |
| :--- | :--- | :--- |
| 帧率（iPhone 11 / 骁龙 778G） | 揉捏高峰期 ≥ `55 FPS` | 稳定 `60 FPS` |
| 单屏 Draw Calls | ≤ `18` | `10 ~ 14` |
| 物理单步耗时（`step(dt)`） | ≤ `3.5 ms` | `≤ 2.0 ms` |
| 主循环 GC 分配 | `0` 对象/帧（`render` & `physics.step` 内禁止 `new`） | 预分配 TypedArray 复用 |
| 运行期峰值内存（iOS 微信） | ≤ `180 MB` | `100 ~ 140 MB` |
| 单款 SKU 独立分包体积 | ≤ `1.5 MB`（`1536 KB`，含图集 + 静态资源） | 首期实际 `~1.5 KB`（程序化资源） |
| 各端主包体积 | 内部目标 ≤ `2.8 MB`（官方硬上限 `4 MB`）；总包 ≤ `30 MB` | 首期实际 `~0.7 MB` |

import { useRef, useState } from 'react';
import { ArrowRight, Play, Layers, Volume2, ShieldCheck, Smartphone } from 'lucide-react';
import { MILESTONES, VIDEO_CHAPTERS } from '../data/projectData';
import type { MilestoneId, MilestoneReviewRecord } from '../types/workbench';

interface OverviewViewProps {
  skuCount: number;
  reviewRecords: MilestoneReviewRecord[];
  onDispatchMilestone: (milestoneId: MilestoneId) => void;
  onOpenDocs: () => void;
}

export function OverviewView({
  skuCount,
  reviewRecords,
  onDispatchMilestone,
  onOpenDocs,
}: OverviewViewProps) {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const [activeChapterId, setActiveChapterId] = useState<string>(VIDEO_CHAPTERS[0].id);

  const handleJumpChapter = (chapterId: string, timeSec: number) => {
    setActiveChapterId(chapterId);
    const el = videoRef.current;
    if (el) {
      el.currentTime = timeSec;
      const playPromise = el.play();
      if (playPromise && typeof playPromise.catch === 'function') {
        playPromise.catch(() => {
          // Ignore autoplay restriction if triggered programmatically
        });
      }
    }
  };

  const getLatestMilestoneStatus = (milestoneId: MilestoneId): string => {
    const record = reviewRecords.find((r) => r.milestoneId === milestoneId);
    if (!record) return '待派发';
    if (record.verdict === 'approved') return '已通过';
    if (record.verdict === 'blocked') return '红线阻塞';
    if (record.verdict === 'changes_requested') return '需返工';
    return '审核中';
  };

  const approvedCount = MILESTONES.filter(
    (m) => getLatestMilestoneStatus(m.id) === '已通过'
  ).length;

  return (
    <div className="space-y-8">
      {/* Top KPI Strip - Clean flat surface with tabular numerals */}
      <section aria-label="项目关键指标" className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="bg-white border border-slate-200 rounded-lg p-5">
          <div className="text-xs text-slate-500">一套代码多端分发</div>
          <div className="mt-1.5 text-lg font-semibold text-slate-900">微信 · 抖音 · 鸿蒙 · 小米</div>
          <div className="mt-1 text-xs text-slate-500">92% 核心代码共享 · IPlatformBridge 隔离</div>
        </div>
        <div className="bg-white border border-slate-200 rounded-lg p-5">
          <div className="text-xs text-slate-500">全平台主包红线</div>
          <div className="mt-1.5 text-lg font-semibold text-slate-900 font-mono tabular-nums">
            ≤ 2.8 MB
          </div>
          <div className="mt-1 text-xs text-slate-500">Three.js 主推 · 支持 Cocos / 团结切换</div>
        </div>
        <div className="bg-white border border-slate-200 rounded-lg p-5">
          <div className="text-xs text-slate-500">已定义可扩展 SKU</div>
          <div className="mt-1.5 text-lg font-semibold text-slate-900 font-mono tabular-nums">
            {skuCount} 款
          </div>
          <div className="mt-1 text-xs text-slate-500">4 大材质原型 · 零代码热更扩展</div>
        </div>
        <div className="bg-white border border-slate-200 rounded-lg p-5">
          <div className="text-xs text-slate-500">里程碑审核进度</div>
          <div className="mt-1.5 text-lg font-semibold text-slate-900 font-mono tabular-nums">
            {approvedCount} / {MILESTONES.length}
          </div>
          <div className="mt-1 text-xs text-slate-500">M0 底座 → M4 全平台变现上线</div>
        </div>
      </section>

      {/* Reference Video Deconstruction Split */}
      <section
        aria-label="参考视频拆解与核心基准"
        className="bg-white border border-slate-200 rounded-lg overflow-hidden"
      >
        <div className="px-6 py-4 border-b border-slate-200 flex flex-wrap items-center justify-between gap-4">
          <div>
            <h2 className="text-base font-semibold text-slate-900">
              参考样片逐帧拆解（物理层 × 声学层基准）
            </h2>
            <p className="text-xs text-slate-500 mt-0.5">
              点击右侧关键节点可直接跳转至视频对应时间点，核对每一类捏捏乐的物理形变与 ASMR 音效标准
            </p>
          </div>
          <button
            type="button"
            onClick={onOpenDocs}
            className="inline-flex items-center gap-1.5 text-xs font-medium text-teal-700 hover:text-teal-900 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            阅读完整 PRD 与技术规范
            <ArrowRight className="w-3.5 h-3.5" aria-hidden="true" />
          </button>
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-12 items-stretch">
          {/* Left: Video Player */}
          <div className="lg:col-span-5 bg-slate-950 flex flex-col items-center justify-center p-5 border-b lg:border-b-0 lg:border-r border-slate-200">
            <div className="w-full max-w-[270px] aspect-[9/16] rounded-md overflow-hidden bg-black border border-slate-800">
              <video
                ref={videoRef}
                src="/assets/aistudio/f9f7ad88c815f87b1bd5067402c7f2e6_cb20642d.mp4"
                controls
                playsInline
                preload="metadata"
                className="w-full h-full object-contain"
                aria-label="捏捏乐参考演示视频"
              />
            </div>
            <div className="mt-3 text-xs text-slate-400 text-center">
              参考样片：24 款袋装手作捏捏乐（支持声音播放）
            </div>
          </div>

          {/* Right: Chapter Breakdown List */}
          <div className="lg:col-span-7 divide-y divide-slate-100">
            {VIDEO_CHAPTERS.map((chapter) => {
              const isActive = chapter.id === activeChapterId;
              return (
                <button
                  key={chapter.id}
                  type="button"
                  onClick={() => handleJumpChapter(chapter.id, chapter.timeSec)}
                  className={`w-full text-left px-6 py-4 transition-colors cursor-pointer ${
                    isActive ? 'bg-teal-50/60' : 'hover:bg-slate-50'
                  }`}
                >
                  <div className="flex items-center justify-between gap-3">
                    <div className="flex items-center gap-2.5 min-w-0">
                      <Play
                        className={`w-3.5 h-3.5 shrink-0 ${
                          isActive ? 'text-teal-700 fill-teal-700' : 'text-slate-400'
                        }`}
                        aria-hidden="true"
                      />
                      <span className="font-mono text-xs font-medium text-teal-800 tabular-nums shrink-0">
                        {chapter.timeLabel}
                      </span>
                      <span className="text-sm font-semibold text-slate-900 truncate">
                        {chapter.title}
                      </span>
                    </div>
                    <span className="text-xs text-slate-500 whitespace-nowrap shrink-0">
                      {chapter.categoryLabel}
                    </span>
                  </div>
                  <div className="mt-2 grid grid-cols-1 md:grid-cols-2 gap-2 text-xs text-slate-600 pl-6">
                    <div>
                      <span className="font-medium text-slate-800">物理反馈：</span>
                      {chapter.physicsHighlight}
                    </div>
                    <div>
                      <span className="font-medium text-slate-800">声学要点：</span>
                      {chapter.audioHighlight}
                    </div>
                  </div>
                </button>
              );
            })}
          </div>
        </div>
      </section>

      {/* Architecture Blueprint Diagram + Four Core Pillars */}
      <section aria-label="四层物理与商业化架构蓝图" className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        <div className="lg:col-span-7 bg-white border border-slate-200 rounded-lg p-6">
          <h2 className="text-base font-semibold text-slate-900">
            四层耦合物理 × 实时 ASMR 声学引擎蓝图
          </h2>
          <p className="text-xs text-slate-500 mt-1">
            核心物理与 SKU 协议完全独立于渲染与微信 API，确保高真实感、60fps 与可扩展性
          </p>

          <div className="mt-5 overflow-x-auto">
            <svg
              viewBox="0 0 700 318"
              className="w-full h-auto min-w-[540px]"
              role="img"
              aria-label="四层物理与ASMR声学耦合架构图"
            >
              {/* Layer 0 */}
              <rect x="12" y="12" width="440" height="54" rx="6" fill="#F8FAFC" stroke="#CBD5E1" />
              <text x="24" y="34" fill="#0F172A" fontSize="12.5" fontWeight="600">
                Layer 0 · 热封透明塑料袋（OPP Pouch & Optical Shader）
              </text>
              <text x="24" y="53" fill="#475569" fontSize="10.5">
                圆角矩形 SDF 防穿模 · 动态皱褶法线 · Fresnel 反光 · 丝印 UV 随形变
              </text>

              {/* Layer 1 */}
              <rect x="12" y="80" width="440" height="54" rx="6" fill="#F0FDFA" stroke="#99F6E4" />
              <text x="24" y="102" fill="#0F172A" fontSize="12.5" fontWeight="600">
                Layer 1 · 脆壳 / 糖衣断裂层（Voronoi Fracture）
              </text>
              <text x="24" y="121" fill="#475569" fontSize="10.5">
                48–84 块预烘焙多边形 · 越过应力阈值解绑 · 继承流心速度场漂移旋转
              </text>

              {/* Layer 2 */}
              <rect x="12" y="148" width="440" height="58" rx="6" fill="#F8FAFC" stroke="#CBD5E1" />
              <text x="24" y="170" fill="#0F172A" fontSize="12.5" fontWeight="600">
                Layer 2 · 粘弹性软体与流心核（48×48 XPBD + 高度场）
              </text>
              <text x="24" y="189" fill="#475569" fontSize="10.5">
                体积守恒挤压隆起 · 粘滞 / 慢回弹半衰期 / 双指拉丝 / 双色混拌驱动
              </text>

              {/* Layer 3 */}
              <rect x="12" y="220" width="440" height="50" rx="6" fill="#F8FAFC" stroke="#CBD5E1" />
              <text x="24" y="241" fill="#0F172A" fontSize="12.5" fontWeight="600">
                Layer 3 · 微粒与装饰填充物（InstancedMesh ≤ 180 颗）
              </text>
              <text x="24" y="259" fill="#475569" fontSize="10.5">
                海盐 / 珍珠 / 桂花 / 糖珠 · 仅占 1 Draw Call · 预分配数组零 GC
              </text>

              {/* Data-driven Base */}
              <rect x="12" y="282" width="676" height="26" rx="4" fill="#0F172A" />
              <text x="24" y="299" fill="#F8FAFC" fontSize="10.8" fontWeight="500">
                跨端底座：IPlatformBridge (wx / tt / 鸿蒙 / 小米) + sku-manifest.schema.json 分包热更
              </text>

              {/* Connecting Arrows to Audio & Haptics */}
              <line x1="452" y1="39" x2="486" y2="39" stroke="#0F766E" strokeWidth="1.5" />
              <polygon points="486,35 494,39 486,43" fill="#0F766E" />

              <line x1="452" y1="107" x2="486" y2="107" stroke="#0F766E" strokeWidth="1.5" />
              <polygon points="486,103 494,107 486,111" fill="#0F766E" />

              <line x1="452" y1="177" x2="486" y2="177" stroke="#0F766E" strokeWidth="1.5" />
              <polygon points="486,173 494,177 486,181" fill="#0F766E" />

              <line x1="452" y1="245" x2="486" y2="245" stroke="#0F766E" strokeWidth="1.5" />
              <polygon points="486,241 494,245 486,249" fill="#0F766E" />

              {/* Right Column: Audio & Haptics */}
              <rect x="496" y="12" width="192" height="258" rx="6" fill="#FFFFFF" stroke="#0F766E" strokeWidth="1.5" />
              <text x="510" y="34" fill="#0F766E" fontSize="12" fontWeight="700">
                实时 ASMR 声学 & 触觉
              </text>

              <text x="510" y="60" fill="#0F172A" fontSize="11" fontWeight="600">
                A · 塑料袋动态摩擦器
              </text>
              <text x="510" y="75" fill="#64748B" fontSize="10">
                应变率调制 Gain & 滤波
              </text>

              <line x1="510" y1="88" x2="674" y2="88" stroke="#E2E8F0" />

              <text x="510" y="108" fill="#0F172A" fontSize="11" fontWeight="600">
                B · 脆壳碎裂瞬态音池
              </text>
              <text x="510" y="123" fill="#64748B" fontSize="10">
                8–12 采样无重 · 35ms 限流
              </text>

              <line x1="510" y1="136" x2="674" y2="136" stroke="#E2E8F0" />

              <text x="510" y="156" fill="#0F172A" fontSize="11" fontWeight="600">
                C · 内芯粘滞/回弹通道
              </text>
              <text x="510" y="171" fill="#64748B" fontSize="10">
                剪切能量驱动咕叽与吸气声
              </text>

              <line x1="510" y1="184" x2="674" y2="184" stroke="#E2E8F0" />

              <text x="510" y="204" fill="#0F172A" fontSize="11" fontWeight="600">
                D · 微信线性马达震动
              </text>
              <text x="510" y="219" fill="#64748B" fontSize="10">
                wx.vibrateShort 三档映射
              </text>
              <text x="510" y="236" fill="#64748B" fontSize="10">
                破壳重震 · 柔捏轻震节流
              </text>
              <text x="510" y="256" fill="#0F766E" fontSize="10" fontWeight="600">
                静止 80ms 平滑淡出零爆音
              </text>
            </svg>
          </div>
        </div>

        {/* Right: 4 Architectural Decisions */}
        <div className="lg:col-span-5 bg-white border border-slate-200 rounded-lg p-6 flex flex-col justify-between">
          <div>
            <h2 className="text-base font-semibold text-slate-900">产品经理 × 架构师核心拍板</h2>
            <p className="text-xs text-slate-500 mt-1">
              四条定调全局的核心设计决策，已固化为 Agent 开发宪章
            </p>

            <div className="mt-5 space-y-4">
              <div className="flex gap-3">
                <Smartphone className="w-4 h-4 text-teal-700 shrink-0 mt-0.5" aria-hidden="true" />
                <div>
                  <div className="text-sm font-semibold text-slate-900">
                    一套代码四端分发：JS/TS + WebGL2 + 薄适配层
                  </div>
                  <p className="text-xs text-slate-600 mt-0.5 leading-relaxed">
                    微信、抖音、鸿蒙、小米底层均为 JS/TS + WebGL，92% 物理/渲染/SKU 代码完全复用，仅 8% 宿主 API 走 IPlatformBridge 隔离；主推 Three.js（≤2.8MB 秒开），备选 Cocos 3.8+ 与团结引擎。
                  </p>
                </div>
              </div>

              <div className="flex gap-3">
                <Layers className="w-4 h-4 text-teal-700 shrink-0 mt-0.5" aria-hidden="true" />
                <div>
                  <div className="text-sm font-semibold text-slate-900">
                    多端差异化增长：抖音录屏锚点 + 微信送礼 + 快游戏图标
                  </div>
                  <p className="text-xs text-slate-600 mt-0.5 leading-relaxed">
                    抖音端接入自动录屏发解压短视频挂载小游戏入口（最强自然爆量杠杆），微信端主打 DIY 定制解压包送好友，鸿蒙/小米端沉淀桌面图标与元服务卡片。
                  </p>
                </div>
              </div>

              <div className="flex gap-3">
                <ShieldCheck className="w-4 h-4 text-teal-700 shrink-0 mt-0.5" aria-hidden="true" />
                <div>
                  <div className="text-sm font-semibold text-slate-900">
                    ASMR 保护型微信广告结构（70 / 20 / 10）
                  </div>
                  <p className="text-xs text-slate-600 mt-0.5 leading-relaxed">
                    70% 收益来自激励视频（解锁猎奇款、DIY 贴纸、盲盒），20% 来自图鉴页原生模板广告，10% 为严格频控的转场插屏——揉捏中零弹窗。
                  </p>
                </div>
              </div>

              <div className="flex gap-3">
                <Volume2 className="w-4 h-4 text-teal-700 shrink-0 mt-0.5" aria-hidden="true" />
                <div>
                  <div className="text-sm font-semibold text-slate-900">
                    阶段门禁交付：单里程碑派发 + 架构师审核放行
                  </div>
                  <p className="text-xs text-slate-600 mt-0.5 leading-relaxed">
                    Agent 严格按 M0→M4 单步执行，每阶段输出实测指标与《阶段性汇报》，经红线门禁审查通过后再解锁下一阶段。
                  </p>
                </div>
              </div>
            </div>
          </div>
        </div>
      </section>

      {/* Five-Milestone Execution Roadmap */}
      <section aria-label="五阶段研发里程碑路线图" className="bg-white border border-slate-200 rounded-lg overflow-hidden">
        <div className="px-6 py-4 border-b border-slate-200 flex items-center justify-between gap-4">
          <div>
            <h2 className="text-base font-semibold text-slate-900">
              M0 – M4 分阶段研发与审核路线图
            </h2>
            <p className="text-xs text-slate-500 mt-0.5">
              点击任意里程碑的“派发指令”，直接生成结构化 Agent Prompt 投入 GitHub 开发
            </p>
          </div>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="border-b border-slate-200 bg-slate-50/70 text-xs font-medium text-slate-500">
                <th className="py-3 px-6 whitespace-nowrap">里程碑</th>
                <th className="py-3 px-4">阶段目标与核心交付</th>
                <th className="py-3 px-4 whitespace-nowrap">推荐分支</th>
                <th className="py-3 px-4 whitespace-nowrap text-right">预估周期</th>
                <th className="py-3 px-4 whitespace-nowrap">审核状态</th>
                <th className="py-3 px-6 whitespace-nowrap text-right">操作</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 text-sm">
              {MILESTONES.map((ms) => {
                const statusText = getLatestMilestoneStatus(ms.id);
                const statusColor =
                  statusText === '已通过'
                    ? 'text-emerald-700 font-medium'
                    : statusText === '红线阻塞'
                      ? 'text-red-700 font-medium'
                      : statusText === '需返工'
                        ? 'text-amber-700 font-medium'
                        : 'text-slate-500';
                return (
                  <tr key={ms.id} className="hover:bg-slate-50/80 transition-colors">
                    <td className="py-3.5 px-6 align-top whitespace-nowrap">
                      <div className="font-mono text-xs font-semibold text-teal-800">{ms.id}</div>
                      <div className="text-sm font-semibold text-slate-900 mt-0.5">
                        {ms.shortTitle}
                      </div>
                    </td>
                    <td className="py-3.5 px-4 align-top max-w-md">
                      <p className="text-xs text-slate-600 leading-relaxed">{ms.summary}</p>
                    </td>
                    <td className="py-3.5 px-4 align-top whitespace-nowrap">
                      <code className="font-mono text-xs text-slate-600 bg-slate-100 px-1.5 py-0.5 rounded">
                        {ms.branchName}
                      </code>
                    </td>
                    <td className="py-3.5 px-4 align-top text-right font-mono text-xs text-slate-600 tabular-nums whitespace-nowrap">
                      {ms.estimatedDays}
                    </td>
                    <td className={`py-3.5 px-4 align-top text-xs whitespace-nowrap ${statusColor}`}>
                      {statusText}
                    </td>
                    <td className="py-3.5 px-6 align-top text-right whitespace-nowrap">
                      <button
                        type="button"
                        onClick={() => onDispatchMilestone(ms.id)}
                        className="inline-flex items-center gap-1 text-xs font-medium text-teal-700 hover:text-teal-900 transition-colors cursor-pointer"
                      >
                        派发指令
                        <ArrowRight className="w-3.5 h-3.5" aria-hidden="true" />
                      </button>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
}

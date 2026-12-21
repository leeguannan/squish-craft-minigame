import { useEffect, useMemo, useState } from 'react';
import {
  BookOpen,
  Boxes,
  ClipboardCheck,
  Download,
  LayoutDashboard,
  Menu,
  Send,
  X,
} from 'lucide-react';
import agentsMdRaw from '../AGENTS.md?raw';
import prdMdRaw from '../docs/01-PRD.md?raw';
import techMdRaw from '../docs/02-TECH-ARCHITECTURE.md?raw';
import rulesMdRaw from '../docs/03-AGENT-RULES-AND-BOUNDARIES.md?raw';
import reviewMdRaw from '../docs/04-MILESTONE-REVIEW-PROTOCOL.md?raw';
import { INITIAL_SKUS, TARGET_PLATFORMS } from './data/projectData';
import { buildGitHubStarterBundle } from './lib/promptBuilder';
import { downloadTextFile } from './lib/exportUtils';
import { OverviewView } from './components/OverviewView';
import { DocsCenterView, type DocEntry } from './components/DocsCenterView';
import { AgentDispatcherView } from './components/AgentDispatcherView';
import { SkuBlueprintView } from './components/SkuBlueprintView';
import { ReviewWorkbenchView } from './components/ReviewWorkbenchView';
import type {
  EngineTrack,
  MilestoneId,
  MilestoneReviewRecord,
  SkuItem,
  TargetPlatform,
} from './types/workbench';

type ActiveTab = 'overview' | 'docs' | 'dispatch' | 'skus' | 'review';

const STORAGE_SKUS_KEY = 'squishcraft_custom_skus_v1';
const STORAGE_REVIEWS_KEY = 'squishcraft_reviews_v1';
const STORAGE_REPO_KEY = 'squishcraft_repo_url_v1';

const NAV_ITEMS: Array<{
  id: ActiveTab;
  label: string;
  breadcrumb: string;
  icon: typeof LayoutDashboard;
}> = [
  { id: 'overview', label: '总览与视频拆解', breadcrumb: '总览与视频拆解', icon: LayoutDashboard },
  { id: 'docs', label: 'PRD 与技术规范', breadcrumb: '核心文档规范中心', icon: BookOpen },
  { id: 'dispatch', label: 'Agent 任务派发台', breadcrumb: 'Agent 任务派发台', icon: Send },
  { id: 'skus', label: '可扩展 SKU 蓝图', breadcrumb: '可扩展 SKU 矩阵与生成器', icon: Boxes },
  { id: 'review', label: '阶段汇报与审核', breadcrumb: '阶段汇报与架构审核台', icon: ClipboardCheck },
];

export default function App() {
  const [activeTab, setActiveTab] = useState<ActiveTab>('overview');
  const [mobileNavOpen, setMobileNavOpen] = useState<boolean>(false);
  const [selectedMilestoneId, setSelectedMilestoneId] = useState<MilestoneId>('M0');
  const [engineTrack, setEngineTrack] = useState<EngineTrack>('threejs-multi');
  const [targetPlatforms, setTargetPlatforms] = useState<TargetPlatform[]>(() =>
    TARGET_PLATFORMS.filter((p) => p.defaultSelected).map((p) => p.id)
  );

  const [repoUrl, setRepoUrl] = useState<string>(() => {
    try {
      return window.localStorage.getItem(STORAGE_REPO_KEY) ?? '';
    } catch {
      return '';
    }
  });

  const [customSkus, setCustomSkus] = useState<SkuItem[]>(() => {
    try {
      const raw = window.localStorage.getItem(STORAGE_SKUS_KEY);
      if (!raw) return [];
      const parsed = JSON.parse(raw);
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  });

  const [reviewRecords, setReviewRecords] = useState<MilestoneReviewRecord[]>(() => {
    try {
      const raw = window.localStorage.getItem(STORAGE_REVIEWS_KEY);
      if (!raw) return [];
      const parsed = JSON.parse(raw);
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  });

  useEffect(() => {
    try {
      window.localStorage.setItem(STORAGE_REPO_KEY, repoUrl);
    } catch {
      // Ignore storage quota errors
    }
  }, [repoUrl]);

  useEffect(() => {
    try {
      window.localStorage.setItem(STORAGE_SKUS_KEY, JSON.stringify(customSkus));
    } catch {
      // Ignore storage quota errors
    }
  }, [customSkus]);

  useEffect(() => {
    try {
      window.localStorage.setItem(STORAGE_REVIEWS_KEY, JSON.stringify(reviewRecords));
    } catch {
      // Ignore storage quota errors
    }
  }, [reviewRecords]);

  const allSkus = useMemo(() => [...INITIAL_SKUS, ...customSkus], [customSkus]);

  const docEntries: DocEntry[] = useMemo(
    () => [
      {
        id: 'prd',
        shortLabel: '01 产品需求 PRD',
        filename: '01-PRD.md',
        repoPath: 'docs/01-PRD.md',
        owner: '产品经理（PM）',
        content: prdMdRaw,
      },
      {
        id: 'tech',
        shortLabel: '02 技术架构与物理音频',
        filename: '02-TECH-ARCHITECTURE.md',
        repoPath: 'docs/02-TECH-ARCHITECTURE.md',
        owner: '技术架构师',
        content: techMdRaw,
      },
      {
        id: 'rules',
        shortLabel: '03 Agent 规则与边界',
        filename: '03-AGENT-RULES-AND-BOUNDARIES.md',
        repoPath: 'docs/03-AGENT-RULES-AND-BOUNDARIES.md',
        owner: 'PM × 架构师联合治理',
        content: rulesMdRaw,
      },
      {
        id: 'review',
        shortLabel: '04 汇报与审核协议',
        filename: '04-MILESTONE-REVIEW-PROTOCOL.md',
        repoPath: 'docs/04-MILESTONE-REVIEW-PROTOCOL.md',
        owner: '架构审核委员会',
        content: reviewMdRaw,
      },
      {
        id: 'agents',
        shortLabel: 'AGENTS.md',
        filename: 'AGENTS.md',
        repoPath: 'AGENTS.md',
        owner: '仓库根目录宪章',
        content: agentsMdRaw,
      },
    ],
    []
  );

  const handleExportGitHubPack = () => {
    const bundle = buildGitHubStarterBundle({
      agentsMd: agentsMdRaw,
      prdMd: prdMdRaw,
      techMd: techMdRaw,
      rulesMd: rulesMdRaw,
      reviewMd: reviewMdRaw,
    });
    downloadTextFile('squishcraft-github-docs-pack.md', bundle);
  };

  const handleDispatchMilestone = (milestoneId: MilestoneId) => {
    setSelectedMilestoneId(milestoneId);
    setActiveTab('dispatch');
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  const handleAddSku = (newSku: SkuItem) => {
    setCustomSkus((prev) => [...prev, newSku]);
  };

  const handleSaveReviewRecord = (record: MilestoneReviewRecord) => {
    setReviewRecords((prev) => [record, ...prev]);
  };

  const handleDeleteReviewRecord = (id: string) => {
    setReviewRecords((prev) => prev.filter((r) => r.id !== id));
  };

  const currentNav = NAV_ITEMS.find((item) => item.id === activeTab) ?? NAV_ITEMS[0];

  return (
    <div className="min-h-screen bg-slate-50 text-slate-900 flex">
      {/* Desktop Sidebar (248px) */}
      <aside className="hidden lg:flex lg:flex-col lg:w-[248px] lg:shrink-0 bg-white border-r border-slate-200 sticky top-0 h-screen">
        <div className="h-14 px-5 flex items-center border-b border-slate-200">
          <span className="text-base font-bold tracking-tight text-slate-900 whitespace-nowrap">
            捏捏工坊 · 指令台
          </span>
        </div>

        <nav aria-label="主工作区导航" className="flex-1 px-3 py-4 space-y-1">
          {NAV_ITEMS.map((item) => {
            const Icon = item.icon;
            const active = item.id === activeTab;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => setActiveTab(item.id)}
                className={`w-full flex items-center gap-2.5 px-3 py-2.5 rounded-md text-sm font-medium transition-colors whitespace-nowrap cursor-pointer ${
                  active
                    ? 'bg-teal-50 text-teal-800'
                    : 'text-slate-600 hover:bg-slate-50 hover:text-slate-900'
                }`}
              >
                <Icon
                  className={`w-4 h-4 shrink-0 ${active ? 'text-teal-700' : 'text-slate-400'}`}
                  aria-hidden="true"
                />
                <span>{item.label}</span>
              </button>
            );
          })}
        </nav>

        <div className="p-4 border-t border-slate-200 text-xs text-slate-500 space-y-1">
          <div className="font-medium text-slate-700">多端小游戏研发中枢</div>
          <div>微信 · 抖音 · 鸿蒙 · 小米</div>
          <div className="font-mono tabular-nums text-[11px] text-slate-400">
            SKU {allSkus.length} · 审核归档 {reviewRecords.length}
          </div>
        </div>
      </aside>

      {/* Mobile Navigation Drawer */}
      {mobileNavOpen && (
        <div className="fixed inset-0 z-40 lg:hidden flex">
          <div
            className="fixed inset-0 bg-slate-900/40"
            onClick={() => setMobileNavOpen(false)}
            aria-hidden="true"
          />
          <aside className="relative z-50 w-64 max-w-[80vw] bg-white h-full flex flex-col border-r border-slate-200">
            <div className="h-14 px-4 flex items-center justify-between border-b border-slate-200">
              <span className="text-base font-bold text-slate-900">捏捏工坊 · 指令台</span>
              <button
                type="button"
                onClick={() => setMobileNavOpen(false)}
                aria-label="关闭导航菜单"
                className="p-2 text-slate-500 hover:text-slate-900"
              >
                <X className="w-4 h-4" aria-hidden="true" />
              </button>
            </div>
            <nav aria-label="移动端主导航" className="flex-1 p-3 space-y-1">
              {NAV_ITEMS.map((item) => {
                const Icon = item.icon;
                const active = item.id === activeTab;
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => {
                      setActiveTab(item.id);
                      setMobileNavOpen(false);
                    }}
                    className={`w-full flex items-center gap-2.5 px-3 py-2.5 rounded-md text-sm font-medium whitespace-nowrap ${
                      active ? 'bg-teal-50 text-teal-800' : 'text-slate-600 hover:bg-slate-50'
                    }`}
                  >
                    <Icon
                      className={`w-4 h-4 shrink-0 ${active ? 'text-teal-700' : 'text-slate-400'}`}
                      aria-hidden="true"
                    />
                    <span>{item.label}</span>
                  </button>
                );
              })}
            </nav>
          </aside>
        </div>
      )}

      {/* Main Content Shell */}
      <div className="flex-1 min-w-0 flex flex-col">
        {/* Top Bar Contract: Breadcrumb on left, 1 primary action on right */}
        <header className="h-14 bg-white border-b border-slate-200 px-4 sm:px-6 flex items-center justify-between gap-4 sticky top-0 z-20">
          <div className="flex items-center gap-3 min-w-0">
            <button
              type="button"
              onClick={() => setMobileNavOpen(true)}
              aria-label="打开导航菜单"
              className="lg:hidden p-2 -ml-2 text-slate-600 hover:text-slate-900"
            >
              <Menu className="w-5 h-5" aria-hidden="true" />
            </button>
            <div className="flex items-center gap-2 text-sm min-w-0">
              <span className="text-slate-400 hidden sm:inline whitespace-nowrap">
                捏捏工坊（多端小游戏）
              </span>
              <span className="text-slate-300 hidden sm:inline" aria-hidden="true">
                /
              </span>
              <h1 className="font-semibold text-slate-900 truncate">{currentNav.breadcrumb}</h1>
            </div>
          </div>

          <button
            type="button"
            onClick={handleExportGitHubPack}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-white bg-teal-700 rounded-md hover:bg-teal-800 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            <Download className="w-3.5 h-3.5" aria-hidden="true" />
            导出全套 GitHub 文档
          </button>
        </header>

        {/* Active View Container */}
        <main className="flex-1 p-4 sm:p-6 lg:p-8 max-w-[1320px] w-full mx-auto">
          {activeTab === 'overview' && (
            <OverviewView
              skuCount={allSkus.length}
              reviewRecords={reviewRecords}
              onDispatchMilestone={handleDispatchMilestone}
              onOpenDocs={() => setActiveTab('docs')}
            />
          )}

          {activeTab === 'docs' && <DocsCenterView docs={docEntries} />}

          {activeTab === 'dispatch' && (
            <AgentDispatcherView
              selectedMilestoneId={selectedMilestoneId}
              onSelectMilestoneId={setSelectedMilestoneId}
              engineTrack={engineTrack}
              onSelectEngineTrack={setEngineTrack}
              targetPlatforms={targetPlatforms}
              onChangeTargetPlatforms={setTargetPlatforms}
              repoUrl={repoUrl}
              onChangeRepoUrl={setRepoUrl}
              skus={allSkus}
            />
          )}

          {activeTab === 'skus' && (
            <SkuBlueprintView skus={allSkus} onAddSku={handleAddSku} />
          )}

          {activeTab === 'review' && (
            <ReviewWorkbenchView
              reviewRecords={reviewRecords}
              onSaveReviewRecord={handleSaveReviewRecord}
              onDeleteReviewRecord={handleDeleteReviewRecord}
              onDispatchNextMilestone={handleDispatchMilestone}
            />
          )}
        </main>
      </div>
    </div>
  );
}

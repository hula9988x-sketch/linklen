import {
  AlertCircle,
  CheckCircle2,
  Code2,
  Database,
  FileBarChart2,
  Globe,
  History,
  Image as ImageIcon,
  LayoutDashboard,
  Link2,
  Loader2,
  LogOut,
  Menu,
  ScanSearch,
  Settings,
  Users,
  X,
} from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { api, setAuthToken, setOnUnauthorized } from './api.ts';
import { ForbiddenView } from './components/ForbiddenView.tsx';
import { HistoryTab } from './components/HistoryTab.tsx';
import { LinksTab } from './components/LinksTab.tsx';
import { LoginView } from './components/LoginView.tsx';
import { OverviewTab } from './components/OverviewTab.tsx';
import { ReportSeoTab } from './components/ReportSeoTab.tsx';
import { ScanModal } from './components/ScanModal.tsx';
import { SettingsTab } from './components/SettingsTab.tsx';
import { SitesTab } from './components/SitesTab.tsx';
import { UsersTab } from './components/UsersTab.tsx';
import {
  USER_ROLE_LABELS,
  type ActiveScanJob,
  type AiStrategy,
  type AuthStatusResponse,
  type AuthUser,
  type OverviewResponse,
  type SiteRecord,
} from './types.ts';

type ActiveTab =
  | 'overview'
  | 'sites'
  | 'banners'
  | 'backlinks'
  | 'report'
  | 'history'
  | 'users'
  | 'settings';

const NAV_ITEMS: Array<{
  id: ActiveTab;
  label: string;
  title: string;
  icon: typeof LayoutDashboard;
}> = [
  { id: 'overview', label: 'Tổng quan', title: 'Tổng quan hệ thống', icon: LayoutDashboard },
  { id: 'sites', label: 'Danh Sách SEO M5', title: 'Danh Sách SEO M5', icon: Globe },
  { id: 'banners', label: 'Banner & QC', title: 'Link Banner & Quảng cáo', icon: ImageIcon },
  { id: 'backlinks', label: 'Backlink & Textlink', title: 'Backlink, Textlink & Affiliate', icon: Link2 },
  { id: 'report', label: 'Report SEO', title: 'Báo cáo SEO (Redirect ≥2 & M5-check)', icon: FileBarChart2 },
  { id: 'history', label: 'Lịch sử quét', title: 'Lịch sử quét & Biến động', icon: History },
  { id: 'users', label: 'User & Duyệt IP', title: 'Quản trị User, Phân quyền & Duyệt IP', icon: Users },
  { id: 'settings', label: 'Cài đặt', title: 'Cài đặt & Biến môi trường', icon: Settings },
];

export default function App() {
  const [authStatus, setAuthStatus] = useState<AuthStatusResponse | null>(null);
  const [authChecking, setAuthChecking] = useState(true);
  const [currentUser, setCurrentUser] = useState<AuthUser | null>(null);
  const [currentIp, setCurrentIp] = useState<string>('');

  const [activeTab, setActiveTab] = useState<ActiveTab>('overview');
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);

  const [overview, setOverview] = useState<OverviewResponse | null>(null);
  const [sites, setSites] = useState<SiteRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshSignal, setRefreshSignal] = useState(0);

  const [linksSiteFilter, setLinksSiteFilter] = useState<number | undefined>(undefined);

  const [scanModalOpen, setScanModalOpen] = useState(false);
  const [scanModalTab, setScanModalTab] = useState<'url' | 'html'>('url');
  const [scanPrefillSite, setScanPrefillSite] = useState<SiteRecord | null>(null);

  const [toast, setToast] = useState<{ message: string; type: 'success' | 'error' } | null>(null);

  // Centralized cross-tab scan state so switching tabs never resets scan locks or progress
  const [activeScanJob, setActiveScanJob] = useState<ActiveScanJob | null>(null);
  const [scanningSiteIds, setScanningSiteIds] = useState<Set<number>>(new Set());
  const [elapsedSec, setElapsedSec] = useState(0);
  const scanInFlightRef = useRef(false);

  const isAnyScanRunning = activeScanJob !== null;

  const notify = useCallback((message: string, type: 'success' | 'error' = 'success') => {
    setToast({ message, type });
  }, []);

  useEffect(() => {
    if (!toast) return;
    const timer = setTimeout(() => setToast(null), 5000);
    return () => clearTimeout(timer);
  }, [toast]);

  // Smooth progress & elapsed-time ticker while any scan is active
  useEffect(() => {
    if (!activeScanJob) {
      setElapsedSec(0);
      return;
    }
    const timer = setInterval(() => {
      const elapsed = Math.floor((Date.now() - activeScanJob.startedAt) / 1000);
      setElapsedSec(elapsed);

      if (activeScanJob.kind === 'single') {
        setActiveScanJob((prev) => {
          if (!prev || prev.kind !== 'single' || prev.percent >= 100) return prev;
          const nextPercent = Math.min(92, prev.percent + (prev.percent < 45 ? 4.5 : prev.percent < 75 ? 2.5 : 1));
          const stepText =
            prev.mode === 'html'
              ? nextPercent < 40
                ? 'Đang trích xuất banner & liên kết từ mã HTML...'
                : nextPercent < 80
                  ? 'Đang phân loại liên kết bằng AI...'
                  : 'Đang lưu kết quả vào cơ sở dữ liệu...'
              : prev.mode === 'url_context'
                ? nextPercent < 65
                  ? 'Đang truy vấn URL qua AI Context...'
                  : 'Đang chuẩn hóa & lưu kết quả...'
                : nextPercent < 32
                  ? 'Đang tải HTML & kiểm tra tường lửa...'
                  : nextPercent < 58
                    ? 'Đang giải mã banner động (RSC / Revive)...'
                    : nextPercent < 85
                      ? 'Đang phân loại liên kết bằng AI...'
                      : 'Đang lưu kết quả vào cơ sở dữ liệu...';
          return { ...prev, percent: nextPercent, stepText };
        });
      }
    }, 600);
    return () => clearInterval(timer);
  }, [activeScanJob?.startedAt, activeScanJob?.kind]);

  const loadAuthStatus = useCallback(async () => {
    setAuthChecking(true);
    try {
      const st = await api.getAuthStatus();
      setAuthStatus(st);
      setCurrentIp(st.clientIp);
    } catch {
      setAuthStatus({
        needsSetup: false,
        ipCheckEnabled: true,
        clientIp: '',
        envAdminConfigured: false,
      });
    } finally {
      setAuthChecking(false);
    }
  }, []);

  useEffect(() => {
    setOnUnauthorized(() => {
      setAuthToken(null);
      setCurrentUser(null);
      void loadAuthStatus();
    });
    void loadAuthStatus();
    return () => setOnUnauthorized(null);
  }, [loadAuthStatus]);

  const loadData = useCallback(async () => {
    if (!currentUser) return;
    setLoading(true);
    try {
      const [ov, st] = await Promise.all([api.getOverview(), api.getSites()]);
      setOverview(ov);
      setSites(st.sites);
      setRefreshSignal((n) => n + 1);
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Không thể kết nối máy chủ SQLite', 'error');
    } finally {
      setLoading(false);
    }
  }, [currentUser, notify]);

  useEffect(() => {
    if (currentUser) {
      void loadData();
    }
  }, [currentUser, loadData]);

  const handleAuthenticated = useCallback((token: string, user: AuthUser, clientIp: string) => {
    setAuthToken(token);
    setCurrentUser(user);
    setCurrentIp(clientIp);
    setActiveTab('overview');
  }, []);

  const handleLogout = useCallback(async () => {
    try {
      await api.logout();
    } catch {
      // clear client session regardless
    }
    setAuthToken(null);
    setCurrentUser(null);
    setSites([]);
    setOverview(null);
    await loadAuthStatus();
  }, [loadAuthStatus]);

  const getDomainLabel = (rawUrl?: string, siteId?: number) => {
    if (siteId) {
      const found = sites.find((s) => s.id === siteId);
      if (found) return found.domain;
    }
    if (!rawUrl) return 'website';
    try {
      const normalized = /^https?:\/\//i.test(rawUrl.trim()) ? rawUrl.trim() : `https://${rawUrl.trim()}`;
      return new URL(normalized).hostname.replace(/^www\./, '');
    } catch {
      return rawUrl.trim();
    }
  };

  const finishScanJob = useCallback((showComplete: boolean) => {
    if (showComplete) {
      setActiveScanJob((prev) => (prev ? { ...prev, percent: 100, stepText: 'Hoàn tất!' } : null));
      setTimeout(() => {
        setActiveScanJob(null);
        scanInFlightRef.current = false;
      }, 450);
    } else {
      setActiveScanJob(null);
      scanInFlightRef.current = false;
    }
  }, []);

  const runUrlScan = useCallback(
    async (payload: {
      siteId?: number;
      url?: string;
      name?: string;
      group_name?: string;
      mode?: 'auto' | 'direct_fetch' | 'url_context';
      aiStrategy?: AiStrategy;
    }) => {
      if (scanInFlightRef.current) return;
      scanInFlightRef.current = true;
      const label = getDomainLabel(payload.url, payload.siteId);
      const startedAt = Date.now();
      const jobMode = payload.mode === 'url_context' ? 'url_context' : 'url';

      setActiveScanJob({
        kind: 'single',
        label,
        mode: jobMode,
        percent: 12,
        stepText: jobMode === 'url_context' ? 'Đang khởi tạo AI URL Context...' : 'Đang kết nối & tải HTML trang...',
        startedAt,
      });
      if (payload.siteId) {
        setScanningSiteIds(new Set([payload.siteId]));
      }

      try {
        const res = await api.scanUrl(payload);
        // Automatically trace redirects and check M5 right after scan (non-fatal)
        await api
          .traceLinksBatch({ siteId: res.siteId, onlyUnchecked: true, limit: 60 })
          .catch(() => null);
        const via = res.aiProvider ? ` qua ${res.aiProvider.toUpperCase()}` : '';
        notify(
          `Đã quét ${label}${via}: ${res.bannersCount} banner, ${res.backlinksCount} backlink/textlink${res.note ? ` (${res.note})` : ''}`,
          'success'
        );
        await loadData();
        finishScanJob(true);
      } catch (err) {
        notify(`${label}: ${err instanceof Error ? err.message : 'Quét website thất bại'}`, 'error');
        await loadData();
        finishScanJob(false);
        throw err;
      } finally {
        setScanningSiteIds(new Set());
      }
    },
    [finishScanJob, loadData, notify, sites]
  );

  const runHtmlScan = useCallback(
    async (payload: {
      siteId?: number;
      url: string;
      html: string;
      name?: string;
      group_name?: string;
      aiStrategy?: AiStrategy;
    }) => {
      if (scanInFlightRef.current) return;
      scanInFlightRef.current = true;
      const label = getDomainLabel(payload.url, payload.siteId);
      const startedAt = Date.now();

      setActiveScanJob({
        kind: 'single',
        label,
        mode: 'html',
        percent: 15,
        stepText: 'Đang trích xuất banner & liên kết từ mã HTML...',
        startedAt,
      });
      if (payload.siteId) {
        setScanningSiteIds(new Set([payload.siteId]));
      }

      try {
        const res = await api.scanHtml(payload);
        await api
          .traceLinksBatch({ siteId: res.siteId, onlyUnchecked: true, limit: 60 })
          .catch(() => null);
        const via = res.aiProvider ? ` qua ${res.aiProvider.toUpperCase()}` : '';
        notify(
          `Phân tích HTML ${label} hoàn tất${via}: ${res.bannersCount} banner, ${res.backlinksCount} backlink/textlink${res.note ? ` (${res.note})` : ''}`,
          'success'
        );
        await loadData();
        finishScanJob(true);
      } catch (err) {
        notify(`${label}: ${err instanceof Error ? err.message : 'Phân tích HTML thất bại'}`, 'error');
        await loadData();
        finishScanJob(false);
        throw err;
      } finally {
        setScanningSiteIds(new Set());
      }
    },
    [finishScanJob, loadData, notify, sites]
  );

  const runScanOneSite = useCallback(
    async (site: SiteRecord) => {
      await runUrlScan({ siteId: site.id, url: site.url, mode: 'auto' });
    },
    [runUrlScan]
  );

  const runScanAllSites = useCallback(
    async (list: SiteRecord[]) => {
      if (scanInFlightRef.current || list.length === 0) return;
      scanInFlightRef.current = true;
      const startedAt = Date.now();
      let okCount = 0;
      let failCount = 0;

      for (let i = 0; i < list.length; i++) {
        const s = list[i];
        const percent = Math.round(((i + 0.15) / list.length) * 100);
        setScanningSiteIds(new Set([s.id]));
        setActiveScanJob({
          kind: 'batch',
          label: s.domain,
          mode: 'url',
          percent,
          stepText: `Đang quét ${s.domain} (${i + 1}/${list.length})...`,
          startedAt,
          current: i + 1,
          total: list.length,
          okCount,
          failCount,
        });

        try {
          await api.scanUrl({ siteId: s.id, mode: 'auto' });
          await api
            .traceLinksBatch({ siteId: s.id, onlyUnchecked: true, limit: 60 })
            .catch(() => null);
          okCount++;
        } catch {
          failCount++;
        }

        setActiveScanJob({
          kind: 'batch',
          label: s.domain,
          mode: 'url',
          percent: Math.round(((i + 1) / list.length) * 100),
          stepText:
            i + 1 < list.length
              ? `Đã xong ${s.domain}, chuyển sang site tiếp theo...`
              : 'Đang cập nhật dữ liệu tổng hợp...',
          startedAt,
          current: i + 1,
          total: list.length,
          okCount,
          failCount,
        });
      }

      setScanningSiteIds(new Set());
      await loadData();
      finishScanJob(true);
      notify(
        `Quét hàng loạt hoàn tất: ${okCount} thành công, ${failCount} bị chặn/lỗi.`,
        failCount > 0 && okCount === 0 ? 'error' : 'success'
      );
    },
    [finishScanJob, loadData, notify]
  );

  const openScanModal = (tab: 'url' | 'html', site?: SiteRecord | null) => {
    setScanModalTab(tab);
    setScanPrefillSite(site || null);
    setScanModalOpen(true);
  };

  const handleNavigate = (tab: ActiveTab, siteId?: number) => {
    setLinksSiteFilter(siteId);
    setActiveTab(tab);
    setMobileMenuOpen(false);
  };

  const isAdmin = currentUser?.role === 'admin';
  const canEdit = currentUser?.role === 'admin' || currentUser?.role === 'editor';
  const visibleNavItems = NAV_ITEMS.filter((item) => {
    if (item.id === 'users' || item.id === 'settings') return isAdmin;
    return true;
  });

  const currentNav = visibleNavItems.find((item) => item.id === activeTab) || visibleNavItems[0];

  if (authChecking || !authStatus) {
    return (
      <div className="min-h-screen bg-slate-50 flex items-center justify-center gap-2 text-sm text-slate-600">
        <Loader2 className="w-4 h-4 animate-spin text-teal-700" />
        Đang kiểm tra trạng thái đăng nhập...
      </div>
    );
  }

  if (!currentUser) {
    return <LoginView authStatus={authStatus} onAuthenticated={handleAuthenticated} />;
  }

  const SidebarContent = (
    <div className="flex flex-col h-full bg-white border-r border-slate-200">
      {/* Brand */}
      <div className="h-14 px-5 flex items-center justify-between border-b border-slate-200 shrink-0">
        <button
          type="button"
          onClick={() => handleNavigate('overview')}
          className="flex items-center gap-2.5 text-left whitespace-nowrap shrink-0"
        >
          <span className="w-7 h-7 rounded-lg bg-teal-700 text-white flex items-center justify-center shrink-0">
            <ScanSearch className="w-4 h-4" />
          </span>
          <span className="font-display text-base font-bold tracking-tight text-slate-900">
            LinkLens
          </span>
        </button>
        <button
          type="button"
          onClick={() => setMobileMenuOpen(false)}
          className="lg:hidden p-1.5 text-slate-500 hover:bg-slate-100 rounded-md"
          aria-label="Đóng menu"
        >
          <X className="w-4 h-4" />
        </button>
      </div>

      {/* Navigation */}
      <nav className="flex-1 px-3 py-4 space-y-1 overflow-y-auto" aria-label="Điều hướng chính">
        {visibleNavItems.map((item) => {
          const Icon = item.icon;
          const active = activeTab === item.id;
          return (
            <button
              key={item.id}
              type="button"
              onClick={() => handleNavigate(item.id)}
              className={`w-full flex items-center gap-2.5 px-3 py-2 text-sm font-medium rounded-lg transition-colors whitespace-nowrap shrink-0 ${
                active
                  ? 'bg-teal-50 text-teal-800'
                  : 'text-slate-600 hover:text-slate-900 hover:bg-slate-50'
              }`}
            >
              <Icon className={`w-4 h-4 shrink-0 ${active ? 'text-teal-700' : 'text-slate-400'}`} />
              <span className="truncate">{item.label}</span>
            </button>
          );
        })}
      </nav>

      {/* Compact Storage & User Summary */}
      <div className="p-4 border-t border-slate-200 bg-slate-50/70 shrink-0 space-y-3">
        <div>
          <div className="flex items-center gap-2 text-xs font-medium text-slate-700">
            <Database className="w-3.5 h-3.5 text-slate-500 shrink-0" />
            <span>Lưu trữ SQLite</span>
          </div>
          <div className="mt-1 text-[11px] text-slate-500 tabular-nums">
            <span className="font-mono font-medium text-slate-800">{overview?.kpi.total_sites ?? sites.length}</span> site ·{' '}
            <span className="font-mono font-medium text-slate-800">{overview?.kpi.total_links ?? 0}</span> link ·{' '}
            <span className="font-mono font-medium text-slate-800">{overview?.kpi.total_scans ?? 0}</span> lượt quét
          </div>
        </div>

        <div className="pt-2.5 border-t border-slate-200 flex items-center justify-between gap-2">
          <div className="min-w-0">
            <div className="text-xs font-semibold text-slate-900 truncate">
              {currentUser.display_name}
            </div>
            <div className="text-[10px] text-slate-500 font-mono truncate">
              {USER_ROLE_LABELS[currentUser.role]}{currentIp ? ` · ${currentIp}` : ''}
            </div>
          </div>
          <button
            type="button"
            onClick={() => void handleLogout()}
            title="Đăng xuất"
            aria-label="Đăng xuất"
            className="p-1.5 text-slate-500 hover:text-red-700 hover:bg-red-50 rounded-md transition-colors shrink-0"
          >
            <LogOut className="w-4 h-4" />
          </button>
        </div>
      </div>
    </div>
  );

  return (
    <div className="min-h-screen flex bg-slate-50 text-slate-900">
      {/* Desktop Sidebar */}
      <aside className="hidden lg:block w-60 shrink-0 sticky top-0 h-screen">
        {SidebarContent}
      </aside>

      {/* Mobile Drawer */}
      {mobileMenuOpen && (
        <div className="fixed inset-0 z-50 lg:hidden flex">
          <div className="fixed inset-0 bg-slate-900/40" onClick={() => setMobileMenuOpen(false)} />
          <aside className="relative w-64 max-w-[80vw] h-full z-10">{SidebarContent}</aside>
        </div>
      )}

      {/* Main Content */}
      <div className="flex-1 min-w-0 flex flex-col">
        {/* Top Bar (56px) */}
        <header className="sticky top-0 z-30 h-14 bg-white border-b border-slate-200 px-4 lg:px-8 flex items-center justify-between gap-4 shrink-0">
          <div className="flex items-center gap-3 min-w-0">
            <button
              type="button"
              onClick={() => setMobileMenuOpen(true)}
              className="lg:hidden p-2 -ml-2 text-slate-600 hover:bg-slate-100 rounded-md"
              aria-label="Mở menu"
            >
              <Menu className="w-4 h-4" />
            </button>
            <div className="flex items-center gap-2 text-sm min-w-0">
              <span className="text-slate-400 hidden sm:inline whitespace-nowrap">SEO / Pub</span>
              <span className="text-slate-300 hidden sm:inline" aria-hidden="true">
                /
              </span>
              <h1 className="font-display font-semibold text-slate-900 truncate whitespace-nowrap">
                {currentNav.title}
              </h1>
            </div>
          </div>

          <div className="flex items-center gap-2.5 shrink-0">
            {canEdit && (
              <>
                <button
                  type="button"
                  disabled={isAnyScanRunning}
                  onClick={() => openScanModal('html')}
                  className="hidden sm:inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-200 hover:bg-slate-50 disabled:opacity-50 rounded-lg transition-colors whitespace-nowrap shrink-0"
                >
                  <Code2 className="w-3.5 h-3.5" />
                  Quét HTML
                </button>
                <button
                  type="button"
                  disabled={isAnyScanRunning}
                  onClick={() => openScanModal('url')}
                  className="inline-flex items-center gap-1.5 px-3.5 py-1.5 text-xs font-medium text-white bg-teal-700 hover:bg-teal-800 disabled:opacity-60 rounded-lg transition-colors whitespace-nowrap shrink-0"
                >
                  {isAnyScanRunning ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  ) : (
                    <ScanSearch className="w-3.5 h-3.5" />
                  )}
                  {isAnyScanRunning && activeScanJob
                    ? activeScanJob.kind === 'batch' && activeScanJob.total
                      ? `Đang quét ${activeScanJob.current}/${activeScanJob.total}`
                      : `Đang quét ${Math.round(activeScanJob.percent)}%`
                    : 'Quét site mới'}
                </button>
              </>
            )}
          </div>
        </header>

        {/* Global Persistent Scan Progress Bar (visible across all tabs) */}
        {activeScanJob && (
          <div
            role="status"
            aria-live="polite"
            className="sticky top-14 z-20 bg-teal-50/95 backdrop-blur border-b border-teal-200 px-4 lg:px-8 py-2.5"
          >
            <div className="max-w-[1440px] mx-auto space-y-1.5">
              <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-teal-950">
                <div className="flex items-center gap-2 min-w-0">
                  <Loader2 className="w-3.5 h-3.5 text-teal-700 animate-spin shrink-0" />
                  <span className="font-semibold truncate">
                    {activeScanJob.kind === 'batch' && activeScanJob.total
                      ? `Quét hàng loạt (${activeScanJob.current}/${activeScanJob.total})`
                      : 'Đang quét'}
                    : <span className="font-mono font-medium">{activeScanJob.label}</span>
                  </span>
                  <span className="hidden md:inline text-teal-800/80 truncate">
                    — {activeScanJob.stepText}
                  </span>
                </div>
                <div className="flex items-center gap-3 font-mono text-[11px] text-teal-900 tabular-nums shrink-0">
                  {activeScanJob.kind === 'batch' && (
                    <span>
                      {activeScanJob.okCount ?? 0} OK · {activeScanJob.failCount ?? 0} lỗi
                    </span>
                  )}
                  <span>{elapsedSec}s</span>
                  <span className="font-semibold">{Math.round(activeScanJob.percent)}%</span>
                </div>
              </div>
              <div className="h-1.5 w-full bg-teal-200/70 rounded-full overflow-hidden">
                <div
                  className="h-full bg-teal-700 transition-all duration-300 ease-out"
                  style={{ width: `${Math.min(100, Math.max(4, activeScanJob.percent))}%` }}
                />
              </div>
            </div>
          </div>
        )}

        {/* Page Body */}
        <main className="flex-1 p-4 sm:p-6 lg:p-8 max-w-[1440px] w-full mx-auto">
          {toast && (
            <div
              role="status"
              className={`mb-5 px-4 py-3 rounded-xl border text-xs flex items-start justify-between gap-3 ${
                toast.type === 'success'
                  ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
                  : 'bg-red-50 border-red-200 text-red-900'
              }`}
            >
              <div className="flex items-start gap-2">
                {toast.type === 'success' ? (
                  <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0 mt-0.5" />
                ) : (
                  <AlertCircle className="w-4 h-4 text-red-600 shrink-0 mt-0.5" />
                )}
                <span className="leading-relaxed">{toast.message}</span>
              </div>
              <button
                type="button"
                onClick={() => setToast(null)}
                className="p-0.5 opacity-70 hover:opacity-100 shrink-0"
                aria-label="Đóng thông báo"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
          )}

          {activeTab === 'overview' && (
            <OverviewTab
              data={overview}
              sites={sites}
              loading={loading}
              isAnyScanRunning={isAnyScanRunning}
              activeScanJob={activeScanJob}
              onRefresh={loadData}
              onNavigateTab={handleNavigate}
              onOpenHtmlScan={() => openScanModal('html')}
              onQuickScan={runUrlScan}
              onScanSites={runScanAllSites}
              onNotify={notify}
            />
          )}

          {activeTab === 'sites' && (
            <SitesTab
              sites={sites}
              loading={loading}
              isAnyScanRunning={isAnyScanRunning}
              scanningSiteIds={scanningSiteIds}
              activeScanJob={activeScanJob}
              onScanOne={runScanOneSite}
              onScanAll={runScanAllSites}
              onRefresh={loadData}
              onOpenHtmlForSite={(site) => openScanModal('html', site)}
              onViewLinksForSite={(siteId, mode) => handleNavigate(mode, siteId)}
              onOpenSettings={isAdmin ? () => handleNavigate('settings') : undefined}
              userRole={currentUser.role}
              onNotify={notify}
            />
          )}

          {(activeTab === 'banners' || activeTab === 'backlinks') && (
            <LinksTab
              mode={activeTab}
              sites={sites}
              initialSiteFilter={linksSiteFilter}
              refreshSignal={refreshSignal}
              isAnyScanRunning={isAnyScanRunning}
              onScanSites={runScanAllSites}
              onRefreshGlobal={loadData}
              onNotify={notify}
            />
          )}

          {activeTab === 'report' && (
            <ReportSeoTab
              refreshSignal={refreshSignal}
              userRole={currentUser.role}
              onSiteQcUpdated={() => void loadData()}
              onViewLinksForSite={(siteId, mode) => handleNavigate(mode, siteId)}
              onNotify={notify}
            />
          )}

          {activeTab === 'history' && (
            <HistoryTab
              sites={sites}
              refreshSignal={refreshSignal}
              isAnyScanRunning={isAnyScanRunning}
              onScanSites={runScanAllSites}
              onNotify={notify}
            />
          )}

          {activeTab === 'users' &&
            (isAdmin ? (
              <UsersTab
                currentUserId={currentUser.id}
                onOpenSettings={() => handleNavigate('settings')}
                onNotify={notify}
              />
            ) : (
              <ForbiddenView
                title="Chỉ dành cho Quản trị viên"
                message="Tài khoản hiện tại không có quyền truy cập trang Quản lý User & Duyệt IP."
                clientIp={currentIp || undefined}
                actionLabel="Về trang Tổng quan"
                onAction={() => handleNavigate('overview')}
              />
            ))}

          {activeTab === 'settings' &&
            (isAdmin ? (
              <SettingsTab onNotify={notify} />
            ) : (
              <ForbiddenView
                title="Chỉ dành cho Quản trị viên"
                message="Tài khoản hiện tại không có quyền truy cập trang Cài đặt hệ thống."
                clientIp={currentIp || undefined}
                actionLabel="Về trang Tổng quan"
                onAction={() => handleNavigate('overview')}
              />
            ))}
        </main>
      </div>

      <ScanModal
        open={scanModalOpen}
        initialTab={scanModalTab}
        prefillSite={scanPrefillSite}
        sites={sites}
        isAnyScanRunning={isAnyScanRunning}
        activeScanJob={activeScanJob}
        onClose={() => setScanModalOpen(false)}
        onStartUrlScan={runUrlScan}
        onStartHtmlScan={runHtmlScan}
      />
    </div>
  );
}

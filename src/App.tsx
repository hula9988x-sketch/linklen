import {
  CheckCircle2,
  Code2,
  Database,
  Globe,
  History,
  Image as ImageIcon,
  LayoutDashboard,
  Link2,
  Menu,
  ScanSearch,
  X,
  AlertCircle,
} from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { api } from './api.ts';
import { HistoryTab } from './components/HistoryTab.tsx';
import { LinksTab } from './components/LinksTab.tsx';
import { OverviewTab } from './components/OverviewTab.tsx';
import { ScanModal } from './components/ScanModal.tsx';
import { SitesTab } from './components/SitesTab.tsx';
import type { OverviewResponse, SiteRecord } from './types.ts';

type ActiveTab = 'overview' | 'sites' | 'banners' | 'backlinks' | 'history';

const NAV_ITEMS: Array<{
  id: ActiveTab;
  label: string;
  title: string;
  icon: typeof LayoutDashboard;
}> = [
  { id: 'overview', label: 'Tổng quan', title: 'Tổng quan hệ thống', icon: LayoutDashboard },
  { id: 'sites', label: 'Danh sách site', title: 'Quản lý site SEO/Pub', icon: Globe },
  { id: 'banners', label: 'Banner & QC', title: 'Link Banner & Quảng cáo', icon: ImageIcon },
  { id: 'backlinks', label: 'Backlink & Textlink', title: 'Backlink, Textlink & Affiliate', icon: Link2 },
  { id: 'history', label: 'Lịch sử quét', title: 'Lịch sử quét & Biến động', icon: History },
];

export default function App() {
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

  const notify = useCallback((message: string, type: 'success' | 'error' = 'success') => {
    setToast({ message, type });
  }, []);

  useEffect(() => {
    if (!toast) return;
    const timer = setTimeout(() => setToast(null), 5000);
    return () => clearTimeout(timer);
  }, [toast]);

  const loadData = useCallback(async () => {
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
  }, [notify]);

  useEffect(() => {
    void loadData();
  }, [loadData]);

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

  const handleScanComplete = (msg: string) => {
    notify(msg, 'success');
    void loadData();
  };

  const currentNav = NAV_ITEMS.find((item) => item.id === activeTab) || NAV_ITEMS[0];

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
        {NAV_ITEMS.map((item) => {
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

      {/* Compact Storage Summary */}
      <div className="p-4 border-t border-slate-200 bg-slate-50/70 shrink-0">
        <div className="flex items-center gap-2 text-xs font-medium text-slate-700">
          <Database className="w-3.5 h-3.5 text-slate-500 shrink-0" />
          <span>Lưu trữ SQLite</span>
        </div>
        <div className="mt-1.5 text-[11px] text-slate-500 tabular-nums">
          <span className="font-mono font-medium text-slate-800">{overview?.kpi.total_sites ?? sites.length}</span> site ·{' '}
          <span className="font-mono font-medium text-slate-800">{overview?.kpi.total_links ?? 0}</span> link ·{' '}
          <span className="font-mono font-medium text-slate-800">{overview?.kpi.total_scans ?? 0}</span> lượt quét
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
            <button
              type="button"
              onClick={() => openScanModal('html')}
              className="hidden sm:inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-200 hover:bg-slate-50 rounded-lg transition-colors whitespace-nowrap shrink-0"
            >
              <Code2 className="w-3.5 h-3.5" />
              Quét HTML
            </button>
            <button
              type="button"
              onClick={() => openScanModal('url')}
              className="inline-flex items-center gap-1.5 px-3.5 py-1.5 text-xs font-medium text-white bg-teal-700 hover:bg-teal-800 rounded-lg transition-colors whitespace-nowrap shrink-0"
            >
              <ScanSearch className="w-3.5 h-3.5" />
              Quét site mới
            </button>
          </div>
        </header>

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
              loading={loading}
              onRefresh={loadData}
              onNavigateTab={handleNavigate}
              onOpenHtmlScan={() => openScanModal('html')}
              onScanComplete={handleScanComplete}
              onError={(msg) => notify(msg, 'error')}
            />
          )}

          {activeTab === 'sites' && (
            <SitesTab
              sites={sites}
              loading={loading}
              onRefresh={loadData}
              onOpenHtmlForSite={(site) => openScanModal('html', site)}
              onViewLinksForSite={(siteId, mode) => handleNavigate(mode, siteId)}
              onNotify={notify}
            />
          )}

          {(activeTab === 'banners' || activeTab === 'backlinks') && (
            <LinksTab
              mode={activeTab}
              sites={sites}
              initialSiteFilter={linksSiteFilter}
              refreshSignal={refreshSignal}
              onNotify={notify}
            />
          )}

          {activeTab === 'history' && (
            <HistoryTab refreshSignal={refreshSignal} onNotify={notify} />
          )}
        </main>
      </div>

      <ScanModal
        open={scanModalOpen}
        initialTab={scanModalTab}
        prefillSite={scanPrefillSite}
        sites={sites}
        onClose={() => setScanModalOpen(false)}
        onScanComplete={handleScanComplete}
      />
    </div>
  );
}

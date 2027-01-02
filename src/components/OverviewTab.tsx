import {
  ArrowRight,
  Copy,
  ExternalLink,
  Loader2,
  Play,
  RefreshCw,
  Search,
  Sparkles,
  Square,
} from 'lucide-react';
import { useMemo, useRef, useState } from 'react';
import {
  Bar,
  BarChart,
  CartesianGrid,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import type { ActiveScanJob, AiStrategy, OverviewResponse, SiteRecord } from '../types.ts';
import { copyLinesToClipboard } from '../utils/clipboard.ts';
import { type PrecheckProgress, runPrecheckInChunks } from '../utils/precheck.ts';
import {
  AI_PROVIDER_LABELS,
  CRAWL_STATUS_LABELS,
  formatRelativeTime,
  QC_STATUS_LABELS,
  SCAN_MODE_LABELS,
  SITE_STATUS_LABELS,
  safeHttpUrl,
} from '../types.ts';

interface OverviewTabProps {
  data: OverviewResponse | null;
  sites: SiteRecord[];
  loading: boolean;
  isAnyScanRunning: boolean;
  activeScanJob: ActiveScanJob | null;
  onRefresh: () => Promise<void>;
  onNavigateTab: (tab: 'overview' | 'sites' | 'banners' | 'backlinks' | 'history', siteId?: number) => void;
  onOpenHtmlScan: () => void;
  onQuickScan: (payload: { url: string; mode?: 'auto' | 'direct_fetch' | 'url_context'; aiStrategy?: AiStrategy }) => Promise<void>;
  onScanSites: (list: SiteRecord[]) => Promise<void>;
  onNotify?: (msg: string, type?: 'success' | 'error') => void;
}

export function OverviewTab({
  data,
  sites,
  loading,
  isAnyScanRunning,
  activeScanJob,
  onRefresh,
  onNavigateTab,
  onOpenHtmlScan,
  onQuickScan,
  onScanSites,
  onNotify,
}: OverviewTabProps) {
  const [quickUrl, setQuickUrl] = useState('');
  const [pickSearch, setPickSearch] = useState('');
  const [pickBrand, setPickBrand] = useState('all');
  const [pickStatus, setPickStatus] = useState('all');
  const [selectedSiteIds, setSelectedSiteIds] = useState<Set<number>>(new Set());
  const [prechecking, setPrechecking] = useState(false);
  const [precheckProgress, setPrecheckProgress] = useState<PrecheckProgress | null>(null);
  const precheckStopRef = useRef(false);

  const brandOptions = useMemo(
    () =>
      Array.from(new Set(sites.map((s) => (s.m5_brand || '').trim()).filter(Boolean))).sort(),
    [sites]
  );

  const filteredPickSites = useMemo(() => {
    const q = pickSearch.trim().toLowerCase();
    return sites.filter((s) => {
      if (pickBrand !== 'all' && (s.m5_brand || '') !== pickBrand) return false;
      if (pickStatus !== 'all' && s.last_status !== pickStatus) return false;
      if (!q) return true;
      return (
        s.domain.toLowerCase().includes(q) ||
        s.name.toLowerCase().includes(q) ||
        (s.m5_brand || '').toLowerCase().includes(q)
      );
    });
  }, [sites, pickBrand, pickStatus, pickSearch]);

  const targetPickSites =
    selectedSiteIds.size > 0
      ? sites.filter((s) => selectedSiteIds.has(s.id))
      : filteredPickSites;

  const allPickSelected =
    filteredPickSites.length > 0 && filteredPickSites.every((s) => selectedSiteIds.has(s.id));

  const togglePickAll = () => {
    setSelectedSiteIds((prev) => {
      const next = new Set(prev);
      if (allPickSelected) {
        for (const s of filteredPickSites) next.delete(s.id);
      } else {
        for (const s of filteredPickSites) next.add(s.id);
      }
      return next;
    });
  };

  const togglePickOne = (id: number) => {
    setSelectedSiteIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const handlePrecheckPickSites = async () => {
    if (prechecking || targetPickSites.length === 0) return;
    precheckStopRef.current = false;
    setPrechecking(true);
    try {
      const res = await runPrecheckInChunks({
        siteIds: targetPickSites.map((s) => s.id),
        mode: 'auto',
        shouldStop: () => precheckStopRef.current,
        onProgress: setPrecheckProgress,
        onChunkRefresh: onRefresh,
      });
      onNotify?.(
        `${res.stopped ? 'Đã dừng kiểm tra' : 'Hoàn tất check sẵn sàng crawl'} (${res.checked}/${res.total} site): ${res.ready} Ready, ${res.notReady} Not ready.`,
        'success'
      );
      await onRefresh();
    } catch (err) {
      onNotify?.(err instanceof Error ? err.message : 'Kiểm tra sẵn sàng crawl thất bại', 'error');
    } finally {
      setPrechecking(false);
      setPrecheckProgress(null);
      precheckStopRef.current = false;
    }
  };

  const handleQuickScan = async (e: React.FormEvent) => {
    e.preventDefault();
    const target = quickUrl.trim();
    if (!target || isAnyScanRunning) return;
    try {
      await onQuickScan({ url: target, mode: 'auto' });
      setQuickUrl('');
    } catch {
      // Error toast is already handled centrally in App.tsx
    }
  };

  if (loading && !data) {
    return (
      <div className="space-y-6 animate-pulse">
        <div className="h-16 bg-white border border-slate-200 rounded-xl" />
        <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-4">
          {[1, 2, 3, 4].map((i) => (
            <div key={i} className="h-24 bg-white border border-slate-200 rounded-xl" />
          ))}
        </div>
        <div className="h-72 bg-white border border-slate-200 rounded-xl" />
      </div>
    );
  }

  const kpi = data?.kpi ?? {
    total_sites: 0,
    scanned_sites: 0,
    failed_sites: 0,
    total_banners: 0,
    total_backlinks: 0,
    total_affiliate: 0,
    total_links: 0,
    dofollow_count: 0,
    nofollow_count: 0,
    unique_domains: 0,
    total_scans: 0,
  };

  const chartData = (data?.bySite || []).slice(0, 8).map((s) => ({
    domain: s.domain.length > 18 ? `${s.domain.slice(0, 16)}…` : s.domain,
    Banner: s.banners,
    Backlink: s.backlinks,
    Affiliate: s.affiliates,
  }));

  const hasAnyLink = kpi.total_links > 0;

  return (
    <div className="space-y-6">
      {/* Quick AI Scan Bar */}
      <div className="bg-white border border-slate-200 rounded-xl p-5">
        <div className="flex flex-col lg:flex-row lg:items-center gap-4">
          <div className="lg:w-72 shrink-0">
            <h2 className="text-sm font-semibold text-slate-900">Quét nhanh website SEO/Pub</h2>
            <p className="text-xs text-slate-500 mt-0.5">
              Nhập URL để AI tách banner, backlink và lưu vào SQLite.
            </p>
          </div>
          <form onSubmit={handleQuickScan} className="flex-1 flex flex-col sm:flex-row gap-2.5">
            <input
              type="text"
              value={quickUrl}
              onChange={(e) => setQuickUrl(e.target.value)}
              placeholder="Ví dụ: https://soikeox.com/ hoặc https://biaomtv.pro"
              className="flex-1 px-3.5 py-2 text-sm font-mono bg-slate-50 border border-slate-200 rounded-lg focus:outline-none focus:bg-white focus:ring-2 focus:ring-teal-600/20 focus:border-teal-600 disabled:opacity-60"
              disabled={isAnyScanRunning}
            />
            <button
              type="submit"
              disabled={isAnyScanRunning || !quickUrl.trim()}
              className="flex items-center justify-center gap-2 px-4 py-2 text-xs font-medium text-white bg-teal-700 hover:bg-teal-800 disabled:opacity-50 rounded-lg transition-colors whitespace-nowrap shrink-0"
            >
              {isAnyScanRunning ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <Play className="w-3.5 h-3.5" />
              )}
              {isAnyScanRunning
                ? `Đang quét${activeScanJob ? ` (${Math.round(activeScanJob.percent)}%)` : '...'}`
                : 'Quét ngay'}
            </button>
            <button
              type="button"
              onClick={onOpenHtmlScan}
              disabled={isAnyScanRunning}
              className="px-4 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-200 hover:bg-slate-50 disabled:opacity-50 rounded-lg transition-colors whitespace-nowrap shrink-0"
            >
              Dán mã HTML
            </button>
          </form>
        </div>
      </div>

      {/* 4-column KPI Strip */}
      <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-4">
        <div className="bg-white border border-slate-200 rounded-xl p-5">
          <div className="text-xs font-medium text-slate-500">Sites theo dõi</div>
          <div className="mt-2 flex items-baseline gap-2">
            <span className="text-2xl font-semibold text-slate-900 font-mono tabular-nums">
              {kpi.total_sites}
            </span>
            <span className="text-xs text-slate-500 tabular-nums">
              {kpi.scanned_sites} đã quét
              {kpi.failed_sites > 0 ? ` · ${kpi.failed_sites} bị chặn/lỗi` : ''}
            </span>
          </div>
        </div>

        <div className="bg-white border border-slate-200 rounded-xl p-5">
          <div className="text-xs font-medium text-slate-500">Link Banner &amp; QC</div>
          <div className="mt-2 flex items-baseline gap-2">
            <span className="text-2xl font-semibold text-slate-900 font-mono tabular-nums">
              {kpi.total_banners}
            </span>
            <span className="text-xs text-slate-500 tabular-nums">
              {kpi.total_affiliate} affiliate/redirect
            </span>
          </div>
        </div>

        <div className="bg-white border border-slate-200 rounded-xl p-5">
          <div className="text-xs font-medium text-slate-500">Backlink &amp; Textlink</div>
          <div className="mt-2 flex items-baseline gap-2">
            <span className="text-2xl font-semibold text-slate-900 font-mono tabular-nums">
              {kpi.total_backlinks}
            </span>
            <span className="text-xs text-slate-500 tabular-nums">
              {kpi.unique_domains} domain đích
            </span>
          </div>
        </div>

        <div className="bg-white border border-slate-200 rounded-xl p-5">
          <div className="text-xs font-medium text-slate-500">Thuộc tính SEO</div>
          <div className="mt-2 flex items-baseline gap-2">
            <span className="text-2xl font-semibold text-slate-900 font-mono tabular-nums">
              {kpi.dofollow_count}
            </span>
            <span className="text-xs text-slate-500 tabular-nums">
              dofollow · {kpi.nofollow_count} nofollow/sponsored
            </span>
          </div>
        </div>
      </div>

      {/* 2-Column Analytics */}
      <div className="grid grid-cols-1 xl:grid-cols-3 gap-6">
        <div className="xl:col-span-2 bg-white border border-slate-200 rounded-xl p-5 flex flex-col">
          <div className="flex items-center justify-between mb-4">
            <div>
              <h3 className="text-sm font-semibold text-slate-900">
                Phân bổ Banner &amp; Backlink theo site
              </h3>
              <p className="text-xs text-slate-500 mt-0.5">
                Số lượng liên kết mới nhất được ghi nhận cho từng domain
              </p>
            </div>
            <button
              type="button"
              onClick={onRefresh}
              className="flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-600 hover:text-slate-900 hover:bg-slate-100 rounded-md transition-colors whitespace-nowrap shrink-0"
            >
              <RefreshCw className="w-3.5 h-3.5" />
              Làm mới
            </button>
          </div>

          {hasAnyLink ? (
            <div className="h-64 w-full">
              <ResponsiveContainer width="100%" height="100%">
                <BarChart data={chartData} margin={{ top: 8, right: 12, left: -16, bottom: 4 }}>
                  <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" vertical={false} />
                  <XAxis
                    dataKey="domain"
                    tick={{ fontSize: 11, fill: '#475569' }}
                    axisLine={{ stroke: '#e2e8f0' }}
                    tickLine={false}
                  />
                  <YAxis
                    allowDecimals={false}
                    tick={{ fontSize: 11, fill: '#64748b' }}
                    axisLine={false}
                    tickLine={false}
                  />
                  <Tooltip
                    contentStyle={{
                      backgroundColor: '#ffffff',
                      border: '1px solid #e2e8f0',
                      borderRadius: '8px',
                      fontSize: '12px',
                    }}
                  />
                  <Bar dataKey="Banner" stackId="a" fill="#0f766e" radius={[0, 0, 0, 0]} />
                  <Bar dataKey="Backlink" stackId="a" fill="#0369a1" radius={[0, 0, 0, 0]} />
                  <Bar dataKey="Affiliate" stackId="a" fill="#d97706" radius={[4, 4, 0, 0]} />
                </BarChart>
              </ResponsiveContainer>
            </div>
          ) : (
            <div className="h-64 flex flex-col items-center justify-center text-center px-6 bg-slate-50 rounded-lg border border-dashed border-slate-200">
              <p className="text-sm font-medium text-slate-800">
                Chưa có dữ liệu banner và backlink nào được quét
              </p>
              <p className="text-xs text-slate-500 mt-1 max-w-md">
                Vào mục Danh Sách SEO M5 để đồng bộ domain từ API M5 hoặc bấm Quét ngay ở ô phía trên.
              </p>
              <button
                type="button"
                onClick={() => onNavigateTab('sites')}
                className="mt-4 flex items-center gap-1.5 px-4 py-2 text-xs font-medium text-white bg-teal-700 hover:bg-teal-800 rounded-lg transition-colors whitespace-nowrap shrink-0"
              >
                Mở Danh Sách SEO M5
                <ArrowRight className="w-3.5 h-3.5" />
              </button>
            </div>
          )}
        </div>

        {/* Top Target Domains */}
        <div className="bg-white border border-slate-200 rounded-xl p-5 flex flex-col">
          <div className="flex items-center justify-between gap-2 mb-4">
            <h3 className="text-sm font-semibold text-slate-900">Domain đích phổ biến</h3>
            <div className="flex items-center gap-2 shrink-0">
              {data?.topTargets && data.topTargets.length > 0 && (
                <button
                  type="button"
                  onClick={() => {
                    void copyLinesToClipboard(data.topTargets.map((t) => t.target_domain)).then(
                      (res) => {
                        if (res.ok) onNotify?.(`Đã copy ${res.count} domain đích.`, 'success');
                        else onNotify?.('Không thể copy vào clipboard.', 'error');
                      }
                    );
                  }}
                  className="inline-flex items-center gap-1 text-xs font-medium text-slate-600 hover:text-slate-900 whitespace-nowrap"
                >
                  <Copy className="w-3 h-3" />
                  Copy
                </button>
              )}
              <button
                type="button"
                onClick={() => onNavigateTab('backlinks')}
                className="text-xs font-medium text-teal-700 hover:underline whitespace-nowrap shrink-0"
              >
                Xem tất cả
              </button>
            </div>
          </div>

          {data?.topTargets && data.topTargets.length > 0 ? (
            <div className="divide-y divide-slate-100">
              {data.topTargets.map((t) => (
                <div key={t.target_domain} className="py-2.5 flex items-center justify-between gap-3">
                  <div className="min-w-0">
                    <div className="text-xs font-mono font-medium text-slate-900 truncate">
                      {t.target_domain}
                    </div>
                    <div className="text-[11px] text-slate-500 mt-0.5 tabular-nums">
                      {t.site_count} site · {t.banner_count} banner · {t.dofollow_count} dofollow
                    </div>
                  </div>
                  <span className="text-xs font-mono font-semibold text-slate-700 tabular-nums shrink-0">
                    {t.link_count}
                  </span>
                </div>
              ))}
            </div>
          ) : (
            <div className="flex-1 flex items-center justify-center text-xs text-slate-500 py-8 text-center">
              Sau khi quét các site SEO/Pub, top domain nhà quảng cáo và đích backlink sẽ hiển thị tại đây.
            </div>
          )}
        </div>
      </div>

      {/* Select & Batch Scan Sites Card */}
      {sites.length > 0 && (
        <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
          <div className="px-5 py-4 border-b border-slate-200 flex flex-col lg:flex-row lg:items-center justify-between gap-3">
            <div>
              <h3 className="text-sm font-semibold text-slate-900">Chọn site &amp; Quét đồng loạt</h3>
              <p className="text-xs text-slate-500 mt-0.5">
                Lọc hoặc tích chọn các site SEO M5 để quét banner, backlink và tự động đối chiếu.
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <div className="relative">
                <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                <input
                  type="text"
                  value={pickSearch}
                  onChange={(e) => setPickSearch(e.target.value)}
                  placeholder="Tìm domain / brand..."
                  className="pl-8 pr-2.5 py-1.5 text-xs bg-slate-50 border border-slate-200 rounded-lg focus:outline-none focus:bg-white focus:border-teal-600"
                />
              </div>
              {brandOptions.length > 0 && (
                <select
                  value={pickBrand}
                  onChange={(e) => setPickBrand(e.target.value)}
                  className="px-2.5 py-1.5 text-xs bg-slate-50 border border-slate-200 rounded-lg"
                >
                  <option value="all">Mọi Brand</option>
                  {brandOptions.map((b) => (
                    <option key={b} value={b}>
                      {b}
                    </option>
                  ))}
                </select>
              )}
              <select
                value={pickStatus}
                onChange={(e) => setPickStatus(e.target.value)}
                className="px-2.5 py-1.5 text-xs bg-slate-50 border border-slate-200 rounded-lg"
              >
                <option value="all">Mọi trạng thái</option>
                {Object.entries(SITE_STATUS_LABELS).map(([k, label]) => (
                  <option key={k} value={k}>
                    {label}
                  </option>
                ))}
              </select>
              <button
                type="button"
                disabled={targetPickSites.length === 0}
                onClick={() => {
                  void copyLinesToClipboard(targetPickSites.map((s) => s.domain)).then((res) => {
                    if (res.ok) onNotify?.(`Đã copy ${res.count} domain vào clipboard.`, 'success');
                    else onNotify?.('Không thể copy vào clipboard.', 'error');
                  });
                }}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-200 hover:bg-slate-50 disabled:opacity-40 rounded-lg whitespace-nowrap shrink-0"
              >
                <Copy className="w-3.5 h-3.5" />
                Copy domain ({targetPickSites.length})
              </button>
              {prechecking ? (
                <button
                  type="button"
                  onClick={() => {
                    precheckStopRef.current = true;
                  }}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-amber-800 bg-amber-50 border border-amber-200 hover:bg-amber-100 rounded-lg whitespace-nowrap shrink-0"
                >
                  <Square className="w-3 h-3 fill-current" />
                  Dừng ({precheckProgress?.current ?? 0}/{precheckProgress?.total ?? 0})
                </button>
              ) : (
                <button
                  type="button"
                  disabled={isAnyScanRunning || targetPickSites.length === 0}
                  onClick={() => void handlePrecheckPickSites()}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-teal-800 bg-white border border-teal-200 hover:bg-teal-50 disabled:opacity-40 rounded-lg whitespace-nowrap shrink-0"
                  title="Kiểm tra miễn phí xem các domain đã chọn/đang lọc có sẵn sàng crawl hay không trước khi quét"
                >
                  <Sparkles className="w-3.5 h-3.5" />
                  Check sẵn sàng crawl ({targetPickSites.length})
                </button>
              )}
              <button
                type="button"
                disabled={isAnyScanRunning || prechecking || targetPickSites.length === 0}
                onClick={() => void onScanSites(targetPickSites)}
                className="inline-flex items-center gap-1.5 px-3.5 py-1.5 text-xs font-medium text-white bg-teal-700 hover:bg-teal-800 disabled:opacity-50 rounded-lg whitespace-nowrap shrink-0"
              >
                {isAnyScanRunning ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <Play className="w-3.5 h-3.5" />
                )}
                {selectedSiteIds.size > 0
                  ? `Quét đã chọn (${selectedSiteIds.size})`
                  : `Quét theo bộ lọc (${filteredPickSites.length})`}
              </button>
            </div>
          </div>
          <div className="max-h-64 overflow-y-auto overflow-x-auto">
            <table className="w-full text-left border-collapse text-xs">
              <thead className="sticky top-0 bg-slate-50 border-b border-slate-200 text-slate-500 font-medium">
                <tr>
                  <th className="py-2 pl-5 pr-2 w-8">
                    <input
                      type="checkbox"
                      checked={allPickSelected}
                      onChange={togglePickAll}
                      className="rounded border-slate-300 text-teal-700 focus:ring-teal-600"
                    />
                  </th>
                  <th className="py-2 px-3">Domain</th>
                  <th className="py-2 px-3">Sẵn sàng crawl</th>
                  <th className="py-2 px-3">Trạng thái</th>
                  <th className="py-2 px-3 text-right">Banner (Đ/S)</th>
                  <th className="py-2 px-3 text-right">Backlink (Đ/S)</th>
                  <th className="py-2 px-5">QC</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {filteredPickSites.map((s) => (
                  <tr
                    key={s.id}
                    className={selectedSiteIds.has(s.id) ? 'bg-teal-50/40' : 'hover:bg-slate-50/80'}
                  >
                    <td className="py-2 pl-5 pr-2">
                      <input
                        type="checkbox"
                        checked={selectedSiteIds.has(s.id)}
                        onChange={() => togglePickOne(s.id)}
                        className="rounded border-slate-300 text-teal-700 focus:ring-teal-600"
                      />
                    </td>
                    <td className="py-2 px-3 font-mono text-slate-800">{s.domain}</td>
                    <td className="py-2 px-3 whitespace-nowrap">
                      <span
                        className={`text-[11px] font-medium ${
                          (s.crawl_status || 'pending') === 'ready'
                            ? 'text-emerald-700'
                            : (s.crawl_status || 'pending') === 'not_ready'
                              ? 'text-amber-700'
                              : 'text-slate-500'
                        }`}
                        title={s.crawl_reason || undefined}
                      >
                        {CRAWL_STATUS_LABELS[s.crawl_status || 'pending']}
                      </span>
                    </td>
                    <td className="py-2 px-3 text-slate-600">{SITE_STATUS_LABELS[s.last_status]}</td>
                    <td className="py-2 px-3 text-right font-mono tabular-nums">
                      <span className="text-emerald-700">{s.banner_ok_count ?? 0}</span>/
                      <span className={(s.banner_fail_count ?? 0) > 0 ? 'text-red-600 font-semibold' : 'text-slate-400'}>
                        {s.banner_fail_count ?? 0}
                      </span>
                    </td>
                    <td className="py-2 px-3 text-right font-mono tabular-nums">
                      <span className="text-emerald-700">{s.backlink_ok_count ?? 0}</span>/
                      <span className={(s.backlink_fail_count ?? 0) > 0 ? 'text-red-600 font-semibold' : 'text-slate-400'}>
                        {s.backlink_fail_count ?? 0}
                      </span>
                    </td>
                    <td className="py-2 px-5 text-slate-600">
                      {QC_STATUS_LABELS[s.qc_status || 'pending']}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* Recent Scans Table */}
      <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
        <div className="px-5 py-4 border-b border-slate-200 flex items-center justify-between">
          <h3 className="text-sm font-semibold text-slate-900">Lượt quét gần đây</h3>
          <button
            type="button"
            onClick={() => onNavigateTab('history')}
            className="text-xs font-medium text-teal-700 hover:underline whitespace-nowrap shrink-0"
          >
            Xem lịch sử &amp; so sánh
          </button>
        </div>

        {data?.recentScans && data.recentScans.length > 0 ? (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50/70 text-xs font-medium text-slate-500">
                  <th className="py-2.5 px-5">Website</th>
                  <th className="py-2.5 px-4">Nguồn quét</th>
                  <th className="py-2.5 px-4">Trạng thái</th>
                  <th className="py-2.5 px-4 text-right">Banner</th>
                  <th className="py-2.5 px-4 text-right">Backlink</th>
                  <th className="py-2.5 px-5 text-right">Thời gian</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 text-xs">
                {data.recentScans.map((sc) => {
                  const safeUrl = safeHttpUrl(sc.source_url);
                  return (
                    <tr key={sc.id} className="hover:bg-slate-50/80 transition-colors">
                      <td className="py-3 px-5">
                        <div className="flex items-center gap-1.5 font-medium text-slate-900">
                          <span className="truncate max-w-[200px]">{sc.site_name}</span>
                          {safeUrl && (
                            <a
                              href={safeUrl}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="text-slate-400 hover:text-teal-700"
                              aria-label={`Mở ${sc.domain}`}
                            >
                              <ExternalLink className="w-3 h-3" />
                            </a>
                          )}
                        </div>
                        <div className="text-[11px] font-mono text-slate-500">{sc.domain}</div>
                      </td>
                      <td className="py-3 px-4 text-slate-600">
                        <div>{SCAN_MODE_LABELS[sc.scan_mode]}</div>
                        {sc.ai_provider && (
                          <div className="text-[11px] text-slate-400">
                            {AI_PROVIDER_LABELS[sc.ai_provider] || sc.ai_provider}
                          </div>
                        )}
                      </td>
                      <td className="py-3 px-4">
                        <span
                          className={
                            sc.status === 'ok'
                              ? 'text-emerald-700 font-medium'
                              : 'text-red-700 font-medium'
                          }
                        >
                          {SITE_STATUS_LABELS[sc.status]}
                        </span>
                        {sc.http_status && (
                          <span className="text-slate-400 font-mono ml-1.5">
                            HTTP {sc.http_status}
                          </span>
                        )}
                      </td>
                      <td className="py-3 px-4 text-right font-mono tabular-nums text-slate-800">
                        {sc.banners_count}
                      </td>
                      <td className="py-3 px-4 text-right font-mono tabular-nums text-slate-800">
                        {sc.backlinks_count}
                      </td>
                      <td className="py-3 px-5 text-right text-slate-500 tabular-nums whitespace-nowrap">
                        {formatRelativeTime(sc.created_at)}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        ) : (
          <div className="px-5 py-10 text-center text-xs text-slate-500">
            Chưa có lượt quét nào được thực hiện.
          </div>
        )}
      </div>

      {/* Multi-Provider AI Rotation Pool Summary (Read-only, no key inputs) */}
      {data?.aiPool && (
        <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
          <div className="px-5 py-4 border-b border-slate-200 flex flex-col sm:flex-row sm:items-center justify-between gap-2">
            <div>
              <h3 className="text-sm font-semibold text-slate-900">
                Xoay vòng AI miễn phí &amp; Hạn mức (Đa Model)
              </h3>
              <p className="text-xs text-slate-500 mt-0.5">
                Tự động xoay vòng nhiều model miễn phí trên mỗi khóa để tăng hạn mức RPM/TPM và bỏ qua model bị 429/404. Cấu hình qua <span className="font-medium text-slate-700">Settings &gt; Secrets</span>.
              </p>
            </div>
            <div className="text-xs text-slate-600 font-mono tabular-nums whitespace-nowrap shrink-0">
              {data.aiPool.totalAvailableKeys}/{data.aiPool.totalConfiguredKeys} khóa ·{' '}
              {data.aiPool.totalAvailableSlots ?? data.aiPool.totalAvailableKeys}/
              {data.aiPool.totalConfiguredSlots ?? data.aiPool.totalConfiguredKeys} slot model
            </div>
          </div>

          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50/70 text-xs font-medium text-slate-500">
                  <th className="py-2.5 px-5">Nhà cung cấp</th>
                  <th className="py-2.5 px-4">Chuỗi model xoay vòng</th>
                  <th className="py-2.5 px-4">Biến môi trường</th>
                  <th className="py-2.5 px-4 text-right">Khóa / Slot</th>
                  <th className="py-2.5 px-4 text-right">Lượt gọi OK</th>
                  <th className="py-2.5 px-5 text-right">Token ước tính</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 text-xs">
                {data.aiPool.providers.map((p) => {
                  const stat = data.aiPool?.usage.find((u) => u.provider === p.provider);
                  const modelList = p.models && p.models.length > 0 ? p.models : [p.model];
                  return (
                    <tr key={p.provider} className="hover:bg-slate-50/80 transition-colors">
                      <td className="py-3 px-5 font-medium text-slate-900 whitespace-nowrap align-top">
                        {p.label}
                      </td>
                      <td className="py-3 px-4 font-mono text-[11px] text-slate-600 max-w-xs">
                        <div className="leading-relaxed">
                          {modelList.join(' → ')}
                        </div>
                      </td>
                      <td className="py-3 px-4 font-mono text-[11px] text-slate-500 whitespace-nowrap align-top">
                        {p.envHint}
                      </td>
                      <td className="py-3 px-4 text-right font-mono tabular-nums whitespace-nowrap align-top">
                        <span
                          className={
                            p.availableKeys > 0
                              ? 'text-emerald-700 font-medium'
                              : 'text-slate-400'
                          }
                        >
                          {p.availableKeys}/{p.configuredKeys}
                        </span>
                        <div className="text-[11px] text-slate-500 mt-0.5">
                          {p.availableSlots ?? p.availableKeys}/{p.configuredSlots ?? p.configuredKeys} slot
                        </div>
                        {(p.cooldownSlots ?? p.cooldownKeys) > 0 && (
                          <div className="text-[11px] text-amber-700 mt-0.5">
                            {p.cooldownSlots ?? p.cooldownKeys} tạm nghỉ
                          </div>
                        )}
                      </td>
                      <td className="py-3 px-4 text-right font-mono tabular-nums text-slate-700 whitespace-nowrap align-top">
                        {stat?.ok_calls ?? 0}
                        {(stat?.rate_limited_calls ?? 0) > 0 && (
                          <span className="text-amber-700 ml-1">
                            ({stat?.rate_limited_calls} 429)
                          </span>
                        )}
                      </td>
                      <td className="py-3 px-5 text-right font-mono tabular-nums text-slate-700 whitespace-nowrap align-top">
                        {(stat?.total_tokens ?? 0).toLocaleString('vi-VN')}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  );
}

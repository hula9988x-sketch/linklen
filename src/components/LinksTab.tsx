import {
  ArrowRight,
  Copy,
  Download,
  ExternalLink,
  GitBranch,
  LayoutGrid,
  List,
  Loader2,
  Pencil,
  Play,
  Search,
  Trash2,
  X,
} from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { api, fetchBlobWithAuth } from '../api.ts';
import { copyLinesToClipboard } from '../utils/clipboard.ts';
import {
  CATEGORY_LABELS,
  type ExtractedLinkRecord,
  formatShortDateTime,
  LINK_TYPE_LABELS,
  type LinksFilterSummary,
  M5_MATCH_LABELS,
  PLACEMENT_LABELS,
  type RedirectHop,
  type SiteRecord,
  safeHttpUrl,
  USER_STATUS_LABELS,
} from '../types.ts';
import { BannerThumb } from './BannerThumb.tsx';
import { RedirectModal } from './RedirectModal.tsx';

interface LinksTabProps {
  mode: 'banners' | 'backlinks';
  sites: SiteRecord[];
  initialSiteFilter?: number;
  refreshSignal: number;
  isAnyScanRunning: boolean;
  onScanSites: (list: SiteRecord[]) => Promise<void>;
  onRefreshGlobal: () => Promise<void>;
  onNotify: (msg: string, type?: 'success' | 'error') => void;
}

function parseHops(raw: string | null | undefined): RedirectHop[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as RedirectHop[]) : [];
  } catch {
    return [];
  }
}

export function LinksTab({
  mode,
  sites,
  initialSiteFilter,
  refreshSignal,
  isAnyScanRunning,
  onScanSites,
  onRefreshGlobal,
  onNotify,
}: LinksTabProps) {
  const [links, setLinks] = useState<ExtractedLinkRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState('');
  const [siteFilter, setSiteFilter] = useState<string>(initialSiteFilter ? String(initialSiteFilter) : 'all');
  const [categoryFilter, setCategoryFilter] = useState<string>(
    mode === 'banners' ? 'banners_group' : 'backlinks_group'
  );
  const [linkTypeFilter, setLinkTypeFilter] = useState<string>('all');
  const [placementFilter, setPlacementFilter] = useState<string>('all');
  const [m5Filter, setM5Filter] = useState<string>('all');
  const [redirectFilter, setRedirectFilter] = useState<string>('all');
  const [userStatusFilter, setUserStatusFilter] = useState<string>('all');
  const [summary, setSummary] = useState<LinksFilterSummary | null>(null);
  // Default BOTH Banner & QC and Backlink & Textlink to clean table view
  const [viewMode, setViewMode] = useState<'grid' | 'table'>('table');

  const [selectedIds, setSelectedIds] = useState<Set<number>>(new Set());

  const [editing, setEditing] = useState<ExtractedLinkRecord | null>(null);
  const [editBrand, setEditBrand] = useState('');
  const [editCategory, setEditCategory] = useState('banner');
  const [editPlacement, setEditPlacement] = useState('unknown');
  const [editStatus, setEditStatus] = useState('active');
  const [editNote, setEditNote] = useState('');
  const [saving, setSaving] = useState(false);

  const [tracingLinkIds, setTracingLinkIds] = useState<Set<number>>(new Set());
  const [batchTracing, setBatchTracing] = useState(false);
  const [autoTracing, setAutoTracing] = useState(false);
  const [redirectModalLink, setRedirectModalLink] = useState<ExtractedLinkRecord | null>(null);
  const autoAttemptedRef = useRef<Set<number>>(new Set());
  const autoRunningRef = useRef(false);

  useEffect(() => {
    setCategoryFilter(mode === 'banners' ? 'banners_group' : 'backlinks_group');
    setViewMode('table');
    setSelectedIds(new Set());
  }, [mode]);

  useEffect(() => {
    if (initialSiteFilter) {
      setSiteFilter(String(initialSiteFilter));
    }
  }, [initialSiteFilter]);

  const loadLinks = useCallback(async () => {
    setLoading(true);
    try {
      const res = await api.getLinks({
        scope: 'latest',
        site_id: siteFilter !== 'all' ? Number(siteFilter) : undefined,
        category: categoryFilter,
        link_type: linkTypeFilter,
        placement: placementFilter,
        user_status: userStatusFilter !== 'all' ? userStatusFilter : undefined,
        internal_check_status: m5Filter !== 'all' ? m5Filter : undefined,
        redirect_filter: redirectFilter !== 'all' ? redirectFilter : undefined,
        q: search.trim() || undefined,
        limit: 300,
      });
      setLinks(res.links);
      if (res.summary) setSummary(res.summary);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Không thể tải danh sách liên kết', 'error');
    } finally {
      setLoading(false);
    }
  }, [
    siteFilter,
    categoryFilter,
    linkTypeFilter,
    placementFilter,
    userStatusFilter,
    m5Filter,
    redirectFilter,
    search,
    onNotify,
  ]);

  useEffect(() => {
    const timer = setTimeout(() => {
      void loadLinks();
    }, search ? 220 : 0);
    return () => clearTimeout(timer);
  }, [loadLinks, refreshSignal, search]);

  // Drop selected IDs that are no longer visible
  useEffect(() => {
    setSelectedIds((prev) => {
      if (prev.size === 0) return prev;
      const valid = new Set(links.map((l) => l.id));
      const next = new Set<number>();
      let changed = false;
      for (const id of prev) {
        if (valid.has(id)) next.add(id);
        else changed = true;
      }
      return changed ? next : prev;
    });
  }, [links]);

  // Automatically resolve unchecked redirects & run M5 comparison without requiring user clicks
  useEffect(() => {
    if (loading || autoRunningRef.current || links.length === 0) return;
    const pending = links
      .filter((l) => !l.redirect_checked_at && !autoAttemptedRef.current.has(l.id))
      .slice(0, 20)
      .map((l) => l.id);

    if (pending.length === 0) return;
    for (const id of pending) autoAttemptedRef.current.add(id);

    autoRunningRef.current = true;
    setAutoTracing(true);
    void api
      .traceLinksBatch({ linkIds: pending })
      .then(async () => {
        await loadLinks();
        await onRefreshGlobal();
      })
      .catch(() => null)
      .finally(() => {
        autoRunningRef.current = false;
        setAutoTracing(false);
      });
  }, [links, loading, loadLinks, onRefreshGlobal]);

  const allSelected = links.length > 0 && selectedIds.size === links.length;
  const targetLinks = useMemo(
    () => (selectedIds.size > 0 ? links.filter((l) => selectedIds.has(l.id)) : links),
    [links, selectedIds]
  );

  const uniqueTargetSites = useMemo(() => {
    const ids = new Set(targetLinks.map((l) => l.site_id));
    return sites.filter((s) => ids.has(s.id));
  }, [targetLinks, sites]);

  const toggleSelectAll = () => {
    if (allSelected) {
      setSelectedIds(new Set());
    } else {
      setSelectedIds(new Set(links.map((l) => l.id)));
    }
  };

  const toggleSelectOne = (id: number) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const openEditor = (item: ExtractedLinkRecord) => {
    setEditing(item);
    setEditBrand(item.brand_name);
    setEditCategory(item.category);
    setEditPlacement(item.placement);
    setEditStatus(item.user_status);
    setEditNote(item.user_note || '');
  };

  const handleSaveEdit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editing) return;
    setSaving(true);
    try {
      await api.updateLink(editing.id, {
        brand_name: editBrand.trim(),
        category: editCategory,
        placement: editPlacement,
        user_status: editStatus,
        user_note: editNote.trim(),
      });
      setEditing(null);
      onNotify('Đã cập nhật thông tin liên kết', 'success');
      await loadLinks();
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Cập nhật thất bại', 'error');
    } finally {
      setSaving(false);
    }
  };

  const handleDeleteLink = async (id: number) => {
    try {
      await api.deleteLink(id);
      onNotify('Đã xóa liên kết khỏi dữ liệu', 'success');
      setLinks((prev) => prev.filter((item) => item.id !== id));
      await onRefreshGlobal();
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Xóa thất bại', 'error');
    }
  };

  const handleTraceOne = async (item: ExtractedLinkRecord, openModal = true) => {
    setTracingLinkIds((prev) => new Set(prev).add(item.id));
    try {
      const res = await api.traceLinkRedirects(item.id);
      setLinks((prev) => prev.map((l) => (l.id === item.id ? res.link : l)));
      if (openModal || redirectModalLink?.id === item.id) {
        setRedirectModalLink(res.link);
      }
      const matchLabel =
        res.link.internal_check_status === 'internal'
          ? ' · M5: Đúng'
          : res.link.internal_check_status === 'external'
            ? ' · M5: Sai'
            : '';
      onNotify(
        `Đã kiểm tra redirect: ${res.trace.redirectCount} lần chuyển hướng → ${res.trace.finalDomain || '—'}${matchLabel}`,
        'success'
      );
      await onRefreshGlobal();
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Kiểm tra redirect thất bại', 'error');
    } finally {
      setTracingLinkIds((prev) => {
        const next = new Set(prev);
        next.delete(item.id);
        return next;
      });
    }
  };

  const handleTraceAndCheckM5Batch = async () => {
    const ids = targetLinks.slice(0, 80).map((l) => l.id);
    if (ids.length === 0) return;
    setBatchTracing(true);
    try {
      const res = await api.traceLinksBatch({ linkIds: ids });
      const m5Part = res.m5Configured
        ? res.m5Error
          ? ` (Lỗi M5: ${res.m5Error})`
          : ` · M5: ${res.m5Matched ?? 0} Đúng / ${res.m5Unmatched ?? 0} Sai`
        : '';
      onNotify(`Đã kiểm tra redirect cho ${res.traced} liên kết${m5Part}.`, 'success');
      await loadLinks();
      await onRefreshGlobal();
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Kiểm tra redirect hàng loạt thất bại', 'error');
    } finally {
      setBatchTracing(false);
    }
  };

  const handleRescanSites = () => {
    if (isAnyScanRunning || uniqueTargetSites.length === 0) return;
    void onScanSites(uniqueTargetSites);
  };

  const handleDownloadCsv = async () => {
    const path = `/api/export/csv?category=${encodeURIComponent(
      mode === 'banners' ? 'banners_group' : 'backlinks_group'
    )}${siteFilter !== 'all' ? `&site_id=${encodeURIComponent(siteFilter)}` : ''}`;
    try {
      const blob = await fetchBlobWithAuth(path);
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `linklens-${mode}-${new Date().toISOString().slice(0, 10)}.csv`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Xuất CSV thất bại', 'error');
    }
  };

  const filterButtons =
    mode === 'banners'
      ? [
          { id: 'banners_group', label: 'Tất cả Banner' },
          { id: 'banner', label: 'Banner ảnh' },
          { id: 'iframe_ad', label: 'Iframe QC' },
        ]
      : [
          { id: 'backlinks_group', label: 'Tất cả' },
          { id: 'backlink', label: 'Backlink' },
          { id: 'textlink', label: 'Textlink' },
          { id: 'affiliate', label: 'Affiliate' },
        ];

  const renderM5Badge = (status?: string) => {
    const key = (status === 'internal' || status === 'external' ? status : 'pending') as
      | 'internal'
      | 'external'
      | 'pending';
    const label = M5_MATCH_LABELS[key];
    return (
      <span
        className={`inline-flex items-center px-2 py-0.5 rounded text-[11px] font-semibold whitespace-nowrap ${
          key === 'internal'
            ? 'bg-emerald-50 text-emerald-700 border border-emerald-200'
            : key === 'external'
              ? 'bg-red-50 text-red-700 border border-red-200'
              : 'bg-slate-100 text-slate-500 border border-slate-200'
        }`}
      >
        {label}
      </span>
    );
  };

  const renderInlineRedirect = (item: ExtractedLinkRecord) => {
    if (!item.redirect_checked_at) {
      return (
        <span className="inline-flex items-center gap-1 text-[11px] text-slate-400">
          {autoTracing || tracingLinkIds.has(item.id) ? (
            <>
              <Loader2 className="w-3 h-3 animate-spin" />
              Đang lấy redirect...
            </>
          ) : (
            'Chưa kiểm tra'
          )}
        </span>
      );
    }
    const hops = parseHops(item.redirect_chain_json);
    const domainChain = Array.from(
      new Set(
        hops
          .map((h) => h.domain)
          .filter(Boolean)
      )
    );
    const finalDomain = item.final_domain || item.target_domain;
    const hopCount = item.redirect_count ?? 0;

    return (
      <div className="space-y-0.5 max-w-[260px]">
        <button
          type="button"
          onClick={() => setRedirectModalLink(item)}
          className="text-left hover:underline group"
          title={`Xem chi tiết chuỗi redirect (${hopCount} bước)`}
        >
          <div
            className={`flex items-center gap-1 text-[11px] font-mono font-medium ${
              hopCount > 2 ? 'text-red-700' : hopCount >= 2 ? 'text-amber-700' : 'text-teal-800'
            }`}
          >
            <GitBranch className="w-3 h-3 shrink-0" />
            <span>{hopCount} redirect</span>
            <ArrowRight className="w-3 h-3 text-slate-400 shrink-0" />
            <span className="truncate">{finalDomain || '—'}</span>
          </div>
          {domainChain.length > 1 && (
            <div className="text-[10px] font-mono text-slate-400 truncate mt-0.5">
              {domainChain.join(' → ')}
            </div>
          )}
        </button>
      </div>
    );
  };

  const okCount = links.filter((l) => l.internal_check_status === 'internal').length;
  const failCount = links.filter((l) => l.internal_check_status === 'external').length;

  return (
    <div className="space-y-4">
      {/* Filter Toolbar */}
      <div className="bg-white border border-slate-200 rounded-xl p-4 space-y-3">
        <div className="flex flex-col xl:flex-row xl:items-center justify-between gap-3">
          <div className="inline-flex items-center gap-1 p-1 bg-slate-100 rounded-lg overflow-x-auto max-w-full">
            {filterButtons.map((btn) => (
              <button
                key={btn.id}
                type="button"
                onClick={() => setCategoryFilter(btn.id)}
                className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 ${
                  categoryFilter === btn.id
                    ? 'bg-white text-slate-900 shadow-sm'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                {btn.label}
              </button>
            ))}
          </div>

          <div className="flex flex-wrap items-center gap-2 shrink-0">
            <div className="inline-flex items-center p-1 bg-slate-100 rounded-lg">
              <button
                type="button"
                onClick={() => setViewMode('table')}
                className={`p-1.5 rounded-md transition-colors ${
                  viewMode === 'table' ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-500 hover:text-slate-900'
                }`}
                aria-label="Hiển thị dạng bảng"
              >
                <List className="w-3.5 h-3.5" />
              </button>
              <button
                type="button"
                onClick={() => setViewMode('grid')}
                className={`p-1.5 rounded-md transition-colors ${
                  viewMode === 'grid' ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-500 hover:text-slate-900'
                }`}
                aria-label="Hiển thị dạng thẻ"
              >
                <LayoutGrid className="w-3.5 h-3.5" />
              </button>
            </div>

            <button
              type="button"
              disabled={batchTracing || targetLinks.length === 0}
              onClick={() => void handleTraceAndCheckM5Batch()}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-teal-800 bg-teal-50 border border-teal-200 hover:bg-teal-100 disabled:opacity-50 rounded-lg transition-colors whitespace-nowrap shrink-0"
              title="Kiểm tra redirect & đối chiếu với API m5-check cho các link đã chọn hoặc đang lọc"
            >
              {batchTracing ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <GitBranch className="w-3.5 h-3.5" />
              )}
              {batchTracing
                ? 'Đang check...'
                : selectedIds.size > 0
                  ? `Check Redirect & M5 (${selectedIds.size})`
                  : `Check Redirect & M5 (${Math.min(targetLinks.length, 80)})`}
            </button>

            <button
              type="button"
              disabled={isAnyScanRunning || uniqueTargetSites.length === 0}
              onClick={handleRescanSites}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-white bg-teal-700 hover:bg-teal-800 disabled:opacity-50 rounded-lg transition-colors whitespace-nowrap shrink-0"
              title="Quét lại các site nguồn của những link đã chọn hoặc đang lọc"
            >
              {isAnyScanRunning ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <Play className="w-3.5 h-3.5" />
              )}
              {selectedIds.size > 0
                ? `Quét site đã chọn (${uniqueTargetSites.length})`
                : `Quét site theo bộ lọc (${uniqueTargetSites.length})`}
            </button>

            <button
              type="button"
              disabled={targetLinks.length === 0}
              onClick={() => {
                void copyLinesToClipboard(targetLinks.map((l) => l.target_url)).then((res) => {
                  if (res.ok) onNotify(`Đã copy ${res.count} link đích vào clipboard.`, 'success');
                  else onNotify('Không thể copy vào clipboard.', 'error');
                });
              }}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-200 hover:bg-slate-50 disabled:opacity-40 rounded-lg transition-colors whitespace-nowrap shrink-0"
              title="Copy các URL đích đã chọn (hoặc đang lọc)"
            >
              <Copy className="w-3.5 h-3.5" />
              Copy link ({targetLinks.length})
            </button>

            <button
              type="button"
              disabled={targetLinks.length === 0}
              onClick={() => {
                const domains = targetLinks.map((l) => l.final_domain || l.target_domain);
                void copyLinesToClipboard(domains).then((res) => {
                  if (res.ok) onNotify(`Đã copy ${res.count} domain vào clipboard.`, 'success');
                  else onNotify('Không thể copy vào clipboard.', 'error');
                });
              }}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-200 hover:bg-slate-50 disabled:opacity-40 rounded-lg transition-colors whitespace-nowrap shrink-0"
              title="Copy danh sách domain cuối/đích (không trùng lặp)"
            >
              <Copy className="w-3.5 h-3.5" />
              Copy domain
            </button>

            <button
              type="button"
              onClick={() => void handleDownloadCsv()}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-200 hover:bg-slate-50 rounded-lg transition-colors whitespace-nowrap shrink-0"
            >
              <Download className="w-3.5 h-3.5" />
              CSV
            </button>
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 xl:grid-cols-7 gap-2.5">
          <div className="relative xl:col-span-2">
            <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Tìm brand, URL đích, domain cuối, anchor..."
              className="w-full pl-8 pr-3 py-1.5 text-xs bg-slate-50 border border-slate-200 rounded-lg focus:outline-none focus:bg-white focus:border-teal-600"
            />
          </div>

          <select
            value={siteFilter}
            onChange={(e) => setSiteFilter(e.target.value)}
            className="px-3 py-1.5 text-xs bg-slate-50 border border-slate-200 rounded-lg focus:outline-none focus:bg-white focus:border-teal-600"
          >
            <option value="all">Tất cả site nguồn</option>
            {sites.map((s) => (
              <option key={s.id} value={s.id}>
                {s.name} ({s.domain})
              </option>
            ))}
          </select>

          <select
            value={m5Filter}
            onChange={(e) => setM5Filter(e.target.value)}
            className="px-3 py-1.5 text-xs bg-slate-50 border border-slate-200 rounded-lg focus:outline-none focus:bg-white focus:border-teal-600"
          >
            <option value="all">Mọi kết quả M5</option>
            <option value="internal">Đúng (có trong M5)</option>
            <option value="external">Sai (không có trong M5)</option>
            <option value="pending">Chưa check M5</option>
          </select>

          <select
            value={redirectFilter}
            onChange={(e) => setRedirectFilter(e.target.value)}
            className="px-3 py-1.5 text-xs bg-slate-50 border border-slate-200 rounded-lg focus:outline-none focus:bg-white focus:border-teal-600"
          >
            <option value="all">Mọi Redirect</option>
            <option value="gt2">Redirect &gt; 2 lần</option>
            <option value="gte2">Redirect ≥ 2 lần</option>
            <option value="gte1">Có redirect (≥ 1)</option>
            <option value="zero">Không redirect (0)</option>
            <option value="changed_domain">Đổi domain cuối</option>
            <option value="external_after_redirect">Domain cuối sai (M5)</option>
            <option value="unchecked">Chưa check redirect</option>
          </select>

          <select
            value={userStatusFilter}
            onChange={(e) => setUserStatusFilter(e.target.value)}
            className="px-3 py-1.5 text-xs bg-slate-50 border border-slate-200 rounded-lg focus:outline-none focus:bg-white focus:border-teal-600"
          >
            <option value="all">Mọi trạng thái</option>
            {Object.entries(USER_STATUS_LABELS).map(([k, label]) => (
              <option key={k} value={k}>
                {label}
              </option>
            ))}
          </select>

          <select
            value={linkTypeFilter}
            onChange={(e) => setLinkTypeFilter(e.target.value)}
            className="px-3 py-1.5 text-xs bg-slate-50 border border-slate-200 rounded-lg focus:outline-none focus:bg-white focus:border-teal-600"
          >
            <option value="all">Mọi thuộc tính SEO</option>
            <option value="dofollow">Dofollow</option>
            <option value="nofollow">Nofollow</option>
            <option value="sponsored">Sponsored</option>
            <option value="ugc">UGC</option>
          </select>
        </div>

        <div className="flex flex-wrap items-center gap-2 pt-2 border-t border-slate-100">
          <span className="text-[11px] text-slate-400 mr-0.5">Lọc nhanh:</span>

          <button
            type="button"
            onClick={() => setRedirectFilter((cur) => (cur === 'gt2' ? 'all' : 'gt2'))}
            className={`px-2.5 py-1 text-[11px] font-medium rounded-md border transition-colors whitespace-nowrap ${
              redirectFilter === 'gt2'
                ? 'bg-red-50 text-red-700 border-red-300'
                : 'bg-slate-50 text-slate-600 border-slate-200 hover:bg-slate-100'
            }`}
          >
            Redirect &gt; 2 lần{summary ? ` (${summary.redirectGt2})` : ''}
          </button>

          <button
            type="button"
            onClick={() =>
              setRedirectFilter((cur) =>
                cur === 'external_after_redirect' ? 'all' : 'external_after_redirect'
              )
            }
            className={`px-2.5 py-1 text-[11px] font-medium rounded-md border transition-colors whitespace-nowrap ${
              redirectFilter === 'external_after_redirect'
                ? 'bg-red-50 text-red-700 border-red-300'
                : 'bg-slate-50 text-slate-600 border-slate-200 hover:bg-slate-100'
            }`}
          >
            Domain cuối sai (M5){summary ? ` (${summary.m5Fail})` : ''}
          </button>

          <button
            type="button"
            onClick={() =>
              setRedirectFilter((cur) => (cur === 'changed_domain' ? 'all' : 'changed_domain'))
            }
            className={`px-2.5 py-1 text-[11px] font-medium rounded-md border transition-colors whitespace-nowrap ${
              redirectFilter === 'changed_domain'
                ? 'bg-amber-50 text-amber-800 border-amber-300'
                : 'bg-slate-50 text-slate-600 border-slate-200 hover:bg-slate-100'
            }`}
          >
            Đổi domain cuối{summary ? ` (${summary.changedDomain})` : ''}
          </button>

          <button
            type="button"
            onClick={() => setUserStatusFilter((cur) => (cur === 'check' ? 'all' : 'check'))}
            className={`px-2.5 py-1 text-[11px] font-medium rounded-md border transition-colors whitespace-nowrap ${
              userStatusFilter === 'check'
                ? 'bg-amber-50 text-amber-800 border-amber-300'
                : 'bg-slate-50 text-slate-600 border-slate-200 hover:bg-slate-100'
            }`}
          >
            Cần kiểm tra{summary ? ` (${summary.userCheck})` : ''}
          </button>

          <button
            type="button"
            onClick={() => setM5Filter((cur) => (cur === 'pending' ? 'all' : 'pending'))}
            className={`px-2.5 py-1 text-[11px] font-medium rounded-md border transition-colors whitespace-nowrap ${
              m5Filter === 'pending'
                ? 'bg-teal-50 text-teal-800 border-teal-300'
                : 'bg-slate-50 text-slate-600 border-slate-200 hover:bg-slate-100'
            }`}
          >
            Chưa check M5{summary ? ` (${summary.m5Pending})` : ''}
          </button>

          <select
            value={placementFilter}
            onChange={(e) => setPlacementFilter(e.target.value)}
            aria-label="Vị trí đặt"
            className="ml-auto px-2.5 py-1 text-[11px] bg-slate-50 border border-slate-200 rounded-md focus:outline-none focus:border-teal-600"
          >
            <option value="all">Mọi vị trí đặt</option>
            {Object.entries(PLACEMENT_LABELS).map(([k, label]) => (
              <option key={k} value={k}>
                {label}
              </option>
            ))}
          </select>

          {(search ||
            siteFilter !== 'all' ||
            m5Filter !== 'all' ||
            redirectFilter !== 'all' ||
            userStatusFilter !== 'all' ||
            linkTypeFilter !== 'all' ||
            placementFilter !== 'all') && (
            <button
              type="button"
              onClick={() => {
                setSearch('');
                setSiteFilter('all');
                setM5Filter('all');
                setRedirectFilter('all');
                setUserStatusFilter('all');
                setLinkTypeFilter('all');
                setPlacementFilter('all');
              }}
              className="px-2 py-1 text-[11px] text-slate-500 hover:text-slate-900 underline whitespace-nowrap"
            >
              Xóa bộ lọc
            </button>
          )}
        </div>
      </div>

      {/* Count summary */}
      <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-500 px-1">
        <div className="flex flex-wrap items-center gap-3 tabular-nums">
          <span>
            Hiển thị <span className="font-mono font-medium text-slate-800">{links.length}</span> kết quả
          </span>
          <span className="text-emerald-700 font-medium font-mono">{okCount} Đúng</span>
          <span className={failCount > 0 ? 'text-red-600 font-semibold font-mono' : 'text-slate-400 font-mono'}>
            {failCount} Sai
          </span>
          {autoTracing && (
            <span className="inline-flex items-center gap-1 text-teal-700">
              <Loader2 className="w-3 h-3 animate-spin" />
              Đang tự động cập nhật redirect &amp; đối chiếu M5...
            </span>
          )}
        </div>
        {selectedIds.size > 0 && (
          <div className="text-teal-800 font-medium">
            Đã chọn {selectedIds.size} link
            <button
              type="button"
              onClick={() => setSelectedIds(new Set())}
              className="ml-2 underline text-slate-500 hover:text-slate-800 font-normal"
            >
              Bỏ chọn
            </button>
          </div>
        )}
      </div>

      {/* Content */}
      {loading ? (
        <div className="bg-white border border-slate-200 rounded-xl p-10 text-center text-xs text-slate-500">
          Đang tải dữ liệu...
        </div>
      ) : links.length === 0 ? (
        <div className="bg-white border border-slate-200 rounded-xl p-12 text-center">
          <p className="text-sm font-medium text-slate-800">
            Chưa có {mode === 'banners' ? 'link banner quảng cáo' : 'backlink / textlink'} nào khớp bộ lọc
          </p>
          <p className="text-xs text-slate-500 mt-1">
            Hãy quét các site trong Danh Sách SEO M5 hoặc thay đổi điều kiện lọc ở trên.
          </p>
        </div>
      ) : viewMode === 'table' ? (
        <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50/70 text-xs font-medium text-slate-500">
                  <th className="py-2.5 pl-4 pr-2 w-8">
                    <input
                      type="checkbox"
                      aria-label="Chọn tất cả liên kết"
                      checked={allSelected}
                      onChange={toggleSelectAll}
                      className="rounded border-slate-300 text-teal-700 focus:ring-teal-600"
                    />
                  </th>
                  {mode === 'banners' && <th className="py-2.5 px-3 w-28">Banner</th>}
                  <th className="py-2.5 px-3">Site nguồn</th>
                  <th className="py-2.5 px-3">Brand / Anchor</th>
                  <th className="py-2.5 px-3">Link đích</th>
                  <th className="py-2.5 px-3">Redirect (Tự động)</th>
                  <th className="py-2.5 px-3">{mode === 'backlinks' ? 'QC status' : 'Kết quả M5'}</th>
                  <th className="py-2.5 px-3">Loại · Vị trí</th>
                  <th className="py-2.5 px-3">SEO</th>
                  <th className="py-2.5 px-4 text-right">Thao tác</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 text-xs">
                {links.map((item) => {
                  const safeTarget = safeHttpUrl(item.target_url);
                  return (
                    <tr
                      key={item.id}
                      className={`transition-colors ${
                        selectedIds.has(item.id) ? 'bg-teal-50/40' : 'hover:bg-slate-50/80'
                      }`}
                    >
                      <td className="py-3 pl-4 pr-2 align-top">
                        <input
                          type="checkbox"
                          aria-label={`Chọn liên kết ${item.target_domain}`}
                          checked={selectedIds.has(item.id)}
                          onChange={() => toggleSelectOne(item.id)}
                          className="mt-0.5 rounded border-slate-300 text-teal-700 focus:ring-teal-600"
                        />
                      </td>
                      {mode === 'banners' && (
                        <td className="py-2.5 px-3 align-top">
                          <BannerThumb
                            imageUrl={item.image_url}
                            alt={item.image_alt || item.anchor_text}
                            brandName={item.brand_name}
                            className="w-24 h-12"
                          />
                        </td>
                      )}
                      <td className="py-3 px-3 whitespace-nowrap align-top">
                        <div className="font-mono font-medium text-slate-800">{item.site_domain}</div>
                        <div className="text-[11px] text-slate-400 tabular-nums">
                          {formatShortDateTime(item.created_at)}
                        </div>
                      </td>
                      <td className="py-3 px-3 max-w-[180px] align-top">
                        <div className="font-medium text-slate-900 truncate">
                          {item.brand_name || '—'}
                        </div>
                        <div className="text-[11px] text-slate-500 truncate" title={item.anchor_text}>
                          {item.anchor_text || '(không có anchor)'}
                        </div>
                      </td>
                      <td className="py-3 px-3 max-w-[230px] align-top">
                        {safeTarget ? (
                          <a
                            href={safeTarget}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="font-mono text-teal-800 hover:underline flex items-center gap-1 truncate"
                            title={item.target_url}
                          >
                            <span className="truncate">{item.target_url}</span>
                            <ExternalLink className="w-3 h-3 shrink-0" />
                          </a>
                        ) : (
                          <span className="font-mono text-slate-600 truncate block">{item.target_url}</span>
                        )}
                        <div className="text-[11px] font-mono text-slate-400 truncate mt-0.5">
                          {item.target_domain}
                        </div>
                      </td>
                      <td className="py-3 px-3 align-top">{renderInlineRedirect(item)}</td>
                      <td className="py-3 px-3 whitespace-nowrap align-top">
                        {renderM5Badge(item.internal_check_status)}
                      </td>
                      <td className="py-3 px-3 whitespace-nowrap text-slate-600 align-top">
                        <div>{CATEGORY_LABELS[item.category]}</div>
                        <div className="text-[11px] text-slate-400">{PLACEMENT_LABELS[item.placement]}</div>
                      </td>
                      <td className="py-3 px-3 whitespace-nowrap align-top">
                        <span
                          className={
                            item.link_type === 'dofollow'
                              ? 'text-emerald-700 font-medium'
                              : 'text-slate-600'
                          }
                        >
                          {LINK_TYPE_LABELS[item.link_type]}
                        </span>
                      </td>
                      <td className="py-3 px-4 text-right whitespace-nowrap align-top">
                        <div className="inline-flex items-center gap-1">
                          <button
                            type="button"
                            disabled={tracingLinkIds.has(item.id)}
                            onClick={() => void handleTraceOne(item, true)}
                            className="p-1.5 text-teal-700 hover:bg-teal-50 disabled:opacity-50 rounded-md"
                            title="Kiểm tra lại redirect & M5"
                            aria-label="Redirect"
                          >
                            {tracingLinkIds.has(item.id) ? (
                              <Loader2 className="w-3.5 h-3.5 animate-spin" />
                            ) : (
                              <GitBranch className="w-3.5 h-3.5" />
                            )}
                          </button>
                          <button
                            type="button"
                            onClick={() => openEditor(item)}
                            className="p-1.5 text-slate-500 hover:text-slate-900 hover:bg-slate-100 rounded-md"
                            aria-label="Sửa"
                          >
                            <Pencil className="w-3.5 h-3.5" />
                          </button>
                          <button
                            type="button"
                            onClick={() => handleDeleteLink(item.id)}
                            className="p-1.5 text-slate-400 hover:text-red-700 hover:bg-red-50 rounded-md"
                            aria-label="Xóa"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">
          {links.map((item) => {
            const safeTarget = safeHttpUrl(item.target_url);
            return (
              <article
                key={item.id}
                className={`bg-white border rounded-xl p-4 flex flex-col gap-3 transition-colors ${
                  selectedIds.has(item.id) ? 'border-teal-400 bg-teal-50/20' : 'border-slate-200 hover:border-slate-300'
                }`}
              >
                <div className="flex items-start justify-between gap-2">
                  <label className="inline-flex items-center gap-2 text-xs font-medium text-slate-600 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={selectedIds.has(item.id)}
                      onChange={() => toggleSelectOne(item.id)}
                      className="rounded border-slate-300 text-teal-700 focus:ring-teal-600"
                    />
                    <span className="font-mono text-slate-700">{item.site_domain}</span>
                  </label>
                  {renderM5Badge(item.internal_check_status)}
                </div>
                <BannerThumb
                  imageUrl={item.image_url}
                  alt={item.image_alt || item.anchor_text}
                  brandName={item.brand_name}
                  className="w-full h-28"
                />
                <div className="min-w-0 flex-1 space-y-1.5">
                  <div className="flex items-start justify-between gap-2">
                    <h4 className="text-sm font-semibold text-slate-900 truncate">
                      {item.brand_name || item.target_domain}
                    </h4>
                    <span className="text-[11px] text-slate-500 whitespace-nowrap shrink-0">
                      {PLACEMENT_LABELS[item.placement]}
                    </span>
                  </div>
                  <div className="text-[11px] text-slate-500 flex flex-wrap items-center gap-x-1.5 gap-y-0.5">
                    <span>{CATEGORY_LABELS[item.category]}</span>
                    <span aria-hidden="true">·</span>
                    <span>{LINK_TYPE_LABELS[item.link_type]}</span>
                    {item.image_size && (
                      <>
                        <span aria-hidden="true">·</span>
                        <span className="font-mono tabular-nums">{item.image_size}</span>
                      </>
                    )}
                  </div>
                  <div className="text-xs font-mono text-teal-800 truncate flex items-center gap-1 pt-0.5">
                    {safeTarget ? (
                      <a
                        href={safeTarget}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="truncate hover:underline flex items-center gap-1"
                        title={item.target_url}
                      >
                        <span className="truncate">{item.target_url}</span>
                        <ExternalLink className="w-3 h-3 shrink-0" />
                      </a>
                    ) : (
                      <span className="truncate">{item.target_url}</span>
                    )}
                  </div>
                  <div className="pt-1">{renderInlineRedirect(item)}</div>
                </div>
                <div className="pt-2.5 border-t border-slate-100 flex items-center justify-between text-[11px]">
                  <span className="text-slate-600">{USER_STATUS_LABELS[item.user_status]}</span>
                  <div className="flex items-center gap-1">
                    <button
                      type="button"
                      disabled={tracingLinkIds.has(item.id)}
                      onClick={() => void handleTraceOne(item, true)}
                      className="p-1.5 text-teal-700 hover:bg-teal-50 disabled:opacity-50 rounded-md"
                      title="Chi tiết chuỗi redirect"
                    >
                      {tracingLinkIds.has(item.id) ? (
                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      ) : (
                        <GitBranch className="w-3.5 h-3.5" />
                      )}
                    </button>
                    <button
                      type="button"
                      onClick={() => openEditor(item)}
                      className="p-1.5 text-slate-500 hover:text-slate-900 hover:bg-slate-100 rounded-md"
                    >
                      <Pencil className="w-3.5 h-3.5" />
                    </button>
                    <button
                      type="button"
                      onClick={() => handleDeleteLink(item.id)}
                      className="p-1.5 text-slate-400 hover:text-red-700 hover:bg-red-50 rounded-md"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>
              </article>
            );
          })}
        </div>
      )}

      {/* Edit Link Modal */}
      {editing && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/45 p-4"
          role="dialog"
          aria-modal="true"
        >
          <div className="w-full max-w-md bg-white border border-slate-200 rounded-xl shadow-xl overflow-hidden">
            <div className="flex items-center justify-between px-5 py-4 border-b border-slate-200">
              <h3 className="text-sm font-semibold text-slate-900">Chỉnh sửa thông tin liên kết</h3>
              <button
                type="button"
                onClick={() => setEditing(null)}
                className="p-1 text-slate-400 hover:text-slate-700 rounded-md"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <form onSubmit={handleSaveEdit} className="p-5 space-y-4">
              <div className="text-xs font-mono text-slate-500 bg-slate-50 border border-slate-200 rounded-lg p-2.5 break-all">
                {editing.target_url}
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  Tên thương hiệu / Advertiser
                </label>
                <input
                  type="text"
                  value={editBrand}
                  onChange={(e) => setEditBrand(e.target.value)}
                  className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg focus:outline-none focus:border-teal-600"
                />
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">Loại</label>
                  <select
                    value={editCategory}
                    onChange={(e) => setEditCategory(e.target.value)}
                    className="w-full px-3 py-2 text-xs border border-slate-200 rounded-lg bg-white"
                  >
                    {Object.entries(CATEGORY_LABELS).map(([k, label]) => (
                      <option key={k} value={k}>
                        {label}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">Vị trí</label>
                  <select
                    value={editPlacement}
                    onChange={(e) => setEditPlacement(e.target.value)}
                    className="w-full px-3 py-2 text-xs border border-slate-200 rounded-lg bg-white"
                  >
                    {Object.entries(PLACEMENT_LABELS).map(([k, label]) => (
                      <option key={k} value={k}>
                        {label}
                      </option>
                    ))}
                  </select>
                </div>
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Trạng thái theo dõi</label>
                <select
                  value={editStatus}
                  onChange={(e) => setEditStatus(e.target.value)}
                  className="w-full px-3 py-2 text-xs border border-slate-200 rounded-lg bg-white"
                >
                  {Object.entries(USER_STATUS_LABELS).map(([k, label]) => (
                    <option key={k} value={k}>
                      {label}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Ghi chú nội bộ</label>
                <textarea
                  value={editNote}
                  onChange={(e) => setEditNote(e.target.value)}
                  rows={2}
                  placeholder="Ví dụ: HĐ treo đến 30/06, liên hệ Telegram..."
                  className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg focus:outline-none focus:border-teal-600"
                />
              </div>
              <div className="flex justify-end gap-2 pt-2 border-t border-slate-100">
                <button
                  type="button"
                  onClick={() => setEditing(null)}
                  className="px-4 py-2 text-xs font-medium text-slate-600 hover:bg-slate-100 rounded-lg"
                >
                  Hủy
                </button>
                <button
                  type="submit"
                  disabled={saving}
                  className="px-4 py-2 text-xs font-medium text-white bg-teal-700 hover:bg-teal-800 rounded-lg disabled:opacity-50"
                >
                  {saving ? 'Đang lưu...' : 'Lưu thay đổi'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Redirect Chain Modal */}
      {redirectModalLink && (
        <RedirectModal
          link={links.find((l) => l.id === redirectModalLink.id) || redirectModalLink}
          tracing={tracingLinkIds.has(redirectModalLink.id)}
          onRetrace={(item) => handleTraceOne(item, true)}
          onClose={() => setRedirectModalLink(null)}
        />
      )}
    </div>
  );
}

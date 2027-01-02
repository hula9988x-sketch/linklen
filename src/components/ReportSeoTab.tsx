import {
  AlertTriangle,
  ArrowRight,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Copy,
  Download,
  ExternalLink,
  FileBarChart2,
  GitBranch,
  Image as ImageIcon,
  Link2,
  Loader2,
  RefreshCw,
  Search,
  ShieldAlert,
} from 'lucide-react';
import { Fragment, useCallback, useEffect, useMemo, useState } from 'react';
import { api, fetchBlobWithAuth } from '../api.ts';
import {
  CATEGORY_LABELS,
  LINK_TYPE_LABELS,
  M5_MATCH_LABELS,
  PLACEMENT_LABELS,
  safeHttpUrl,
  type AuthUser,
  type ExtractedLinkRecord,
  type QcStatus,
  type RedirectHop,
  type SeoReportLinkItem,
  type SeoReportResponse,
  type SeoReportSiteItem,
} from '../types.ts';
import { copyLinesToClipboard } from '../utils/clipboard.ts';
import { RedirectModal } from './RedirectModal.tsx';

type ViewMode = 'sites' | 'links';
type IssueFilter = 'all' | 'redirect_ge2' | 'm5_fail' | 'both';
type CategoryFilter = 'all' | 'banner' | 'backlink' | 'textlink' | 'affiliate';
type QcFilter = 'all' | 'fail' | 'pending' | 'check';

const PAGE_SIZE = 100;

interface ReportSeoTabProps {
  refreshSignal: number;
  userRole: AuthUser['role'];
  onSiteQcUpdated?: () => void;
  onViewLinksForSite: (siteId: number, mode: 'banners' | 'backlinks') => void;
  onNotify: (msg: string, type?: 'success' | 'error') => void;
}

function parseRedirectHops(raw: string | null | undefined): RedirectHop[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function hopKindTag(hop: RedirectHop): string {
  if (hop.kind === 'http') return hop.status ? `HTTP ${hop.status}` : 'HTTP';
  if (hop.kind === 'meta') return 'META';
  if (hop.kind === 'js') return 'JS';
  if (hop.kind === 'final') return hop.status ? `Đích ${hop.status}` : 'Đích';
  if (hop.kind === 'error') return 'Lỗi';
  return 'Bắt đầu';
}

function hopTagClass(hop: RedirectHop): string {
  if (hop.kind === 'error') return 'bg-red-50 text-red-700 border-red-200';
  if (hop.kind === 'final') return 'bg-emerald-50 text-emerald-700 border-emerald-200';
  if (hop.kind === 'http' || hop.kind === 'meta' || hop.kind === 'js') {
    return 'bg-amber-50 text-amber-800 border-amber-200';
  }
  return 'bg-slate-100 text-slate-600 border-slate-200';
}

function toExtractedLinkAdapter(item: SeoReportLinkItem): ExtractedLinkRecord {
  return {
    id: item.id,
    scan_id: 0,
    site_id: item.site_id,
    site_domain: item.site_domain,
    site_name: item.site_name,
    category: item.category,
    target_url: item.target_url,
    target_domain: item.target_domain,
    anchor_text: item.anchor_text,
    brand_name: item.brand_name,
    placement: item.placement,
    image_url: item.image_url,
    image_alt: '',
    image_size: null,
    link_type: item.link_type,
    rel_attr: '',
    is_latest: 1,
    is_external: 1,
    is_ad: item.category === 'banner' || item.category === 'iframe_ad' ? 1 : 0,
    confidence: 1,
    ai_note: '',
    user_status: item.user_status,
    user_note: '',
    created_at: item.created_at,
    redirect_count: item.redirect_count,
    final_url: item.final_url,
    final_domain: item.final_domain,
    redirect_chain_json: item.redirect_chain_json,
    internal_check_status: item.internal_check_status,
  };
}

function RedirectChainInline({
  link,
  onOpenModal,
}: {
  link: SeoReportLinkItem;
  onOpenModal: (link: SeoReportLinkItem) => void;
}) {
  const hops = useMemo(() => parseRedirectHops(link.redirect_chain_json), [link.redirect_chain_json]);
  const safeTarget = safeHttpUrl(link.target_url);

  if (hops.length === 0) {
    return (
      <div className="space-y-1 max-w-[360px]">
        <div className="flex items-center gap-1.5 font-mono text-[11px]">
          {safeTarget ? (
            <a
              href={safeTarget}
              target="_blank"
              rel="noopener noreferrer"
              className="text-teal-800 hover:underline truncate"
              title={link.target_url}
            >
              {link.target_url}
            </a>
          ) : (
            <span className="text-slate-700 truncate">{link.target_url}</span>
          )}
        </div>
        <div className="flex items-center gap-1 text-[11px] font-mono text-slate-500">
          <ArrowRight className="w-3 h-3 shrink-0 text-slate-400" />
          <span className="truncate">{link.final_domain || link.target_domain || '—'}</span>
          <span className="text-slate-400 font-sans ml-1">(chưa có chi tiết bước)</span>
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-1 max-w-[420px]">
      {hops.map((hop, idx) => {
        const safeHopUrl = safeHttpUrl(hop.url);
        return (
          <div key={`${hop.step}-${idx}`} className="flex items-start gap-1.5 text-[11px] leading-snug">
            <span
              className={`shrink-0 inline-flex items-center px-1.5 py-0.5 rounded border text-[10px] font-mono font-semibold whitespace-nowrap ${hopTagClass(
                hop
              )}`}
            >
              {idx + 1}. {hopKindTag(hop)}
            </span>
            <div className="min-w-0 flex-1">
              {safeHopUrl ? (
                <a
                  href={safeHopUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="font-mono text-slate-700 hover:text-teal-800 hover:underline break-all line-clamp-1"
                  title={hop.url}
                >
                  {hop.url}
                </a>
              ) : (
                <span className="font-mono text-slate-700 break-all line-clamp-1" title={hop.url}>
                  {hop.url || hop.domain || '—'}
                </span>
              )}
              {hop.error && (
                <div className="text-[10px] text-red-600 font-medium break-words">{hop.error}</div>
              )}
            </div>
          </div>
        );
      })}
      <button
        type="button"
        onClick={() => onOpenModal(link)}
        className="inline-flex items-center gap-1 text-[10px] text-teal-700 hover:text-teal-900 hover:underline pt-0.5 font-medium"
      >
        <GitBranch className="w-3 h-3" />
        Mở đầy đủ / Kiểm tra lại
      </button>
    </div>
  );
}

function QcFpButtons({
  qcStatus,
  domain,
  disabled,
  updating,
  onSet,
}: {
  qcStatus: QcStatus;
  domain: string;
  disabled: boolean;
  updating: boolean;
  onSet: (next: 'fail' | 'pass') => void;
}) {
  return (
    <div className="space-y-1">
      <div className="inline-flex rounded-md border border-slate-200 bg-slate-50 p-0.5 gap-0.5">
        <button
          type="button"
          disabled={disabled || updating}
          onClick={() => onSet('fail')}
          title={`Đánh dấu F (Fail / Lỗi) cho ${domain}`}
          className={`px-2.5 py-1 text-[11px] font-bold rounded transition-colors disabled:opacity-50 ${
            qcStatus === 'fail'
              ? 'bg-red-600 text-white shadow-sm'
              : 'text-red-700 hover:bg-red-50'
          }`}
        >
          F
        </button>
        <button
          type="button"
          disabled={disabled || updating}
          onClick={() => onSet('pass')}
          title={`Đánh dấu P (Pass) — gỡ ${domain} khỏi Report SEO về Danh Sách SEO M5`}
          className={`px-2.5 py-1 text-[11px] font-bold rounded transition-colors disabled:opacity-50 ${
            qcStatus === 'pass'
              ? 'bg-emerald-600 text-white shadow-sm'
              : 'text-emerald-700 hover:bg-emerald-50'
          }`}
        >
          {updating ? <Loader2 className="w-3 h-3 animate-spin" /> : 'P'}
        </button>
      </div>
      <div className="text-[10px] text-slate-500">
        {qcStatus === 'fail'
          ? 'Đang: Fail (F)'
          : qcStatus === 'check'
            ? 'Cần kiểm tra'
            : 'Chưa QC'}
      </div>
    </div>
  );
}

export function ReportSeoTab({
  refreshSignal,
  userRole,
  onSiteQcUpdated,
  onViewLinksForSite,
  onNotify,
}: ReportSeoTabProps) {
  const canEdit = userRole === 'admin' || userRole === 'editor';

  const [viewMode, setViewMode] = useState<ViewMode>('sites');
  const [issueFilter, setIssueFilter] = useState<IssueFilter>('all');
  const [categoryFilter, setCategoryFilter] = useState<CategoryFilter>('all');
  const [brandFilter, setBrandFilter] = useState<string>('all');
  const [picFilter, setPicFilter] = useState<string>('all');
  const [qcFilter, setQcFilter] = useState<QcFilter>('all');
  const [searchInput, setSearchInput] = useState('');
  const [debouncedQuery, setDebouncedQuery] = useState('');

  const [report, setReport] = useState<SeoReportResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [exportingMode, setExportingMode] = useState<'none' | 'filter' | 'selected'>('none');
  const [updatingQcSiteId, setUpdatingQcSiteId] = useState<number | null>(null);

  const [expandedSiteIds, setExpandedSiteIds] = useState<Set<number>>(new Set());
  const [selectedSiteIds, setSelectedSiteIds] = useState<Set<number>>(new Set());
  const [selectedLinkIds, setSelectedLinkIds] = useState<Set<number>>(new Set());

  const [sitesPage, setSitesPage] = useState(1);
  const [linksPage, setLinksPage] = useState(1);

  const [activeRedirectLink, setActiveRedirectLink] = useState<SeoReportLinkItem | null>(null);
  const [tracingRedirect, setTracingRedirect] = useState(false);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      setDebouncedQuery(searchInput.trim());
    }, 280);
    return () => window.clearTimeout(timer);
  }, [searchInput]);

  const loadReport = useCallback(async () => {
    setLoading(true);
    try {
      const data = await api.getSeoReport({
        issue: issueFilter,
        category: categoryFilter,
        brand: brandFilter,
        pic: picFilter,
        qc_status: qcFilter,
        q: debouncedQuery,
      });
      setReport(data);
      setSitesPage(1);
      setLinksPage(1);
      setSelectedSiteIds((prev) => {
        if (prev.size === 0) return prev;
        const valid = new Set(data.sites.map((s) => s.site_id));
        return new Set([...prev].filter((id) => valid.has(id)));
      });
      setSelectedLinkIds((prev) => {
        if (prev.size === 0) return prev;
        const valid = new Set(data.links.map((l) => l.id));
        return new Set([...prev].filter((id) => valid.has(id)));
      });
      setActiveRedirectLink((prev) => {
        if (!prev) return null;
        return data.links.find((l) => l.id === prev.id) || null;
      });
    } catch (err) {
      onNotify(
        err instanceof Error ? err.message : 'Không thể tải báo cáo SEO',
        'error'
      );
    } finally {
      setLoading(false);
    }
  }, [brandFilter, categoryFilter, debouncedQuery, issueFilter, onNotify, picFilter, qcFilter]);

  useEffect(() => {
    void loadReport();
  }, [loadReport, refreshSignal]);

  const sites = report?.sites || [];
  const links = report?.links || [];
  const summary = report?.summary || {
    totalSites: 0,
    totalFlaggedLinks: 0,
    redirectGe2Sites: 0,
    m5FailSites: 0,
    bothSites: 0,
    bannerIssues: 0,
    backlinkIssues: 0,
    textlinkIssues: 0,
    affiliateIssues: 0,
    uniqueBadTargetDomains: 0,
  };

  const totalSitePages = Math.max(1, Math.ceil(sites.length / PAGE_SIZE));
  const safeSitesPage = Math.min(sitesPage, totalSitePages);
  const pagedSites = useMemo(() => {
    const start = (safeSitesPage - 1) * PAGE_SIZE;
    return sites.slice(start, start + PAGE_SIZE);
  }, [safeSitesPage, sites]);

  const totalLinkPages = Math.max(1, Math.ceil(links.length / PAGE_SIZE));
  const safeLinksPage = Math.min(linksPage, totalLinkPages);
  const pagedLinks = useMemo(() => {
    const start = (safeLinksPage - 1) * PAGE_SIZE;
    return links.slice(start, start + PAGE_SIZE);
  }, [links, safeLinksPage]);

  const allPagedSitesSelected =
    pagedSites.length > 0 && pagedSites.every((s) => selectedSiteIds.has(s.site_id));
  const allPagedLinksSelected =
    pagedLinks.length > 0 && pagedLinks.every((l) => selectedLinkIds.has(l.id));
  const allPagedSitesExpanded =
    pagedSites.length > 0 && pagedSites.every((s) => expandedSiteIds.has(s.site_id));

  const toggleExpandSite = (siteId: number) => {
    setExpandedSiteIds((prev) => {
      const next = new Set(prev);
      if (next.has(siteId)) next.delete(siteId);
      else next.add(siteId);
      return next;
    });
  };

  const toggleExpandAllPagedSites = () => {
    setExpandedSiteIds((prev) => {
      const next = new Set(prev);
      if (allPagedSitesExpanded) {
        for (const s of pagedSites) next.delete(s.site_id);
      } else {
        for (const s of pagedSites) next.add(s.site_id);
      }
      return next;
    });
  };

  const toggleSelectSite = (siteId: number) => {
    setSelectedSiteIds((prev) => {
      const next = new Set(prev);
      if (next.has(siteId)) next.delete(siteId);
      else next.add(siteId);
      return next;
    });
  };

  const toggleSelectAllPagedSites = () => {
    setSelectedSiteIds((prev) => {
      const next = new Set(prev);
      if (allPagedSitesSelected) {
        for (const s of pagedSites) next.delete(s.site_id);
      } else {
        for (const s of pagedSites) next.add(s.site_id);
      }
      return next;
    });
  };

  const toggleSelectLink = (linkId: number) => {
    setSelectedLinkIds((prev) => {
      const next = new Set(prev);
      if (next.has(linkId)) next.delete(linkId);
      else next.add(linkId);
      return next;
    });
  };

  const toggleSelectAllPagedLinks = () => {
    setSelectedLinkIds((prev) => {
      const next = new Set(prev);
      if (allPagedLinksSelected) {
        for (const l of pagedLinks) next.delete(l.id);
      } else {
        for (const l of pagedLinks) next.add(l.id);
      }
      return next;
    });
  };

  const handleSetSiteQc = async (siteId: number, domain: string, nextStatus: 'fail' | 'pass') => {
    if (!canEdit) return;
    setUpdatingQcSiteId(siteId);
    try {
      await api.updateSiteQc(siteId, { qc_status: nextStatus });
      if (nextStatus === 'pass') {
        onNotify(
          `Đã đánh dấu P cho ${domain} — đã gỡ khỏi Report SEO về Danh Sách SEO M5 để check.`,
          'success'
        );
      } else {
        onNotify(`Đã đánh dấu F (Fail) cho ${domain}.`, 'success');
      }
      onSiteQcUpdated?.();
      await loadReport();
    } catch (err) {
      onNotify(
        err instanceof Error ? err.message : 'Không thể cập nhật QC status',
        'error'
      );
    } finally {
      setUpdatingQcSiteId(null);
    }
  };

  const handleCopyDomains = async () => {
    let domains: string[] = [];
    if (viewMode === 'sites') {
      const source =
        selectedSiteIds.size > 0
          ? sites.filter((s) => selectedSiteIds.has(s.site_id))
          : sites;
      domains = source.map((s) => s.domain);
    } else {
      const source =
        selectedLinkIds.size > 0
          ? links.filter((l) => selectedLinkIds.has(l.id))
          : links;
      domains = source.map((l) => l.site_domain);
    }
    const result = await copyLinesToClipboard(domains, { dedupe: true });
    if (result.ok) {
      onNotify(`Đã sao chép ${result.count} domain`, 'success');
    } else {
      onNotify('Không có domain để sao chép', 'error');
    }
  };

  const handleCopyLinks = async () => {
    let urls: string[] = [];
    if (viewMode === 'sites') {
      const source =
        selectedSiteIds.size > 0
          ? sites.filter((s) => selectedSiteIds.has(s.site_id))
          : sites;
      urls = source.flatMap((s) => s.links.map((l) => l.target_url));
    } else {
      const source =
        selectedLinkIds.size > 0
          ? links.filter((l) => selectedLinkIds.has(l.id))
          : links;
      urls = source.map((l) => l.target_url);
    }
    const result = await copyLinesToClipboard(urls, { dedupe: true });
    if (result.ok) {
      onNotify(`Đã sao chép ${result.count} link đích`, 'success');
    } else {
      onNotify('Không có link để sao chép', 'error');
    }
  };

  const handleExportCsv = async (exportOnlySelected: boolean) => {
    setExportingMode(exportOnlySelected ? 'selected' : 'filter');
    try {
      const qs = new URLSearchParams();
      if (issueFilter !== 'all') qs.set('issue', issueFilter);
      if (categoryFilter !== 'all') qs.set('category', categoryFilter);
      if (brandFilter !== 'all') qs.set('brand', brandFilter);
      if (picFilter !== 'all') qs.set('pic', picFilter);
      if (qcFilter !== 'all') qs.set('qc_status', qcFilter);
      if (debouncedQuery) qs.set('q', debouncedQuery);

      if (exportOnlySelected) {
        if (viewMode === 'sites' && selectedSiteIds.size > 0) {
          qs.set('site_ids', Array.from(selectedSiteIds).join(','));
        } else if (viewMode === 'links' && selectedLinkIds.size > 0) {
          qs.set('link_ids', Array.from(selectedLinkIds).join(','));
        }
      }

      const query = qs.toString();
      const blob = await fetchBlobWithAuth(
        `/api/export/report-seo-csv${query ? `?${query}` : ''}`
      );
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      const suffix = exportOnlySelected ? 'selected' : 'filtered';
      a.download = `linklens-report-seo-${suffix}-${new Date().toISOString().slice(0, 10)}.csv`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
      onNotify(
        exportOnlySelected
          ? 'Đã xuất file CSV cho các mục đã chọn'
          : 'Đã xuất file CSV theo bộ lọc hiện tại',
        'success'
      );
    } catch (err) {
      onNotify(
        err instanceof Error ? err.message : 'Xuất CSV thất bại',
        'error'
      );
    } finally {
      setExportingMode('none');
    }
  };

  const handleRetrace = async (link: ExtractedLinkRecord) => {
    setTracingRedirect(true);
    try {
      await api.traceLinkRedirects(link.id);
      await loadReport();
      onNotify('Đã kiểm tra lại chuỗi redirect', 'success');
    } catch (err) {
      onNotify(
        err instanceof Error ? err.message : 'Không thể kiểm tra lại redirect',
        'error'
      );
    } finally {
      setTracingRedirect(false);
    }
  };

  const selectedCount = viewMode === 'sites' ? selectedSiteIds.size : selectedLinkIds.size;

  const copyDomainCount = useMemo(() => {
    if (viewMode === 'sites') {
      if (selectedSiteIds.size > 0) return selectedSiteIds.size;
      return sites.length;
    }
    const source =
      selectedLinkIds.size > 0
        ? links.filter((l) => selectedLinkIds.has(l.id))
        : links;
    return new Set(source.map((l) => l.site_domain)).size;
  }, [links, selectedLinkIds, selectedSiteIds, sites, viewMode]);

  const copyLinkCount = useMemo(() => {
    if (viewMode === 'sites') {
      const source =
        selectedSiteIds.size > 0
          ? sites.filter((s) => selectedSiteIds.has(s.site_id))
          : sites;
      return new Set(source.flatMap((s) => s.links.map((l) => l.target_url))).size;
    }
    const source =
      selectedLinkIds.size > 0
        ? links.filter((l) => selectedLinkIds.has(l.id))
        : links;
    return new Set(source.map((l) => l.target_url)).size;
  }, [links, selectedLinkIds, selectedSiteIds, sites, viewMode]);

  const activeFiltersCount =
    (issueFilter !== 'all' ? 1 : 0) +
    (categoryFilter !== 'all' ? 1 : 0) +
    (brandFilter !== 'all' ? 1 : 0) +
    (picFilter !== 'all' ? 1 : 0) +
    (qcFilter !== 'all' ? 1 : 0) +
    (debouncedQuery ? 1 : 0);

  const resetFilters = () => {
    setIssueFilter('all');
    setCategoryFilter('all');
    setBrandFilter('all');
    setPicFilter('all');
    setQcFilter('all');
    setSearchInput('');
    setDebouncedQuery('');
  };

  return (
    <div className="space-y-4">
      {/* KPI strip */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
        <button
          type="button"
          onClick={() => setIssueFilter('all')}
          className={`text-left bg-white border rounded-xl p-4 transition-colors ${
            issueFilter === 'all'
              ? 'border-teal-600 ring-1 ring-teal-600/20'
              : 'border-slate-200 hover:border-slate-300'
          }`}
        >
          <div className="flex items-center justify-between text-xs text-slate-500">
            <span>Domain đang xử lý</span>
            <FileBarChart2 className="w-4 h-4 text-teal-700" />
          </div>
          <div className="mt-1.5 text-2xl font-bold text-slate-900 font-mono tabular-nums">
            {summary.totalSites.toLocaleString('vi-VN')}
          </div>
          <div className="mt-1 text-[11px] text-slate-500 tabular-nums">
            {summary.totalFlaggedLinks.toLocaleString('vi-VN')} link lỗi ·{' '}
            {summary.uniqueBadTargetDomains.toLocaleString('vi-VN')} domain đích
          </div>
        </button>

        <button
          type="button"
          onClick={() => setIssueFilter('redirect_ge2')}
          className={`text-left bg-white border rounded-xl p-4 transition-colors ${
            issueFilter === 'redirect_ge2'
              ? 'border-amber-600 ring-1 ring-amber-600/20'
              : 'border-slate-200 hover:border-slate-300'
          }`}
        >
          <div className="flex items-center justify-between text-xs text-slate-500">
            <span>Redirect ≥ 2 lần</span>
            <GitBranch className="w-4 h-4 text-amber-600" />
          </div>
          <div className="mt-1.5 text-2xl font-bold text-amber-700 font-mono tabular-nums">
            {summary.redirectGe2Sites.toLocaleString('vi-VN')}
          </div>
          <div className="mt-1 text-[11px] text-slate-500 tabular-nums">
            Banner: {summary.bannerIssues} · Backlink: {summary.backlinkIssues}
          </div>
        </button>

        <button
          type="button"
          onClick={() => setIssueFilter('m5_fail')}
          className={`text-left bg-white border rounded-xl p-4 transition-colors ${
            issueFilter === 'm5_fail'
              ? 'border-red-600 ring-1 ring-red-600/20'
              : 'border-slate-200 hover:border-slate-300'
          }`}
        >
          <div className="flex items-center justify-between text-xs text-slate-500">
            <span>Sai M5-check</span>
            <ShieldAlert className="w-4 h-4 text-red-600" />
          </div>
          <div className="mt-1.5 text-2xl font-bold text-red-700 font-mono tabular-nums">
            {summary.m5FailSites.toLocaleString('vi-VN')}
          </div>
          <div className="mt-1 text-[11px] text-slate-500 tabular-nums">
            Textlink: {summary.textlinkIssues} · Affiliate: {summary.affiliateIssues}
          </div>
        </button>

        <button
          type="button"
          onClick={() => setIssueFilter('both')}
          className={`text-left bg-white border rounded-xl p-4 transition-colors ${
            issueFilter === 'both'
              ? 'border-rose-700 ring-1 ring-rose-700/20'
              : 'border-slate-200 hover:border-slate-300'
          }`}
        >
          <div className="flex items-center justify-between text-xs text-slate-500">
            <span>Cả 2 lỗi</span>
            <AlertTriangle className="w-4 h-4 text-rose-700" />
          </div>
          <div className="mt-1.5 text-2xl font-bold text-rose-800 font-mono tabular-nums">
            {summary.bothSites.toLocaleString('vi-VN')}
          </div>
          <div className="mt-1 text-[11px] text-slate-500">
            Đánh dấu P để chuyển về Danh Sách SEO M5
          </div>
        </button>
      </div>

      {/* Filter & Actions toolbar */}
      <div className="bg-white border border-slate-200 rounded-xl p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-2">
            <div className="inline-flex rounded-lg border border-slate-200 bg-slate-50 p-0.5">
              <button
                type="button"
                onClick={() => setViewMode('sites')}
                className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors ${
                  viewMode === 'sites'
                    ? 'bg-white text-teal-800 shadow-sm'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                Theo domain ({sites.length})
              </button>
              <button
                type="button"
                onClick={() => setViewMode('links')}
                className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors ${
                  viewMode === 'links'
                    ? 'bg-white text-teal-800 shadow-sm'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                Chi tiết link ({links.length})
              </button>
            </div>

            <div className="flex flex-wrap items-center gap-1">
              {(
                [
                  { id: 'all', label: 'Tất cả lỗi' },
                  { id: 'redirect_ge2', label: 'Redirect ≥ 2' },
                  { id: 'm5_fail', label: 'Sai M5-check' },
                  { id: 'both', label: 'Cả 2 lỗi' },
                ] as const
              ).map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => setIssueFilter(opt.id)}
                  className={`px-2.5 py-1.5 text-xs font-medium rounded-lg border transition-colors ${
                    issueFilter === opt.id
                      ? 'bg-teal-700 text-white border-teal-700'
                      : 'bg-white text-slate-600 border-slate-200 hover:bg-slate-50'
                  }`}
                >
                  {opt.label}
                </button>
              ))}
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {viewMode === 'sites' && pagedSites.length > 0 && (
              <button
                type="button"
                onClick={toggleExpandAllPagedSites}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-200 hover:bg-slate-50 rounded-lg"
              >
                {allPagedSitesExpanded ? (
                  <ChevronDown className="w-3.5 h-3.5" />
                ) : (
                  <ChevronRight className="w-3.5 h-3.5" />
                )}
                {allPagedSitesExpanded ? 'Thu gọn chi tiết' : 'Mở chi tiết redirect'}
              </button>
            )}
            <button
              type="button"
              onClick={() => void loadReport()}
              disabled={loading}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-200 hover:bg-slate-50 rounded-lg disabled:opacity-50"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
              Làm mới
            </button>
            <button
              type="button"
              onClick={() => void handleCopyDomains()}
              disabled={copyDomainCount === 0}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-200 hover:bg-slate-50 rounded-lg disabled:opacity-50"
            >
              <Copy className="w-3.5 h-3.5" />
              Copy domain ({copyDomainCount})
            </button>
            <button
              type="button"
              onClick={() => void handleCopyLinks()}
              disabled={copyLinkCount === 0}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-200 hover:bg-slate-50 rounded-lg disabled:opacity-50"
            >
              <Copy className="w-3.5 h-3.5" />
              Copy link ({copyLinkCount})
            </button>
            {selectedCount > 0 && (
              <button
                type="button"
                onClick={() => void handleExportCsv(true)}
                disabled={exportingMode !== 'none'}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-white bg-teal-700 hover:bg-teal-800 rounded-lg disabled:opacity-50"
              >
                {exportingMode === 'selected' ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <Download className="w-3.5 h-3.5" />
                )}
                Xuất đã chọn ({selectedCount})
              </button>
            )}
            <button
              type="button"
              onClick={() => void handleExportCsv(false)}
              disabled={exportingMode !== 'none' || links.length === 0}
              className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-lg disabled:opacity-50 ${
                selectedCount > 0
                  ? 'text-teal-800 bg-teal-50 border border-teal-200 hover:bg-teal-100'
                  : 'text-white bg-teal-700 hover:bg-teal-800'
              }`}
            >
              {exportingMode === 'filter' ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <Download className="w-3.5 h-3.5" />
              )}
              {selectedCount > 0 ? 'Xuất theo lọc' : 'Xuất CSV (theo lọc)'}
            </button>
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-6 gap-2">
          <div className="relative lg:col-span-2">
            <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="text"
              value={searchInput}
              onChange={(e) => setSearchInput(e.target.value)}
              placeholder="Tìm domain, brand, PIC, link đích, chuỗi redirect..."
              className="w-full pl-9 pr-3 py-1.5 text-xs border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-teal-500/30 focus:border-teal-600"
            />
          </div>

          <select
            value={categoryFilter}
            onChange={(e) => setCategoryFilter(e.target.value as CategoryFilter)}
            className="px-2.5 py-1.5 text-xs border border-slate-200 rounded-lg bg-white text-slate-700 focus:outline-none focus:ring-2 focus:ring-teal-500/30"
          >
            <option value="all">Tất cả loại link</option>
            <option value="banner">Banner & QC / Iframe</option>
            <option value="backlink">Backlink</option>
            <option value="textlink">Textlink</option>
            <option value="affiliate">Affiliate</option>
          </select>

          <select
            value={qcFilter}
            onChange={(e) => setQcFilter(e.target.value as QcFilter)}
            className="px-2.5 py-1.5 text-xs border border-slate-200 rounded-lg bg-white text-slate-700 focus:outline-none focus:ring-2 focus:ring-teal-500/30"
          >
            <option value="all">QC: Tất cả (chưa P)</option>
            <option value="fail">QC: Fail (F)</option>
            <option value="pending">QC: Chưa QC</option>
            <option value="check">QC: Cần kiểm tra</option>
          </select>

          <select
            value={brandFilter}
            onChange={(e) => setBrandFilter(e.target.value)}
            className="px-2.5 py-1.5 text-xs border border-slate-200 rounded-lg bg-white text-slate-700 focus:outline-none focus:ring-2 focus:ring-teal-500/30"
          >
            <option value="all">Tất cả Brand</option>
            {(report?.brands || []).map((b) => (
              <option key={b} value={b}>
                {b}
              </option>
            ))}
          </select>

          <select
            value={picFilter}
            onChange={(e) => setPicFilter(e.target.value)}
            className="px-2.5 py-1.5 text-xs border border-slate-200 rounded-lg bg-white text-slate-700 focus:outline-none focus:ring-2 focus:ring-teal-500/30"
          >
            <option value="all">Tất cả PIC</option>
            {(report?.pics || []).map((p) => (
              <option key={p} value={p}>
                {p}
              </option>
            ))}
          </select>
        </div>

        {(activeFiltersCount > 0 || selectedSiteIds.size > 0 || selectedLinkIds.size > 0) && (
          <div className="flex flex-wrap items-center justify-between gap-2 pt-1 text-xs text-slate-600">
            <div className="flex flex-wrap items-center gap-3">
              {viewMode === 'sites' && selectedSiteIds.size > 0 && (
                <span className="font-medium text-teal-800">
                  Đã chọn {selectedSiteIds.size} domain{' '}
                  <button
                    type="button"
                    onClick={() => setSelectedSiteIds(new Set())}
                    className="ml-1 underline text-slate-500 hover:text-slate-800"
                  >
                    Bỏ chọn
                  </button>
                </span>
              )}
              {viewMode === 'links' && selectedLinkIds.size > 0 && (
                <span className="font-medium text-teal-800">
                  Đã chọn {selectedLinkIds.size} link{' '}
                  <button
                    type="button"
                    onClick={() => setSelectedLinkIds(new Set())}
                    className="ml-1 underline text-slate-500 hover:text-slate-800"
                  >
                    Bỏ chọn
                  </button>
                </span>
              )}
            </div>
            {activeFiltersCount > 0 && (
              <button
                type="button"
                onClick={resetFilters}
                className="text-xs text-teal-700 hover:text-teal-900 font-medium hover:underline"
              >
                Xóa bộ lọc ({activeFiltersCount})
              </button>
            )}
          </div>
        )}
      </div>

      {/* Main data table */}
      <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
        {loading && !report ? (
          <div className="py-16 flex flex-col items-center justify-center text-slate-500 gap-2">
            <Loader2 className="w-6 h-6 animate-spin text-teal-700" />
            <span className="text-sm">Đang tổng hợp báo cáo SEO...</span>
          </div>
        ) : viewMode === 'sites' ? (
          <>
            {pagedSites.length === 0 ? (
              <div className="py-16 text-center px-4">
                <FileBarChart2 className="w-10 h-10 text-slate-300 mx-auto mb-2" />
                <div className="text-sm font-medium text-slate-700">
                  Chưa có domain nào khớp điều kiện lỗi
                </div>
                <div className="text-xs text-slate-500 mt-1">
                  Các domain đã đánh dấu <strong>P</strong> được chuyển về <strong>Danh Sách SEO M5</strong> để kiểm tra lại.
                </div>
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse">
                  <thead>
                    <tr className="bg-slate-50 border-b border-slate-200 text-[11px] font-semibold text-slate-600 uppercase tracking-wider">
                      <th className="w-10 px-3 py-3 text-center">
                        <input
                          type="checkbox"
                          checked={allPagedSitesSelected}
                          onChange={toggleSelectAllPagedSites}
                          className="rounded border-slate-300 text-teal-700 focus:ring-teal-500"
                          aria-label="Chọn tất cả domain trang này"
                        />
                      </th>
                      <th className="w-8 px-1 py-3" />
                      <th className="px-3 py-3">Domain / Brand / PIC</th>
                      <th className="px-3 py-3">Lỗi & Tóm tắt redirect</th>
                      <th className="px-3 py-3 text-center">Banner</th>
                      <th className="px-3 py-3 text-center">Backlink</th>
                      <th className="px-3 py-3 text-center">Textlink</th>
                      <th className="px-3 py-3">Domain đích / cuối lỗi</th>
                      <th className="px-3 py-3">QC status (F / P)</th>
                      <th className="px-3 py-3 text-right">Thao tác</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 text-xs">
                    {pagedSites.map((site) => (
                      <SiteReportRow
                        key={site.site_id}
                        site={site}
                        expanded={expandedSiteIds.has(site.site_id)}
                        selected={selectedSiteIds.has(site.site_id)}
                        canEdit={canEdit}
                        updatingQc={updatingQcSiteId === site.site_id}
                        onToggleExpand={() => toggleExpandSite(site.site_id)}
                        onToggleSelect={() => toggleSelectSite(site.site_id)}
                        onSetQc={(next) => void handleSetSiteQc(site.site_id, site.domain, next)}
                        onOpenRedirect={(link) => setActiveRedirectLink(link)}
                        onViewLinks={(mode) => onViewLinksForSite(site.site_id, mode)}
                      />
                    ))}
                  </tbody>
                </table>
              </div>
            )}

            {sites.length > PAGE_SIZE && (
              <PaginationBar
                page={safeSitesPage}
                totalPages={totalSitePages}
                totalItems={sites.length}
                label="domain"
                onPageChange={setSitesPage}
              />
            )}
          </>
        ) : (
          <>
            {pagedLinks.length === 0 ? (
              <div className="py-16 text-center px-4">
                <Link2 className="w-10 h-10 text-slate-300 mx-auto mb-2" />
                <div className="text-sm font-medium text-slate-700">
                  Không có link lỗi khớp bộ lọc
                </div>
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse">
                  <thead>
                    <tr className="bg-slate-50 border-b border-slate-200 text-[11px] font-semibold text-slate-600 uppercase tracking-wider">
                      <th className="w-10 px-3 py-3 text-center">
                        <input
                          type="checkbox"
                          checked={allPagedLinksSelected}
                          onChange={toggleSelectAllPagedLinks}
                          className="rounded border-slate-300 text-teal-700 focus:ring-teal-500"
                          aria-label="Chọn tất cả link trang này"
                        />
                      </th>
                      <th className="px-3 py-3">Site nguồn / Brand / PIC</th>
                      <th className="px-3 py-3">Loại</th>
                      <th className="px-3 py-3">Brand QC / Anchor</th>
                      <th className="px-3 py-3">Chi tiết chuỗi redirect</th>
                      <th className="px-3 py-3 text-center">Số lần</th>
                      <th className="px-3 py-3">M5-check</th>
                      <th className="px-3 py-3">QC status (F / P)</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 text-xs">
                    {pagedLinks.map((link) => {
                      const safeSite = safeHttpUrl(link.site_url);
                      return (
                        <tr key={link.id} className="hover:bg-slate-50/70 align-top">
                          <td className="px-3 py-3 text-center">
                            <input
                              type="checkbox"
                              checked={selectedLinkIds.has(link.id)}
                              onChange={() => toggleSelectLink(link.id)}
                              className="rounded border-slate-300 text-teal-700 focus:ring-teal-500"
                            />
                          </td>
                          <td className="px-3 py-3 min-w-[170px]">
                            <div className="flex items-center gap-1.5">
                              {safeSite ? (
                                <a
                                  href={safeSite}
                                  target="_blank"
                                  rel="noopener noreferrer"
                                  className="font-mono font-semibold text-slate-900 hover:text-teal-700 hover:underline inline-flex items-center gap-1"
                                >
                                  {link.site_domain}
                                  <ExternalLink className="w-3 h-3 text-slate-400" />
                                </a>
                              ) : (
                                <span className="font-mono font-semibold text-slate-900">
                                  {link.site_domain}
                                </span>
                              )}
                            </div>
                            <div className="mt-0.5 text-[11px] text-slate-500 flex flex-wrap gap-x-2 gap-y-0.5">
                              {link.m5_brand && <span>Brand: {link.m5_brand}</span>}
                              {link.m5_pic && <span>PIC: {link.m5_pic}</span>}
                            </div>
                          </td>
                          <td className="px-3 py-3 whitespace-nowrap">
                            <div className="font-medium text-slate-800">
                              {CATEGORY_LABELS[link.category] || link.category}
                            </div>
                            <div className="text-[11px] text-slate-500">
                              {PLACEMENT_LABELS[link.placement] || link.placement} ·{' '}
                              {LINK_TYPE_LABELS[link.link_type] || link.link_type}
                            </div>
                          </td>
                          <td className="px-3 py-3 max-w-[160px]">
                            <div className="font-medium text-slate-800 truncate" title={link.brand_name}>
                              {link.brand_name || '—'}
                            </div>
                            <div className="text-[11px] text-slate-500 truncate" title={link.anchor_text}>
                              {link.anchor_text || '—'}
                            </div>
                          </td>
                          <td className="px-3 py-3 min-w-[290px]">
                            <RedirectChainInline
                              link={link}
                              onOpenModal={(item) => setActiveRedirectLink(item)}
                            />
                          </td>
                          <td className="px-3 py-3 text-center whitespace-nowrap">
                            <button
                              type="button"
                              onClick={() => setActiveRedirectLink(link)}
                              className={`inline-flex items-center gap-1 px-2 py-0.5 rounded font-mono font-semibold tabular-nums border transition-colors ${
                                link.has_redirect_ge2
                                  ? 'bg-amber-50 text-amber-800 border-amber-200 hover:bg-amber-100'
                                  : 'bg-slate-50 text-slate-700 border-slate-200 hover:bg-slate-100'
                              }`}
                            >
                              {link.redirect_count ?? '—'}
                            </button>
                          </td>
                          <td className="px-3 py-3 whitespace-nowrap">
                            <span
                              className={`inline-flex px-2 py-0.5 rounded border text-[11px] font-medium ${
                                link.internal_check_status === 'external'
                                  ? 'bg-red-50 text-red-700 border-red-200'
                                  : link.internal_check_status === 'internal'
                                    ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
                                    : 'bg-slate-50 text-slate-600 border-slate-200'
                              }`}
                            >
                              {M5_MATCH_LABELS[link.internal_check_status] ||
                                link.internal_check_status}
                            </span>
                          </td>
                          <td className="px-3 py-3 whitespace-nowrap">
                            <QcFpButtons
                              qcStatus={link.qc_status}
                              domain={link.site_domain}
                              disabled={!canEdit}
                              updating={updatingQcSiteId === link.site_id}
                              onSet={(next) =>
                                void handleSetSiteQc(link.site_id, link.site_domain, next)
                              }
                            />
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}

            {links.length > PAGE_SIZE && (
              <PaginationBar
                page={safeLinksPage}
                totalPages={totalLinkPages}
                totalItems={links.length}
                label="link"
                onPageChange={setLinksPage}
              />
            )}
          </>
        )}
      </div>

      {activeRedirectLink && (
        <RedirectModal
          link={toExtractedLinkAdapter(activeRedirectLink)}
          tracing={tracingRedirect}
          onRetrace={handleRetrace}
          onClose={() => setActiveRedirectLink(null)}
        />
      )}
    </div>
  );
}

interface SiteReportRowProps {
  site: SeoReportSiteItem;
  expanded: boolean;
  selected: boolean;
  canEdit: boolean;
  updatingQc: boolean;
  onToggleExpand: () => void;
  onToggleSelect: () => void;
  onSetQc: (next: 'fail' | 'pass') => void;
  onOpenRedirect: (link: SeoReportLinkItem) => void;
  onViewLinks: (mode: 'banners' | 'backlinks') => void;
}

function SiteReportRow({
  site,
  expanded,
  selected,
  canEdit,
  updatingQc,
  onToggleExpand,
  onToggleSelect,
  onSetQc,
  onOpenRedirect,
  onViewLinks,
}: SiteReportRowProps) {
  const safeSiteUrl = safeHttpUrl(site.url);
  const shownTargets = site.bad_target_domains.slice(0, 3);
  const extraTargets = Math.max(0, site.bad_target_domains.length - shownTargets.length);

  // Build concise hop domain preview for the highest-redirect link
  const topRedirectSummary = useMemo(() => {
    const sorted = [...site.links].sort(
      (a, b) => Number(b.redirect_count ?? 0) - Number(a.redirect_count ?? 0)
    );
    const best = sorted[0];
    if (!best) return '';
    const hops = parseRedirectHops(best.redirect_chain_json);
    const domains = Array.from(new Set(hops.map((h) => h.domain).filter(Boolean)));
    if (domains.length > 1) return domains.join(' → ');
    return '';
  }, [site.links]);

  return (
    <Fragment>
      <tr className={`hover:bg-slate-50/70 align-top ${expanded ? 'bg-slate-50/60' : ''}`}>
        <td className="px-3 py-3 text-center">
          <input
            type="checkbox"
            checked={selected}
            onChange={onToggleSelect}
            className="rounded border-slate-300 text-teal-700 focus:ring-teal-500"
            aria-label={`Chọn ${site.domain}`}
          />
        </td>
        <td className="px-1 py-3 text-center">
          <button
            type="button"
            onClick={onToggleExpand}
            className="p-1 text-slate-400 hover:text-slate-700 rounded hover:bg-slate-200/60"
            aria-label={expanded ? 'Thu gọn chi tiết link' : 'Mở rộng chi tiết link'}
          >
            {expanded ? (
              <ChevronDown className="w-4 h-4" />
            ) : (
              <ChevronRight className="w-4 h-4" />
            )}
          </button>
        </td>
        <td className="px-3 py-3 min-w-[190px]">
          <div className="flex items-center gap-1.5">
            {safeSiteUrl ? (
              <a
                href={safeSiteUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="font-mono font-semibold text-slate-900 hover:text-teal-700 hover:underline inline-flex items-center gap-1"
              >
                {site.domain}
                <ExternalLink className="w-3 h-3 text-slate-400 shrink-0" />
              </a>
            ) : (
              <span className="font-mono font-semibold text-slate-900">{site.domain}</span>
            )}
          </div>
          <div className="mt-1 text-[11px] text-slate-500 flex flex-wrap gap-x-2 gap-y-0.5">
            <span>Brand: <strong className="text-slate-700 font-medium">{site.m5_brand || '—'}</strong></span>
            <span>PIC: <strong className="text-slate-700 font-medium">{site.m5_pic || '—'}</strong></span>
            {site.m5_status && <span>M5: {site.m5_status}</span>}
          </div>
          {site.qc_note && (
            <div className="mt-1 text-[11px] text-slate-500 line-clamp-1" title={site.qc_note}>
              Ghi chú: {site.qc_note}
            </div>
          )}
        </td>
        <td className="px-3 py-3 max-w-[260px]">
          <div className="flex flex-wrap gap-1">
            {site.redirect_ge2_count > 0 && (
              <button
                type="button"
                onClick={onToggleExpand}
                className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-amber-50 border border-amber-200 text-amber-800 text-[11px] font-medium hover:bg-amber-100 tabular-nums"
              >
                Redirect ≥2: {site.redirect_ge2_count} (max {site.max_redirects})
              </button>
            )}
            {site.m5_fail_count > 0 && (
              <button
                type="button"
                onClick={onToggleExpand}
                className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-red-50 border border-red-200 text-red-700 text-[11px] font-medium hover:bg-red-100 tabular-nums"
              >
                Sai M5: {site.m5_fail_count}
              </button>
            )}
          </div>
          {topRedirectSummary && (
            <button
              type="button"
              onClick={onToggleExpand}
              className="mt-1 block text-left font-mono text-[10px] text-slate-500 hover:text-teal-800 truncate max-w-[250px]"
              title={topRedirectSummary}
            >
              {topRedirectSummary}
            </button>
          )}
        </td>
        <td className="px-3 py-3 text-center font-mono tabular-nums text-slate-800">
          {site.banner_issues > 0 ? site.banner_issues : <span className="text-slate-300">0</span>}
        </td>
        <td className="px-3 py-3 text-center font-mono tabular-nums text-slate-800">
          {site.backlink_issues > 0 ? site.backlink_issues : <span className="text-slate-300">0</span>}
        </td>
        <td className="px-3 py-3 text-center font-mono tabular-nums text-slate-800">
          {site.textlink_issues + site.affiliate_issues > 0 ? (
            <span title={`Textlink: ${site.textlink_issues}, Affiliate: ${site.affiliate_issues}`}>
              {site.textlink_issues + site.affiliate_issues}
            </span>
          ) : (
            <span className="text-slate-300">0</span>
          )}
        </td>
        <td className="px-3 py-3 max-w-[200px]">
          {shownTargets.length === 0 ? (
            <span className="text-slate-400">—</span>
          ) : (
            <div className="space-y-0.5 font-mono text-[11px] text-slate-700">
              {shownTargets.map((d) => (
                <div key={d} className="truncate" title={d}>
                  {d}
                </div>
              ))}
              {extraTargets > 0 && (
                <div className="text-[11px] text-slate-500">+{extraTargets} domain khác</div>
              )}
            </div>
          )}
        </td>
        <td className="px-3 py-3 whitespace-nowrap">
          <QcFpButtons
            qcStatus={site.qc_status}
            domain={site.domain}
            disabled={!canEdit}
            updating={updatingQc}
            onSet={onSetQc}
          />
        </td>
        <td className="px-3 py-3 text-right whitespace-nowrap">
          <div className="inline-flex items-center gap-1">
            {site.banner_issues > 0 && (
              <button
                type="button"
                onClick={() => onViewLinks('banners')}
                className="inline-flex items-center gap-1 px-2 py-1 text-[11px] font-medium text-teal-800 bg-teal-50 hover:bg-teal-100 rounded-md"
                title="Mở Banner & QC của domain này"
              >
                <ImageIcon className="w-3 h-3" />
                Banner
              </button>
            )}
            {site.backlink_issues + site.textlink_issues + site.affiliate_issues > 0 && (
              <button
                type="button"
                onClick={() => onViewLinks('backlinks')}
                className="inline-flex items-center gap-1 px-2 py-1 text-[11px] font-medium text-slate-700 bg-slate-100 hover:bg-slate-200 rounded-md"
                title="Mở Backlink & Textlink của domain này"
              >
                <Link2 className="w-3 h-3" />
                Backlink
              </button>
            )}
          </div>
        </td>
      </tr>

      {expanded && (
        <tr className="bg-slate-50/90">
          <td colSpan={10} className="px-4 py-3 border-t border-slate-200/70">
            <div className="text-[11px] font-semibold text-slate-600 mb-2">
              Chi tiết {site.links.length} link & chuỗi redirect trên {site.domain}
            </div>
            <div className="overflow-x-auto bg-white border border-slate-200 rounded-lg">
              <table className="w-full text-left border-collapse text-[11px]">
                <thead>
                  <tr className="bg-slate-50 border-b border-slate-200 text-slate-600 font-semibold">
                    <th className="px-3 py-2">Loại link</th>
                    <th className="px-3 py-2">Brand QC / Anchor</th>
                    <th className="px-3 py-2">Chi tiết chuỗi redirect</th>
                    <th className="px-3 py-2 text-center">Số lần</th>
                    <th className="px-3 py-2">M5-check</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {site.links.map((link) => (
                    <tr key={link.id} className="hover:bg-slate-50 align-top">
                      <td className="px-3 py-2.5 whitespace-nowrap">
                        <div className="font-medium text-slate-800">
                          {CATEGORY_LABELS[link.category] || link.category}
                        </div>
                        <div className="text-slate-500">
                          {PLACEMENT_LABELS[link.placement] || link.placement}
                        </div>
                      </td>
                      <td className="px-3 py-2.5 max-w-[170px]">
                        <div className="text-slate-800 truncate">{link.brand_name || '—'}</div>
                        <div className="text-slate-500 truncate">{link.anchor_text || '—'}</div>
                      </td>
                      <td className="px-3 py-2.5 min-w-[320px]">
                        <RedirectChainInline link={link} onOpenModal={onOpenRedirect} />
                      </td>
                      <td className="px-3 py-2.5 text-center whitespace-nowrap">
                        <span
                          className={`inline-flex px-2 py-0.5 rounded font-mono font-semibold tabular-nums border ${
                            link.has_redirect_ge2
                              ? 'bg-amber-50 text-amber-800 border-amber-200'
                              : 'bg-slate-50 text-slate-700 border-slate-200'
                          }`}
                        >
                          {link.redirect_count ?? '—'}
                        </span>
                      </td>
                      <td className="px-3 py-2.5 whitespace-nowrap">
                        <span
                          className={`inline-flex px-2 py-0.5 rounded border font-medium ${
                            link.internal_check_status === 'external'
                              ? 'bg-red-50 text-red-700 border-red-200'
                              : link.internal_check_status === 'internal'
                                ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
                                : 'bg-slate-50 text-slate-600 border-slate-200'
                          }`}
                        >
                          {M5_MATCH_LABELS[link.internal_check_status] ||
                            link.internal_check_status}
                        </span>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </td>
        </tr>
      )}
    </Fragment>
  );
}

function PaginationBar({
  page,
  totalPages,
  totalItems,
  label,
  onPageChange,
}: {
  page: number;
  totalPages: number;
  totalItems: number;
  label: string;
  onPageChange: (next: number) => void;
}) {
  const start = (page - 1) * PAGE_SIZE + 1;
  const end = Math.min(totalItems, page * PAGE_SIZE);

  return (
    <div className="flex items-center justify-between gap-2 px-4 py-3 border-t border-slate-200 bg-slate-50/50 text-xs text-slate-600">
      <div className="tabular-nums">
        Hiển thị {start.toLocaleString('vi-VN')}–{end.toLocaleString('vi-VN')} /{' '}
        {totalItems.toLocaleString('vi-VN')} {label}
      </div>
      <div className="flex items-center gap-1.5">
        <button
          type="button"
          disabled={page <= 1}
          onClick={() => onPageChange(page - 1)}
          className="inline-flex items-center gap-1 px-2.5 py-1 bg-white border border-slate-200 rounded-md hover:bg-slate-50 disabled:opacity-40"
        >
          <ChevronLeft className="w-3.5 h-3.5" />
          Trước
        </button>
        <span className="px-2 font-mono tabular-nums">
          {page} / {totalPages}
        </span>
        <button
          type="button"
          disabled={page >= totalPages}
          onClick={() => onPageChange(page + 1)}
          className="inline-flex items-center gap-1 px-2.5 py-1 bg-white border border-slate-200 rounded-md hover:bg-slate-50 disabled:opacity-40"
        >
          Sau
          <ChevronRight className="w-3.5 h-3.5" />
        </button>
      </div>
    </div>
  );
}

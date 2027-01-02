import {
  Camera,
  ChevronLeft,
  ChevronRight,
  Code2,
  Copy,
  ExternalLink,
  Eye,
  GitBranch,
  ListPlus,
  Loader2,
  Pencil,
  Play,
  Plus,
  RefreshCw,
  RotateCcw,
  Search,
  Sparkles,
  Square,
  Trash2,
  X,
} from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { api } from '../api.ts';
import { copyLinesToClipboard } from '../utils/clipboard.ts';
import { type PrecheckProgress, runPrecheckInChunks } from '../utils/precheck.ts';
import type {
  ActiveScanJob,
  CrawlStatus,
  M5ConfigStatus,
  QcStatus,
  SiteRecord,
  SiteStatus,
} from '../types.ts';
import {
  CRAWL_STATUS_LABELS,
  formatRelativeTime,
  QC_STATUS_LABELS,
  SITE_STATUS_LABELS,
  safeHttpUrl,
} from '../types.ts';
import { InactiveReviewModal } from './InactiveReviewModal.tsx';

interface SitesTabProps {
  sites: SiteRecord[];
  loading: boolean;
  isAnyScanRunning: boolean;
  scanningSiteIds: Set<number>;
  activeScanJob: ActiveScanJob | null;
  onScanOne: (site: SiteRecord) => Promise<void>;
  onScanAll: (list: SiteRecord[]) => Promise<void>;
  onRefresh: () => Promise<void>;
  onOpenHtmlForSite: (site: SiteRecord) => void;
  onViewLinksForSite: (siteId: number, mode: 'banners' | 'backlinks') => void;
  onOpenSettings?: () => void;
  userRole?: import('../types.ts').UserRole;
  onNotify: (msg: string, type?: 'success' | 'error') => void;
}

const PAGE_SIZE = 100;

export function SitesTab({
  sites,
  loading,
  isAnyScanRunning,
  scanningSiteIds,
  activeScanJob,
  onScanOne,
  onScanAll,
  onRefresh,
  onOpenHtmlForSite,
  onViewLinksForSite,
  onOpenSettings,
  userRole = 'admin',
  onNotify,
}: SitesTabProps) {
  const canEdit = userRole === 'admin' || userRole === 'editor';
  const canDelete = userRole === 'admin';
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState<string>('all');
  const [brandFilter, setBrandFilter] = useState<string>('all');
  const [picFilter, setPicFilter] = useState<string>('all');
  const [m5StatusFilter, setM5StatusFilter] = useState<string>('all');
  const [qcStatusFilter, setQcStatusFilter] = useState<string>('all');
  const [crawlStatusFilter, setCrawlStatusFilter] = useState<string>('all');
  const [page, setPage] = useState(1);

  const [selectedIds, setSelectedIds] = useState<Set<number>>(new Set());
  const [m5Config, setM5Config] = useState<M5ConfigStatus | null>(null);
  const [syncingM5, setSyncingM5] = useState(false);
  const [replacingM5, setReplacingM5] = useState(false);
  const [confirmReplaceOpen, setConfirmReplaceOpen] = useState(false);
  const [checkingM5, setCheckingM5] = useState(false);
  const [prechecking, setPrechecking] = useState(false);
  const [precheckProgress, setPrecheckProgress] = useState<PrecheckProgress | null>(null);
  const precheckStopRef = useRef(false);

  const [addOpen, setAddOpen] = useState(false);
  const [bulkOpen, setBulkOpen] = useState(false);
  const [editingSite, setEditingSite] = useState<SiteRecord | null>(null);

  const [formUrl, setFormUrl] = useState('');
  const [formName, setFormName] = useState('');
  const [formBrand, setFormBrand] = useState('');
  const [formGroup, setFormGroup] = useState('SEO M5');
  const [formNotes, setFormNotes] = useState('');
  const [bulkText, setBulkText] = useState('');
  const [bulkBrand, setBulkBrand] = useState('');
  const [bulkGroup, setBulkGroup] = useState('SEO M5');
  const [bulkUpdateExistingBrand, setBulkUpdateExistingBrand] = useState(true);
  const [bulkCheckWithAi, setBulkCheckWithAi] = useState(true);
  const [saving, setSaving] = useState(false);
  const [updatingStatusId, setUpdatingStatusId] = useState<number | null>(null);
  const [updatingCrawlId, setUpdatingCrawlId] = useState<number | null>(null);
  const [updatingQcId, setUpdatingQcId] = useState<number | null>(null);
  const [draftQcNotes, setDraftQcNotes] = useState<Record<number, string>>({});

  const [reviewOpen, setReviewOpen] = useState(false);
  const [reviewInitialId, setReviewInitialId] = useState<number | undefined>(undefined);
  const [reviewSnapshotIds, setReviewSnapshotIds] = useState<number[]>([]);

  useEffect(() => {
    void api
      .getM5Status()
      .then((res) => setM5Config(res))
      .catch(() => null);
  }, []);

  // Drop selected IDs that no longer exist
  useEffect(() => {
    setSelectedIds((prev) => {
      if (prev.size === 0) return prev;
      const valid = new Set(sites.map((s) => s.id));
      let changed = false;
      const next = new Set<number>();
      for (const id of prev) {
        if (valid.has(id)) next.add(id);
        else changed = true;
      }
      return changed ? next : prev;
    });
  }, [sites]);

  const brands = useMemo(
    () =>
      Array.from(
        new Set(sites.map((s) => (s.m5_brand || '').trim()).filter(Boolean))
      ).sort((a, b) => a.localeCompare(b)),
    [sites]
  );

  const pics = useMemo(
    () =>
      Array.from(
        new Set(sites.map((s) => (s.m5_pic || '').trim()).filter(Boolean))
      ).sort((a, b) => a.localeCompare(b)),
    [sites]
  );

  const m5Statuses = useMemo(
    () =>
      Array.from(
        new Set(sites.map((s) => (s.m5_status || '').trim()).filter(Boolean))
      ).sort((a, b) => a.localeCompare(b)),
    [sites]
  );

  const inactiveSites = sites.filter((s) => s.last_status === 'inactive');
  const errorSites = sites.filter((s) => s.last_status === 'error');
  const readyCrawlCount = sites.filter((s) => (s.crawl_status || 'pending') === 'ready').length;
  const notReadyCrawlCount = sites.filter((s) => (s.crawl_status || 'pending') === 'not_ready').length;
  const pendingCrawlCount = sites.length - readyCrawlCount - notReadyCrawlCount;

  const filtered = useMemo(() => {
    return sites.filter((s) => {
      if (statusFilter !== 'all' && s.last_status !== statusFilter) return false;
      if (brandFilter !== 'all' && (s.m5_brand || '') !== brandFilter) return false;
      if (picFilter !== 'all' && (s.m5_pic || '') !== picFilter) return false;
      if (m5StatusFilter !== 'all' && (s.m5_status || '') !== m5StatusFilter) return false;
      if (qcStatusFilter !== 'all' && (s.qc_status || 'pending') !== qcStatusFilter) return false;
      if (crawlStatusFilter !== 'all' && (s.crawl_status || 'pending') !== crawlStatusFilter) return false;
      const q = search.trim().toLowerCase();
      if (!q) return true;
      return (
        s.domain.toLowerCase().includes(q) ||
        s.name.toLowerCase().includes(q) ||
        s.group_name.toLowerCase().includes(q) ||
        (s.m5_brand || '').toLowerCase().includes(q) ||
        (s.m5_pic || '').toLowerCase().includes(q) ||
        (s.qc_note || '').toLowerCase().includes(q) ||
        (s.crawl_reason || '').toLowerCase().includes(q) ||
        (s.last_error || '').toLowerCase().includes(q)
      );
    });
  }, [sites, statusFilter, brandFilter, picFilter, m5StatusFilter, qcStatusFilter, crawlStatusFilter, search]);

  useEffect(() => {
    setPage(1);
  }, [search, statusFilter, brandFilter, picFilter, m5StatusFilter, qcStatusFilter, crawlStatusFilter]);

  const totalPages = Math.max(1, Math.ceil(filtered.length / PAGE_SIZE));
  const safePage = Math.min(page, totalPages);
  const pageStart = (safePage - 1) * PAGE_SIZE;
  const pagedSites = useMemo(
    () => filtered.slice(pageStart, pageStart + PAGE_SIZE),
    [filtered, pageStart]
  );

  const filteredSelected = filtered.filter((s) => selectedIds.has(s.id));
  const allFilteredSelected = filtered.length > 0 && filteredSelected.length === filtered.length;
  const targetBatchSites = selectedIds.size > 0
    ? sites.filter((s) => selectedIds.has(s.id))
    : filtered;
  const readyTargetSites = useMemo(
    () => targetBatchSites.filter((s) => (s.crawl_status || 'pending') === 'ready'),
    [targetBatchSites]
  );
  const precheckTargetSites = useMemo(() => {
    if (selectedIds.size > 0) return targetBatchSites;
    const pendingInFilter = filtered.filter((s) => (s.crawl_status || 'pending') === 'pending');
    return pendingInFilter.length > 0 ? pendingInFilter : filtered;
  }, [selectedIds.size, targetBatchSites, filtered]);

  const toggleSelectAllFiltered = () => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (allFilteredSelected) {
        for (const s of filtered) next.delete(s.id);
      } else {
        for (const s of filtered) next.add(s.id);
      }
      return next;
    });
  };

  const toggleSelectOne = (id: number) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const openInactiveReview = (siteId?: number, customIds?: number[]) => {
    const ids = customIds ?? inactiveSites.map((s) => s.id);
    if (ids.length === 0) return;
    setReviewSnapshotIds(ids);
    setReviewInitialId(siteId ?? ids[0]);
    setReviewOpen(true);
  };

  const batchRunning = activeScanJob?.kind === 'batch';

  const handleScanOne = (site: SiteRecord) => {
    if (isAnyScanRunning) return;
    void onScanOne(site);
  };

  const handleScanTarget = () => {
    if (isAnyScanRunning) return;
    if (readyTargetSites.length === 0) {
      onNotify(
        'Chưa có site nào ở trạng thái "Ready to crawl". Hãy bấm "Check nội dung" hoặc chỉnh thủ công sang Ready trước khi quét hàng loạt.',
        'error'
      );
      return;
    }
    void onScanAll(readyTargetSites);
  };

  const handlePrecheckTarget = async () => {
    if (prechecking || precheckTargetSites.length === 0) return;
    precheckStopRef.current = false;
    setPrechecking(true);
    try {
      const res = await runPrecheckInChunks({
        siteIds: precheckTargetSites.map((s) => s.id),
        mode: 'auto',
        shouldStop: () => precheckStopRef.current,
        onProgress: setPrecheckProgress,
        onChunkRefresh: onRefresh,
      });
      onNotify(
        `${res.stopped ? 'Đã dừng kiểm tra' : 'Hoàn tất kiểm tra sẵn sàng crawl'} (${res.checked}/${res.total} site): ${res.ready} Ready to crawl, ${res.notReady} Not ready${res.aiCount ? ` (${res.aiCount} dùng AI miễn phí)` : ' (phân tích 0đ cục bộ)'}.`,
        'success'
      );
      await onRefresh();
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Kiểm tra sẵn sàng crawl thất bại', 'error');
    } finally {
      setPrechecking(false);
      setPrecheckProgress(null);
      precheckStopRef.current = false;
    }
  };

  const handleSyncM5 = async () => {
    setSyncingM5(true);
    try {
      const res = await api.syncM5SeoDomains({
        brand: brandFilter !== 'all' ? brandFilter : undefined,
        status: m5StatusFilter !== 'all' ? m5StatusFilter : undefined,
        pic: picFilter !== 'all' ? picFilter : undefined,
      });
      onNotify(
        `Đã đồng bộ ${res.synced} domain từ SEO M5 (${res.added} thêm mới, ${res.updated} cập nhật).`,
        'success'
      );
      await onRefresh();
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Đồng bộ SEO M5 thất bại', 'error');
    } finally {
      setSyncingM5(false);
    }
  };

  const handleReplaceAllM5 = async () => {
    setReplacingM5(true);
    try {
      const res = await api.syncM5SeoDomains({ replaceAll: true });
      setConfirmReplaceOpen(false);
      setSelectedIds(new Set());
      setDraftQcNotes({});
      setReviewSnapshotIds([]);
      setPage(1);
      onNotify(
        `Đã xóa ${res.deleted ?? 0} site cũ và đồng bộ lại ${res.added} domain mới từ SEO M5.`,
        'success'
      );
      await onRefresh();
    } catch (err) {
      onNotify(
        err instanceof Error ? err.message : 'Xóa toàn bộ và đồng bộ lại thất bại',
        'error'
      );
    } finally {
      setReplacingM5(false);
    }
  };

  const handleCheckM5Target = async () => {
    const siteIds = targetBatchSites.map((s) => s.id);
    if (siteIds.length === 0) return;
    setCheckingM5(true);
    try {
      // First trace any unchecked redirects for these sites (which also auto-checks M5)
      await api.traceLinksBatch({ siteIds, onlyUnchecked: true, limit: 80 }).catch(() => null);
      // Then compare all latest links across target sites with m5-check API
      const res = await api.checkLinksWithM5({ siteIds, scope: 'all' });
      onNotify(
        `Đã đối chiếu M5 cho ${res.checked} link: ${res.matched} Đúng, ${res.unmatched} Sai.`,
        'success'
      );
      await onRefresh();
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Kiểm tra M5 thất bại', 'error');
    } finally {
      setCheckingM5(false);
    }
  };

  const handleSaveSite = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    try {
      if (editingSite) {
        await api.updateSite(editingSite.id, {
          url: formUrl.trim(),
          name: formName.trim(),
          brand: formBrand.trim(),
          group_name: formGroup.trim() || formBrand.trim() || 'SEO M5',
          notes: formNotes.trim(),
        });
        onNotify(`Đã cập nhật ${formName || formUrl}`, 'success');
        setEditingSite(null);
      } else {
        await api.createSite({
          url: formUrl.trim(),
          name: formName.trim() || undefined,
          brand: formBrand.trim() || undefined,
          group_name: formGroup.trim() || formBrand.trim() || 'SEO M5',
          notes: formNotes.trim(),
        });
        onNotify(
          `Đã thêm website mới${formBrand.trim() ? ` cho brand ${formBrand.trim()}` : ''}`,
          'success'
        );
        setAddOpen(false);
      }
      setFormUrl('');
      setFormName('');
      setFormBrand('');
      setFormNotes('');
      await onRefresh();
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Lưu thất bại', 'error');
    } finally {
      setSaving(false);
    }
  };

  const handleBulkSave = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    try {
      const cleanBrand = bulkBrand.trim() || undefined;
      const cleanGroup = bulkGroup.trim() || cleanBrand || 'SEO M5';
      if (bulkCheckWithAi) {
        const res = await api.bulkCheckSites({
          urls: bulkText,
          brand: cleanBrand,
          group_name: cleanGroup,
          updateExistingBrand: bulkUpdateExistingBrand,
        });
        onNotify(
          `Đã thêm ${res.added} site mới${cleanBrand ? ` (Brand: ${cleanBrand})` : ''} (${res.checkedCount} đã kiểm tra AI: ${res.activeCount} hợp lệ, ${res.errorCount} bị lỗi${res.blockedCount ? `, ${res.blockedCount} bị chặn WAF` : ''}).`,
          'success'
        );
        setBulkText('');
        setBulkOpen(false);
        await onRefresh();
      } else {
        const res = await api.bulkCreateSites({
          urls: bulkText,
          brand: cleanBrand,
          group_name: cleanGroup,
          updateExistingBrand: bulkUpdateExistingBrand,
        });
        onNotify(
          `Đã thêm ${res.added} site mới${cleanBrand ? ` (Brand: ${cleanBrand})` : ''} (${res.skipped} trùng lặp${res.updatedBrand ? `, cập nhật brand ${res.updatedBrand}` : ''}${res.invalid.length ? `, ${res.invalid.length} không hợp lệ` : ''}).`,
          'success'
        );
        setBulkText('');
        setBulkOpen(false);
        await onRefresh();
      }
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Nhập hàng loạt thất bại', 'error');
    } finally {
      setSaving(false);
    }
  };

  const handleStatusChange = async (siteId: number, status: SiteStatus) => {
    setUpdatingStatusId(siteId);
    try {
      await api.updateSiteStatus(siteId, { status });
      onNotify(`Đã đổi trạng thái sang ${SITE_STATUS_LABELS[status]}`, 'success');
      await onRefresh();
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Đổi trạng thái thất bại', 'error');
    } finally {
      setUpdatingStatusId(null);
    }
  };

  const handleCrawlStatusChange = async (siteId: number, crawl_status: CrawlStatus) => {
    setUpdatingCrawlId(siteId);
    try {
      await api.updateSiteCrawlStatus(siteId, { crawl_status });
      onNotify(`Đã cập nhật: ${CRAWL_STATUS_LABELS[crawl_status]}`, 'success');
      await onRefresh();
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Cập nhật trạng thái crawl thất bại', 'error');
    } finally {
      setUpdatingCrawlId(null);
    }
  };

  const handleQcStatusChange = async (siteId: number, qc_status: QcStatus) => {
    setUpdatingQcId(siteId);
    try {
      await api.updateSiteQc(siteId, { qc_status });
      onNotify(`Đã cập nhật QC status: ${QC_STATUS_LABELS[qc_status]}`, 'success');
      await onRefresh();
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Cập nhật QC status thất bại', 'error');
    } finally {
      setUpdatingQcId(null);
    }
  };

  const handleSaveQcNote = async (site: SiteRecord) => {
    const draft = draftQcNotes[site.id];
    if (draft === undefined || draft === (site.qc_note || '')) return;
    setUpdatingQcId(site.id);
    try {
      await api.updateSiteQc(site.id, { qc_note: draft });
      setDraftQcNotes((prev) => {
        const next = { ...prev };
        delete next[site.id];
        return next;
      });
      await onRefresh();
      onNotify(`Đã lưu QC note cho ${site.domain}`, 'success');
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Lưu QC note thất bại', 'error');
    } finally {
      setUpdatingQcId(null);
    }
  };

  const handleDelete = async (site: SiteRecord) => {
    try {
      await api.deleteSite(site.id);
      onNotify(`Đã xóa ${site.domain} khỏi SQLite`, 'success');
      setReviewSnapshotIds((prev) => prev.filter((id) => id !== site.id));
      setSelectedIds((prev) => {
        const next = new Set(prev);
        next.delete(site.id);
        return next;
      });
      await onRefresh();
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Xóa thất bại', 'error');
    }
  };

  const openEditModal = (site: SiteRecord) => {
    setEditingSite(site);
    setFormUrl(site.url);
    setFormName(site.name);
    setFormBrand(site.m5_brand || '');
    setFormGroup(site.group_name);
    setFormNotes(site.notes || '');
  };

  return (
    <div className="space-y-4">
      {/* Subtle config note when M5 env vars are not yet set */}
      {m5Config && !m5Config.configured && (
        <div className="px-4 py-2.5 rounded-xl border border-amber-200 bg-amber-50/70 text-xs text-amber-900 flex flex-wrap items-center justify-between gap-2">
          <span>
            Chưa cấu hình{' '}
            <span className="font-mono font-semibold">{m5Config.missing.join(', ')}</span> để đồng bộ
            và tự động đối chiếu domain M5. Đặt <span className="font-mono">M5_API_BASE_URL</span> trong{' '}
            <span className="font-medium">Cài đặt</span> và <span className="font-mono">M5_CHECK_API_KEY</span> trong{' '}
            <span className="font-medium">Settings &gt; Secrets</span> hoặc file <span className="font-mono">.env</span>.
          </span>
          {onOpenSettings && (
            <button
              type="button"
              onClick={onOpenSettings}
              className="px-2.5 py-1 text-[11px] font-medium text-amber-950 bg-white border border-amber-300 hover:bg-amber-100 rounded-md transition-colors whitespace-nowrap"
            >
              Mở Cài đặt
            </button>
          )}
        </div>
      )}

      {/* Filter & Actions Toolbar */}
      <div className="bg-white border border-slate-200 rounded-xl p-4 space-y-3">
        <div className="flex flex-col xl:flex-row xl:items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-2 flex-1">
            <div className="relative flex-1 min-w-[200px] max-w-xs">
              <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="text"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Tìm domain, brand, PIC, QC note..."
                className="w-full pl-8 pr-3 py-1.5 text-xs bg-slate-50 border border-slate-200 rounded-lg focus:outline-none focus:bg-white focus:border-teal-600"
              />
            </div>

            <select
              value={brandFilter}
              onChange={(e) => setBrandFilter(e.target.value)}
              className="px-2.5 py-1.5 text-xs bg-slate-50 border border-slate-200 rounded-lg focus:outline-none focus:border-teal-600"
            >
              <option value="all">Mọi Brand</option>
              {brands.map((b) => (
                <option key={b} value={b}>
                  Brand: {b}
                </option>
              ))}
            </select>

            <select
              value={picFilter}
              onChange={(e) => setPicFilter(e.target.value)}
              className="px-2.5 py-1.5 text-xs bg-slate-50 border border-slate-200 rounded-lg focus:outline-none focus:border-teal-600"
            >
              <option value="all">Mọi PIC</option>
              {pics.map((p) => (
                <option key={p} value={p}>
                  PIC: {p}
                </option>
              ))}
            </select>

            <select
              value={m5StatusFilter}
              onChange={(e) => setM5StatusFilter(e.target.value)}
              className="px-2.5 py-1.5 text-xs bg-slate-50 border border-slate-200 rounded-lg focus:outline-none focus:border-teal-600"
            >
              <option value="all">Mọi status M5</option>
              {m5Statuses.map((st) => (
                <option key={st} value={st}>
                  M5: {st}
                </option>
              ))}
            </select>

            <select
              value={statusFilter}
              onChange={(e) => setStatusFilter(e.target.value)}
              className="px-2.5 py-1.5 text-xs bg-slate-50 border border-slate-200 rounded-lg focus:outline-none focus:border-teal-600"
            >
              <option value="all">Mọi trạng thái quét ({sites.length})</option>
              <option value="error">Bị lỗi ({errorSites.length})</option>
              {inactiveSites.length > 0 && (
                <option value="inactive">Inactive ({inactiveSites.length})</option>
              )}
              <option value="pending">Chưa quét</option>
              <option value="ok">Hoàn tất</option>
              <option value="blocked">Bị chặn / WAF</option>
            </select>

            <select
              value={crawlStatusFilter}
              onChange={(e) => setCrawlStatusFilter(e.target.value)}
              className="px-2.5 py-1.5 text-xs bg-slate-50 border border-slate-200 rounded-lg focus:outline-none focus:border-teal-600"
            >
              <option value="all">Mọi nội dung ({sites.length})</option>
              <option value="ready">Ready to crawl ({readyCrawlCount})</option>
              <option value="not_ready">Not ready ({notReadyCrawlCount})</option>
              <option value="pending">Chưa check nội dung ({pendingCrawlCount})</option>
            </select>

            <select
              value={qcStatusFilter}
              onChange={(e) => setQcStatusFilter(e.target.value)}
              className="px-2.5 py-1.5 text-xs bg-slate-50 border border-slate-200 rounded-lg focus:outline-none focus:border-teal-600"
            >
              <option value="all">Mọi QC Status</option>
              {Object.entries(QC_STATUS_LABELS).map(([k, label]) => (
                <option key={k} value={k}>
                  QC: {label}
                </option>
              ))}
            </select>
          </div>

          {canEdit && (
            <div className="flex flex-wrap items-center gap-2 shrink-0">
              <button
                type="button"
                onClick={() => void handleSyncM5()}
                disabled={syncingM5 || replacingM5}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-teal-800 bg-teal-50 border border-teal-200 hover:bg-teal-100 disabled:opacity-50 rounded-lg transition-colors whitespace-nowrap shrink-0"
                title="Đồng bộ danh sách domain từ API /api/external/m5-seo-domains"
              >
                {syncingM5 ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <RefreshCw className="w-3.5 h-3.5" />
                )}
                {syncingM5 ? 'Đang đồng bộ...' : 'Đồng bộ SEO M5'}
              </button>

              {canDelete && (
                <button
                  type="button"
                  onClick={() => setConfirmReplaceOpen(true)}
                  disabled={syncingM5 || replacingM5 || isAnyScanRunning}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-red-700 bg-white border border-red-200 hover:bg-red-50 disabled:opacity-50 rounded-lg transition-colors whitespace-nowrap shrink-0"
                  title="Xóa toàn bộ danh sách site hiện tại và đồng bộ lại mới hoàn toàn từ M5 SEO API"
                >
                  {replacingM5 ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  ) : (
                    <RotateCcw className="w-3.5 h-3.5" />
                  )}
                  {replacingM5 ? 'Đang xóa & đồng bộ...' : 'Xóa & đồng bộ lại'}
                </button>
              )}

              <button
                type="button"
                onClick={() => void handleCheckM5Target()}
                disabled={checkingM5 || targetBatchSites.length === 0}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-200 hover:bg-slate-50 disabled:opacity-50 rounded-lg transition-colors whitespace-nowrap shrink-0"
                title="Tự kiểm tra redirect & đối chiếu M5 cho các site đã chọn hoặc đang lọc"
              >
                {checkingM5 ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <GitBranch className="w-3.5 h-3.5" />
                )}
                {selectedIds.size > 0
                  ? `Check M5 (${selectedIds.size})`
                  : `Check M5 (${filtered.length})`}
              </button>

              {inactiveSites.length > 0 && (
                <button
                  type="button"
                  onClick={() => openInactiveReview()}
                  className="flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-amber-800 bg-amber-50 border border-amber-200 hover:bg-amber-100 rounded-lg transition-colors whitespace-nowrap shrink-0"
                >
                  <Eye className="w-3.5 h-3.5" />
                  Review ({inactiveSites.length})
                </button>
              )}

              <button
                type="button"
                onClick={() => {
                  setBulkBrand(brandFilter !== 'all' ? brandFilter : '');
                  setBulkOpen(true);
                }}
                className="flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-200 hover:bg-slate-50 rounded-lg transition-colors whitespace-nowrap shrink-0"
              >
                <ListPlus className="w-3.5 h-3.5" />
                Nhập nhiều
              </button>

              <button
                type="button"
                onClick={() => {
                  setFormUrl('');
                  setFormName('');
                  setFormBrand(brandFilter !== 'all' ? brandFilter : '');
                  setFormGroup('SEO M5');
                  setFormNotes('');
                  setAddOpen(true);
                }}
                className="flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-200 hover:bg-slate-50 rounded-lg transition-colors whitespace-nowrap shrink-0"
              >
                <Plus className="w-3.5 h-3.5" />
                Thêm site
              </button>

              {prechecking ? (
                <button
                  type="button"
                  onClick={() => {
                    precheckStopRef.current = true;
                  }}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-amber-800 bg-amber-50 border border-amber-200 hover:bg-amber-100 rounded-lg transition-colors whitespace-nowrap shrink-0"
                >
                  <Square className="w-3 h-3 fill-current" />
                  Dừng ({precheckProgress?.current ?? 0}/{precheckProgress?.total ?? 0})
                </button>
              ) : (
                <button
                  type="button"
                  onClick={() => void handlePrecheckTarget()}
                  disabled={isAnyScanRunning || replacingM5 || precheckTargetSites.length === 0}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-teal-800 bg-white border border-teal-200 hover:bg-teal-50 disabled:opacity-50 rounded-lg transition-colors whitespace-nowrap shrink-0"
                  title="Phân tích miễn phí (cục bộ + AI free nếu mơ hồ) để đánh dấu Ready to crawl / Not ready trước khi quét"
                >
                  <Sparkles className="w-3.5 h-3.5" />
                  Check sẵn sàng crawl ({precheckTargetSites.length})
                </button>
              )}

              <button
                type="button"
                onClick={handleScanTarget}
                disabled={isAnyScanRunning || prechecking || readyTargetSites.length === 0}
                title="Chỉ quét banner & backlink cho các site có trạng thái Ready to crawl"
                className="flex items-center gap-1.5 px-3.5 py-1.5 text-xs font-medium text-white bg-teal-700 hover:bg-teal-800 disabled:opacity-50 rounded-lg transition-colors whitespace-nowrap shrink-0"
              >
                {isAnyScanRunning ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <Play className="w-3.5 h-3.5" />
                )}
                {batchRunning && activeScanJob?.total
                  ? `Đang quét ${activeScanJob.current}/${activeScanJob.total}...`
                  : selectedIds.size > 0
                    ? `Quét Ready (${readyTargetSites.length})`
                    : `Quét Ready (${readyTargetSites.length})`}
              </button>
            </div>
          )}
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-500 pt-2 border-t border-slate-100">
          <span className="tabular-nums flex flex-wrap items-center gap-x-2 gap-y-1">
            <span>
              Hiển thị <span className="font-mono font-medium text-slate-800">{filtered.length}</span> / {sites.length} site
            </span>
            <span aria-hidden="true">·</span>
            <span className="text-emerald-700 font-medium">Ready: {readyCrawlCount}</span>
            <span aria-hidden="true">·</span>
            <span className="text-amber-700 font-medium">Not ready: {notReadyCrawlCount}</span>
            <span aria-hidden="true">·</span>
            <span>Chưa check: {pendingCrawlCount}</span>
            {precheckProgress && (
              <>
                <span aria-hidden="true">·</span>
                <span className="inline-flex items-center gap-1 text-teal-700 font-medium">
                  <Loader2 className="w-3 h-3 animate-spin" />
                  Đang kiểm tra {precheckProgress.current}/{precheckProgress.total} ({precheckProgress.ready} Ready / {precheckProgress.notReady} Not ready)
                </span>
              </>
            )}
            {selectedIds.size > 0 && (
              <>
                <span aria-hidden="true">·</span>
                <span className="font-medium text-teal-800">Đã chọn {selectedIds.size} site</span>
                <button
                  type="button"
                  onClick={() => setSelectedIds(new Set())}
                  className="ml-1 underline text-slate-500 hover:text-slate-800"
                >
                  Bỏ chọn
                </button>
              </>
            )}
          </span>
          <div className="flex flex-wrap items-center gap-2 shrink-0">
            {canEdit && selectedIds.size > 0 && !prechecking && (
              <button
                type="button"
                disabled={isAnyScanRunning || replacingM5}
                onClick={() => void handlePrecheckTarget()}
                className="inline-flex items-center gap-1.5 px-2.5 py-1 text-[11px] font-medium text-teal-800 bg-teal-50 border border-teal-200 hover:bg-teal-100 disabled:opacity-40 rounded-md transition-colors whitespace-nowrap"
                title="Quét kiểm tra các domain đã chọn xem có sẵn sàng crawl hay không"
              >
                <Sparkles className="w-3 h-3" />
                Check sẵn sàng crawl ({selectedIds.size})
              </button>
            )}
            <button
              type="button"
              disabled={targetBatchSites.length === 0}
              onClick={() => {
                void copyLinesToClipboard(targetBatchSites.map((s) => s.domain)).then((res) => {
                  if (res.ok) onNotify(`Đã copy ${res.count} domain vào clipboard.`, 'success');
                  else onNotify('Không thể copy vào clipboard.', 'error');
                });
              }}
              className="inline-flex items-center gap-1.5 px-2.5 py-1 text-[11px] font-medium text-slate-700 bg-white border border-slate-200 hover:bg-slate-50 disabled:opacity-40 rounded-md transition-colors whitespace-nowrap"
              title="Copy danh sách domain đã chọn (hoặc toàn bộ đang lọc nếu chưa chọn)"
            >
              <Copy className="w-3 h-3" />
              Copy domain ({targetBatchSites.length})
            </button>
          </div>
        </div>
      </div>

      {/* Sites Table */}
      <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
        {loading && sites.length === 0 ? (
          <div className="p-8 text-center text-xs text-slate-500">Đang tải danh sách SEO M5...</div>
        ) : filtered.length === 0 ? (
          <div className="p-10 text-center">
            <p className="text-sm font-medium text-slate-800">Không có website nào phù hợp bộ lọc</p>
            <p className="text-xs text-slate-500 mt-1">
              Bấm &quot;Đồng bộ SEO M5&quot; để kéo toàn bộ domain từ API M5 hoặc thêm site thủ công.
            </p>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50/70 text-xs font-medium text-slate-500">
                  <th className="py-3 pl-4 pr-2 w-8">
                    <input
                      type="checkbox"
                      aria-label="Chọn tất cả site đang hiển thị"
                      checked={allFilteredSelected}
                      onChange={toggleSelectAllFiltered}
                      className="rounded border-slate-300 text-teal-700 focus:ring-teal-600"
                    />
                  </th>
                  <th className="py-3 px-3">Website / M5 Info</th>
                  <th className="py-3 px-3 min-w-[165px]">Sẵn sàng crawl</th>
                  <th className="py-3 px-3">Trạng thái quét</th>
                  <th className="py-3 px-3 text-right">Banner (Đúng / Sai)</th>
                  <th className="py-3 px-3 text-right">Backlink (Đúng / Sai)</th>
                  <th className="py-3 px-3">QC Status</th>
                  <th className="py-3 px-3 min-w-[170px]">QC Note</th>
                  <th className="py-3 px-3">Quét cuối</th>
                  <th className="py-3 px-4 text-right">Thao tác</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 text-xs">
                {pagedSites.map((site) => {
                  const isScanning = scanningSiteIds.has(site.id);
                  const safeUrl = safeHttpUrl(site.url);
                  const bannerTotal = site.banner_count ?? 0;
                  const bannerOk = site.banner_ok_count ?? 0;
                  const bannerFail = site.banner_fail_count ?? 0;
                  const backlinkTotal = (site.backlink_count ?? 0) + (site.affiliate_count ?? 0);
                  const backlinkOk = site.backlink_ok_count ?? 0;
                  const backlinkFail = site.backlink_fail_count ?? 0;
                  const qcStatus: QcStatus = site.qc_status || 'pending';
                  const noteVal = draftQcNotes[site.id] ?? site.qc_note ?? '';

                  return (
                    <tr
                      key={site.id}
                      className={`transition-colors ${
                        selectedIds.has(site.id) ? 'bg-teal-50/40' : 'hover:bg-slate-50/80'
                      }`}
                    >
                      <td className="py-3 pl-4 pr-2 align-top">
                        <input
                          type="checkbox"
                          aria-label={`Chọn ${site.domain}`}
                          checked={selectedIds.has(site.id)}
                          onChange={() => toggleSelectOne(site.id)}
                          className="mt-0.5 rounded border-slate-300 text-teal-700 focus:ring-teal-600"
                        />
                      </td>
                      <td className="py-3 px-3 min-w-[200px] align-top">
                        <div className="flex items-center gap-1.5 font-semibold text-slate-900">
                          <span className="truncate max-w-[190px]">{site.name}</span>
                          {safeUrl && (
                            <a
                              href={safeUrl}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="text-slate-400 hover:text-teal-700 shrink-0"
                              aria-label={`Mở ${site.domain}`}
                            >
                              <ExternalLink className="w-3 h-3" />
                            </a>
                          )}
                        </div>
                        <div className="text-[11px] text-slate-500 mt-0.5 flex flex-wrap items-center gap-x-1.5 gap-y-0.5">
                          <span className="font-mono">{site.domain}</span>
                          {site.m5_brand && (
                            <>
                              <span aria-hidden="true">·</span>
                              <span className="text-slate-700 font-medium">{site.m5_brand}</span>
                            </>
                          )}
                          {site.m5_pic && (
                            <>
                              <span aria-hidden="true">·</span>
                              <span>PIC: {site.m5_pic}</span>
                            </>
                          )}
                          {site.m5_status && (
                            <>
                              <span aria-hidden="true">·</span>
                              <span className="text-teal-800">{site.m5_status}</span>
                            </>
                          )}
                        </div>
                        {site.last_error && (
                          <div className="text-[11px] text-red-600 mt-1 max-w-xs leading-snug">
                            {site.last_error}
                          </div>
                        )}
                      </td>
                      <td className="py-3 px-3 align-top">
                        <select
                          aria-label={`Sẵn sàng crawl ${site.domain}`}
                          disabled={!canEdit || updatingCrawlId === site.id}
                          value={site.crawl_status || 'pending'}
                          onChange={(e) =>
                            void handleCrawlStatusChange(site.id, e.target.value as CrawlStatus)
                          }
                          className={`text-xs font-medium rounded-md border px-2 py-1 bg-white cursor-pointer focus:outline-none focus:ring-2 focus:ring-teal-600/20 disabled:opacity-60 ${
                            (site.crawl_status || 'pending') === 'ready'
                              ? 'text-emerald-700 border-emerald-200 bg-emerald-50/50'
                              : (site.crawl_status || 'pending') === 'not_ready'
                                ? 'text-amber-800 border-amber-200 bg-amber-50/50'
                                : 'text-slate-600 border-slate-200'
                          }`}
                        >
                          {Object.entries(CRAWL_STATUS_LABELS).map(([k, label]) => (
                            <option key={k} value={k}>
                              {label}
                            </option>
                          ))}
                        </select>
                        {site.crawl_reason && (
                          <div
                            className="text-[11px] text-slate-500 mt-1 max-w-[190px] leading-snug line-clamp-2"
                            title={site.crawl_reason}
                          >
                            {site.crawl_reason}
                          </div>
                        )}
                      </td>
                      <td className="py-3 px-3 whitespace-nowrap align-top">
                        <div className="flex items-center gap-1.5">
                          <select
                            aria-label={`Trạng thái ${site.domain}`}
                            disabled={updatingStatusId === site.id}
                            value={site.last_status}
                            onChange={(e) => void handleStatusChange(site.id, e.target.value as SiteStatus)}
                            className={`text-xs font-medium rounded-md border px-2 py-1 bg-white cursor-pointer focus:outline-none focus:ring-2 focus:ring-teal-600/20 disabled:opacity-50 ${
                              site.last_status === 'ok'
                                ? 'text-emerald-700 border-emerald-200 bg-emerald-50/40'
                                : site.last_status === 'inactive'
                                  ? 'text-amber-800 border-amber-200 bg-amber-50/50'
                                  : site.last_status === 'pending'
                                    ? 'text-slate-600 border-slate-200'
                                    : 'text-red-700 border-red-200 bg-red-50/40'
                            }`}
                          >
                            {Object.entries(SITE_STATUS_LABELS).map(([k, label]) => (
                              <option key={k} value={k}>
                                {label}
                              </option>
                            ))}
                          </select>
                          {(site.last_status === 'inactive' || site.screenshot_path) && (
                            <button
                              type="button"
                              onClick={() => openInactiveReview(site.id)}
                              className="p-1 text-amber-700 hover:bg-amber-50 rounded-md"
                              title="Xem ảnh chụp site"
                              aria-label="Xem ảnh chụp site"
                            >
                              <Camera className="w-3.5 h-3.5" />
                            </button>
                          )}
                        </div>
                        {site.last_http_status && (
                          <div className="text-[11px] font-mono text-slate-400 mt-0.5">
                            HTTP {site.last_http_status}
                          </div>
                        )}
                      </td>
                      <td className="py-3 px-3 text-right whitespace-nowrap align-top">
                        <button
                          type="button"
                          onClick={() => onViewLinksForSite(site.id, 'banners')}
                          className="text-right hover:underline"
                          title="Mở Banner & QC của site này"
                        >
                          <div className="font-mono font-semibold text-slate-900 tabular-nums">
                            {bannerTotal}
                          </div>
                          {bannerTotal > 0 && (
                            <div className="text-[11px] font-mono tabular-nums mt-0.5">
                              <span className="text-emerald-700 font-medium">{bannerOk} đúng</span>
                              <span className="text-slate-300 mx-1">/</span>
                              <span className={bannerFail > 0 ? 'text-red-600 font-semibold' : 'text-slate-400'}>
                                {bannerFail} sai
                              </span>
                            </div>
                          )}
                        </button>
                      </td>
                      <td className="py-3 px-3 text-right whitespace-nowrap align-top">
                        <button
                          type="button"
                          onClick={() => onViewLinksForSite(site.id, 'backlinks')}
                          className="text-right hover:underline"
                          title="Mở Backlink & Textlink của site này"
                        >
                          <div className="font-mono font-semibold text-slate-900 tabular-nums">
                            {backlinkTotal}
                          </div>
                          {backlinkTotal > 0 && (
                            <div className="text-[11px] font-mono tabular-nums mt-0.5">
                              <span className="text-emerald-700 font-medium">{backlinkOk} đúng</span>
                              <span className="text-slate-300 mx-1">/</span>
                              <span className={backlinkFail > 0 ? 'text-red-600 font-semibold' : 'text-slate-400'}>
                                {backlinkFail} sai
                              </span>
                            </div>
                          )}
                        </button>
                      </td>
                      <td className="py-3 px-3 whitespace-nowrap align-top">
                        <select
                          aria-label={`QC Status ${site.domain}`}
                          disabled={updatingQcId === site.id}
                          value={qcStatus}
                          onChange={(e) => void handleQcStatusChange(site.id, e.target.value as QcStatus)}
                          className={`text-xs font-medium rounded-md border px-2 py-1 bg-white cursor-pointer focus:outline-none focus:ring-2 focus:ring-teal-600/20 disabled:opacity-50 ${
                            qcStatus === 'pass'
                              ? 'text-emerald-700 border-emerald-200 bg-emerald-50/40'
                              : qcStatus === 'fail'
                                ? 'text-red-700 border-red-200 bg-red-50/40'
                                : qcStatus === 'check'
                                  ? 'text-amber-800 border-amber-200 bg-amber-50/40'
                                  : 'text-slate-600 border-slate-200'
                          }`}
                        >
                          {Object.entries(QC_STATUS_LABELS).map(([k, label]) => (
                            <option key={k} value={k}>
                              {label}
                            </option>
                          ))}
                        </select>
                      </td>
                      <td className="py-3 px-3 align-top">
                        <input
                          type="text"
                          value={noteVal}
                          disabled={updatingQcId === site.id}
                          onChange={(e) =>
                            setDraftQcNotes((prev) => ({ ...prev, [site.id]: e.target.value }))
                          }
                          onBlur={() => void handleSaveQcNote(site)}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter') {
                              e.currentTarget.blur();
                            }
                          }}
                          placeholder="Ghi chú QC..."
                          className="w-full min-w-[150px] px-2.5 py-1 text-xs bg-slate-50 border border-slate-200 rounded-md focus:outline-none focus:bg-white focus:border-teal-600 disabled:opacity-50"
                        />
                      </td>
                      <td className="py-3 px-3 text-slate-500 whitespace-nowrap tabular-nums align-top">
                        {formatRelativeTime(site.last_scanned_at)}
                      </td>
                      <td className="py-3 px-4 text-right whitespace-nowrap align-top">
                        <div className="inline-flex items-center gap-1">
                          {canEdit && (
                            <>
                              <button
                                type="button"
                                disabled={isScanning || isAnyScanRunning}
                                onClick={() => handleScanOne(site)}
                                className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium text-teal-800 bg-teal-50 hover:bg-teal-100 disabled:opacity-50 rounded-md transition-colors whitespace-nowrap shrink-0"
                              >
                                {isScanning ? (
                                  <Loader2 className="w-3 h-3 animate-spin" />
                                ) : (
                                  <Play className="w-3 h-3" />
                                )}
                                {isScanning ? 'Đang quét' : 'Quét'}
                              </button>
                              <button
                                type="button"
                                disabled={isAnyScanRunning}
                                onClick={() => onOpenHtmlForSite(site)}
                                className="p-1.5 text-slate-500 hover:text-slate-900 hover:bg-slate-100 disabled:opacity-40 rounded-md transition-colors"
                                title="Quét từ mã HTML"
                                aria-label="Quét từ mã HTML"
                              >
                                <Code2 className="w-3.5 h-3.5" />
                              </button>
                              <button
                                type="button"
                                onClick={() => openEditModal(site)}
                                className="p-1.5 text-slate-500 hover:text-teal-700 hover:bg-teal-50 rounded-md transition-colors"
                                title="Chỉnh sửa site"
                                aria-label="Chỉnh sửa site"
                              >
                                <Pencil className="w-3.5 h-3.5" />
                              </button>
                            </>
                          )}
                          {canDelete && (
                            <button
                              type="button"
                              onClick={() => handleDelete(site)}
                              className="p-1.5 text-slate-400 hover:text-red-700 hover:bg-red-50 rounded-md transition-colors"
                              title="Xóa site"
                              aria-label="Xóa site"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}

        {filtered.length > PAGE_SIZE && (
          <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-3 border-t border-slate-200 bg-slate-50/70 text-xs text-slate-600">
            <span className="tabular-nums">
              Hiển thị{' '}
              <span className="font-mono font-medium text-slate-900">
                {pageStart + 1}–{Math.min(pageStart + PAGE_SIZE, filtered.length)}
              </span>{' '}
              / <span className="font-mono font-medium text-slate-900">{filtered.length}</span> site
            </span>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => setPage((p) => Math.max(1, p - 1))}
                disabled={safePage <= 1}
                className="inline-flex items-center gap-1 px-2.5 py-1.5 font-medium text-slate-700 bg-white border border-slate-200 rounded-md hover:bg-slate-50 disabled:opacity-40 disabled:cursor-not-allowed transition-colors"
              >
                <ChevronLeft className="w-3.5 h-3.5" />
                Trước
              </button>
              <span className="font-mono text-slate-700 tabular-nums px-1">
                Trang {safePage} / {totalPages}
              </span>
              <button
                type="button"
                onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
                disabled={safePage >= totalPages}
                className="inline-flex items-center gap-1 px-2.5 py-1.5 font-medium text-slate-700 bg-white border border-slate-200 rounded-md hover:bg-slate-50 disabled:opacity-40 disabled:cursor-not-allowed transition-colors"
              >
                Sau
                <ChevronRight className="w-3.5 h-3.5" />
              </button>
            </div>
          </div>
        )}
      </div>

      {/* Confirm Delete All & Resync Modal */}
      {confirmReplaceOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/45 p-4"
          role="dialog"
          aria-modal="true"
        >
          <div className="w-full max-w-md bg-white border border-slate-200 rounded-xl shadow-xl overflow-hidden">
            <div className="flex items-center justify-between px-5 py-4 border-b border-slate-200">
              <h3 className="text-sm font-semibold text-slate-900">
                Xóa toàn bộ & đồng bộ lại từ M5
              </h3>
              <button
                type="button"
                disabled={replacingM5}
                onClick={() => setConfirmReplaceOpen(false)}
                className="p-1 text-slate-400 hover:text-slate-700 disabled:opacity-40 rounded-md"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="p-5 space-y-3 text-xs text-slate-600 leading-relaxed">
              <p>
                Thao tác này sẽ xóa toàn bộ{' '}
                <span className="font-mono font-semibold text-slate-900">{sites.length}</span>{' '}
                website hiện có cùng lịch sử quét, banner/backlink đã trích xuất và ảnh chụp, sau
                đó đồng bộ lại danh sách đầy đủ từ M5 SEO API (không áp dụng bộ lọc hiện tại).
              </p>
              <p className="text-emerald-800 bg-emerald-50 border border-emerald-200 rounded-lg px-3 py-2">
                Hệ thống sẽ tải dữ liệu mới từ M5 trước; chỉ khi API trả về danh sách hợp lệ mới
                tiến hành xóa dữ liệu cũ.
              </p>
            </div>
            <div className="flex justify-end gap-2 px-5 py-3.5 bg-slate-50 border-t border-slate-100">
              <button
                type="button"
                disabled={replacingM5}
                onClick={() => setConfirmReplaceOpen(false)}
                className="px-4 py-2 text-xs font-medium text-slate-600 hover:bg-slate-200/70 disabled:opacity-50 rounded-lg"
              >
                Hủy
              </button>
              <button
                type="button"
                disabled={replacingM5}
                onClick={() => void handleReplaceAllM5()}
                className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium text-white bg-red-600 hover:bg-red-700 disabled:opacity-50 rounded-lg"
              >
                {replacingM5 && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                {replacingM5 ? 'Đang xóa & đồng bộ...' : 'Xóa & đồng bộ lại'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Add / Edit Site Modal */}
      {(addOpen || editingSite) && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/45 p-4"
          role="dialog"
          aria-modal="true"
        >
          <div className="w-full max-w-md bg-white border border-slate-200 rounded-xl shadow-xl overflow-hidden">
            <div className="flex items-center justify-between px-5 py-4 border-b border-slate-200">
              <h3 className="text-sm font-semibold text-slate-900">
                {editingSite ? 'Cập nhật website' : 'Thêm website SEO M5'}
              </h3>
              <button
                type="button"
                onClick={() => {
                  setAddOpen(false);
                  setEditingSite(null);
                }}
                className="p-1 text-slate-400 hover:text-slate-700 rounded-md"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <form onSubmit={handleSaveSite} className="p-5 space-y-4">
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">URL website</label>
                <input
                  type="text"
                  value={formUrl}
                  onChange={(e) => setFormUrl(e.target.value)}
                  placeholder="https://example.com/"
                  className="w-full px-3 py-2 text-sm font-mono border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-teal-600/20 focus:border-teal-600"
                  required
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Tên gợi nhớ</label>
                <input
                  type="text"
                  value={formName}
                  onChange={(e) => setFormName(e.target.value)}
                  placeholder="Ví dụ: Site Bóng Đá 01"
                  className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-teal-600/20 focus:border-teal-600"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  Brand (M5 SEO)
                </label>
                <input
                  type="text"
                  list="m5-brand-suggestions"
                  value={formBrand}
                  onChange={(e) => setFormBrand(e.target.value)}
                  placeholder="Ví dụ: Alpha, Beta..."
                  className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-teal-600/20 focus:border-teal-600"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Nhóm</label>
                <input
                  type="text"
                  value={formGroup}
                  onChange={(e) => setFormGroup(e.target.value)}
                  placeholder="SEO M5, Bóng đá, Tin tức..."
                  className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-teal-600/20 focus:border-teal-600"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Ghi chú</label>
                <textarea
                  value={formNotes}
                  onChange={(e) => setFormNotes(e.target.value)}
                  rows={2}
                  className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-teal-600/20 focus:border-teal-600"
                />
              </div>
              <div className="flex justify-end gap-2 pt-2 border-t border-slate-100">
                <button
                  type="button"
                  onClick={() => {
                    setAddOpen(false);
                    setEditingSite(null);
                  }}
                  className="px-4 py-2 text-xs font-medium text-slate-600 hover:bg-slate-100 rounded-lg"
                >
                  Hủy
                </button>
                <button
                  type="submit"
                  disabled={saving}
                  className="px-4 py-2 text-xs font-medium text-white bg-teal-700 hover:bg-teal-800 rounded-lg disabled:opacity-50"
                >
                  {saving ? 'Đang lưu...' : 'Lưu website'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Bulk Import Modal */}
      {bulkOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/45 p-4"
          role="dialog"
          aria-modal="true"
        >
          <div className="w-full max-w-lg bg-white border border-slate-200 rounded-xl shadow-xl overflow-hidden">
            <div className="flex items-center justify-between px-5 py-4 border-b border-slate-200">
              <h3 className="text-sm font-semibold text-slate-900">Nhập hàng loạt site SEO M5</h3>
              <button
                type="button"
                onClick={() => setBulkOpen(false)}
                className="p-1 text-slate-400 hover:text-slate-700 rounded-md"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <form onSubmit={handleBulkSave} className="p-5 space-y-4">
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  Danh sách domain hoặc URL (mỗi dòng 1 site)
                </label>
                <textarea
                  value={bulkText}
                  onChange={(e) => setBulkText(e.target.value)}
                  rows={7}
                  placeholder={`https://soikeox.com/\nhttps://biaomtv.pro/\nsite-ve-tinh-01.net`}
                  className="w-full px-3 py-2 text-xs font-mono border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-teal-600/20 focus:border-teal-600"
                  required
                />
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    Brand (M5 SEO)
                  </label>
                  <input
                    type="text"
                    list="m5-brand-suggestions"
                    value={bulkBrand}
                    onChange={(e) => setBulkBrand(e.target.value)}
                    placeholder="Ví dụ: Alpha, Beta..."
                    className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-teal-600/20 focus:border-teal-600"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    Nhóm mặc định
                  </label>
                  <input
                    type="text"
                    value={bulkGroup}
                    onChange={(e) => setBulkGroup(e.target.value)}
                    placeholder="Để trống sẽ dùng Brand"
                    className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-teal-600/20 focus:border-teal-600"
                  />
                </div>
              </div>
              <label className="flex items-center gap-2 text-xs text-slate-700 cursor-pointer">
                <input
                  type="checkbox"
                  checked={bulkUpdateExistingBrand}
                  onChange={(e) => setBulkUpdateExistingBrand(e.target.checked)}
                  className="rounded border-slate-300 text-teal-700 focus:ring-teal-600"
                />
                Cập nhật lại Brand nếu domain đã tồn tại trong danh sách
              </label>
              <label className="flex items-start gap-2.5 p-3 rounded-lg bg-slate-50 border border-slate-200 cursor-pointer">
                <input
                  type="checkbox"
                  checked={bulkCheckWithAi}
                  onChange={(e) => setBulkCheckWithAi(e.target.checked)}
                  className="mt-0.5 rounded border-slate-300 text-teal-700 focus:ring-teal-600"
                />
                <span className="text-xs text-slate-700 leading-relaxed">
                  <strong className="font-semibold text-slate-900">
                    Dùng AI kiểm tra nội dung sau khi nhập
                  </strong>{' '}
                  — AI tự phân loại và đánh dấu trạng thái <span className="font-semibold text-red-700">Bị lỗi</span> nếu trang không có nội dung hợp lệ (không cần duyệt thủ công).
                </span>
              </label>
              <div className="flex justify-end gap-2 pt-2 border-t border-slate-100">
                <button
                  type="button"
                  disabled={saving}
                  onClick={() => setBulkOpen(false)}
                  className="px-4 py-2 text-xs font-medium text-slate-600 hover:bg-slate-100 rounded-lg disabled:opacity-50"
                >
                  Hủy
                </button>
                <button
                  type="submit"
                  disabled={saving}
                  className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium text-white bg-teal-700 hover:bg-teal-800 rounded-lg disabled:opacity-50"
                >
                  {saving && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                  {saving
                    ? bulkCheckWithAi
                      ? 'Đang kiểm tra AI...'
                      : 'Đang thêm...'
                    : bulkCheckWithAi
                      ? 'Thêm & kiểm tra AI'
                      : 'Thêm danh sách'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Legacy Inactive Screenshot Review Modal */}
      {reviewOpen && (
        <InactiveReviewModal
          sites={reviewSnapshotIds
            .map((id) => sites.find((s) => s.id === id))
            .filter((s): s is SiteRecord => Boolean(s))}
          initialSiteId={reviewInitialId}
          onStatusChanged={handleStatusChange}
          onDeleteSite={handleDelete}
          onRefresh={onRefresh}
          onNotify={onNotify}
          onClose={() => setReviewOpen(false)}
        />
      )}
      <datalist id="m5-brand-suggestions">
        {brands.map((b) => (
          <option key={b} value={b} />
        ))}
      </datalist>
    </div>
  );
}

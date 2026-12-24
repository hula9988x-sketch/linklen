import {
  Camera,
  Code2,
  ExternalLink,
  Eye,
  ListPlus,
  Loader2,
  Pencil,
  Play,
  Plus,
  Search,
  Trash2,
  X,
} from 'lucide-react';
import { useState } from 'react';
import { api } from '../api.ts';
import type { ActiveScanJob, SiteRecord, SiteStatus } from '../types.ts';
import {
  formatRelativeTime,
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
  onNotify: (msg: string, type?: 'success' | 'error') => void;
}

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
  onNotify,
}: SitesTabProps) {
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState<string>('all');

  const [addOpen, setAddOpen] = useState(false);
  const [bulkOpen, setBulkOpen] = useState(false);
  const [editingSite, setEditingSite] = useState<SiteRecord | null>(null);

  const [formUrl, setFormUrl] = useState('');
  const [formName, setFormName] = useState('');
  const [formGroup, setFormGroup] = useState('SEO/Pub');
  const [formNotes, setFormNotes] = useState('');
  const [bulkText, setBulkText] = useState('');
  const [bulkGroup, setBulkGroup] = useState('SEO/Pub');
  const [bulkCheckWithAi, setBulkCheckWithAi] = useState(true);
  const [saving, setSaving] = useState(false);
  const [updatingStatusId, setUpdatingStatusId] = useState<number | null>(null);

  const [reviewOpen, setReviewOpen] = useState(false);
  const [reviewInitialId, setReviewInitialId] = useState<number | undefined>(undefined);
  const [reviewSnapshotIds, setReviewSnapshotIds] = useState<number[]>([]);

  const inactiveSites = sites.filter((s) => s.last_status === 'inactive');
  const errorSites = sites.filter((s) => s.last_status === 'error');

  const filtered = sites.filter((s) => {
    if (statusFilter !== 'all' && s.last_status !== statusFilter) return false;
    const q = search.trim().toLowerCase();
    if (!q) return true;
    return (
      s.domain.toLowerCase().includes(q) ||
      s.name.toLowerCase().includes(q) ||
      s.group_name.toLowerCase().includes(q)
    );
  });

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

  const handleScanAll = () => {
    if (sites.length === 0 || isAnyScanRunning) return;
    void onScanAll(sites);
  };

  const handleSaveSite = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    try {
      if (editingSite) {
        await api.updateSite(editingSite.id, {
          url: formUrl.trim(),
          name: formName.trim(),
          group_name: formGroup.trim(),
          notes: formNotes.trim(),
        });
        onNotify(`Đã cập nhật ${formName || formUrl}`, 'success');
        setEditingSite(null);
      } else {
        await api.createSite({
          url: formUrl.trim(),
          name: formName.trim() || undefined,
          group_name: formGroup.trim() || 'SEO/Pub',
          notes: formNotes.trim(),
        });
        onNotify(`Đã thêm website mới`, 'success');
        setAddOpen(false);
      }
      setFormUrl('');
      setFormName('');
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
      if (bulkCheckWithAi) {
        const res = await api.bulkCheckSites({
          urls: bulkText,
          group_name: bulkGroup,
        });
        onNotify(
          `Đã thêm ${res.added} site mới (${res.checkedCount} đã kiểm tra AI: ${res.activeCount} hợp lệ, ${res.errorCount} bị lỗi${res.blockedCount ? `, ${res.blockedCount} bị chặn WAF` : ''}).`,
          'success'
        );
        setBulkText('');
        setBulkOpen(false);
        await onRefresh();
      } else {
        const res = await api.bulkCreateSites({ urls: bulkText, group_name: bulkGroup });
        onNotify(
          `Đã thêm ${res.added} site mới (${res.skipped} trùng lặp${res.invalid.length ? `, ${res.invalid.length} không hợp lệ` : ''}).`,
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

  const handleDelete = async (site: SiteRecord) => {
    try {
      await api.deleteSite(site.id);
      onNotify(`Đã xóa ${site.domain} khỏi SQLite`, 'success');
      setReviewSnapshotIds((prev) => prev.filter((id) => id !== site.id));
      await onRefresh();
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Xóa thất bại', 'error');
    }
  };

  const openEditModal = (site: SiteRecord) => {
    setEditingSite(site);
    setFormUrl(site.url);
    setFormName(site.name);
    setFormGroup(site.group_name);
    setFormNotes(site.notes || '');
  };

  return (
    <div className="space-y-5">
      {/* Toolbar */}
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2 flex-1">
          <div className="relative flex-1 min-w-[200px] max-w-xs">
            <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Tìm theo domain, tên site, nhóm..."
              className="w-full pl-9 pr-3 py-2 text-sm bg-white border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-teal-600/20 focus:border-teal-600"
            />
          </div>
          <select
            value={statusFilter}
            onChange={(e) => setStatusFilter(e.target.value)}
            className="px-3 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-200 rounded-lg focus:outline-none focus:border-teal-600"
          >
            <option value="all">Tất cả trạng thái ({sites.length})</option>
            <option value="error">Bị lỗi ({errorSites.length})</option>
            {inactiveSites.length > 0 && (
              <option value="inactive">Inactive ({inactiveSites.length})</option>
            )}
            <option value="pending">Chưa quét</option>
            <option value="ok">Hoàn tất</option>
            <option value="blocked">Bị chặn / WAF</option>
          </select>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {inactiveSites.length > 0 && (
            <button
              type="button"
              onClick={() => openInactiveReview()}
              className="flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-amber-800 bg-amber-50 border border-amber-200 hover:bg-amber-100 rounded-lg transition-colors whitespace-nowrap shrink-0"
            >
              <Eye className="w-3.5 h-3.5" />
              Review Inactive ({inactiveSites.length})
            </button>
          )}
          <button
            type="button"
            onClick={() => setBulkOpen(true)}
            className="flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-200 hover:bg-slate-50 rounded-lg transition-colors whitespace-nowrap shrink-0"
          >
            <ListPlus className="w-3.5 h-3.5" />
            Nhập nhiều site
          </button>
          <button
            type="button"
            onClick={() => {
              setFormUrl('');
              setFormName('');
              setFormGroup('SEO/Pub');
              setFormNotes('');
              setAddOpen(true);
            }}
            className="flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-200 hover:bg-slate-50 rounded-lg transition-colors whitespace-nowrap shrink-0"
          >
            <Plus className="w-3.5 h-3.5" />
            Thêm site
          </button>
          <button
            type="button"
            onClick={handleScanAll}
            disabled={isAnyScanRunning || sites.length === 0}
            className="flex items-center gap-1.5 px-4 py-2 text-xs font-medium text-white bg-teal-700 hover:bg-teal-800 disabled:opacity-50 rounded-lg transition-colors whitespace-nowrap shrink-0"
          >
            {isAnyScanRunning ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
            ) : (
              <Play className="w-3.5 h-3.5" />
            )}
            {batchRunning && activeScanJob?.total
              ? `Đang quét ${activeScanJob.current}/${activeScanJob.total}...`
              : isAnyScanRunning
                ? 'Đang quét...'
                : `Quét tất cả (${sites.length})`}
          </button>
        </div>
      </div>

      {/* Sites Table */}
      <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
        {loading && sites.length === 0 ? (
          <div className="p-8 text-center text-xs text-slate-500">Đang tải danh sách site...</div>
        ) : filtered.length === 0 ? (
          <div className="p-10 text-center">
            <p className="text-sm font-medium text-slate-800">Không có website nào phù hợp</p>
            <p className="text-xs text-slate-500 mt-1">
              Thêm các site SEO/Pub của bạn để bắt đầu theo dõi banner và backlink.
            </p>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50/70 text-xs font-medium text-slate-500">
                  <th className="py-3 px-5">Website</th>
                  <th className="py-3 px-4">Trạng thái</th>
                  <th className="py-3 px-4 text-right">Banner</th>
                  <th className="py-3 px-4 text-right">Backlink</th>
                  <th className="py-3 px-4 text-right">Dofollow / No</th>
                  <th className="py-3 px-4">Lần quét cuối</th>
                  <th className="py-3 px-5 text-right">Thao tác</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 text-xs">
                {filtered.map((site) => {
                  const isScanning = scanningSiteIds.has(site.id);
                  const safeUrl = safeHttpUrl(site.url);
                  return (
                    <tr key={site.id} className="hover:bg-slate-50/80 transition-colors">
                      <td className="py-3.5 px-5 min-w-[220px]">
                        <div className="flex items-center gap-1.5 font-semibold text-slate-900">
                          <span>{site.name}</span>
                          {safeUrl && (
                            <a
                              href={safeUrl}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="text-slate-400 hover:text-teal-700"
                              aria-label={`Mở ${site.domain}`}
                            >
                              <ExternalLink className="w-3 h-3" />
                            </a>
                          )}
                        </div>
                        <div className="text-[11px] text-slate-500 mt-0.5 flex items-center gap-1.5">
                          <span className="font-mono">{site.domain}</span>
                          <span aria-hidden="true">·</span>
                          <span>{site.group_name}</span>
                        </div>
                        {site.last_error && (
                          <div className="text-[11px] text-red-600 mt-1 max-w-sm leading-snug">
                            {site.last_error}
                          </div>
                        )}
                        {site.last_status === 'inactive' && site.inactive_reason && !site.last_error && (
                          <div className="text-[11px] text-amber-700 mt-1 max-w-sm leading-snug">
                            {site.inactive_reason}
                          </div>
                        )}
                      </td>
                      <td className="py-3.5 px-4 whitespace-nowrap">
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
                              title="Xem ảnh chụp & duyệt site"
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
                      <td className="py-3.5 px-4 text-right font-mono tabular-nums">
                        <button
                          type="button"
                          onClick={() => onViewLinksForSite(site.id, 'banners')}
                          className="text-slate-900 hover:text-teal-700 hover:underline font-medium"
                        >
                          {site.banner_count ?? 0}
                        </button>
                      </td>
                      <td className="py-3.5 px-4 text-right font-mono tabular-nums">
                        <button
                          type="button"
                          onClick={() => onViewLinksForSite(site.id, 'backlinks')}
                          className="text-slate-900 hover:text-teal-700 hover:underline font-medium"
                        >
                          {(site.backlink_count ?? 0) + (site.affiliate_count ?? 0)}
                        </button>
                      </td>
                      <td className="py-3.5 px-4 text-right font-mono tabular-nums text-slate-600 whitespace-nowrap">
                        {site.dofollow_count ?? 0} / {site.nofollow_count ?? 0}
                      </td>
                      <td className="py-3.5 px-4 text-slate-500 whitespace-nowrap tabular-nums">
                        {formatRelativeTime(site.last_scanned_at)}
                      </td>
                      <td className="py-3.5 px-5 text-right whitespace-nowrap">
                        <div className="inline-flex items-center gap-1.5">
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
                            title="Quét từ mã HTML (dùng khi site bật Cloudflare)"
                            aria-label="Quét từ mã HTML"
                          >
                            <Code2 className="w-3.5 h-3.5" />
                          </button>
                          <button
                            type="button"
                            onClick={() => openEditModal(site)}
                            className="p-1.5 text-slate-500 hover:text-slate-900 hover:bg-slate-100 rounded-md transition-colors"
                            title="Chỉnh sửa site"
                            aria-label="Chỉnh sửa site"
                          >
                            <Pencil className="w-3.5 h-3.5" />
                          </button>
                          <button
                            type="button"
                            onClick={() => handleDelete(site)}
                            className="p-1.5 text-slate-400 hover:text-red-700 hover:bg-red-50 rounded-md transition-colors"
                            title="Xóa site"
                            aria-label="Xóa site"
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
        )}
      </div>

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
                {editingSite ? 'Cập nhật website' : 'Thêm website SEO/Pub'}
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
                <label className="block text-xs font-medium text-slate-700 mb-1">Nhóm / Chủ đề</label>
                <input
                  type="text"
                  value={formGroup}
                  onChange={(e) => setFormGroup(e.target.value)}
                  placeholder="SEO/Pub, Bóng đá, Tin tức..."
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
              <h3 className="text-sm font-semibold text-slate-900">Nhập hàng loạt site SEO/Pub</h3>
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
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Nhóm mặc định</label>
                <input
                  type="text"
                  value={bulkGroup}
                  onChange={(e) => setBulkGroup(e.target.value)}
                  className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-teal-600/20 focus:border-teal-600"
                />
              </div>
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

      {/* Inactive Screenshot Review Modal */}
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
    </div>
  );
}

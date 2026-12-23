import {
  Code2,
  ExternalLink,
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
import {
  formatRelativeTime,
  SITE_STATUS_LABELS,
  safeHttpUrl,
  type SiteRecord,
} from '../types.ts';

interface SitesTabProps {
  sites: SiteRecord[];
  loading: boolean;
  onRefresh: () => Promise<void>;
  onOpenHtmlForSite: (site: SiteRecord) => void;
  onViewLinksForSite: (siteId: number, mode: 'banners' | 'backlinks') => void;
  onNotify: (msg: string, type?: 'success' | 'error') => void;
}

export function SitesTab({
  sites,
  loading,
  onRefresh,
  onOpenHtmlForSite,
  onViewLinksForSite,
  onNotify,
}: SitesTabProps) {
  const [search, setSearch] = useState('');
  const [scanningIds, setScanningIds] = useState<Set<number>>(new Set());
  const [batchRunning, setBatchRunning] = useState(false);
  const [batchProgress, setBatchProgress] = useState<{ current: number; total: number; domain: string } | null>(null);

  const [addOpen, setAddOpen] = useState(false);
  const [bulkOpen, setBulkOpen] = useState(false);
  const [editingSite, setEditingSite] = useState<SiteRecord | null>(null);

  const [formUrl, setFormUrl] = useState('');
  const [formName, setFormName] = useState('');
  const [formGroup, setFormGroup] = useState('SEO/Pub');
  const [formNotes, setFormNotes] = useState('');
  const [bulkText, setBulkText] = useState('');
  const [bulkGroup, setBulkGroup] = useState('SEO/Pub');
  const [saving, setSaving] = useState(false);

  const filtered = sites.filter((s) => {
    const q = search.trim().toLowerCase();
    if (!q) return true;
    return (
      s.domain.toLowerCase().includes(q) ||
      s.name.toLowerCase().includes(q) ||
      s.group_name.toLowerCase().includes(q)
    );
  });

  const handleScanOne = async (site: SiteRecord) => {
    setScanningIds((prev) => new Set(prev).add(site.id));
    try {
      const res = await api.scanUrl({ siteId: site.id, mode: 'auto' });
      onNotify(
        `Đã quét ${site.domain}: ${res.bannersCount} banner, ${res.backlinksCount} backlink/textlink`,
        'success'
      );
      await onRefresh();
    } catch (err) {
      onNotify(
        `${site.domain}: ${err instanceof Error ? err.message : 'Quét thất bại'}`,
        'error'
      );
      await onRefresh();
    } finally {
      setScanningIds((prev) => {
        const next = new Set(prev);
        next.delete(site.id);
        return next;
      });
    }
  };

  const handleScanAll = async () => {
    if (sites.length === 0 || batchRunning) return;
    setBatchRunning(true);
    let okCount = 0;
    let failCount = 0;

    for (let i = 0; i < sites.length; i++) {
      const s = sites[i];
      setBatchProgress({ current: i + 1, total: sites.length, domain: s.domain });
      setScanningIds((prev) => new Set(prev).add(s.id));
      try {
        await api.scanUrl({ siteId: s.id, mode: 'auto' });
        okCount++;
      } catch {
        failCount++;
      } finally {
        setScanningIds((prev) => {
          const next = new Set(prev);
          next.delete(s.id);
          return next;
        });
      }
    }

    setBatchRunning(false);
    setBatchProgress(null);
    await onRefresh();
    onNotify(
      `Quét hàng loạt hoàn tất: ${okCount} thành công, ${failCount} bị chặn/lỗi.`,
      failCount > 0 && okCount === 0 ? 'error' : 'success'
    );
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
      const res = await api.bulkCreateSites({ urls: bulkText, group_name: bulkGroup });
      onNotify(
        `Đã thêm ${res.added} site mới (${res.skipped} trùng lặp${res.invalid.length ? `, ${res.invalid.length} không hợp lệ` : ''}).`,
        'success'
      );
      setBulkText('');
      setBulkOpen(false);
      await onRefresh();
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Nhập hàng loạt thất bại', 'error');
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = async (site: SiteRecord) => {
    try {
      await api.deleteSite(site.id);
      onNotify(`Đã xóa ${site.domain} khỏi SQLite`, 'success');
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
        <div className="relative flex-1 max-w-sm">
          <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Tìm theo domain, tên site, nhóm..."
            className="w-full pl-9 pr-3 py-2 text-sm bg-white border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-teal-600/20 focus:border-teal-600"
          />
        </div>
        <div className="flex flex-wrap items-center gap-2">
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
            disabled={batchRunning || sites.length === 0}
            className="flex items-center gap-1.5 px-4 py-2 text-xs font-medium text-white bg-teal-700 hover:bg-teal-800 disabled:opacity-50 rounded-lg transition-colors whitespace-nowrap shrink-0"
          >
            {batchRunning ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
            ) : (
              <Play className="w-3.5 h-3.5" />
            )}
            {batchRunning && batchProgress
              ? `Đang quét ${batchProgress.current}/${batchProgress.total}...`
              : `Quét tất cả (${sites.length})`}
          </button>
        </div>
      </div>

      {batchProgress && (
        <div className="bg-white border border-slate-200 rounded-xl px-5 py-3 flex items-center justify-between gap-4">
          <div className="text-xs text-slate-700">
            Đang quét tự động site <span className="font-mono font-medium">{batchProgress.domain}</span> ({batchProgress.current}/{batchProgress.total})
          </div>
          <div className="w-40 h-1.5 bg-slate-100 rounded-full overflow-hidden">
            <div
              className="h-full bg-teal-700 transition-all duration-300"
              style={{ width: `${(batchProgress.current / batchProgress.total) * 100}%` }}
            />
          </div>
        </div>
      )}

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
                  const isScanning = scanningIds.has(site.id);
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
                      </td>
                      <td className="py-3.5 px-4 whitespace-nowrap">
                        <span
                          className={
                            site.last_status === 'ok'
                              ? 'text-emerald-700 font-medium'
                              : site.last_status === 'pending'
                                ? 'text-slate-500'
                                : 'text-red-700 font-medium'
                          }
                        >
                          {SITE_STATUS_LABELS[site.last_status]}
                        </span>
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
                            disabled={isScanning || batchRunning}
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
                            onClick={() => onOpenHtmlForSite(site)}
                            className="p-1.5 text-slate-500 hover:text-slate-900 hover:bg-slate-100 rounded-md transition-colors"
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
              <div className="flex justify-end gap-2 pt-2 border-t border-slate-100">
                <button
                  type="button"
                  onClick={() => setBulkOpen(false)}
                  className="px-4 py-2 text-xs font-medium text-slate-600 hover:bg-slate-100 rounded-lg"
                >
                  Hủy
                </button>
                <button
                  type="submit"
                  disabled={saving}
                  className="px-4 py-2 text-xs font-medium text-white bg-teal-700 hover:bg-teal-800 rounded-lg disabled:opacity-50"
                >
                  {saving ? 'Đang thêm...' : 'Thêm danh sách'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}

import {
  Download,
  ExternalLink,
  GitBranch,
  LayoutGrid,
  List,
  Loader2,
  Pencil,
  Search,
  Trash2,
  X,
} from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { api } from '../api.ts';
import {
  CATEGORY_LABELS,
  type ExtractedLinkRecord,
  formatShortDateTime,
  LINK_TYPE_LABELS,
  PLACEMENT_LABELS,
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
  onNotify: (msg: string, type?: 'success' | 'error') => void;
}

export function LinksTab({
  mode,
  sites,
  initialSiteFilter,
  refreshSignal,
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
  const [viewMode, setViewMode] = useState<'grid' | 'table'>(mode === 'banners' ? 'grid' : 'table');

  const [editing, setEditing] = useState<ExtractedLinkRecord | null>(null);
  const [editBrand, setEditBrand] = useState('');
  const [editCategory, setEditCategory] = useState('banner');
  const [editPlacement, setEditPlacement] = useState('unknown');
  const [editStatus, setEditStatus] = useState('active');
  const [editNote, setEditNote] = useState('');
  const [saving, setSaving] = useState(false);

  const [tracingLinkIds, setTracingLinkIds] = useState<Set<number>>(new Set());
  const [batchTracing, setBatchTracing] = useState(false);
  const [redirectModalLink, setRedirectModalLink] = useState<ExtractedLinkRecord | null>(null);

  useEffect(() => {
    setCategoryFilter(mode === 'banners' ? 'banners_group' : 'backlinks_group');
    setViewMode(mode === 'banners' ? 'grid' : 'table');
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
        q: search.trim() || undefined,
        limit: 300,
      });
      setLinks(res.links);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Không thể tải danh sách liên kết', 'error');
    } finally {
      setLoading(false);
    }
  }, [siteFilter, categoryFilter, linkTypeFilter, placementFilter, search, onNotify]);

  useEffect(() => {
    const timer = setTimeout(() => {
      void loadLinks();
    }, search ? 220 : 0);
    return () => clearTimeout(timer);
  }, [loadLinks, refreshSignal, search]);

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
      onNotify(
        `Đã kiểm tra redirect: ${res.trace.redirectCount} lần chuyển hướng → ${res.trace.finalDomain || '—'}`,
        'success'
      );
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

  const handleTraceBatch = async () => {
    const uncheckedIds = links
      .filter((l) => !l.redirect_checked_at)
      .slice(0, 20)
      .map((l) => l.id);
    if (uncheckedIds.length === 0) {
      onNotify('Tất cả link đang hiển thị đều đã được kiểm tra redirect.', 'success');
      return;
    }
    setBatchTracing(true);
    try {
      const res = await api.traceLinksBatch({ linkIds: uncheckedIds });
      onNotify(`Đã kiểm tra chuỗi redirect cho ${res.traced} liên kết.`, 'success');
      await loadLinks();
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Kiểm tra redirect hàng loạt thất bại', 'error');
    } finally {
      setBatchTracing(false);
    }
  };

  const csvHref = `/api/export/csv?category=${encodeURIComponent(
    mode === 'banners' ? 'banners_group' : 'backlinks_group'
  )}${siteFilter !== 'all' ? `&site_id=${encodeURIComponent(siteFilter)}` : ''}`;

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

  return (
    <div className="space-y-5">
      {/* Filter Toolbar */}
      <div className="bg-white border border-slate-200 rounded-xl p-4 space-y-3">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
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

          <div className="flex items-center gap-2 shrink-0">
            <div className="inline-flex items-center p-1 bg-slate-100 rounded-lg">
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
            </div>
            <button
              type="button"
              disabled={batchTracing || links.length === 0}
              onClick={() => void handleTraceBatch()}
              className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-teal-800 bg-teal-50 border border-teal-200 hover:bg-teal-100 disabled:opacity-50 rounded-lg transition-colors whitespace-nowrap shrink-0"
              title="Kiểm tra số lần redirect & link đích cuối cùng (tối đa 20 link chưa kiểm tra)"
            >
              {batchTracing ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <GitBranch className="w-3.5 h-3.5" />
              )}
              {batchTracing ? 'Đang check...' : 'Check redirect'}
            </button>
            <a
              href={csvHref}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-200 hover:bg-slate-50 rounded-lg transition-colors whitespace-nowrap shrink-0"
            >
              <Download className="w-3.5 h-3.5" />
              Xuất CSV
            </a>
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
          <div className="relative">
            <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Tìm brand, URL đích, anchor..."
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

          <select
            value={placementFilter}
            onChange={(e) => setPlacementFilter(e.target.value)}
            className="px-3 py-1.5 text-xs bg-slate-50 border border-slate-200 rounded-lg focus:outline-none focus:bg-white focus:border-teal-600"
          >
            <option value="all">Mọi vị trí đặt</option>
            {Object.entries(PLACEMENT_LABELS).map(([k, label]) => (
              <option key={k} value={k}>
                {label}
              </option>
            ))}
          </select>
        </div>
      </div>

      {/* Count summary */}
      <div className="flex items-center justify-between text-xs text-slate-500 px-1">
        <span className="tabular-nums">
          Hiển thị <span className="font-mono font-medium text-slate-800">{links.length}</span> kết quả mới nhất từ SQLite
        </span>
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
            Hãy quét các site SEO/Pub trong danh sách hoặc thay đổi điều kiện lọc ở trên.
          </p>
        </div>
      ) : viewMode === 'grid' ? (
        <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">
          {links.map((item) => {
            const safeTarget = safeHttpUrl(item.target_url);
            return (
              <article
                key={item.id}
                className="bg-white border border-slate-200 rounded-xl p-4 flex flex-col gap-3 hover:border-slate-300 transition-colors"
              >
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
                    <span className="font-mono text-slate-700">{item.site_domain}</span>
                    <span aria-hidden="true">·</span>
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
                  {(item.user_note || item.ai_note) && (
                    <p className="text-[11px] text-slate-500 line-clamp-2 leading-relaxed">
                      {item.user_note || item.ai_note}
                    </p>
                  )}
                  <div className="pt-1 flex items-center justify-between gap-2 text-[11px]">
                    {item.redirect_checked_at ? (
                      <button
                        type="button"
                        onClick={() => setRedirectModalLink(item)}
                        className="inline-flex items-center gap-1 font-mono text-teal-800 hover:underline truncate"
                        title={`Domain cuối: ${item.final_domain || '—'} (bấm xem chi tiết)`}
                      >
                        <GitBranch className="w-3 h-3 shrink-0" />
                        <span className="truncate">
                          {item.redirect_count ?? 0} redirect → {item.final_domain || '—'}
                        </span>
                      </button>
                    ) : (
                      <button
                        type="button"
                        disabled={tracingLinkIds.has(item.id)}
                        onClick={() => void handleTraceOne(item, true)}
                        className="inline-flex items-center gap-1 text-slate-500 hover:text-teal-700 disabled:opacity-50"
                      >
                        {tracingLinkIds.has(item.id) ? (
                          <Loader2 className="w-3 h-3 animate-spin" />
                        ) : (
                          <GitBranch className="w-3 h-3" />
                        )}
                        Kiểm tra redirect
                      </button>
                    )}
                  </div>
                </div>
                <div className="pt-2.5 border-t border-slate-100 flex items-center justify-between text-[11px]">
                  <span
                    className={
                      item.user_status === 'verified'
                        ? 'text-emerald-700 font-medium'
                        : item.user_status === 'check'
                          ? 'text-amber-700 font-medium'
                          : item.user_status === 'removed'
                            ? 'text-slate-400 line-through'
                            : 'text-slate-600'
                    }
                  >
                    {USER_STATUS_LABELS[item.user_status]}
                  </span>
                  <div className="flex items-center gap-1">
                    <button
                      type="button"
                      disabled={tracingLinkIds.has(item.id)}
                      onClick={() =>
                        item.redirect_checked_at ? setRedirectModalLink(item) : void handleTraceOne(item, true)
                      }
                      className="p-1.5 text-teal-700 hover:bg-teal-50 disabled:opacity-50 rounded-md"
                      title="Chi tiết chuỗi redirect"
                      aria-label="Kiểm tra redirect"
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
                      aria-label="Sửa thông tin"
                    >
                      <Pencil className="w-3.5 h-3.5" />
                    </button>
                    <button
                      type="button"
                      onClick={() => handleDeleteLink(item.id)}
                      className="p-1.5 text-slate-400 hover:text-red-700 hover:bg-red-50 rounded-md"
                      aria-label="Xóa liên kết"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>
              </article>
            );
          })}
        </div>
      ) : (
        <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50/70 text-xs font-medium text-slate-500">
                  <th className="py-2.5 px-4">Site nguồn</th>
                  <th className="py-2.5 px-4">Brand / Anchor</th>
                  <th className="py-2.5 px-4">Link đích</th>
                  <th className="py-2.5 px-4">Phân loại · Vị trí</th>
                  <th className="py-2.5 px-4">SEO</th>
                  <th className="py-2.5 px-4">Trạng thái</th>
                  <th className="py-2.5 px-4 text-right">Thao tác</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 text-xs">
                {links.map((item) => {
                  const safeTarget = safeHttpUrl(item.target_url);
                  return (
                    <tr key={item.id} className="hover:bg-slate-50/80 transition-colors">
                      <td className="py-3 px-4 whitespace-nowrap">
                        <div className="font-mono font-medium text-slate-800">{item.site_domain}</div>
                        <div className="text-[11px] text-slate-400 tabular-nums">
                          {formatShortDateTime(item.created_at)}
                        </div>
                      </td>
                      <td className="py-3 px-4 max-w-[200px]">
                        <div className="font-medium text-slate-900 truncate">
                          {item.brand_name || '—'}
                        </div>
                        <div className="text-[11px] text-slate-500 truncate" title={item.anchor_text}>
                          {item.anchor_text || '(không có anchor)'}
                        </div>
                      </td>
                      <td className="py-3 px-4 max-w-[260px]">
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
                        <div className="text-[11px] font-mono text-slate-400 truncate">
                          {item.target_domain}
                        </div>
                        <div className="mt-1">
                          {item.redirect_checked_at ? (
                            <button
                              type="button"
                              onClick={() => setRedirectModalLink(item)}
                              className="inline-flex items-center gap-1 text-[11px] font-mono text-teal-800 hover:underline truncate max-w-full"
                            >
                              <GitBranch className="w-3 h-3 shrink-0" />
                              <span className="truncate">
                                {item.redirect_count ?? 0} hop → {item.final_domain || '—'}
                              </span>
                            </button>
                          ) : (
                            <button
                              type="button"
                              disabled={tracingLinkIds.has(item.id)}
                              onClick={() => void handleTraceOne(item, true)}
                              className="inline-flex items-center gap-1 text-[11px] text-slate-500 hover:text-teal-700 disabled:opacity-50"
                            >
                              {tracingLinkIds.has(item.id) ? (
                                <Loader2 className="w-3 h-3 animate-spin" />
                              ) : (
                                <GitBranch className="w-3 h-3" />
                              )}
                              Check redirect
                            </button>
                          )}
                        </div>
                      </td>
                      <td className="py-3 px-4 whitespace-nowrap text-slate-600">
                        <div>{CATEGORY_LABELS[item.category]}</div>
                        <div className="text-[11px] text-slate-400">{PLACEMENT_LABELS[item.placement]}</div>
                      </td>
                      <td className="py-3 px-4 whitespace-nowrap">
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
                      <td className="py-3 px-4 whitespace-nowrap text-slate-600">
                        <span
                          className={
                            item.user_status === 'verified'
                              ? 'text-emerald-700 font-medium'
                              : item.user_status === 'check'
                                ? 'text-amber-700 font-medium'
                                : ''
                          }
                        >
                          {USER_STATUS_LABELS[item.user_status]}
                        </span>
                      </td>
                      <td className="py-3 px-4 text-right whitespace-nowrap">
                        <div className="inline-flex items-center gap-1">
                          <button
                            type="button"
                            disabled={tracingLinkIds.has(item.id)}
                            onClick={() =>
                              item.redirect_checked_at ? setRedirectModalLink(item) : void handleTraceOne(item, true)
                            }
                            className="p-1.5 text-teal-700 hover:bg-teal-50 disabled:opacity-50 rounded-md"
                            title="Xem / kiểm tra redirect"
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

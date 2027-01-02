import { ArrowRightLeft, Copy, ExternalLink, Loader2, Play, Search, Sparkles, Square } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { api } from '../api.ts';
import { copyLinesToClipboard } from '../utils/clipboard.ts';
import { type PrecheckProgress, runPrecheckInChunks } from '../utils/precheck.ts';
import {
  AI_PROVIDER_LABELS,
  CATEGORY_LABELS,
  formatShortDateTime,
  type LinkCategory,
  SCAN_MODE_LABELS,
  type ScanDiffResponse,
  type ScanRecord,
  SITE_STATUS_LABELS,
  type SiteRecord,
  safeHttpUrl,
} from '../types.ts';

interface HistoryTabProps {
  sites: SiteRecord[];
  refreshSignal: number;
  isAnyScanRunning: boolean;
  onScanSites: (list: SiteRecord[]) => Promise<void>;
  onNotify: (msg: string, type?: 'success' | 'error') => void;
}

export function HistoryTab({
  sites,
  refreshSignal,
  isAnyScanRunning,
  onScanSites,
  onNotify,
}: HistoryTabProps) {
  const [scans, setScans] = useState<ScanRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [selectedScan, setSelectedScan] = useState<ScanRecord | null>(null);
  const [diff, setDiff] = useState<ScanDiffResponse | null>(null);
  const [loadingDiff, setLoadingDiff] = useState(false);

  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState<'all' | 'ok' | 'blocked' | 'error'>('all');
  const [selectedSiteIds, setSelectedSiteIds] = useState<Set<number>>(new Set());
  const [prechecking, setPrechecking] = useState(false);
  const [precheckProgress, setPrecheckProgress] = useState<PrecheckProgress | null>(null);
  const precheckStopRef = useRef(false);

  useEffect(() => {
    let active = true;
    const load = async () => {
      setLoading(true);
      try {
        const res = await api.getScans();
        if (active) {
          setScans(res.scans);
        }
      } catch (err) {
        onNotify(err instanceof Error ? err.message : 'Không thể tải lịch sử quét', 'error');
      } finally {
        if (active) setLoading(false);
      }
    };
    void load();
    return () => {
      active = false;
    };
  }, [refreshSignal, onNotify]);

  const filteredScans = useMemo(() => {
    const q = search.trim().toLowerCase();
    return scans.filter((sc) => {
      if (statusFilter !== 'all' && sc.status !== statusFilter) return false;
      if (!q) return true;
      return (
        sc.domain.toLowerCase().includes(q) ||
        sc.site_name.toLowerCase().includes(q) ||
        (sc.ai_summary || '').toLowerCase().includes(q) ||
        (sc.error_message || '').toLowerCase().includes(q)
      );
    });
  }, [scans, search, statusFilter]);

  const uniqueFilteredSiteIds = useMemo(
    () => Array.from(new Set(filteredScans.map((sc) => sc.site_id))),
    [filteredScans]
  );

  const targetSites = useMemo(() => {
    const ids = selectedSiteIds.size > 0 ? selectedSiteIds : new Set(uniqueFilteredSiteIds);
    return sites.filter((s) => ids.has(s.id));
  }, [selectedSiteIds, uniqueFilteredSiteIds, sites]);

  const allFilteredSitesSelected =
    uniqueFilteredSiteIds.length > 0 &&
    uniqueFilteredSiteIds.every((id) => selectedSiteIds.has(id));

  const toggleSelectAll = () => {
    setSelectedSiteIds((prev) => {
      const next = new Set(prev);
      if (allFilteredSitesSelected) {
        for (const id of uniqueFilteredSiteIds) next.delete(id);
      } else {
        for (const id of uniqueFilteredSiteIds) next.add(id);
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

  const handlePrecheckSelected = async () => {
    if (prechecking || targetSites.length === 0) return;
    precheckStopRef.current = false;
    setPrechecking(true);
    try {
      const res = await runPrecheckInChunks({
        siteIds: targetSites.map((s) => s.id),
        mode: 'auto',
        shouldStop: () => precheckStopRef.current,
        onProgress: setPrecheckProgress,
      });
      onNotify(
        `${res.stopped ? 'Đã dừng kiểm tra' : 'Hoàn tất check sẵn sàng crawl'} (${res.checked}/${res.total} site): ${res.ready} Ready, ${res.notReady} Not ready.`,
        'success'
      );
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Kiểm tra sẵn sàng crawl thất bại', 'error');
    } finally {
      setPrechecking(false);
      setPrecheckProgress(null);
      precheckStopRef.current = false;
    }
  };

  const handleSelectScan = async (scan: ScanRecord) => {
    setSelectedScan(scan);
    if (scan.status !== 'ok') {
      setDiff(null);
      return;
    }
    setLoadingDiff(true);
    try {
      const res = await api.getScanDiff(scan.id);
      setDiff(res);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Không thể so sánh thay đổi', 'error');
    } finally {
      setLoadingDiff(false);
    }
  };

  return (
    <div className="grid grid-cols-1 xl:grid-cols-3 gap-6">
      <div className="xl:col-span-2 bg-white border border-slate-200 rounded-xl overflow-hidden">
        <div className="px-5 py-4 border-b border-slate-200 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h3 className="text-sm font-semibold text-slate-900">Lịch sử quét &amp; Tóm tắt AI</h3>
              <p className="text-xs text-slate-500 mt-0.5">
                Chọn site để quét lại đồng loạt hoặc nhấn vào lượt quét để xem biến động thêm/gỡ link.
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                disabled={targetSites.length === 0}
                onClick={() => {
                  void copyLinesToClipboard(targetSites.map((s) => s.domain)).then((res) => {
                    if (res.ok) onNotify(`Đã copy ${res.count} domain vào clipboard.`, 'success');
                    else onNotify('Không thể copy vào clipboard.', 'error');
                  });
                }}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-200 hover:bg-slate-50 disabled:opacity-40 rounded-lg whitespace-nowrap shrink-0"
              >
                <Copy className="w-3.5 h-3.5" />
                Copy domain ({targetSites.length})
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
                  disabled={isAnyScanRunning || targetSites.length === 0}
                  onClick={() => void handlePrecheckSelected()}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-teal-800 bg-white border border-teal-200 hover:bg-teal-50 disabled:opacity-40 rounded-lg whitespace-nowrap shrink-0"
                  title="Kiểm tra miễn phí xem các domain đã chọn/đang lọc có sẵn sàng crawl hay không trước khi quét lại"
                >
                  <Sparkles className="w-3.5 h-3.5" />
                  Check sẵn sàng crawl ({targetSites.length})
                </button>
              )}
              <button
                type="button"
                disabled={isAnyScanRunning || prechecking || targetSites.length === 0}
                onClick={() => void onScanSites(targetSites)}
                className="inline-flex items-center gap-1.5 px-3.5 py-1.5 text-xs font-medium text-white bg-teal-700 hover:bg-teal-800 disabled:opacity-50 rounded-lg whitespace-nowrap shrink-0"
              >
                {isAnyScanRunning ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <Play className="w-3.5 h-3.5" />
                )}
                {selectedSiteIds.size > 0
                  ? `Quét lại đã chọn (${targetSites.length})`
                  : `Quét theo bộ lọc (${targetSites.length})`}
              </button>
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <label className="inline-flex items-center gap-1.5 text-xs text-slate-600 cursor-pointer mr-1">
              <input
                type="checkbox"
                checked={allFilteredSitesSelected}
                onChange={toggleSelectAll}
                className="rounded border-slate-300 text-teal-700 focus:ring-teal-600"
              />
              Chọn tất cả site đang lọc
            </label>
            <div className="relative flex-1 min-w-[180px] max-w-xs">
              <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="text"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Lọc theo domain, tóm tắt..."
                className="w-full pl-8 pr-2.5 py-1.5 text-xs bg-slate-50 border border-slate-200 rounded-lg focus:outline-none focus:bg-white focus:border-teal-600"
              />
            </div>
            <select
              value={statusFilter}
              onChange={(e) => setStatusFilter(e.target.value as typeof statusFilter)}
              className="px-2.5 py-1.5 text-xs bg-slate-50 border border-slate-200 rounded-lg"
            >
              <option value="all">Mọi trạng thái</option>
              <option value="ok">Hoàn tất</option>
              <option value="blocked">Bị chặn / WAF</option>
              <option value="error">Bị lỗi</option>
            </select>
          </div>
        </div>

        {loading ? (
          <div className="p-8 text-center text-xs text-slate-500">Đang tải lịch sử...</div>
        ) : filteredScans.length === 0 ? (
          <div className="p-10 text-center text-xs text-slate-500">
            Không có lượt quét nào khớp bộ lọc.
          </div>
        ) : (
          <div className="divide-y divide-slate-100">
            {filteredScans.map((sc) => {
              const active = selectedScan?.id === sc.id;
              const checked = selectedSiteIds.has(sc.site_id);
              return (
                <div
                  key={sc.id}
                  className={`flex items-start gap-3 px-5 py-4 transition-colors ${
                    active ? 'bg-teal-50/70' : checked ? 'bg-teal-50/30' : 'hover:bg-slate-50'
                  }`}
                >
                  <input
                    type="checkbox"
                    aria-label={`Chọn site ${sc.domain}`}
                    checked={checked}
                    onChange={() => toggleSelectSite(sc.site_id)}
                    className="mt-1 rounded border-slate-300 text-teal-700 focus:ring-teal-600 shrink-0"
                  />
                  <button
                    type="button"
                    onClick={() => handleSelectScan(sc)}
                    className="flex-1 text-left min-w-0"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex items-center gap-2 text-xs">
                        <span className="font-semibold text-slate-900">{sc.site_name}</span>
                        <span className="font-mono text-slate-500">{sc.domain}</span>
                        <span aria-hidden="true" className="text-slate-300">
                          ·
                        </span>
                        <span
                          className={
                            sc.status === 'ok'
                              ? 'text-emerald-700 font-medium'
                              : 'text-red-700 font-medium'
                          }
                        >
                          {SITE_STATUS_LABELS[sc.status]}
                        </span>
                      </div>
                      <span className="text-[11px] font-mono text-slate-500 tabular-nums">
                        {formatShortDateTime(sc.created_at)}
                      </span>
                    </div>

                    <div className="mt-1.5 text-[11px] text-slate-500 flex flex-wrap items-center gap-x-2 gap-y-0.5 tabular-nums">
                      <span>{SCAN_MODE_LABELS[sc.scan_mode]}</span>
                      {sc.ai_provider && (
                        <>
                          <span aria-hidden="true">·</span>
                          <span>
                            {AI_PROVIDER_LABELS[sc.ai_provider] || sc.ai_provider}
                            {sc.ai_model ? ` (${sc.ai_model})` : ''}
                          </span>
                        </>
                      )}
                      <span aria-hidden="true">·</span>
                      <span>{sc.banners_count} banner</span>
                      <span aria-hidden="true">·</span>
                      <span>{sc.backlinks_count} backlink</span>
                      <span aria-hidden="true">·</span>
                      <span>{(sc.duration_ms / 1000).toFixed(1)}s</span>
                    </div>

                    {sc.ai_summary && (
                      <p className="mt-2 text-xs text-slate-700 leading-relaxed">{sc.ai_summary}</p>
                    )}
                    {sc.error_message && (
                      <p className="mt-2 text-xs text-red-700 leading-relaxed">{sc.error_message}</p>
                    )}
                  </button>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* Diff Inspector Panel */}
      <div className="bg-white border border-slate-200 rounded-xl p-5 h-fit sticky top-20">
        <div className="flex items-center gap-2 pb-3 border-b border-slate-100">
          <ArrowRightLeft className="w-4 h-4 text-teal-700" />
          <h3 className="text-sm font-semibold text-slate-900">Biến động liên kết</h3>
        </div>

        {!selectedScan ? (
          <p className="text-xs text-slate-500 py-8 text-center">
            Nhấn vào một lượt quét bên trái để kiểm tra banner/backlink nào vừa được gắn thêm hoặc gỡ bỏ.
          </p>
        ) : selectedScan.status !== 'ok' ? (
          <div className="py-6 text-xs text-red-700 space-y-1">
            <p className="font-medium">Lượt quét này không thành công.</p>
            <p className="text-slate-600">{selectedScan.error_message}</p>
          </div>
        ) : loadingDiff ? (
          <div className="py-10 flex items-center justify-center gap-2 text-xs text-slate-500">
            <Loader2 className="w-4 h-4 animate-spin" />
            Đang đối chiếu lịch sử...
          </div>
        ) : diff ? (
          <div className="mt-4 space-y-4">
            <div className="text-xs text-slate-600">
              {diff.hasPrevious
                ? `So sánh với lần quét ${formatShortDateTime(diff.previousScannedAt)}:`
                : 'Đây là lượt quét đầu tiên thành công của site này.'}
            </div>

            <div className="grid grid-cols-3 gap-2 text-center bg-slate-50 border border-slate-200 rounded-lg p-3">
              <div>
                <div className="text-base font-mono font-semibold text-emerald-700 tabular-nums">
                  +{diff.added.length}
                </div>
                <div className="text-[11px] text-slate-500">Mới gắn</div>
              </div>
              <div>
                <div className="text-base font-mono font-semibold text-red-700 tabular-nums">
                  -{diff.removed.length}
                </div>
                <div className="text-[11px] text-slate-500">Đã gỡ</div>
              </div>
              <div>
                <div className="text-base font-mono font-semibold text-slate-800 tabular-nums">
                  {diff.unchangedCount}
                </div>
                <div className="text-[11px] text-slate-500">Giữ nguyên</div>
              </div>
            </div>

            {diff.added.length > 0 && (
              <div>
                <h4 className="text-xs font-semibold text-emerald-800 mb-2">
                  Liên kết mới phát hiện ({diff.added.length})
                </h4>
                <div className="space-y-2 max-h-56 overflow-y-auto pr-1">
                  {diff.added.map((a, idx) => {
                    const safeUrl = safeHttpUrl(a.target_url);
                    return (
                      <div key={idx} className="text-[11px] pb-2 border-b border-slate-100 last:border-0">
                        <div className="font-medium text-slate-900 flex items-center justify-between gap-2">
                          <span className="truncate">{a.brand_name || a.target_domain}</span>
                          <span className="text-slate-400 shrink-0">
                            {CATEGORY_LABELS[a.category as LinkCategory] || a.category}
                          </span>
                        </div>
                        {safeUrl ? (
                          <a
                            href={safeUrl}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="font-mono text-teal-800 hover:underline flex items-center gap-1 truncate mt-0.5"
                          >
                            <span className="truncate">{a.target_url}</span>
                            <ExternalLink className="w-2.5 h-2.5 shrink-0" />
                          </a>
                        ) : (
                          <div className="font-mono text-slate-500 truncate mt-0.5">{a.target_url}</div>
                        )}
                      </div>
                    );
                  })}
                </div>
              </div>
            )}

            {diff.removed.length > 0 && (
              <div>
                <h4 className="text-xs font-semibold text-red-800 mb-2">
                  Liên kết đã gỡ bỏ ({diff.removed.length})
                </h4>
                <div className="space-y-2 max-h-56 overflow-y-auto pr-1">
                  {diff.removed.map((r, idx) => (
                    <div key={idx} className="text-[11px] pb-2 border-b border-slate-100 last:border-0">
                      <div className="font-medium text-slate-700 line-through truncate">
                        {r.brand_name || r.target_domain}
                      </div>
                      <div className="font-mono text-slate-400 truncate mt-0.5">{r.target_url}</div>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>
        ) : null}
      </div>
    </div>
  );
}

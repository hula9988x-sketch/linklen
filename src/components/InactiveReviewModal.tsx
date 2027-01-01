import {
  Camera,
  ChevronLeft,
  ChevronRight,
  ExternalLink,
  Loader2,
  Trash2,
  X,
} from 'lucide-react';
import { useEffect, useState } from 'react';
import { api, fetchBlobWithAuth } from '../api.ts';
import {
  safeHttpUrl,
  SITE_STATUS_LABELS,
  type SiteRecord,
  type SiteStatus,
} from '../types.ts';

interface InactiveReviewModalProps {
  sites: SiteRecord[];
  initialSiteId?: number;
  onStatusChanged: (siteId: number, status: SiteStatus) => Promise<void>;
  onDeleteSite: (site: SiteRecord) => Promise<void>;
  onRefresh: () => Promise<void>;
  onNotify: (msg: string, type?: 'success' | 'error') => void;
  onClose: () => void;
}

export function InactiveReviewModal({
  sites,
  initialSiteId,
  onStatusChanged,
  onDeleteSite,
  onRefresh,
  onNotify,
  onClose,
}: InactiveReviewModalProps) {
  const [index, setIndex] = useState(() => {
    if (!initialSiteId) return 0;
    const found = sites.findIndex((s) => s.id === initialSiteId);
    return found >= 0 ? found : 0;
  });
  const [imgKey, setImgKey] = useState(() => Date.now());
  const [imgError, setImgError] = useState(false);
  const [imgBlobUrl, setImgBlobUrl] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [capturing, setCapturing] = useState(false);

  const safeIndex = Math.min(index, Math.max(0, sites.length - 1));
  const current = sites[safeIndex];

  useEffect(() => {
    let active = true;
    let createdUrl: string | null = null;
    setImgError(false);
    setImgBlobUrl(null);
    if (!current?.id || !current?.screenshot_path) return;
    void fetchBlobWithAuth(`/api/sites/${current.id}/screenshot?t=${imgKey}`)
      .then((blob) => {
        if (!active) return;
        createdUrl = URL.createObjectURL(blob);
        setImgBlobUrl(createdUrl);
      })
      .catch(() => {
        if (active) setImgError(true);
      });
    return () => {
      active = false;
      if (createdUrl) URL.revokeObjectURL(createdUrl);
    };
  }, [current?.id, current?.screenshot_path, imgKey]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'ArrowLeft') {
        setIndex((i) => Math.max(0, i - 1));
      } else if (e.key === 'ArrowRight') {
        setIndex((i) => Math.min(sites.length - 1, i + 1));
      } else if (e.key === 'Escape') {
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onClose, sites.length]);

  if (!current) {
    return (
      <div
        className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/55 p-4"
        role="dialog"
        aria-modal="true"
      >
        <div className="w-full max-w-md bg-white border border-slate-200 rounded-xl p-6 text-center space-y-4">
          <p className="text-sm font-medium text-slate-800">Không còn site Inactive nào để duyệt</p>
          <button
            type="button"
            onClick={onClose}
            className="px-4 py-2 text-xs font-medium text-white bg-teal-700 hover:bg-teal-800 rounded-lg"
          >
            Đóng
          </button>
        </div>
      </div>
    );
  }

  const safeUrl = safeHttpUrl(current.url);
  const hasScreenshot = Boolean(current.screenshot_path) && !imgError;

  const handleSetStatus = async (status: SiteStatus, advance = false) => {
    setBusy(true);
    try {
      await onStatusChanged(current.id, status);
      if (advance && safeIndex < sites.length - 1) {
        setIndex((i) => i + 1);
      }
    } finally {
      setBusy(false);
    }
  };

  const handleRecapture = async () => {
    setCapturing(true);
    try {
      await api.recaptureSiteScreenshot(current.id);
      setImgError(false);
      setImgKey(Date.now());
      await onRefresh();
      onNotify(`Đã chụp lại màn hình ${current.domain}`, 'success');
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Chụp hình thất bại', 'error');
    } finally {
      setCapturing(false);
    }
  };

  const handleDelete = async () => {
    setBusy(true);
    try {
      await onDeleteSite(current);
      if (safeIndex >= sites.length - 1 && safeIndex > 0) {
        setIndex(safeIndex - 1);
      }
    } finally {
      setBusy(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/60 p-4"
      role="dialog"
      aria-modal="true"
    >
      <div className="w-full max-w-4xl bg-white border border-slate-200 rounded-xl shadow-2xl overflow-hidden flex flex-col max-h-[92vh]">
        {/* Header */}
        <div className="flex items-center justify-between gap-4 px-5 py-3.5 border-b border-slate-200 shrink-0">
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <h3 className="text-sm font-semibold text-slate-900 truncate">
                Duyệt site Inactive ({safeIndex + 1}/{sites.length})
              </h3>
              <span className="text-[11px] font-mono text-slate-500">
                ← / → để chuyển nhanh
              </span>
            </div>
            <div className="mt-0.5 flex items-center gap-2 text-xs">
              <span className="font-mono font-medium text-teal-800 truncate">{current.domain}</span>
              {safeUrl && (
                <a
                  href={safeUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="text-slate-400 hover:text-teal-700 shrink-0"
                  title="Mở trang trong tab mới"
                >
                  <ExternalLink className="w-3.5 h-3.5" />
                </a>
              )}
              {current.last_http_status && (
                <span className="font-mono text-[11px] text-slate-500">
                  HTTP {current.last_http_status}
                </span>
              )}
            </div>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              disabled={capturing}
              onClick={() => void handleRecapture()}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-200 hover:bg-slate-50 disabled:opacity-50 rounded-lg transition-colors"
            >
              {capturing ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <Camera className="w-3.5 h-3.5" />
              )}
              Chụp lại
            </button>
            <button
              type="button"
              onClick={onClose}
              className="p-1.5 text-slate-400 hover:text-slate-800 rounded-md"
              aria-label="Đóng"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* Reason banner */}
        <div className="px-5 py-2.5 bg-amber-50/70 border-b border-amber-200/70 flex flex-wrap items-center justify-between gap-2 text-xs shrink-0">
          <div className="text-amber-900">
            <span className="font-semibold">Đánh giá AI:</span>{' '}
            <span>{current.inactive_reason || current.last_error || 'Không phát hiện nội dung hoạt động.'}</span>
          </div>
          <span
            className={`font-medium whitespace-nowrap ${
              current.last_status === 'inactive'
                ? 'text-amber-800'
                : current.last_status === 'pending'
                  ? 'text-teal-800'
                  : current.last_status === 'ok'
                    ? 'text-emerald-700'
                    : 'text-red-700'
            }`}
          >
            Trạng thái hiện tại: {SITE_STATUS_LABELS[current.last_status]}
          </span>
        </div>

        {/* Screenshot canvas */}
        <div className="flex-1 min-h-0 bg-slate-100 p-4 flex items-center justify-center overflow-auto">
          {hasScreenshot && imgBlobUrl ? (
            <img
              key={`${current.id}-${imgKey}`}
              src={imgBlobUrl}
              alt={`Ảnh chụp màn hình ${current.domain}`}
              onError={() => setImgError(true)}
              className="max-w-full max-h-[56vh] rounded-lg border border-slate-300 shadow-sm bg-white object-contain"
            />
          ) : (
            <div className="w-full max-w-lg py-16 px-6 text-center bg-white border border-dashed border-slate-300 rounded-xl space-y-3">
              <Camera className="w-8 h-8 text-slate-300 mx-auto" />
              <p className="text-sm font-medium text-slate-700">Chưa có ảnh chụp màn hình</p>
              <p className="text-xs text-slate-500">
                Có thể tên miền không phản hồi khi kiểm tra tự động hoặc ảnh đã bị xóa. Bạn có thể thử chụp lại trực tiếp.
              </p>
              <button
                type="button"
                disabled={capturing}
                onClick={() => void handleRecapture()}
                className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium text-white bg-teal-700 hover:bg-teal-800 disabled:opacity-50 rounded-lg"
              >
                {capturing ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Camera className="w-3.5 h-3.5" />}
                Chụp màn hình ngay
              </button>
            </div>
          )}
        </div>

        {/* Controls Footer */}
        <div className="px-5 py-3.5 border-t border-slate-200 bg-white flex flex-col sm:flex-row sm:items-center justify-between gap-3 shrink-0">
          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={safeIndex <= 0}
              onClick={() => setIndex((i) => Math.max(0, i - 1))}
              className="inline-flex items-center gap-1 px-3 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-200 hover:bg-slate-50 disabled:opacity-40 rounded-lg"
            >
              <ChevronLeft className="w-4 h-4" />
              Back
            </button>
            <button
              type="button"
              disabled={safeIndex >= sites.length - 1}
              onClick={() => setIndex((i) => Math.min(sites.length - 1, i + 1))}
              className="inline-flex items-center gap-1 px-3 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-200 hover:bg-slate-50 disabled:opacity-40 rounded-lg"
            >
              Next
              <ChevronRight className="w-4 h-4" />
            </button>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={busy}
              onClick={() => void handleSetStatus('inactive', true)}
              className={`px-3 py-2 text-xs font-medium rounded-lg border transition-colors disabled:opacity-50 ${
                current.last_status === 'inactive'
                  ? 'bg-amber-600 text-white border-amber-600'
                  : 'bg-white text-amber-800 border-amber-200 hover:bg-amber-50'
              }`}
            >
              Giữ Inactive
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={() => void handleSetStatus('pending', true)}
              className="px-3 py-2 text-xs font-medium text-white bg-teal-700 hover:bg-teal-800 disabled:opacity-50 rounded-lg transition-colors"
            >
              Đổi sang Chờ quét (Có nội dung)
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={() => void handleSetStatus('blocked', true)}
              className="px-3 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-200 hover:bg-slate-50 disabled:opacity-50 rounded-lg transition-colors"
            >
              Bị chặn WAF
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={() => void handleDelete()}
              className="p-2 text-slate-400 hover:text-red-700 hover:bg-red-50 rounded-lg transition-colors"
              title="Xóa site"
              aria-label="Xóa site"
            >
              <Trash2 className="w-4 h-4" />
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}

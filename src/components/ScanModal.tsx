import { Code2, Globe, Loader2, X } from 'lucide-react';
import { useEffect, useState } from 'react';
import type { ActiveScanJob, AiStrategy, SiteRecord } from '../types.ts';
import { AI_STRATEGY_LABELS } from '../types.ts';

interface ScanModalProps {
  open: boolean;
  initialTab: 'url' | 'html';
  prefillSite?: SiteRecord | null;
  sites: SiteRecord[];
  isAnyScanRunning: boolean;
  activeScanJob: ActiveScanJob | null;
  onClose: () => void;
  onStartUrlScan: (payload: {
    siteId?: number;
    url?: string;
    name?: string;
    group_name?: string;
    mode?: 'auto' | 'direct_fetch' | 'url_context';
    aiStrategy?: AiStrategy;
  }) => Promise<void>;
  onStartHtmlScan: (payload: {
    siteId?: number;
    url: string;
    html: string;
    name?: string;
    group_name?: string;
    aiStrategy?: AiStrategy;
  }) => Promise<void>;
}

export function ScanModal({
  open,
  initialTab,
  prefillSite,
  sites,
  isAnyScanRunning,
  activeScanJob,
  onClose,
  onStartUrlScan,
  onStartHtmlScan,
}: ScanModalProps) {
  const [tab, setTab] = useState<'url' | 'html'>(initialTab);
  const [url, setUrl] = useState('');
  const [name, setName] = useState('');
  const [groupName, setGroupName] = useState('SEO/Pub');
  const [mode, setMode] = useState<'auto' | 'direct_fetch' | 'url_context'>('auto');
  const [aiStrategy, setAiStrategy] = useState<AiStrategy>('auto');
  const [selectedSiteId, setSelectedSiteId] = useState<string>('');
  const [htmlSource, setHtmlSource] = useState('');
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  useEffect(() => {
    if (open) {
      setTab(initialTab);
      setErrorMsg(null);
      setHtmlSource('');
      if (prefillSite) {
        setUrl(prefillSite.url);
        setName(prefillSite.name);
        setGroupName(prefillSite.group_name);
        setSelectedSiteId(String(prefillSite.id));
      } else {
        setUrl('');
        setName('');
        setGroupName('SEO/Pub');
        setSelectedSiteId('');
      }
    }
  }, [open, initialTab, prefillSite]);

  if (!open) return null;

  const handleSelectExisting = (value: string) => {
    setSelectedSiteId(value);
    const match = sites.find((s) => String(s.id) === value);
    if (match) {
      setUrl(match.url);
      setName(match.name);
      setGroupName(match.group_name);
    }
  };

  const handleSubmitUrl = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isAnyScanRunning) return;
    if (!url.trim()) {
      setErrorMsg('Vui lòng nhập URL website cần quét.');
      return;
    }
    setErrorMsg(null);
    onClose();
    try {
      await onStartUrlScan({
        siteId: selectedSiteId ? Number(selectedSiteId) : undefined,
        url: url.trim(),
        name: name.trim() || undefined,
        group_name: groupName.trim() || undefined,
        mode,
        aiStrategy,
      });
    } catch {
      // Error notification is handled centrally in App.tsx
    }
  };

  const handleSubmitHtml = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isAnyScanRunning) return;
    if (!url.trim()) {
      setErrorMsg('Vui lòng nhập URL gốc của trang để chuẩn hóa link tương đối.');
      return;
    }
    if (htmlSource.trim().length < 20) {
      setErrorMsg('Vui lòng dán mã nguồn HTML của trang (tối thiểu 20 ký tự).');
      return;
    }
    setErrorMsg(null);
    onClose();
    try {
      await onStartHtmlScan({
        siteId: selectedSiteId ? Number(selectedSiteId) : undefined,
        url: url.trim(),
        html: htmlSource,
        name: name.trim() || undefined,
        group_name: groupName.trim() || undefined,
        aiStrategy,
      });
    } catch {
      // Error notification is handled centrally in App.tsx
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/45 p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="scan-modal-title"
    >
      <div className="w-full max-w-2xl bg-white border border-slate-200 rounded-xl shadow-xl overflow-hidden">
        <div className="flex items-center justify-between px-6 py-4 border-b border-slate-200">
          <h2 id="scan-modal-title" className="text-base font-semibold text-slate-900">
            Quét Banner &amp; Backlink bằng AI
          </h2>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 text-slate-500 hover:text-slate-900 hover:bg-slate-100 rounded-md transition-colors"
            aria-label="Đóng"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {activeScanJob && (
          <div className="mx-6 mt-4 p-3 rounded-lg bg-teal-50 border border-teal-200 text-xs text-teal-900 space-y-1.5">
            <div className="flex items-center justify-between gap-2">
              <span className="font-medium truncate">
                Đang quét: <span className="font-mono">{activeScanJob.label}</span>
              </span>
              <span className="font-mono tabular-nums shrink-0">{Math.round(activeScanJob.percent)}%</span>
            </div>
            <div className="h-1.5 w-full bg-teal-100 rounded-full overflow-hidden">
              <div
                className="h-full bg-teal-700 transition-all duration-300"
                style={{ width: `${Math.min(100, Math.max(4, activeScanJob.percent))}%` }}
              />
            </div>
          </div>
        )}

        <div className="px-6 pt-4">
          <div className="inline-flex items-center gap-1 p-1 bg-slate-100 rounded-lg">
            <button
              type="button"
              onClick={() => {
                setTab('url');
                setErrorMsg(null);
              }}
              className={`flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 ${
                tab === 'url'
                  ? 'bg-white text-slate-900 shadow-sm'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              <Globe className="w-3.5 h-3.5" />
              Quét từ URL
            </button>
            <button
              type="button"
              onClick={() => {
                setTab('html');
                setErrorMsg(null);
              }}
              className={`flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 ${
                tab === 'html'
                  ? 'bg-white text-slate-900 shadow-sm'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              <Code2 className="w-3.5 h-3.5" />
              Quét từ mã HTML
            </button>
          </div>
        </div>

        {tab === 'url' ? (
          <form onSubmit={handleSubmitUrl} className="p-6 space-y-4">
            {sites.length > 0 && (
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1.5">
                  Chọn nhanh site đã lưu (tùy chọn)
                </label>
                <select
                  value={selectedSiteId}
                  onChange={(e) => handleSelectExisting(e.target.value)}
                  className="w-full px-3 py-2 text-sm bg-white border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-teal-600/20 focus:border-teal-600"
                >
                  <option value="">-- Nhập website mới --</option>
                  {sites.map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.name} ({s.domain})
                    </option>
                  ))}
                </select>
              </div>
            )}

            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1.5">
                URL website cần quét
              </label>
              <input
                type="text"
                value={url}
                onChange={(e) => {
                  setUrl(e.target.value);
                  if (!prefillSite) setSelectedSiteId('');
                }}
                placeholder="https://soikeox.com/ hoặc https://biaomtv.pro/"
                className="w-full px-3 py-2 text-sm font-mono bg-white border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-teal-600/20 focus:border-teal-600"
                required
              />
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1.5">
                  Tên gợi nhớ (tùy chọn)
                </label>
                <input
                  type="text"
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder="Ví dụ: SoiKeoX"
                  className="w-full px-3 py-2 text-sm bg-white border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-teal-600/20 focus:border-teal-600"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1.5">
                  Nhóm site
                </label>
                <input
                  type="text"
                  value={groupName}
                  onChange={(e) => setGroupName(e.target.value)}
                  placeholder="SEO/Pub, Bóng đá, Tin tức..."
                  className="w-full px-3 py-2 text-sm bg-white border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-teal-600/20 focus:border-teal-600"
                />
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1.5">
                  Phương thức quét
                </label>
                <select
                  value={mode}
                  onChange={(e) => setMode(e.target.value as typeof mode)}
                  className="w-full px-3 py-2 text-sm bg-white border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-teal-600/20 focus:border-teal-600"
                >
                  <option value="auto">Tự động (Fetch HTML + AI)</option>
                  <option value="direct_fetch">Chỉ Fetch HTML + AI</option>
                  <option value="url_context">Chỉ AI URL Context (Gemini)</option>
                </select>
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1.5">
                  Xoay vòng AI
                </label>
                <select
                  value={aiStrategy}
                  onChange={(e) => setAiStrategy(e.target.value as AiStrategy)}
                  className="w-full px-3 py-2 text-sm bg-white border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-teal-600/20 focus:border-teal-600"
                >
                  {Object.entries(AI_STRATEGY_LABELS).map(([k, label]) => (
                    <option key={k} value={k}>
                      {label}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            {errorMsg && (
              <div className="p-3 bg-red-50 border border-red-200 rounded-lg text-xs text-red-700 space-y-2">
                <p>{errorMsg}</p>
                {/cloudflare|waf|chặn|html/i.test(errorMsg) && (
                  <button
                    type="button"
                    onClick={() => {
                      setTab('html');
                      setErrorMsg(null);
                    }}
                    className="font-semibold underline hover:text-red-900"
                  >
                    Chuyển sang tab Quét từ mã HTML
                  </button>
                )}
              </div>
            )}

            <div className="flex items-center justify-end gap-3 pt-2 border-t border-slate-100">
              <button
                type="button"
                onClick={onClose}
                className="px-4 py-2 text-xs font-medium text-slate-700 hover:bg-slate-100 rounded-lg transition-colors whitespace-nowrap shrink-0"
              >
                Đóng
              </button>
              <button
                type="submit"
                disabled={isAnyScanRunning}
                className="flex items-center gap-2 px-4 py-2 text-xs font-medium text-white bg-teal-700 hover:bg-teal-800 disabled:opacity-60 rounded-lg transition-colors whitespace-nowrap shrink-0"
              >
                {isAnyScanRunning && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                {isAnyScanRunning ? 'Đang có lượt quét chạy...' : 'Bắt đầu quét'}
              </button>
            </div>
          </form>
        ) : (
          <form onSubmit={handleSubmitHtml} className="p-6 space-y-4">
            <p className="text-xs text-slate-600 leading-relaxed">
              Dành cho các site SEO/Pub bật Cloudflare hoặc tải quảng cáo bằng JavaScript: mở trang trên trình duyệt, nhấn <span className="font-mono font-medium text-slate-900">Ctrl+U</span> (hoặc Copy OuterHTML trong DevTools) rồi dán vào đây để AI trích xuất toàn bộ banner và backlink.
            </p>

            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1.5">
                URL gốc của trang (để chuẩn hóa đường dẫn ảnh &amp; link /go/)
              </label>
              <input
                type="text"
                value={url}
                onChange={(e) => setUrl(e.target.value)}
                placeholder="https://biaomtv.pro/"
                className="w-full px-3 py-2 text-sm font-mono bg-white border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-teal-600/20 focus:border-teal-600"
                required
              />
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1.5">
                Xoay vòng AI phân tích HTML
              </label>
              <select
                value={aiStrategy}
                onChange={(e) => setAiStrategy(e.target.value as AiStrategy)}
                className="w-full px-3 py-2 text-sm bg-white border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-teal-600/20 focus:border-teal-600"
              >
                {Object.entries(AI_STRATEGY_LABELS).map(([k, label]) => (
                  <option key={k} value={k}>
                    {label}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1.5">
                Mã nguồn HTML của trang
              </label>
              <textarea
                value={htmlSource}
                onChange={(e) => setHtmlSource(e.target.value)}
                rows={8}
                placeholder="Dán toàn bộ mã HTML (<!doctype html>...) hoặc đoạn chứa banner/footer..."
                className="w-full px-3 py-2 text-xs font-mono bg-slate-50 border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-teal-600/20 focus:border-teal-600"
                required
              />
            </div>

            {errorMsg && (
              <div className="p-3 bg-red-50 border border-red-200 rounded-lg text-xs text-red-700">
                {errorMsg}
              </div>
            )}

            <div className="flex items-center justify-end gap-3 pt-2 border-t border-slate-100">
              <button
                type="button"
                onClick={onClose}
                className="px-4 py-2 text-xs font-medium text-slate-700 hover:bg-slate-100 rounded-lg transition-colors whitespace-nowrap shrink-0"
              >
                Đóng
              </button>
              <button
                type="submit"
                disabled={isAnyScanRunning}
                className="flex items-center gap-2 px-4 py-2 text-xs font-medium text-white bg-teal-700 hover:bg-teal-800 disabled:opacity-60 rounded-lg transition-colors whitespace-nowrap shrink-0"
              >
                {isAnyScanRunning && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                {isAnyScanRunning ? 'Đang có lượt quét chạy...' : 'Phân tích bằng AI'}
              </button>
            </div>
          </form>
        )}
      </div>
    </div>
  );
}

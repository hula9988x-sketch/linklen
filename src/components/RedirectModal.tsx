import {
  ArrowDown,
  Check,
  Copy,
  ExternalLink,
  GitBranch,
  Loader2,
  RefreshCw,
  X,
} from 'lucide-react';
import { useState } from 'react';
import {
  type ExtractedLinkRecord,
  formatShortDateTime,
  type RedirectHop,
  safeHttpUrl,
} from '../types.ts';

interface RedirectModalProps {
  link: ExtractedLinkRecord;
  tracing: boolean;
  onRetrace: (link: ExtractedLinkRecord) => Promise<void>;
  onClose: () => void;
}

function parseHops(raw: string | null | undefined): RedirectHop[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

export function RedirectModal({ link, tracing, onRetrace, onClose }: RedirectModalProps) {
  const [copiedUrl, setCopiedUrl] = useState<string | null>(null);
  const hops = parseHops(link.redirect_chain_json);

  const handleCopy = async (text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedUrl(text);
      setTimeout(() => setCopiedUrl(null), 1600);
    } catch {
      // ignore clipboard errors
    }
  };

  const kindLabel = (hop: RedirectHop) => {
    if (hop.kind === 'http') return `HTTP ${hop.status ?? ''} Redirect`;
    if (hop.kind === 'meta') return 'Meta Refresh Redirect';
    if (hop.kind === 'js') return 'JS Redirect';
    if (hop.kind === 'final') return hop.status ? `Đích cuối (HTTP ${hop.status})` : 'Đích cuối';
    if (hop.kind === 'error') return 'Lỗi / Dừng chuỗi';
    return 'Bắt đầu';
  };

  const safeFinal = safeHttpUrl(link.final_url);

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4"
      role="dialog"
      aria-modal="true"
    >
      <div className="w-full max-w-2xl bg-white border border-slate-200 rounded-xl shadow-xl overflow-hidden flex flex-col max-h-[88vh]">
        <div className="flex items-center justify-between px-5 py-4 border-b border-slate-200 shrink-0">
          <div className="flex items-center gap-2 min-w-0">
            <GitBranch className="w-4 h-4 text-teal-700 shrink-0" />
            <h3 className="text-sm font-semibold text-slate-900 truncate">
              Chi tiết chuỗi redirect
            </h3>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              disabled={tracing}
              onClick={() => void onRetrace(link)}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-teal-800 bg-teal-50 hover:bg-teal-100 disabled:opacity-50 rounded-lg transition-colors"
            >
              {tracing ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <RefreshCw className="w-3.5 h-3.5" />
              )}
              Kiểm tra lại
            </button>
            <button
              type="button"
              onClick={onClose}
              className="p-1 text-slate-400 hover:text-slate-700 rounded-md"
              aria-label="Đóng"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        <div className="p-5 overflow-y-auto space-y-4">
          {/* Summary */}
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <div className="bg-slate-50 border border-slate-200 rounded-lg p-3">
              <div className="text-[11px] text-slate-500">Số lần redirect</div>
              <div className="mt-1 text-xl font-bold font-mono text-slate-900 tabular-nums">
                {link.redirect_count ?? '—'}
              </div>
            </div>
            <div className="bg-slate-50 border border-slate-200 rounded-lg p-3 sm:col-span-2">
              <div className="text-[11px] text-slate-500">Domain đích cuối cùng (chờ API nội bộ)</div>
              <div className="mt-1 flex items-center justify-between gap-2">
                <span className="text-sm font-mono font-semibold text-teal-800 truncate">
                  {link.final_domain || 'Chưa kiểm tra'}
                </span>
                <span className="text-[11px] text-slate-500 whitespace-nowrap">
                  {link.internal_check_status === 'internal'
                    ? 'Domain nội bộ'
                    : link.internal_check_status === 'external'
                      ? 'Domain ngoài'
                      : 'Chưa đối chiếu API nội bộ'}
                </span>
              </div>
              {safeFinal && (
                <div className="mt-1 flex items-center gap-1.5 text-[11px] font-mono text-slate-600">
                  <a
                    href={safeFinal}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="truncate hover:underline flex items-center gap-1 text-teal-700"
                    title={link.final_url || ''}
                  >
                    <span className="truncate">{link.final_url}</span>
                    <ExternalLink className="w-3 h-3 shrink-0" />
                  </a>
                  <button
                    type="button"
                    onClick={() => void handleCopy(link.final_url || '')}
                    className="p-0.5 text-slate-400 hover:text-slate-800 shrink-0"
                    title="Sao chép link cuối"
                  >
                    {copiedUrl === link.final_url ? (
                      <Check className="w-3 h-3 text-emerald-600" />
                    ) : (
                      <Copy className="w-3 h-3" />
                    )}
                  </button>
                </div>
              )}
            </div>
          </div>

          {link.redirect_checked_at && (
            <div className="text-[11px] text-slate-500">
              Cập nhật lần cuối: <span className="font-mono">{formatShortDateTime(link.redirect_checked_at)}</span>
            </div>
          )}

          {/* Hops timeline */}
          <div className="space-y-2">
            <h4 className="text-xs font-semibold text-slate-700">Lộ trình từng bước</h4>
            {hops.length === 0 ? (
              <div className="p-6 text-center text-xs text-slate-500 border border-dashed border-slate-200 rounded-lg">
                Chưa có dữ liệu chuỗi redirect. Nhấn “Kiểm tra lại” để lần theo liên kết này.
              </div>
            ) : (
              <div className="space-y-2">
                {hops.map((hop, idx) => {
                  const safeHopUrl = safeHttpUrl(hop.url);
                  const isFinal = hop.kind === 'final';
                  const isError = hop.kind === 'error';
                  return (
                    <div key={`${hop.step}-${idx}`}>
                      <div
                        className={`p-3 rounded-lg border text-xs ${
                          isError
                            ? 'bg-red-50/70 border-red-200'
                            : isFinal
                              ? 'bg-emerald-50/70 border-emerald-200'
                              : 'bg-white border-slate-200'
                        }`}
                      >
                        <div className="flex items-center justify-between gap-2 mb-1">
                          <span
                            className={`font-semibold ${
                              isError
                                ? 'text-red-700'
                                : isFinal
                                  ? 'text-emerald-800'
                                  : 'text-slate-800'
                            }`}
                          >
                            Bước {hop.step + 1} · {kindLabel(hop)}
                          </span>
                          <span className="font-mono text-[11px] text-slate-500 truncate max-w-[180px]">
                            {hop.domain || '—'}
                          </span>
                        </div>
                        <div className="flex items-center gap-1.5 font-mono text-[11px] text-slate-700 break-all">
                          {safeHopUrl ? (
                            <a
                              href={safeHopUrl}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="hover:underline text-teal-800 break-all"
                            >
                              {hop.url}
                            </a>
                          ) : (
                            <span>{hop.url}</span>
                          )}
                          <button
                            type="button"
                            onClick={() => void handleCopy(hop.url)}
                            className="p-0.5 text-slate-400 hover:text-slate-800 shrink-0"
                            title="Sao chép URL"
                          >
                            {copiedUrl === hop.url ? (
                              <Check className="w-3 h-3 text-emerald-600" />
                            ) : (
                              <Copy className="w-3 h-3" />
                            )}
                          </button>
                        </div>
                        {hop.error && (
                          <div className="mt-1.5 text-[11px] text-red-700">{hop.error}</div>
                        )}
                      </div>
                      {idx < hops.length - 1 && (
                        <div className="flex justify-center py-0.5 text-slate-300">
                          <ArrowDown className="w-3.5 h-3.5" />
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}

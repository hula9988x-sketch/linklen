import {
  Check,
  CheckCircle2,
  Copy,
  Globe,
  KeyRound,
  Loader2,
  RefreshCw,
  RotateCcw,
  Save,
  Server,
  ShieldCheck,
  AlertTriangle,
} from 'lucide-react';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { api } from '../api.ts';
import type { EditableSettingItem, M5ConfigStatus, SettingsResponse } from '../types.ts';

interface SettingsTabProps {
  onNotify: (message: string, type?: 'success' | 'error') => void;
}

const SOURCE_LABELS: Record<EditableSettingItem['source'], { text: string; className: string }> = {
  ui: { text: 'Đang ghi đè từ Cài đặt', className: 'bg-teal-50 text-teal-800 border-teal-200' },
  env: { text: 'Từ biến môi trường (.env)', className: 'bg-slate-100 text-slate-700 border-slate-200' },
  default: { text: 'Giá trị mặc định', className: 'bg-slate-50 text-slate-500 border-slate-200' },
  unset: { text: 'Chưa thiết lập', className: 'bg-amber-50 text-amber-800 border-amber-200' },
};

export function SettingsTab({ onNotify }: SettingsTabProps) {
  const [data, setData] = useState<SettingsResponse | null>(null);
  const [m5Status, setM5Status] = useState<M5ConfigStatus | null>(null);
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [resettingKey, setResettingKey] = useState<string | null>(null);
  const [testingM5, setTestingM5] = useState(false);
  const [testingSync, setTestingSync] = useState(false);
  const [testResult, setTestResult] = useState<{
    ok: boolean;
    message: string;
  } | null>(null);
  const [copiedEnv, setCopiedEnv] = useState(false);

  const loadSettings = useCallback(async () => {
    setLoading(true);
    try {
      const [settingsRes, m5Res] = await Promise.all([api.getSettings(), api.getM5Status()]);
      setData(settingsRes);
      setM5Status(m5Res);
      const nextDrafts: Record<string, string> = {};
      for (const item of settingsRes.editable) {
        nextDrafts[item.key] = item.value;
      }
      setDrafts(nextDrafts);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Không thể tải cấu hình hệ thống', 'error');
    } finally {
      setLoading(false);
    }
  }, [onNotify]);

  useEffect(() => {
    void loadSettings();
  }, [loadSettings]);

  const editableGroups = useMemo(() => {
    if (!data) return [];
    const map = new Map<string, EditableSettingItem[]>();
    for (const item of data.editable) {
      const list = map.get(item.group) || [];
      list.push(item);
      map.set(item.group, list);
    }
    return Array.from(map.entries());
  }, [data]);

  const envGroups = useMemo(() => {
    if (!data) return [];
    const map = new Map<string, SettingsResponse['serverEnv']>();
    for (const item of data.serverEnv) {
      const list = map.get(item.group) || [];
      list.push(item);
      map.set(item.group, list);
    }
    return Array.from(map.entries());
  }, [data]);

  const hasChanges = useMemo(() => {
    if (!data) return false;
    return data.editable.some((item) => (drafts[item.key] ?? '').trim() !== item.value.trim());
  }, [data, drafts]);

  const handleSave = async () => {
    if (!data) return;
    setSaving(true);
    setTestResult(null);
    try {
      const payload: Record<string, string> = {};
      for (const item of data.editable) {
        const nextVal = (drafts[item.key] ?? '').trim();
        if (nextVal !== item.value.trim()) {
          payload[item.key] = nextVal;
        }
      }
      if (Object.keys(payload).length === 0) {
        onNotify('Không có thay đổi nào cần lưu.');
        return;
      }
      const res = await api.updateSettings(payload);
      setData(res.settings);
      setM5Status(res.m5Status);
      const nextDrafts: Record<string, string> = {};
      for (const item of res.settings.editable) {
        nextDrafts[item.key] = item.value;
      }
      setDrafts(nextDrafts);
      onNotify(`Đã lưu ${res.updatedKeys.length} thiết lập (${res.updatedKeys.join(', ')}).`, 'success');
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Lưu cấu hình thất bại', 'error');
    } finally {
      setSaving(false);
    }
  };

  const handleReset = async (key: string) => {
    setResettingKey(key);
    setTestResult(null);
    try {
      const res = await api.resetSetting(key);
      setData(res.settings);
      setM5Status(res.m5Status);
      const updated = res.settings.editable.find((i) => i.key === key);
      if (updated) {
        setDrafts((prev) => ({ ...prev, [key]: updated.value }));
      }
      onNotify(`Đã đặt lại ${key} về giá trị mặc định / .env.`, 'success');
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Không thể đặt lại thiết lập', 'error');
    } finally {
      setResettingKey(null);
    }
  };

  const handleTestM5 = async () => {
    setTestingM5(true);
    setTestResult(null);
    try {
      const res = await api.testM5Connection();
      setTestResult({
        ok: true,
        message: `Kết nối thành công tới ${res.baseHost || 'M5 API'}: nhận về ${res.count ?? 0} domain SEO (${res.latencyMs ?? 0}ms).`,
      });
    } catch (err) {
      setTestResult({
        ok: false,
        message: err instanceof Error ? err.message : 'Không thể kết nối tới API M5.',
      });
    } finally {
      setTestingM5(false);
    }
  };

  const handleTestAccountSync = async () => {
    setTestingSync(true);
    setTestResult(null);
    try {
      const res = await api.testAccountSync();
      setTestResult({
        ok: true,
        message: `Kết nối API đồng bộ tài khoản thành công: đọc được ${res.count ?? 0} tài khoản (${res.latencyMs ?? 0}ms).`,
      });
    } catch (err) {
      setTestResult({
        ok: false,
        message: err instanceof Error ? err.message : 'Không thể kết nối API đồng bộ tài khoản.',
      });
    } finally {
      setTestingSync(false);
    }
  };

  const handleCopyTemplate = async () => {
    if (!data?.envTemplate) return;
    try {
      await navigator.clipboard.writeText(data.envTemplate);
      setCopiedEnv(true);
      onNotify('Đã sao chép mẫu .env (không chứa khóa bí mật).', 'success');
      setTimeout(() => setCopiedEnv(false), 2500);
    } catch {
      onNotify('Không thể sao chép tự động, vui lòng bôi đen nội dung mẫu bên dưới.', 'error');
    }
  };

  if (loading && !data) {
    return (
      <div className="bg-white border border-slate-200 rounded-xl p-12 flex items-center justify-center gap-2 text-sm text-slate-500">
        <Loader2 className="w-4 h-4 animate-spin text-teal-700" />
        Đang tải cấu hình hệ thống...
      </div>
    );
  }

  return (
    <div className="space-y-6">
      {/* Top Status Bar */}
      <div className="bg-white border border-slate-200 rounded-xl p-5 flex flex-col md:flex-row md:items-center justify-between gap-4">
        <div className="space-y-1">
          <div className="flex items-center gap-2">
            <h2 className="font-display text-base font-semibold text-slate-900">
              Cấu hình hệ thống & Biến môi trường
            </h2>
            {m5Status?.configured ? (
              <span className="inline-flex items-center gap-1 px-2 py-0.5 text-[11px] font-medium rounded-full border bg-emerald-50 text-emerald-800 border-emerald-200">
                <CheckCircle2 className="w-3 h-3" />
                M5 sẵn sàng
              </span>
            ) : (
              <span className="inline-flex items-center gap-1 px-2 py-0.5 text-[11px] font-medium rounded-full border bg-amber-50 text-amber-800 border-amber-200">
                <AlertTriangle className="w-3 h-3" />
                Thiếu {m5Status?.missing.join(', ') || 'cấu hình M5'}
              </span>
            )}
          </div>
          <p className="text-xs text-slate-500 leading-relaxed max-w-2xl">
            Các thông số không nhạy cảm (như <span className="font-mono">M5_API_BASE_URL</span>, timeout, nhóm mặc định) có thể chỉnh trực tiếp tại đây và áp dụng ngay. Các khóa bí mật (như <span className="font-mono">M5_CHECK_API_KEY</span>, AI API keys) được giữ an toàn trên biến môi trường server.
          </p>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={() => void loadSettings()}
            disabled={loading}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-200 hover:bg-slate-50 disabled:opacity-50 rounded-lg transition-colors whitespace-nowrap"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            Làm mới
          </button>
          <button
            type="button"
            onClick={() => void handleTestM5()}
            disabled={testingM5 || !m5Status?.configured}
            title={
              !m5Status?.configured
                ? `Cần đủ M5_API_BASE_URL và M5_CHECK_API_KEY để kiểm tra kết nối`
                : 'Gửi yêu cầu thử tới /api/external/m5-seo-domains'
            }
            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-teal-800 bg-teal-50 border border-teal-200 hover:bg-teal-100 disabled:opacity-50 rounded-lg transition-colors whitespace-nowrap"
          >
            {testingM5 ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
            ) : (
              <Globe className="w-3.5 h-3.5" />
            )}
            Test kết nối M5
          </button>
          <button
            type="button"
            onClick={() => void handleTestAccountSync()}
            disabled={testingSync}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-200 hover:bg-slate-50 disabled:opacity-50 rounded-lg transition-colors whitespace-nowrap"
          >
            {testingSync ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
            ) : (
              <RefreshCw className="w-3.5 h-3.5" />
            )}
            Test đồng bộ User
          </button>
          <button
            type="button"
            onClick={() => void handleSave()}
            disabled={saving || !hasChanges}
            className="inline-flex items-center gap-1.5 px-3.5 py-1.5 text-xs font-medium text-white bg-teal-700 hover:bg-teal-800 disabled:opacity-50 rounded-lg transition-colors whitespace-nowrap"
          >
            {saving ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Save className="w-3.5 h-3.5" />}
            Lưu thay đổi
          </button>
        </div>
      </div>

      {testResult && (
        <div
          role="status"
          className={`px-4 py-3 rounded-xl border text-xs flex items-center gap-2 ${
            testResult.ok
              ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
              : 'bg-red-50 border-red-200 text-red-900'
          }`}
        >
          {testResult.ok ? (
            <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
          ) : (
            <AlertTriangle className="w-4 h-4 text-red-600 shrink-0" />
          )}
          <span>{testResult.message}</span>
        </div>
      )}

      {/* Section 1: Editable Non-Secret Settings */}
      <div className="space-y-4">
        {editableGroups.map(([groupName, items]) => (
          <section key={groupName} className="bg-white border border-slate-200 rounded-xl overflow-hidden">
            <div className="px-5 py-3.5 border-b border-slate-200 bg-slate-50/60 flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <Server className="w-4 h-4 text-teal-700" />
                <h3 className="text-sm font-semibold text-slate-900">
                  Cấu hình {groupName}
                </h3>
              </div>
              <span className="text-[11px] text-slate-500">
                Có thể chỉnh trực tiếp · Tự áp dụng không cần restart
              </span>
            </div>

            <div className="divide-y divide-slate-100">
              {items.map((item) => {
                const badge = SOURCE_LABELS[item.source];
                const isResetting = resettingKey === item.key;
                return (
                  <div key={item.key} className="p-5 grid grid-cols-1 lg:grid-cols-12 gap-4 items-start">
                    <div className="lg:col-span-5 space-y-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="text-sm font-medium text-slate-900">{item.label}</span>
                        <span
                          className={`inline-flex items-center px-2 py-0.5 text-[10px] font-medium rounded border ${badge.className}`}
                        >
                          {badge.text}
                        </span>
                      </div>
                      <div className="font-mono text-[11px] text-teal-800">{item.key}</div>
                      <p className="text-xs text-slate-500 leading-relaxed">{item.description}</p>
                    </div>

                    <div className="lg:col-span-7 flex flex-col sm:flex-row items-stretch sm:items-center gap-2">
                      {item.type === 'boolean' ? (
                        <select
                          value={(drafts[item.key] ?? 'true').toLowerCase() === 'false' ? 'false' : 'true'}
                          onChange={(e) =>
                            setDrafts((prev) => ({
                              ...prev,
                              [item.key]: e.target.value,
                            }))
                          }
                          className="flex-1 px-3 py-2 text-xs font-medium text-slate-900 bg-white border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-teal-600/20 focus:border-teal-600"
                        >
                          <option value="true">Bật (Bắt buộc duyệt IP khi đăng nhập)</option>
                          <option value="false">Tắt (Không chặn IP khi đăng nhập)</option>
                        </select>
                      ) : (
                        <input
                          type={item.type === 'number' ? 'number' : 'text'}
                          min={item.min}
                          max={item.max}
                          value={drafts[item.key] ?? ''}
                          onChange={(e) =>
                            setDrafts((prev) => ({
                              ...prev,
                              [item.key]: e.target.value,
                            }))
                          }
                          placeholder={item.placeholder}
                          className="flex-1 px-3 py-2 text-xs font-mono text-slate-900 bg-white border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-teal-600/20 focus:border-teal-600"
                        />
                      )}
                      {item.overrideValue !== null && (
                        <button
                          type="button"
                          onClick={() => void handleReset(item.key)}
                          disabled={isResetting}
                          title="Xóa ghi đè để quay về giá trị .env hoặc mặc định"
                          className="inline-flex items-center justify-center gap-1.5 px-3 py-2 text-xs font-medium text-slate-600 bg-white border border-slate-200 hover:bg-slate-50 disabled:opacity-50 rounded-lg transition-colors whitespace-nowrap"
                        >
                          {isResetting ? (
                            <Loader2 className="w-3.5 h-3.5 animate-spin" />
                          ) : (
                            <RotateCcw className="w-3.5 h-3.5" />
                          )}
                          Dùng .env
                        </button>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          </section>
        ))}
      </div>

      {/* Section 2: Read-Only Server Secrets & Runtime Env */}
      <section className="bg-white border border-slate-200 rounded-xl overflow-hidden">
        <div className="px-5 py-4 border-b border-slate-200 bg-slate-50/60 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="space-y-0.5">
            <div className="flex items-center gap-2">
              <ShieldCheck className="w-4 h-4 text-teal-700" />
              <h3 className="text-sm font-semibold text-slate-900">
                Khóa API & Biến môi trường server (Chỉ đọc)
              </h3>
            </div>
            <p className="text-xs text-slate-500">
              Vì lý do bảo mật, các khóa bí mật như <span className="font-mono">M5_CHECK_API_KEY</span> không nhập hay lưu qua trình duyệt. Hãy cấu hình trực tiếp trong <span className="font-medium text-slate-700">Settings &gt; Secrets</span> hoặc file <span className="font-mono text-slate-700">.env</span> trên máy chủ.
            </p>
          </div>
          <button
            type="button"
            onClick={() => void handleCopyTemplate()}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-200 hover:bg-slate-50 rounded-lg transition-colors whitespace-nowrap shrink-0"
          >
            {copiedEnv ? <Check className="w-3.5 h-3.5 text-emerald-600" /> : <Copy className="w-3.5 h-3.5" />}
            {copiedEnv ? 'Đã copy mẫu' : 'Copy mẫu .env'}
          </button>
        </div>

        <div className="divide-y divide-slate-200">
          {envGroups.map(([groupName, rows]) => (
            <div key={groupName}>
              <div className="px-5 py-2 bg-slate-50/40 text-[11px] font-semibold uppercase tracking-wide text-slate-500">
                {groupName}
              </div>
              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse">
                  <tbody className="divide-y divide-slate-100">
                    {rows.map((row) => (
                      <tr key={row.key} className="hover:bg-slate-50/60">
                        <td className="px-5 py-3 w-[34%] align-top">
                          <div className="flex items-center gap-1.5">
                            {row.kind === 'secret' && (
                              <KeyRound className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                            )}
                            <span className="font-mono text-xs font-medium text-slate-900">
                              {row.key}
                            </span>
                          </div>
                          <div className="text-[11px] text-slate-500 mt-0.5">{row.label}</div>
                        </td>
                        <td className="px-4 py-3 text-xs text-slate-600 align-top">
                          <div>{row.description}</div>
                          {row.valuePreview && (
                            <div className="mt-1 font-mono text-[11px] text-slate-700 bg-slate-100 inline-block px-2 py-0.5 rounded">
                              {row.valuePreview}
                            </div>
                          )}
                        </td>
                        <td className="px-5 py-3 w-44 text-right align-top whitespace-nowrap">
                          {row.configured ? (
                            <span className="inline-flex items-center gap-1 px-2 py-0.5 text-[11px] font-medium rounded-full border bg-emerald-50 text-emerald-800 border-emerald-200">
                              <CheckCircle2 className="w-3 h-3" />
                              {row.keyCount !== undefined ? `${row.keyCount} key sẵn sàng` : 'Đã thiết lập'}
                            </span>
                          ) : (
                            <span className="inline-flex items-center px-2 py-0.5 text-[11px] font-medium rounded-full border bg-slate-100 text-slate-600 border-slate-200">
                              Chưa thiết lập
                            </span>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          ))}
        </div>

        {data?.envTemplate && (
          <div className="p-5 bg-slate-50 border-t border-slate-200 space-y-2">
            <div className="text-xs font-medium text-slate-700">
              Mẫu file <span className="font-mono">.env</span> cho máy chủ (chỉ tên biến rỗng)
            </div>
            <pre className="p-3.5 rounded-lg bg-slate-900 text-slate-100 font-mono text-[11px] leading-relaxed overflow-x-auto">
              {data.envTemplate}
            </pre>
            <p className="text-[11px] text-slate-500">
              Sau khi chỉnh file <span className="font-mono">.env</span> trên server, chạy lại tiến trình (ví dụ <span className="font-mono">pm2 restart ... --update-env</span> hoặc <span className="font-mono">NODE_ENV=production PORT=3200 npm start</span>) để nhận khóa mới.
            </p>
          </div>
        )}
      </section>
    </div>
  );
}

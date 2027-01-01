import { AlertCircle, Loader2, Lock, ScanSearch, ShieldCheck, User } from 'lucide-react';
import { useState } from 'react';
import { api } from '../api.ts';
import type { AuthStatusResponse, AuthUser } from '../types.ts';

interface LoginViewProps {
  authStatus: AuthStatusResponse;
  onAuthenticated: (token: string, user: AuthUser, clientIp: string) => void;
}

export function LoginView({ authStatus, onAuthenticated }: LoginViewProps) {
  const isSetup = authStatus.needsSetup;
  const [username, setUsername] = useState(isSetup ? 'admin' : '');
  const [displayName, setDisplayName] = useState(isSetup ? 'Quản trị viên' : '');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [isIpError, setIsIpError] = useState(false);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setIsIpError(false);

    if (isSetup && password !== confirmPassword) {
      setError('Mật khẩu xác nhận không khớp.');
      return;
    }

    setSubmitting(true);
    try {
      const res = isSetup
        ? await api.setupAdmin({
            username: username.trim(),
            password,
            display_name: displayName.trim() || username.trim(),
          })
        : await api.login({
            username: username.trim(),
            password,
          });
      onAuthenticated(res.token, res.user, res.clientIp);
    } catch (err) {
      const eObj = err as Error & { code?: string };
      setError(eObj.message || (isSetup ? 'Thiết lập thất bại' : 'Đăng nhập thất bại'));
      setIsIpError(eObj.code === 'IP_NOT_APPROVED');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="min-h-screen bg-slate-50 flex flex-col items-center justify-center p-4">
      <div className="w-full max-w-md bg-white border border-slate-200 rounded-2xl shadow-sm overflow-hidden">
        <div className="px-6 py-6 border-b border-slate-100 bg-slate-50/50 space-y-2">
          <div className="flex items-center gap-2.5">
            <span className="w-8 h-8 rounded-lg bg-teal-700 text-white flex items-center justify-center shrink-0">
              <ScanSearch className="w-4.5 h-4.5" />
            </span>
            <div>
              <h1 className="font-display text-lg font-bold tracking-tight text-slate-900">
                LinkLens
              </h1>
              <p className="text-xs text-slate-500">
                {isSetup ? 'Thiết lập tài khoản Admin lần đầu' : 'Đăng nhập hệ thống SEO & QC'}
              </p>
            </div>
          </div>
        </div>

        <form onSubmit={handleSubmit} className="p-6 space-y-4">
          {isSetup && (
            <div className="p-3 rounded-lg bg-teal-50 border border-teal-200 text-xs text-teal-900 leading-relaxed flex items-start gap-2">
              <ShieldCheck className="w-4 h-4 text-teal-700 shrink-0 mt-0.5" />
              <span>
                Hệ thống chưa có tài khoản Admin. Tạo tài khoản đầu tiên tại đây — địa chỉ IP hiện tại của bạn sẽ được duyệt tự động.
              </span>
            </div>
          )}

          {error && (
            <div
              role="alert"
              className={`p-3 rounded-lg border text-xs leading-relaxed flex items-start gap-2 ${
                isIpError
                  ? 'bg-amber-50 border-amber-200 text-amber-900'
                  : 'bg-red-50 border-red-200 text-red-900'
              }`}
            >
              <AlertCircle
                className={`w-4 h-4 shrink-0 mt-0.5 ${isIpError ? 'text-amber-600' : 'text-red-600'}`}
              />
              <span>{error}</span>
            </div>
          )}

          <div>
            <label className="block text-xs font-medium text-slate-700 mb-1">
              Tên đăng nhập
            </label>
            <div className="relative">
              <User className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="text"
                autoComplete="username"
                value={username}
                onChange={(e) => setUsername(e.target.value)}
                placeholder="admin"
                required
                className="w-full pl-9 pr-3 py-2 text-sm border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-teal-600/20 focus:border-teal-600"
              />
            </div>
          </div>

          {isSetup && (
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                Tên hiển thị
              </label>
              <input
                type="text"
                value={displayName}
                onChange={(e) => setDisplayName(e.target.value)}
                placeholder="Quản trị viên"
                className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-teal-600/20 focus:border-teal-600"
              />
            </div>
          )}

          <div>
            <label className="block text-xs font-medium text-slate-700 mb-1">
              Mật khẩu
            </label>
            <div className="relative">
              <Lock className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="password"
                autoComplete={isSetup ? 'new-password' : 'current-password'}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder={isSetup ? 'Tối thiểu 6 ký tự' : '••••••••'}
                minLength={isSetup ? 6 : 1}
                required
                className="w-full pl-9 pr-3 py-2 text-sm border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-teal-600/20 focus:border-teal-600"
              />
            </div>
          </div>

          {isSetup && (
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                Xác nhận mật khẩu
              </label>
              <input
                type="password"
                autoComplete="new-password"
                value={confirmPassword}
                onChange={(e) => setConfirmPassword(e.target.value)}
                placeholder="Nhập lại mật khẩu"
                minLength={6}
                required
                className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-teal-600/20 focus:border-teal-600"
              />
            </div>
          )}

          <button
            type="submit"
            disabled={submitting}
            className="w-full inline-flex items-center justify-center gap-2 px-4 py-2.5 text-sm font-medium text-white bg-teal-700 hover:bg-teal-800 disabled:opacity-60 rounded-lg transition-colors"
          >
            {submitting && <Loader2 className="w-4 h-4 animate-spin" />}
            {isSetup ? 'Tạo Admin & Vào hệ thống' : 'Đăng nhập'}
          </button>

          <div className="pt-3 border-t border-slate-100 flex items-center justify-between text-[11px] text-slate-500">
            <span>
              IP hiện tại:{' '}
              <span className="font-mono font-medium text-slate-700">
                {authStatus.clientIp || '—'}
              </span>
            </span>
            <span>
              {authStatus.ipCheckEnabled ? 'Đang bật duyệt IP' : 'Đang tắt kiểm tra IP'}
            </span>
          </div>
        </form>
      </div>
    </div>
  );
}

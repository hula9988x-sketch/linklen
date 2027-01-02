import { AlertCircle, Loader2, Lock, ScanSearch, ShieldCheck, User } from 'lucide-react';
import { useState } from 'react';
import { api } from '../api.ts';
import aceLoginBanner from '../assets/images/ace_login_banner_cool_1798876263763.jpg';
import type { AuthStatusResponse, AuthUser } from '../types.ts';
import { ForbiddenView } from './ForbiddenView.tsx';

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
  const [blockedIp, setBlockedIp] = useState<string | undefined>(undefined);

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
      const eObj = err as Error & { code?: string; status?: number; clientIp?: string };
      const msg = eObj.message || (isSetup ? 'Thiết lập thất bại' : 'Đăng nhập thất bại');
      setError(msg);
      if (eObj.code === 'IP_NOT_APPROVED' || eObj.status === 403) {
        setIsIpError(true);
        setBlockedIp(eObj.clientIp || authStatus.clientIp || undefined);
      }
    } finally {
      setSubmitting(false);
    }
  };

  if (isIpError) {
    return (
      <ForbiddenView
        fullScreen
        title="Truy cập bị từ chối (403)"
        message={
          error ||
          'Địa chỉ IP hiện tại chưa được quản trị viên duyệt để đăng nhập hệ thống LinkLens.'
        }
        clientIp={blockedIp}
        actionLabel="Quay lại đăng nhập"
        onAction={() => {
          setIsIpError(false);
          setError(null);
        }}
      />
    );
  }

  return (
    <div className="min-h-screen bg-slate-50 flex flex-col items-center justify-center p-4">
      <div className="w-full max-w-lg bg-white border border-slate-200 rounded-2xl shadow-sm overflow-hidden">
        <div className="relative aspect-[16/9] w-full bg-teal-900 overflow-hidden">
          <img
            src={aceLoginBanner}
            alt="Ace chào đón tại trang đăng nhập LinkLens"
            referrerPolicy="no-referrer"
            className="w-full h-full object-cover object-top"
          />
          <div className="absolute inset-0 bg-gradient-to-r from-slate-950/75 via-slate-900/25 to-transparent" />
          <div className="absolute inset-0 p-6 flex flex-col justify-end">
            <div className="flex items-center gap-2.5">
              <span className="w-9 h-9 rounded-lg bg-teal-700/95 text-white flex items-center justify-center shrink-0 shadow-sm">
                <ScanSearch className="w-5 h-5" />
              </span>
              <div>
                <h1 className="font-display text-xl font-bold tracking-tight text-white drop-shadow-sm">
                  LinkLens
                </h1>
                <p className="text-xs text-slate-100/95 drop-shadow-sm">
                  {isSetup ? 'Thiết lập tài khoản Admin lần đầu' : 'Đăng nhập hệ thống SEO & QC'}
                </p>
              </div>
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

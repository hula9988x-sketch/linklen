import { ArrowLeft, ShieldAlert } from 'lucide-react';
import aceForbiddenBanner from '../assets/images/ace_forbidden_banner_cool_1798876263045.jpg';

interface ForbiddenViewProps {
  title?: string;
  message?: string;
  clientIp?: string;
  actionLabel?: string;
  onAction?: () => void;
  fullScreen?: boolean;
}

export function ForbiddenView({
  title = 'Không có quyền truy cập',
  message = 'Địa chỉ IP hoặc tài khoản của bạn chưa được cấp phép để truy cập khu vực này. Vui lòng liên hệ quản trị viên để được duyệt.',
  clientIp,
  actionLabel = 'Quay lại đăng nhập',
  onAction,
  fullScreen = false,
}: ForbiddenViewProps) {
  const card = (
    <div className="w-full max-w-lg bg-white border border-slate-200 rounded-2xl shadow-sm overflow-hidden">
      <div className="relative aspect-[16/9] w-full bg-slate-900 overflow-hidden">
        <img
          src={aceForbiddenBanner}
          alt="Ace canh cửa thông báo lỗi 403"
          referrerPolicy="no-referrer"
          className="w-full h-full object-cover object-top"
        />
        <div className="absolute inset-0 bg-gradient-to-r from-slate-950/75 via-slate-900/30 to-transparent" />
        <div className="absolute inset-0 p-6 flex flex-col justify-end">
          <div className="inline-flex items-center gap-1.5 w-fit px-2.5 py-1 rounded-md bg-amber-500/90 text-white text-xs font-mono font-bold shadow-sm">
            <ShieldAlert className="w-3.5 h-3.5" />
            HTTP 403
          </div>
          <h1 className="mt-2 font-display text-2xl font-bold tracking-tight text-white drop-shadow-sm">
            {title}
          </h1>
        </div>
      </div>

      <div className="p-6 space-y-4">
        <p className="text-sm text-slate-600 leading-relaxed">{message}</p>

        {clientIp && (
          <div className="p-3 rounded-lg bg-amber-50 border border-amber-200 flex items-center justify-between gap-2 text-xs">
            <span className="text-amber-900 font-medium">Địa chỉ IP của bạn</span>
            <span className="font-mono font-semibold text-amber-950 bg-white px-2 py-0.5 rounded border border-amber-200">
              {clientIp}
            </span>
          </div>
        )}

        {onAction && (
          <button
            type="button"
            onClick={onAction}
            className="w-full inline-flex items-center justify-center gap-2 px-4 py-2.5 text-sm font-medium text-white bg-teal-700 hover:bg-teal-800 rounded-lg transition-colors"
          >
            <ArrowLeft className="w-4 h-4" />
            {actionLabel}
          </button>
        )}
      </div>
    </div>
  );

  if (fullScreen) {
    return (
      <div className="min-h-screen bg-slate-50 flex flex-col items-center justify-center p-4">
        {card}
      </div>
    );
  }

  return <div className="py-10 flex items-center justify-center">{card}</div>;
}

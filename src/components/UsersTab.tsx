import {
  CheckCircle2,
  Loader2,
  Pencil,
  Plus,
  RefreshCw,
  Shield,
  Trash2,
  UserPlus,
  X,
  XCircle,
} from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { api } from '../api.ts';
import {
  formatShortDateTime,
  USER_ROLE_LABELS,
  type AuthUser,
  type IpApprovalStatus,
  type UserRole,
  type UsersListResponse,
} from '../types.ts';

interface UsersTabProps {
  currentUserId: number;
  onOpenSettings: () => void;
  onNotify: (msg: string, type?: 'success' | 'error') => void;
}

const ROLE_BADGE_CLASS: Record<UserRole, string> = {
  admin: 'bg-teal-50 text-teal-800 border-teal-200',
  editor: 'bg-sky-50 text-sky-800 border-sky-200',
  viewer: 'bg-slate-100 text-slate-700 border-slate-200',
};

const IP_BADGE_CLASS: Record<IpApprovalStatus, string> = {
  approved: 'bg-emerald-50 text-emerald-800 border-emerald-200',
  pending: 'bg-amber-50 text-amber-800 border-amber-200',
  rejected: 'bg-red-50 text-red-700 border-red-200',
};

export function UsersTab({ currentUserId, onOpenSettings, onNotify }: UsersTabProps) {
  const [data, setData] = useState<UsersListResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [syncing, setSyncing] = useState(false);

  const [modalOpen, setModalOpen] = useState(false);
  const [editing, setEditing] = useState<AuthUser | null>(null);
  const [formUsername, setFormUsername] = useState('');
  const [formDisplayName, setFormDisplayName] = useState('');
  const [formPassword, setFormPassword] = useState('');
  const [formRole, setFormRole] = useState<UserRole>('editor');
  const [formActive, setFormActive] = useState(true);
  const [formBypassIp, setFormBypassIp] = useState(false);
  const [formIps, setFormIps] = useState('');
  const [saving, setSaving] = useState(false);

  const [addingIpUserId, setAddingIpUserId] = useState<number | null>(null);
  const [newIpValue, setNewIpValue] = useState('');

  const loadUsers = useCallback(async () => {
    setLoading(true);
    try {
      const res = await api.getUsers();
      setData(res);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Không thể tải danh sách tài khoản', 'error');
    } finally {
      setLoading(false);
    }
  }, [onNotify]);

  useEffect(() => {
    void loadUsers();
  }, [loadUsers]);

  const openCreateModal = () => {
    setEditing(null);
    setFormUsername('');
    setFormDisplayName('');
    setFormPassword('');
    setFormRole('editor');
    setFormActive(true);
    setFormBypassIp(false);
    setFormIps('');
    setModalOpen(true);
  };

  const openEditModal = (u: AuthUser) => {
    setEditing(u);
    setFormUsername(u.username);
    setFormDisplayName(u.display_name);
    setFormPassword('');
    setFormRole(u.role);
    setFormActive(u.is_active);
    setFormBypassIp(u.bypass_ip);
    setFormIps('');
    setModalOpen(true);
  };

  const handleSaveUser = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    try {
      if (editing) {
        await api.updateUser(editing.id, {
          display_name: formDisplayName.trim() || editing.username,
          role: formRole,
          is_active: formActive,
          bypass_ip: formBypassIp,
          ...(formPassword.trim() ? { password: formPassword.trim() } : {}),
        });
        onNotify(`Đã cập nhật tài khoản ${editing.username}`, 'success');
      } else {
        const ips = formIps
          .split(/[\n,;]+/)
          .map((s) => s.trim())
          .filter(Boolean);
        await api.createUser({
          username: formUsername.trim(),
          display_name: formDisplayName.trim() || undefined,
          password: formPassword,
          role: formRole,
          is_active: formActive,
          bypass_ip: formBypassIp,
          ips,
        });
        onNotify(`Đã tạo tài khoản ${formUsername.trim()}`, 'success');
      }
      setModalOpen(false);
      await loadUsers();
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Lưu tài khoản thất bại', 'error');
    } finally {
      setSaving(false);
    }
  };

  const handleDeleteUser = async (u: AuthUser) => {
    try {
      await api.deleteUser(u.id);
      onNotify(`Đã xóa tài khoản ${u.username}`, 'success');
      await loadUsers();
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Không thể xóa tài khoản', 'error');
    }
  };

  const handleIpStatus = async (ipId: number, status: IpApprovalStatus) => {
    try {
      await api.updateUserIp(ipId, { status });
      onNotify(
        status === 'approved' ? 'Đã duyệt IP truy cập' : 'Đã từ chối IP truy cập',
        'success'
      );
      await loadUsers();
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Cập nhật IP thất bại', 'error');
    }
  };

  const handleDeleteIp = async (ipId: number) => {
    try {
      await api.deleteUserIp(ipId);
      onNotify('Đã gỡ IP khỏi tài khoản', 'success');
      await loadUsers();
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Gỡ IP thất bại', 'error');
    }
  };

  const handleAddIp = async (userId: number) => {
    if (!newIpValue.trim()) return;
    try {
      await api.addUserIp(userId, { ip_address: newIpValue.trim() });
      setNewIpValue('');
      setAddingIpUserId(null);
      onNotify('Đã thêm và duyệt IP mới', 'success');
      await loadUsers();
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Thêm IP thất bại', 'error');
    }
  };

  const handleSyncAccounts = async () => {
    setSyncing(true);
    try {
      const res = await api.syncUsers();
      onNotify(
        `Đồng bộ hoàn tất: thêm ${res.added}, cập nhật ${res.updated}, bỏ qua ${res.skipped}, duyệt ${res.ipsApproved} IP.`,
        'success'
      );
      await loadUsers();
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Đồng bộ tài khoản thất bại', 'error');
    } finally {
      setSyncing(false);
    }
  };

  return (
    <div className="space-y-6">
      {/* Header Toolbar */}
      <div className="bg-white border border-slate-200 rounded-xl p-5 flex flex-col md:flex-row md:items-center justify-between gap-4">
        <div className="space-y-1">
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="font-display text-base font-semibold text-slate-900">
              Quản trị tài khoản, Phân quyền & Duyệt IP
            </h2>
            <span
              className={`inline-flex items-center px-2 py-0.5 text-[11px] font-medium rounded-full border ${
                data?.ipCheckEnabled
                  ? 'bg-emerald-50 text-emerald-800 border-emerald-200'
                  : 'bg-amber-50 text-amber-800 border-amber-200'
              }`}
            >
              {data?.ipCheckEnabled ? 'Đang bật duyệt IP' : 'Đang tắt kiểm tra IP'}
            </span>
          </div>
          <p className="text-xs text-slate-500">
            <strong>Admin:</strong> toàn quyền &amp; duyệt IP · <strong>Biên tập / QC:</strong> quét site, nhập domain, cập nhật QC · <strong>Chỉ xem:</strong> xem dữ liệu &amp; xuất CSV.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={() => void handleSyncAccounts()}
            disabled={syncing}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-teal-800 bg-teal-50 border border-teal-200 hover:bg-teal-100 disabled:opacity-50 rounded-lg transition-colors whitespace-nowrap"
          >
            {syncing ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
            ) : (
              <RefreshCw className="w-3.5 h-3.5" />
            )}
            Đồng bộ từ tool ngoài
          </button>
          <button
            type="button"
            onClick={openCreateModal}
            className="inline-flex items-center gap-1.5 px-3.5 py-1.5 text-xs font-medium text-white bg-teal-700 hover:bg-teal-800 rounded-lg transition-colors whitespace-nowrap"
          >
            <UserPlus className="w-3.5 h-3.5" />
            Thêm tài khoản
          </button>
        </div>
      </div>

      {/* Sync Config Hint */}
      {data && !data.syncConfig.configured && (
        <div className="px-4 py-2.5 rounded-xl border border-amber-200 bg-amber-50/70 text-xs text-amber-900 flex flex-wrap items-center justify-between gap-2">
          <span>
            Chưa cấu hình <span className="font-mono font-semibold">ACCOUNT_SYNC_API_URL</span> để kéo danh sách tài khoản tự động. Tool ngoài vẫn có thể đẩy trực tiếp vào{' '}
            <span className="font-mono font-semibold">POST /api/external/sync-accounts</span> (với header <span className="font-mono">x-api-key</span>).
          </span>
          <button
            type="button"
            onClick={onOpenSettings}
            className="px-2.5 py-1 text-[11px] font-medium text-amber-950 bg-white border border-amber-300 hover:bg-amber-100 rounded-md whitespace-nowrap"
          >
            Cấu hình ở Cài đặt
          </button>
        </div>
      )}

      {/* Pending IP Approvals Queue */}
      {data && data.pendingIps.length > 0 && (
        <section className="bg-white border border-amber-200 rounded-xl overflow-hidden">
          <div className="px-5 py-3 bg-amber-50/70 border-b border-amber-200 flex items-center justify-between">
            <div className="flex items-center gap-2 text-sm font-semibold text-amber-950">
              <Shield className="w-4 h-4 text-amber-700" />
              Yêu cầu duyệt IP đang chờ ({data.pendingIps.length})
            </div>
          </div>
          <div className="divide-y divide-amber-100">
            {data.pendingIps.map((req) => (
              <div
                key={req.id}
                className="px-5 py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-xs"
              >
                <div className="space-y-0.5">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-semibold text-slate-900">{req.username}</span>
                    <span className="text-slate-400">·</span>
                    <span className="font-mono font-semibold text-teal-800">{req.ip_address}</span>
                    <span className="text-[11px] text-slate-500">
                      ({formatShortDateTime(req.created_at)})
                    </span>
                  </div>
                  <div className="text-[11px] text-slate-500">{req.note || 'Đăng nhập từ IP mới'}</div>
                </div>
                <div className="flex items-center gap-2 shrink-0">
                  <button
                    type="button"
                    onClick={() => void handleIpStatus(req.id, 'approved')}
                    className="inline-flex items-center gap-1 px-3 py-1.5 text-xs font-medium text-white bg-emerald-600 hover:bg-emerald-700 rounded-lg"
                  >
                    <CheckCircle2 className="w-3.5 h-3.5" />
                    Duyệt
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleIpStatus(req.id, 'rejected')}
                    className="inline-flex items-center gap-1 px-3 py-1.5 text-xs font-medium text-red-700 bg-white border border-red-200 hover:bg-red-50 rounded-lg"
                  >
                    <XCircle className="w-3.5 h-3.5" />
                    Từ chối
                  </button>
                </div>
              </div>
            ))}
          </div>
        </section>
      )}

      {/* Users Table */}
      <section className="bg-white border border-slate-200 rounded-xl overflow-hidden">
        {loading && !data ? (
          <div className="p-10 flex items-center justify-center gap-2 text-sm text-slate-500">
            <Loader2 className="w-4 h-4 animate-spin text-teal-700" />
            Đang tải danh sách tài khoản...
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50/70 text-[11px] font-semibold uppercase tracking-wide text-slate-500">
                  <th className="px-4 py-3">Tài khoản</th>
                  <th className="px-3 py-3">Quyền</th>
                  <th className="px-3 py-3">IP được duyệt / yêu cầu</th>
                  <th className="px-3 py-3">Đăng nhập gần nhất</th>
                  <th className="px-4 py-3 text-right">Thao tác</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 text-xs">
                {(data?.users || []).map((u) => (
                  <tr key={u.id} className="hover:bg-slate-50/50 align-top">
                    <td className="px-4 py-3">
                      <div className="flex items-center gap-2">
                        <span className="font-semibold text-slate-900">{u.display_name}</span>
                        {!u.is_active && (
                          <span className="px-1.5 py-0.5 text-[10px] font-medium rounded border bg-red-50 text-red-700 border-red-200">
                            Đã khóa
                          </span>
                        )}
                      </div>
                      <div className="font-mono text-[11px] text-slate-500 mt-0.5">
                        {u.username} · {u.source === 'sync' ? 'Đồng bộ' : u.source === 'env' ? 'Env' : 'Nội bộ'}
                      </div>
                    </td>

                    <td className="px-3 py-3 whitespace-nowrap">
                      <span
                        className={`inline-flex items-center px-2 py-0.5 text-[11px] font-medium rounded-full border ${ROLE_BADGE_CLASS[u.role]}`}
                      >
                        {USER_ROLE_LABELS[u.role]}
                      </span>
                      {u.bypass_ip && (
                        <div className="text-[10px] text-teal-700 mt-1 font-medium">
                          Bỏ qua duyệt IP
                        </div>
                      )}
                    </td>

                    <td className="px-3 py-3 min-w-[260px]">
                      <div className="flex flex-wrap gap-1.5">
                        {u.ips.map((ip) => (
                          <span
                            key={ip.id}
                            className={`inline-flex items-center gap-1 px-2 py-0.5 font-mono text-[11px] rounded border ${IP_BADGE_CLASS[ip.status]}`}
                          >
                            {ip.ip_address}
                            {ip.status === 'pending' && (
                              <button
                                type="button"
                                onClick={() => void handleIpStatus(ip.id, 'approved')}
                                title="Duyệt IP"
                                className="hover:text-emerald-700"
                              >
                                <CheckCircle2 className="w-3 h-3" />
                              </button>
                            )}
                            <button
                              type="button"
                              onClick={() => void handleDeleteIp(ip.id)}
                              title="Xóa IP"
                              className="opacity-60 hover:opacity-100"
                            >
                              <X className="w-3 h-3" />
                            </button>
                          </span>
                        ))}

                        {addingIpUserId === u.id ? (
                          <span className="inline-flex items-center gap-1">
                            <input
                              type="text"
                              value={newIpValue}
                              onChange={(e) => setNewIpValue(e.target.value)}
                              placeholder="1.2.3.4"
                              className="w-28 px-2 py-0.5 text-[11px] font-mono border border-slate-300 rounded focus:outline-none focus:border-teal-600"
                            />
                            <button
                              type="button"
                              onClick={() => void handleAddIp(u.id)}
                              className="px-1.5 py-0.5 text-[11px] text-white bg-teal-700 rounded hover:bg-teal-800"
                            >
                              Lưu
                            </button>
                            <button
                              type="button"
                              onClick={() => {
                                setAddingIpUserId(null);
                                setNewIpValue('');
                              }}
                              className="p-0.5 text-slate-400 hover:text-slate-700"
                            >
                              <X className="w-3 h-3" />
                            </button>
                          </span>
                        ) : (
                          <button
                            type="button"
                            onClick={() => {
                              setAddingIpUserId(u.id);
                              setNewIpValue('');
                            }}
                            className="inline-flex items-center gap-0.5 px-2 py-0.5 text-[11px] text-slate-600 bg-white border border-dashed border-slate-300 hover:border-teal-600 hover:text-teal-700 rounded"
                          >
                            <Plus className="w-3 h-3" />
                            IP
                          </button>
                        )}
                      </div>
                    </td>

                    <td className="px-3 py-3 text-[11px] text-slate-600 whitespace-nowrap">
                      <div>{formatShortDateTime(u.last_login_at)}</div>
                      {u.last_login_ip && (
                        <div className="font-mono text-slate-400">{u.last_login_ip}</div>
                      )}
                    </td>

                    <td className="px-4 py-3 text-right whitespace-nowrap">
                      <div className="inline-flex items-center gap-1">
                        <button
                          type="button"
                          onClick={() => openEditModal(u)}
                          className="p-1.5 text-slate-500 hover:text-teal-700 hover:bg-teal-50 rounded-md"
                          title="Chỉnh sửa / Đổi quyền / Reset mật khẩu"
                        >
                          <Pencil className="w-3.5 h-3.5" />
                        </button>
                        {u.id !== currentUserId && (
                          <button
                            type="button"
                            onClick={() => void handleDeleteUser(u)}
                            className="p-1.5 text-slate-400 hover:text-red-700 hover:bg-red-50 rounded-md"
                            title="Xóa tài khoản"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        )}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {/* Create / Edit User Modal */}
      {modalOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/45 p-4"
          role="dialog"
          aria-modal="true"
        >
          <div className="w-full max-w-md bg-white border border-slate-200 rounded-xl shadow-xl overflow-hidden">
            <div className="flex items-center justify-between px-5 py-4 border-b border-slate-200">
              <h3 className="text-sm font-semibold text-slate-900">
                {editing ? `Cập nhật tài khoản: ${editing.username}` : 'Thêm tài khoản mới'}
              </h3>
              <button
                type="button"
                onClick={() => setModalOpen(false)}
                className="p-1 text-slate-400 hover:text-slate-700 rounded-md"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <form onSubmit={handleSaveUser} className="p-5 space-y-4">
              {!editing && (
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    Tên đăng nhập
                  </label>
                  <input
                    type="text"
                    value={formUsername}
                    onChange={(e) => setFormUsername(e.target.value)}
                    placeholder="minh.qc"
                    required
                    className="w-full px-3 py-2 text-sm font-mono border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-teal-600/20 focus:border-teal-600"
                  />
                </div>
              )}

              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  Tên hiển thị
                </label>
                <input
                  type="text"
                  value={formDisplayName}
                  onChange={(e) => setFormDisplayName(e.target.value)}
                  placeholder="Minh QC"
                  className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-teal-600/20 focus:border-teal-600"
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  {editing ? 'Mật khẩu mới (để trống nếu giữ nguyên)' : 'Mật khẩu'}
                </label>
                <input
                  type="password"
                  value={formPassword}
                  onChange={(e) => setFormPassword(e.target.value)}
                  placeholder="Tối thiểu 6 ký tự"
                  minLength={editing && !formPassword ? undefined : 6}
                  required={!editing}
                  className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-teal-600/20 focus:border-teal-600"
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  Phân quyền
                </label>
                <select
                  value={formRole}
                  onChange={(e) => setFormRole(e.target.value as UserRole)}
                  className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg bg-white focus:outline-none focus:ring-2 focus:ring-teal-600/20 focus:border-teal-600"
                >
                  <option value="admin">Admin — Toàn quyền, duyệt IP, cài đặt</option>
                  <option value="editor">Biên tập / QC — Quét site, nhập domain, QC</option>
                  <option value="viewer">Chỉ xem — Xem báo cáo &amp; xuất CSV</option>
                </select>
              </div>

              {!editing && (
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    IP được phép đăng nhập (mỗi dòng hoặc dấu phẩy)
                  </label>
                  <textarea
                    value={formIps}
                    onChange={(e) => setFormIps(e.target.value)}
                    rows={2}
                    placeholder="203.113.10.5"
                    className="w-full px-3 py-2 text-xs font-mono border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-teal-600/20 focus:border-teal-600"
                  />
                </div>
              )}

              <div className="space-y-2">
                <label className="flex items-center gap-2 text-xs text-slate-700 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={formActive}
                    onChange={(e) => setFormActive(e.target.checked)}
                    className="rounded border-slate-300 text-teal-700"
                  />
                  Tài khoản đang hoạt động
                </label>
                <label className="flex items-center gap-2 text-xs text-slate-700 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={formBypassIp}
                    onChange={(e) => setFormBypassIp(e.target.checked)}
                    className="rounded border-slate-300 text-teal-700"
                  />
                  Bỏ qua duyệt IP cho tài khoản này
                </label>
              </div>

              <div className="flex justify-end gap-2 pt-2 border-t border-slate-100">
                <button
                  type="button"
                  onClick={() => setModalOpen(false)}
                  className="px-4 py-2 text-xs font-medium text-slate-600 hover:bg-slate-100 rounded-lg"
                >
                  Hủy
                </button>
                <button
                  type="submit"
                  disabled={saving}
                  className="px-4 py-2 text-xs font-medium text-white bg-teal-700 hover:bg-teal-800 rounded-lg disabled:opacity-50"
                >
                  {saving ? 'Đang lưu...' : 'Lưu tài khoản'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}

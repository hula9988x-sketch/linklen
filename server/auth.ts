import type { NextFunction, Request, Response } from 'express';
import crypto from 'node:crypto';
import { db } from './db.ts';
import {
  getEffectiveAccountSyncTimeoutMs,
  getEffectiveAccountSyncUrl,
  isIpCheckEnabled,
} from './settings.ts';
import { assertSafePublicUrl } from './ssrf.ts';

export type UserRole = 'admin' | 'editor' | 'viewer';
export type IpApprovalStatus = 'approved' | 'pending' | 'rejected';

export interface SafeUserRecord {
  id: number;
  username: string;
  display_name: string;
  role: UserRole;
  is_active: boolean;
  bypass_ip: boolean;
  source: string;
  external_id: string | null;
  last_login_at: string | null;
  last_login_ip: string | null;
  created_at: string;
  updated_at: string;
  ips: UserIpRecord[];
}

export interface UserIpRecord {
  id: number;
  user_id: number;
  ip_address: string;
  status: IpApprovalStatus;
  source: string;
  note: string;
  reviewed_by: number | null;
  reviewed_at: string | null;
  created_at: string;
  username?: string;
  display_name?: string;
}

export interface AuthContext {
  user: SafeUserRecord;
  tokenHash: string;
  ip: string;
}

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      auth?: AuthContext;
    }
  }
}

const SESSION_TTL_MS = 24 * 60 * 60 * 1000 * 7; // 7 days

export function hashPassword(plain: string): string {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(plain, salt, 64).toString('hex');
  return `scrypt:${salt}:${derived}`;
}

export function verifyPassword(plain: string, storedHash: string): boolean {
  if (!plain || !storedHash) return false;
  const parts = storedHash.split(':');
  if (parts.length !== 3 || parts[0] !== 'scrypt') return false;
  const [, salt, hexHash] = parts;
  if (!salt || !hexHash) return false;
  try {
    const derived = crypto.scryptSync(plain, salt, 64);
    const expected = Buffer.from(hexHash, 'hex');
    if (derived.length !== expected.length) return false;
    return crypto.timingSafeEqual(derived, expected);
  } catch {
    return false;
  }
}

export function safeEqualString(a: string, b: string): boolean {
  if (!a || !b) return false;
  const bufA = Buffer.from(a);
  const bufB = Buffer.from(b);
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

function hashSessionToken(token: string): string {
  return crypto.createHash('sha256').update(token).digest('hex');
}

export function normalizeUsername(raw: string): string {
  return String(raw || '')
    .trim()
    .toLowerCase()
    .replace(/\s+/g, '');
}

export function normalizeIp(raw: string | null | undefined): string {
  if (!raw) return '';
  let ip = String(raw).trim();
  if (ip.includes(',')) {
    ip = ip.split(',')[0].trim();
  }
  if (ip.startsWith('::ffff:')) {
    ip = ip.slice(7);
  }
  if (ip === '::1') {
    ip = '127.0.0.1';
  }
  // Keep only safe IPv4/IPv6 characters
  if (!/^[0-9a-fA-F.:]+$/.test(ip) || ip.length > 64) {
    return '';
  }
  return ip;
}

export function getClientIp(req: Request): string {
  const realIp = normalizeIp(
    typeof req.headers['x-real-ip'] === 'string' ? req.headers['x-real-ip'] : undefined
  );
  const reqIp = normalizeIp(req.ip);
  const socketIp = normalizeIp(req.socket?.remoteAddress);
  return realIp || reqIp || socketIp || 'unknown';
}

export function isValidRole(role: string): role is UserRole {
  return role === 'admin' || role === 'editor' || role === 'viewer';
}

function getEnvAdminCredentials(): { username: string; password: string } | null {
  const password = (process.env.ADMIN_PASSWORD || '').trim();
  if (!password) return null;
  const username = normalizeUsername(process.env.ADMIN_USERNAME || 'admin') || 'admin';
  return { username, password };
}

export function isEnvAdminConfigured(): boolean {
  return getEnvAdminCredentials() !== null;
}

export function countActiveAdmins(): number {
  const row = db
    .prepare("SELECT COUNT(*) AS count FROM users WHERE role = 'admin' AND is_active = 1")
    .get() as { count: number };
  return row.count;
}

export function needsInitialSetup(): boolean {
  return !isEnvAdminConfigured() && countActiveAdmins() === 0;
}

function mapUserRow(row: Record<string, unknown>, ips: UserIpRecord[] = []): SafeUserRecord {
  const roleStr = String(row.role || 'viewer');
  return {
    id: Number(row.id),
    username: String(row.username),
    display_name: String(row.display_name || row.username),
    role: isValidRole(roleStr) ? roleStr : 'viewer',
    is_active: Number(row.is_active) === 1,
    bypass_ip: Number(row.bypass_ip) === 1,
    source: String(row.source || 'local'),
    external_id: row.external_id ? String(row.external_id) : null,
    last_login_at: row.last_login_at ? String(row.last_login_at) : null,
    last_login_ip: row.last_login_ip ? String(row.last_login_ip) : null,
    created_at: String(row.created_at),
    updated_at: String(row.updated_at),
    ips,
  };
}

export function getUserIps(userId: number): UserIpRecord[] {
  return db
    .prepare(
      `SELECT id, user_id, ip_address, status, source, note, reviewed_by, reviewed_at, created_at
       FROM user_ips
       WHERE user_id = ?
       ORDER BY CASE status WHEN 'pending' THEN 0 WHEN 'approved' THEN 1 ELSE 2 END, created_at DESC`
    )
    .all(userId) as UserIpRecord[];
}

export function getSafeUserById(userId: number): SafeUserRecord | null {
  const row = db.prepare('SELECT * FROM users WHERE id = ?').get(userId) as
    | Record<string, unknown>
    | undefined;
  if (!row) return null;
  return mapUserRow(row, getUserIps(userId));
}

export function listAllUsers(): SafeUserRecord[] {
  const rows = db
    .prepare('SELECT * FROM users ORDER BY CASE role WHEN \'admin\' THEN 0 WHEN \'editor\' THEN 1 ELSE 2 END, username ASC')
    .all() as Array<Record<string, unknown>>;
  const allIps = db
    .prepare(
      `SELECT id, user_id, ip_address, status, source, note, reviewed_by, reviewed_at, created_at
       FROM user_ips
       ORDER BY CASE status WHEN 'pending' THEN 0 WHEN 'approved' THEN 1 ELSE 2 END, created_at DESC`
    )
    .all() as UserIpRecord[];

  const ipMap = new Map<number, UserIpRecord[]>();
  for (const ip of allIps) {
    const list = ipMap.get(ip.user_id) || [];
    list.push(ip);
    ipMap.set(ip.user_id, list);
  }

  return rows.map((row) => mapUserRow(row, ipMap.get(Number(row.id)) || []));
}

export function listPendingIpRequests(): UserIpRecord[] {
  return db
    .prepare(
      `SELECT ui.id, ui.user_id, ui.ip_address, ui.status, ui.source, ui.note, ui.reviewed_by, ui.reviewed_at, ui.created_at,
              u.username, u.display_name
       FROM user_ips ui
       JOIN users u ON u.id = ui.user_id
       WHERE ui.status = 'pending'
       ORDER BY ui.created_at DESC`
    )
    .all() as UserIpRecord[];
}

export function createSession(params: {
  userId: number;
  ip: string;
  userAgent?: string;
}): string {
  const rawToken = crypto.randomBytes(32).toString('hex');
  const tokenHash = hashSessionToken(rawToken);
  const now = new Date();
  const expires = new Date(now.getTime() + SESSION_TTL_MS);

  // Clean up expired sessions opportunistically
  db.prepare('DELETE FROM sessions WHERE expires_at < ?').run(now.toISOString());

  db.prepare(
    `INSERT INTO sessions (user_id, token_hash, ip_address, user_agent, expires_at, created_at)
     VALUES (?, ?, ?, ?, ?, ?)`
  ).run(
    params.userId,
    tokenHash,
    params.ip,
    String(params.userAgent || '').slice(0, 240),
    expires.toISOString(),
    now.toISOString()
  );

  db.prepare('UPDATE users SET last_login_at = ?, last_login_ip = ? WHERE id = ?').run(
    now.toISOString(),
    params.ip,
    params.userId
  );

  return rawToken;
}

export function deleteSessionByHash(tokenHash: string): void {
  db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(tokenHash);
}

export function revokeUserSessions(userId: number, onlyIp?: string): void {
  if (onlyIp) {
    db.prepare('DELETE FROM sessions WHERE user_id = ? AND ip_address = ?').run(userId, onlyIp);
  } else {
    db.prepare('DELETE FROM sessions WHERE user_id = ?').run(userId);
  }
}

export function verifyOrRequestIp(
  user: SafeUserRecord,
  clientIp: string
): { allowed: boolean; status: IpApprovalStatus | 'bypassed' | 'disabled'; message?: string } {
  if (!isIpCheckEnabled()) {
    return { allowed: true, status: 'disabled' };
  }
  if (user.bypass_ip) {
    return { allowed: true, status: 'bypassed' };
  }
  if (!clientIp || clientIp === 'unknown') {
    return {
      allowed: false,
      status: 'pending',
      message: 'Không xác định được địa chỉ IP hợp lệ để kiểm tra.',
    };
  }

  const existing = db
    .prepare('SELECT id, status FROM user_ips WHERE user_id = ? AND ip_address = ?')
    .get(user.id, clientIp) as { id: number; status: IpApprovalStatus } | undefined;

  if (existing?.status === 'approved') {
    return { allowed: true, status: 'approved' };
  }

  if (existing?.status === 'rejected') {
    return {
      allowed: false,
      status: 'rejected',
      message: `IP ${clientIp} đã bị Admin từ chối truy cập cho tài khoản ${user.username}.`,
    };
  }

  if (!existing) {
    db.prepare(
      `INSERT OR IGNORE INTO user_ips (user_id, ip_address, status, source, note, created_at)
       VALUES (?, ?, 'pending', 'login_request', 'Tự động tạo khi đăng nhập', ?)`
    ).run(user.id, clientIp, new Date().toISOString());
  }

  return {
    allowed: false,
    status: 'pending',
    message: `IP ${clientIp} chưa được duyệt. Yêu cầu duyệt IP đã được gửi tới Admin.`,
  };
}

export function authenticateUserCredentials(
  rawUsername: string,
  rawPassword: string
): SafeUserRecord | null {
  const username = normalizeUsername(rawUsername);
  if (!username || !rawPassword) return null;

  // Optional env-configured emergency admin override
  const envAdmin = getEnvAdminCredentials();
  if (envAdmin && username === envAdmin.username && safeEqualString(rawPassword, envAdmin.password)) {
    const now = new Date().toISOString();
    const existing = db.prepare('SELECT id FROM users WHERE username = ?').get(username) as
      | { id: number }
      | undefined;
    if (existing) {
      db.prepare(
        `UPDATE users
         SET role = 'admin', is_active = 1, bypass_ip = 1, password_hash = ?, source = 'env', updated_at = ?
         WHERE id = ?`
      ).run(hashPassword(envAdmin.password), now, existing.id);
      return getSafeUserById(existing.id);
    }
    const info = db
      .prepare(
        `INSERT INTO users (username, display_name, password_hash, role, is_active, bypass_ip, source, created_at, updated_at)
         VALUES (?, 'Admin (Server)', ?, 'admin', 1, 1, 'env', ?, ?)`
      )
      .run(username, hashPassword(envAdmin.password), now, now);
    return getSafeUserById(Number(info.lastInsertRowid));
  }

  const row = db.prepare('SELECT * FROM users WHERE username = ?').get(username) as
    | Record<string, unknown>
    | undefined;
  if (!row) return null;
  if (Number(row.is_active) !== 1) return null;
  if (!verifyPassword(rawPassword, String(row.password_hash || ''))) return null;

  return mapUserRow(row, getUserIps(Number(row.id)));
}

export function requireAuth(req: Request, res: Response, next: NextFunction): void {
  const authHeader = req.headers.authorization;
  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    res.status(401).json({ error: 'Vui lòng đăng nhập để tiếp tục.' });
    return;
  }
  const rawToken = authHeader.slice(7).trim();
  if (!rawToken || rawToken.length < 32) {
    res.status(401).json({ error: 'Phiên đăng nhập không hợp lệ.' });
    return;
  }

  const tokenHash = hashSessionToken(rawToken);
  const session = db
    .prepare('SELECT user_id, ip_address, expires_at FROM sessions WHERE token_hash = ?')
    .get(tokenHash) as { user_id: number; ip_address: string; expires_at: string } | undefined;

  if (!session) {
    res.status(401).json({ error: 'Phiên đăng nhập đã hết hạn hoặc đã đăng xuất.' });
    return;
  }

  if (new Date(session.expires_at).getTime() <= Date.now()) {
    deleteSessionByHash(tokenHash);
    res.status(401).json({ error: 'Phiên đăng nhập đã hết hạn. Vui lòng đăng nhập lại.' });
    return;
  }

  const user = getSafeUserById(session.user_id);
  if (!user || !user.is_active) {
    deleteSessionByHash(tokenHash);
    res.status(401).json({ error: 'Tài khoản không còn hoạt động.' });
    return;
  }

  const clientIp = getClientIp(req);
  const ipCheck = verifyOrRequestIp(user, clientIp);
  if (!ipCheck.allowed) {
    res.status(403).json({
      error: ipCheck.message || 'IP hiện tại chưa được duyệt.',
      code: 'IP_NOT_APPROVED',
      clientIp,
    });
    return;
  }

  req.auth = { user, tokenHash, ip: clientIp };
  next();
}

export function requireRole(...allowedRoles: UserRole[]) {
  return (req: Request, res: Response, next: NextFunction): void => {
    if (!req.auth) {
      res.status(401).json({ error: 'Vui lòng đăng nhập để tiếp tục.' });
      return;
    }
    if (!allowedRoles.includes(req.auth.user.role)) {
      res.status(403).json({
        error: 'Bạn không có quyền thực hiện thao tác này.',
        code: 'FORBIDDEN',
      });
      return;
    }
    next();
  };
}

export interface ExternalAccountRecord {
  username: string;
  password?: string;
  display_name?: string;
  role?: UserRole;
  ips?: string[];
  is_active?: boolean;
  bypass_ip?: boolean;
  external_id?: string | null;
}

function pickStr(obj: Record<string, unknown>, keys: string[]): string {
  for (const key of keys) {
    const val = obj[key];
    if (typeof val === 'string' && val.trim()) return val.trim();
    if (typeof val === 'number' && Number.isFinite(val)) return String(val);
  }
  return '';
}

function parseIpsField(obj: Record<string, unknown>): string[] {
  const result = new Set<string>();
  for (const key of ['ips', 'allowed_ips', 'allowedIps', 'ip_addresses', 'ip', 'ip_address', 'ipAddress']) {
    const val = obj[key];
    if (typeof val === 'string' && val.trim()) {
      for (const part of val.split(/[,;\n\r\s]+/)) {
        const clean = normalizeIp(part);
        if (clean) result.add(clean);
      }
    } else if (Array.isArray(val)) {
      for (const entry of val) {
        if (typeof entry === 'string') {
          const clean = normalizeIp(entry);
          if (clean) result.add(clean);
        } else if (entry && typeof entry === 'object') {
          const ip = normalizeIp(pickStr(entry as Record<string, unknown>, ['ip', 'ip_address', 'address']));
          if (ip) result.add(ip);
        }
      }
    }
  }
  return Array.from(result);
}

function parseRoleField(raw: string): UserRole {
  const lowered = raw.toLowerCase().trim();
  if (['admin', 'administrator', 'superadmin', 'super_admin', 'owner'].includes(lowered)) {
    return 'admin';
  }
  if (['editor', 'qc', 'staff', 'operator', 'manager', 'seo', 'mod', 'moderator'].includes(lowered)) {
    return 'editor';
  }
  return 'viewer';
}

function extractAccountsArray(payload: unknown): unknown[] {
  if (Array.isArray(payload)) return payload;
  if (!payload || typeof payload !== 'object') return [];
  const obj = payload as Record<string, unknown>;
  for (const key of ['accounts', 'users', 'data', 'items', 'results', 'rows', 'list']) {
    if (Array.isArray(obj[key])) return obj[key] as unknown[];
  }
  return [];
}

export function parseExternalAccountsPayload(payload: unknown): ExternalAccountRecord[] {
  const arr = extractAccountsArray(payload);
  const out: ExternalAccountRecord[] = [];
  for (const entry of arr) {
    if (!entry || typeof entry !== 'object') continue;
    const obj = entry as Record<string, unknown>;
    const username = normalizeUsername(
      pickStr(obj, ['username', 'user', 'login', 'account', 'email'])
    );
    if (!username) continue;
    const password = pickStr(obj, ['password', 'pass', 'pwd']);
    const display_name = pickStr(obj, ['display_name', 'displayName', 'name', 'full_name', 'fullName']) || username;
    const roleRaw = pickStr(obj, ['role', 'permission', 'level', 'group']);
    const role = roleRaw ? parseRoleField(roleRaw) : 'viewer';
    const ips = parseIpsField(obj);
    const external_id = pickStr(obj, ['external_id', 'externalId', 'id', 'user_id', 'userId']) || null;

    let is_active = true;
    if (typeof obj.is_active === 'boolean') is_active = obj.is_active;
    else if (typeof obj.active === 'boolean') is_active = obj.active;
    else if (typeof obj.status === 'string') {
      const s = obj.status.toLowerCase().trim();
      if (['inactive', 'disabled', 'blocked', 'banned', 'locked', '0', 'false'].includes(s)) {
        is_active = false;
      }
    }

    const bypass_ip = obj.bypass_ip === true || obj.bypassIp === true;

    out.push({
      username,
      password: password || undefined,
      display_name,
      role,
      ips,
      is_active,
      bypass_ip,
      external_id,
    });
  }
  return out;
}

export function upsertSyncedAccounts(records: ExternalAccountRecord[]): {
  total: number;
  added: number;
  updated: number;
  skipped: number;
  ipsApproved: number;
} {
  const now = new Date().toISOString();
  let added = 0;
  let updated = 0;
  let skipped = 0;
  let ipsApproved = 0;

  const findUser = db.prepare('SELECT id, role, source FROM users WHERE username = ?');
  const insertUser = db.prepare(
    `INSERT INTO users (username, display_name, password_hash, role, is_active, bypass_ip, source, external_id, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, 'sync', ?, ?, ?)`
  );
  const updateUserWithPwd = db.prepare(
    `UPDATE users
     SET display_name = ?, password_hash = ?, role = ?, is_active = ?, bypass_ip = ?, source = 'sync', external_id = ?, updated_at = ?
     WHERE id = ?`
  );
  const updateUserNoPwd = db.prepare(
    `UPDATE users
     SET display_name = ?, role = ?, is_active = ?, bypass_ip = ?, source = 'sync', external_id = ?, updated_at = ?
     WHERE id = ?`
  );
  const upsertIp = db.prepare(
    `INSERT INTO user_ips (user_id, ip_address, status, source, note, reviewed_at, created_at)
     VALUES (?, ?, 'approved', 'sync', 'Đồng bộ từ tool ngoài', ?, ?)
     ON CONFLICT(user_id, ip_address) DO UPDATE SET
       status = CASE WHEN user_ips.status = 'rejected' THEN 'rejected' ELSE 'approved' END,
       source = 'sync',
       reviewed_at = excluded.reviewed_at`
  );

  const tx = db.transaction(() => {
    for (const rec of records.slice(0, 500)) {
      const username = normalizeUsername(rec.username);
      if (!username) {
        skipped++;
        continue;
      }
      const existing = findUser.get(username) as { id: number; role: string; source: string } | undefined;
      const role: UserRole = rec.role && isValidRole(rec.role) ? rec.role : 'viewer';
      const activeInt = rec.is_active === false ? 0 : 1;
      const bypassInt = rec.bypass_ip === true ? 1 : 0;

      let userId: number;
      if (!existing) {
        if (!rec.password) {
          skipped++;
          continue;
        }
        const info = insertUser.run(
          username,
          (rec.display_name || username).slice(0, 120),
          hashPassword(rec.password),
          role,
          activeInt,
          bypassInt,
          rec.external_id || null,
          now,
          now
        );
        userId = Number(info.lastInsertRowid);
        added++;
      } else {
        // Protect env-managed admin account from external overwrite
        if (existing.source === 'env') {
          skipped++;
          continue;
        }
        if (rec.password) {
          updateUserWithPwd.run(
            (rec.display_name || username).slice(0, 120),
            hashPassword(rec.password),
            role,
            activeInt,
            bypassInt,
            rec.external_id || null,
            now,
            existing.id
          );
        } else {
          updateUserNoPwd.run(
            (rec.display_name || username).slice(0, 120),
            role,
            activeInt,
            bypassInt,
            rec.external_id || null,
            now,
            existing.id
          );
        }
        userId = existing.id;
        if (activeInt === 0) {
          revokeUserSessions(userId);
        }
        updated++;
      }

      if (rec.ips && rec.ips.length > 0) {
        for (const rawIp of rec.ips) {
          const cleanIp = normalizeIp(rawIp);
          if (!cleanIp) continue;
          upsertIp.run(userId, cleanIp, now, now);
          ipsApproved++;
        }
      }
    }
  });

  tx();

  return { total: records.length, added, updated, skipped, ipsApproved };
}

export function getAccountSyncConfigStatus(): {
  configured: boolean;
  hasUrl: boolean;
  hasApiKey: boolean;
  urlHost: string | null;
} {
  const { url } = getEffectiveAccountSyncUrl();
  const hasApiKey = Boolean((process.env.ACCOUNT_SYNC_API_KEY || '').trim());
  let urlHost: string | null = null;
  if (url) {
    try {
      urlHost = new URL(url).host;
    } catch {
      urlHost = null;
    }
  }
  return {
    configured: Boolean(url),
    hasUrl: Boolean(url),
    hasApiKey,
    urlHost,
  };
}

export async function fetchAccountsFromExternalTool(): Promise<ExternalAccountRecord[]> {
  const { url } = getEffectiveAccountSyncUrl();
  if (!url) {
    throw new Error(
      'Chưa cấu hình ACCOUNT_SYNC_API_URL trong màn hình Cài đặt (mục Đồng bộ User).'
    );
  }
  const safeUrl = await assertSafePublicUrl(url);
  const timeoutMs = getEffectiveAccountSyncTimeoutMs();
  const apiKey = (process.env.ACCOUNT_SYNC_API_KEY || '').trim();

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const headers: Record<string, string> = {
      Accept: 'application/json',
    };
    if (apiKey) {
      headers['x-api-key'] = apiKey;
    }
    const response = await fetch(safeUrl.toString(), {
      method: 'GET',
      signal: controller.signal,
      headers,
    });
    const text = await response.text();
    let parsed: unknown = null;
    try {
      parsed = text ? JSON.parse(text) : null;
    } catch {
      parsed = null;
    }
    if (!response.ok) {
      throw new Error(`API đồng bộ tài khoản trả lỗi HTTP ${response.status}`);
    }
    return parseExternalAccountsPayload(parsed);
  } catch (err) {
    if (err instanceof Error && err.name === 'AbortError') {
      throw new Error(`Quá thời gian chờ API đồng bộ User (${Math.round(timeoutMs / 1000)}s)`);
    }
    throw err;
  } finally {
    clearTimeout(timer);
  }
}

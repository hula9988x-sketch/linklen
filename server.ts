import 'dotenv/config';
import * as cheerio from 'cheerio';
import express from 'express';
import fs from 'node:fs';
import path from 'node:path';
import { createServer as createViteServer } from 'vite';
import { z } from 'zod';
import {
  analyzeWithUrlContextFallback,
  checkSiteContentWithAiPool,
  classifyCandidatesWithAiPool,
  getAiPoolStatus,
  refreshDiscoveredModels,
  type AiProvider,
  type AiStrategy,
  type ClassifiedLink,
} from './server/ai.ts';
import {
  db,
  normalizeDomain,
  type ScanMode,
  type SiteStatus,
} from './server/db.ts';
import { extractCandidatesFromHtml, mergeCandidates } from './server/extractor.ts';
import {
  checkDomainsInM5,
  fetchM5SeoDomains,
  getM5ConfigStatus,
  normalizeBareDomain,
} from './server/m5.ts';
import { dismissFirstVisitPopups } from './server/popup.ts';
import { traceRedirects } from './server/redirect.ts';
import { resolveReviveZones } from './server/revive.ts';
import { captureSiteScreenshot, resolveSafeScreenshotPath } from './server/screenshot.ts';
import {
  authenticateUserCredentials,
  countActiveAdmins,
  createSession,
  deleteSessionByHash,
  fetchAccountsFromExternalTool,
  getAccountSyncConfigStatus,
  getClientIp,
  getSafeUserById,
  hashPassword,
  isEnvAdminConfigured,
  listAllUsers,
  listPendingIpRequests,
  needsInitialSetup,
  normalizeIp,
  normalizeUsername,
  parseExternalAccountsPayload,
  requireAuth,
  requireRole,
  revokeUserSessions,
  safeEqualString,
  upsertSyncedAccounts,
  verifyOrRequestIp,
  verifyPassword,
} from './server/auth.ts';
import {
  getEffectiveDefaultScanGroup,
  isIpCheckEnabled,
  listSettingsPayload,
  resetNonSecretSetting,
  updateNonSecretSettings,
} from './server/settings.ts';
import { precheckSiteContent } from './server/contentCheck.ts';
import { assertSafePublicUrl, fetchPublicHtml } from './server/ssrf.ts';

function getCliFlag(flag: string): string | undefined {
  const args = process.argv.slice(2);
  for (let i = 0; i < args.length; i++) {
    if (args[i] === flag && args[i + 1]) return args[i + 1];
    if (args[i].startsWith(`${flag}=`)) return args[i].slice(flag.length + 1);
  }
  return undefined;
}

const app = express();
app.set('trust proxy', 1);
const cliPort = Number(getCliFlag('--port'));
const PORT =
  Number.isInteger(cliPort) && cliPort > 0 && cliPort < 65536
    ? cliPort
    : Number(process.env.PORT) || 3000;
const HOST = getCliFlag('--host') || process.env.HOST || '0.0.0.0';

app.use(express.json({ limit: '5mb' }));

// Security headers
app.use((_req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  next();
});

// Support running under /linklen (works whether Nginx strips or preserves the prefix)
const rawBasePath = (process.env.VITE_BASE_PATH ?? '/linklen/').trim();
const basePrefix =
  rawBasePath && rawBasePath !== '/' ? `/${rawBasePath.replace(/^\/+|\/+$/g, '')}` : '';
if (basePrefix) {
  app.use((req, _res, next) => {
    if (process.env.NODE_ENV === 'production') {
      if (req.url === basePrefix) {
        req.url = '/';
      } else if (req.url.startsWith(`${basePrefix}/`)) {
        req.url = req.url.slice(basePrefix.length) || '/';
      } else if (req.url.startsWith(`${basePrefix}?`)) {
        req.url = `/${req.url.slice(basePrefix.length)}`;
      }
    } else if (
      req.url === `${basePrefix}/api` ||
      req.url.startsWith(`${basePrefix}/api/`) ||
      req.url.startsWith(`${basePrefix}/api?`)
    ) {
      req.url = req.url.slice(basePrefix.length);
    }
    next();
  });
}

const SiteCreateSchema = z.object({
  url: z.string().min(3).max(500),
  name: z.string().max(120).optional(),
  group_name: z.string().max(80).optional(),
  brand: z.string().max(80).optional(),
  notes: z.string().max(500).optional(),
});

const SiteBulkSchema = z.object({
  urls: z.string().min(3).max(20000),
  group_name: z.string().max(80).optional(),
  brand: z.string().max(80).optional(),
  updateExistingBrand: z.boolean().optional().default(true),
});

const SiteUpdateSchema = z.object({
  url: z.string().min(3).max(500).optional(),
  name: z.string().min(1).max(120).optional(),
  group_name: z.string().max(80).optional(),
  brand: z.string().max(80).optional(),
  notes: z.string().max(500).optional(),
  last_status: z.enum(['pending', 'ok', 'blocked', 'error', 'inactive']).optional(),
});

const SiteStatusSchema = z.object({
  status: z.enum(['pending', 'ok', 'blocked', 'error', 'inactive']),
  reason: z.string().max(300).optional(),
});

const SiteBulkCheckSchema = z.object({
  urls: z.string().max(20000).optional(),
  siteIds: z.array(z.number().int().positive()).max(50).optional(),
  group_name: z.string().max(80).optional(),
  brand: z.string().max(80).optional(),
  updateExistingBrand: z.boolean().optional().default(true),
  aiStrategy: z
    .enum(['auto', 'gemini_first', 'groq_first', 'grok_first'])
    .optional()
    .default('auto'),
});

const AuthSetupSchema = z.object({
  username: z.string().min(3).max(60),
  password: z.string().min(6).max(128),
  display_name: z.string().max(120).optional(),
});

const AuthLoginSchema = z.object({
  username: z.string().min(1).max(120),
  password: z.string().min(1).max(128),
});

const ChangePasswordSchema = z.object({
  currentPassword: z.string().min(1).max(128),
  newPassword: z.string().min(6).max(128),
});

const UserCreateSchema = z.object({
  username: z.string().min(2).max(60),
  display_name: z.string().max(120).optional(),
  password: z.string().min(6).max(128),
  role: z.enum(['admin', 'editor', 'viewer']).default('viewer'),
  is_active: z.boolean().optional().default(true),
  bypass_ip: z.boolean().optional().default(false),
  ips: z.array(z.string().max(64)).max(50).optional(),
});

const UserUpdateSchema = z.object({
  display_name: z.string().min(1).max(120).optional(),
  password: z.string().min(6).max(128).optional(),
  role: z.enum(['admin', 'editor', 'viewer']).optional(),
  is_active: z.boolean().optional(),
  bypass_ip: z.boolean().optional(),
});

const UserIpCreateSchema = z.object({
  ip_address: z.string().min(3).max(64),
  note: z.string().max(200).optional(),
});

const UserIpPatchSchema = z.object({
  status: z.enum(['approved', 'pending', 'rejected']),
  note: z.string().max(200).optional(),
});

const SiteQcSchema = z.object({
  qc_status: z.enum(['pending', 'pass', 'fail', 'check']).optional(),
  qc_note: z.string().max(500).optional(),
});

const SiteCrawlStatusSchema = z.object({
  crawl_status: z.enum(['pending', 'ready', 'not_ready']),
  crawl_reason: z.string().max(300).optional(),
});

const SitePrecheckSchema = z.object({
  siteIds: z.array(z.number().int().positive()).min(1).max(60),
  mode: z.enum(['auto', 'ai', 'local']).optional().default('auto'),
});

const M5SyncSchema = z.object({
  brand: z.string().max(100).optional(),
  status: z.string().max(100).optional(),
  pic: z.string().max(100).optional(),
  replaceAll: z.boolean().optional(),
});

const M5CheckLinksSchema = z.object({
  siteIds: z.array(z.number().int().positive()).max(100).optional(),
  linkIds: z.array(z.number().int().positive()).max(500).optional(),
  scope: z.enum(['all', 'banners', 'backlinks']).optional().default('all'),
});

const SettingsUpdateSchema = z.object({
  values: z.record(z.string().max(100), z.string().max(600)),
});

const TraceBatchSchema = z.object({
  siteId: z.number().int().positive().optional(),
  siteIds: z.array(z.number().int().positive()).max(100).optional(),
  linkIds: z.array(z.number().int().positive()).max(100).optional(),
  onlyUnchecked: z.boolean().optional().default(true),
  limit: z.number().int().min(1).max(100).optional().default(25),
});

const ScanRequestSchema = z.object({
  siteId: z.number().int().positive().optional(),
  url: z.string().min(3).max(500).optional(),
  name: z.string().max(120).optional(),
  group_name: z.string().max(80).optional(),
  mode: z.enum(['auto', 'direct_fetch', 'url_context']).optional().default('auto'),
  aiStrategy: z
    .enum(['auto', 'gemini_first', 'groq_first', 'grok_first'])
    .optional()
    .default('auto'),
});

const ScanHtmlSchema = z.object({
  siteId: z.number().int().positive().optional(),
  url: z.string().min(3).max(500),
  html: z.string().min(20).max(4_000_000),
  name: z.string().max(120).optional(),
  group_name: z.string().max(80).optional(),
  aiStrategy: z
    .enum(['auto', 'gemini_first', 'groq_first', 'grok_first'])
    .optional()
    .default('auto'),
});

const LinkPatchSchema = z.object({
  category: z
    .enum(['banner', 'textlink', 'backlink', 'affiliate', 'iframe_ad', 'internal_promo'])
    .optional(),
  brand_name: z.string().max(80).optional(),
  placement: z
    .enum([
      'header',
      'catfish',
      'floating_side',
      'popup',
      'sidebar',
      'in_content',
      'footer',
      'menu',
      'unknown',
    ])
    .optional(),
  user_status: z.enum(['active', 'verified', 'check', 'removed']).optional(),
  user_note: z.string().max(500).optional(),
});

function formatCsvCell(value: unknown): string {
  const str = String(value ?? '');
  const neutralized = /^[=+\-@\t\r]/.test(str) ? `'${str}` : str;
  return `"${neutralized.replace(/"/g, '""')}"`;
}

function getOrCreateSite(params: {
  siteId?: number;
  url?: string;
  name?: string;
  group_name?: string;
}) {
  if (params.siteId) {
    const existing = db
      .prepare('SELECT * FROM sites WHERE id = ?')
      .get(params.siteId) as Record<string, unknown> | undefined;
    if (!existing) {
      throw new Error('Không tìm thấy website trong hệ thống');
    }
    return existing;
  }

  if (!params.url) {
    throw new Error('Vui lòng nhập URL website');
  }

  const normalized = normalizeDomain(params.url);
  const existingByDomain = db
    .prepare('SELECT * FROM sites WHERE domain = ?')
    .get(normalized.domain) as Record<string, unknown> | undefined;

  if (existingByDomain) {
    return existingByDomain;
  }

  const now = new Date().toISOString();
  const displayName = (params.name || '').trim() || normalized.domain;
  const groupName = (params.group_name || '').trim() || getEffectiveDefaultScanGroup();
  const result = db
    .prepare(
      `INSERT INTO sites (domain, url, name, group_name, notes, last_status, created_at)
       VALUES (?, ?, ?, ?, '', 'pending', ?)`
    )
    .run(normalized.domain, normalized.url, displayName, groupName, now);

  return db
    .prepare('SELECT * FROM sites WHERE id = ?')
    .get(result.lastInsertRowid) as Record<string, unknown>;
}

const persistScanSuccess = db.transaction(
  (payload: {
    siteId: number;
    scanMode: ScanMode;
    sourceUrl: string;
    httpStatus: number | null;
    pageTitle: string;
    totalCandidates: number;
    summary: string;
    durationMs: number;
    aiProvider: AiProvider;
    aiModel: string;
    items: ClassifiedLink[];
  }) => {
    const now = new Date().toISOString();
    const bannersCount = payload.items.filter(
      (i) => i.category === 'banner' || i.category === 'iframe_ad'
    ).length;
    const backlinksCount = payload.items.filter(
      (i) => i.category === 'backlink' || i.category === 'textlink' || i.category === 'affiliate'
    ).length;
    const dofollowCount = payload.items.filter((i) => i.link_type === 'dofollow').length;
    const nofollowCount = payload.items.filter((i) => i.link_type !== 'dofollow').length;

    const scanRes = db
      .prepare(
        `INSERT INTO scans (
          site_id, scan_mode, source_url, http_status, page_title, status,
          error_message, total_candidates, banners_count, backlinks_count,
          dofollow_count, nofollow_count, ai_summary, duration_ms,
          ai_provider, ai_model, created_at
        ) VALUES (?, ?, ?, ?, ?, 'ok', NULL, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        payload.siteId,
        payload.scanMode,
        payload.sourceUrl,
        payload.httpStatus,
        payload.pageTitle,
        payload.totalCandidates,
        bannersCount,
        backlinksCount,
        dofollowCount,
        nofollowCount,
        payload.summary,
        payload.durationMs,
        payload.aiProvider,
        payload.aiModel,
        now
      );

    const scanId = Number(scanRes.lastInsertRowid);

    // Mark older links for this site as historical
    db.prepare('UPDATE extracted_links SET is_latest = 0 WHERE site_id = ?').run(payload.siteId);

    const insertLink = db.prepare(`
      INSERT INTO extracted_links (
        site_id, scan_id, is_latest, category, target_url, target_domain,
        anchor_text, image_url, image_alt, image_size, rel_attr, link_type,
        placement, brand_name, is_external, is_ad, confidence, ai_note,
        user_status, user_note, created_at
      ) VALUES (?, ?, 1, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'active', '', ?)
    `);

    for (const item of payload.items) {
      insertLink.run(
        payload.siteId,
        scanId,
        item.category,
        item.target_url,
        item.target_domain,
        item.anchor_text,
        item.image_url,
        item.image_alt,
        item.image_size,
        item.rel_attr,
        item.link_type,
        item.placement,
        item.brand_name,
        item.is_external ? 1 : 0,
        item.is_ad ? 1 : 0,
        item.confidence,
        item.ai_note,
        now
      );
    }

    db.prepare(
      `UPDATE sites
       SET last_scanned_at = ?, last_status = 'ok', last_http_status = ?,
           last_error = NULL, last_scan_mode = ?
       WHERE id = ?`
    ).run(now, payload.httpStatus, payload.scanMode, payload.siteId);

    return { scanId, bannersCount, backlinksCount, dofollowCount, nofollowCount };
  }
);

function persistScanFailure(payload: {
  siteId: number;
  scanMode: ScanMode;
  sourceUrl: string;
  httpStatus: number | null;
  status: Extract<SiteStatus, 'blocked' | 'error'>;
  errorMessage: string;
  durationMs: number;
}) {
  const now = new Date().toISOString();
  const res = db
    .prepare(
      `INSERT INTO scans (
        site_id, scan_mode, source_url, http_status, page_title, status,
        error_message, total_candidates, banners_count, backlinks_count,
        dofollow_count, nofollow_count, ai_summary, duration_ms, created_at
      ) VALUES (?, ?, ?, ?, '', ?, ?, 0, 0, 0, 0, 0, '', ?, ?)`
    )
    .run(
      payload.siteId,
      payload.scanMode,
      payload.sourceUrl,
      payload.httpStatus,
      payload.status,
      payload.errorMessage,
      payload.durationMs,
      now
    );

  db.prepare(
    `UPDATE sites
     SET last_scanned_at = ?, last_status = ?, last_http_status = ?,
         last_error = ?, last_scan_mode = ?
     WHERE id = ?`
  ).run(now, payload.status, payload.httpStatus, payload.errorMessage, payload.scanMode, payload.siteId);

  return Number(res.lastInsertRowid);
}

// 0. Public Auth Routes & External Account Push Sync
app.get('/api/auth/status', (req, res) => {
  res.json({
    needsSetup: needsInitialSetup(),
    ipCheckEnabled: isIpCheckEnabled(),
    clientIp: getClientIp(req),
    envAdminConfigured: isEnvAdminConfigured(),
  });
});

app.post('/api/auth/setup', (req, res) => {
  if (!needsInitialSetup()) {
    return res.status(403).json({
      error: 'Tài khoản Admin đã được thiết lập trước đó.',
    });
  }
  const parsed = AuthSetupSchema.safeParse(req.body ?? {});
  if (!parsed.success) {
    return res.status(400).json({
      error: 'Tên đăng nhập (≥3 ký tự) hoặc mật khẩu (≥6 ký tự) không hợp lệ.',
    });
  }
  const username = normalizeUsername(parsed.data.username);
  if (!username || username.length < 3) {
    return res.status(400).json({ error: 'Tên đăng nhập không hợp lệ.' });
  }
  const clientIp = getClientIp(req);
  const now = new Date().toISOString();

  let newUserId = 0;
  try {
    const tx = db.transaction(() => {
      if (!needsInitialSetup()) {
        throw new Error('ALREADY_CONFIGURED');
      }
      const info = db
        .prepare(
          `INSERT INTO users (username, display_name, password_hash, role, is_active, bypass_ip, source, created_at, updated_at)
           VALUES (?, ?, ?, 'admin', 1, 1, 'local', ?, ?)`
        )
        .run(
          username,
          (parsed.data.display_name || username).trim(),
          hashPassword(parsed.data.password),
          now,
          now
        );
      newUserId = Number(info.lastInsertRowid);
      if (clientIp && clientIp !== 'unknown') {
        db.prepare(
          `INSERT OR IGNORE INTO user_ips (user_id, ip_address, status, source, note, reviewed_by, reviewed_at, created_at)
           VALUES (?, ?, 'approved', 'setup', 'IP thiết lập Admin lần đầu', ?, ?, ?)`
        ).run(newUserId, clientIp, newUserId, now, now);
      }
    });
    tx();
  } catch (err) {
    if (err instanceof Error && err.message === 'ALREADY_CONFIGURED') {
      return res.status(403).json({ error: 'Tài khoản Admin đã được thiết lập trước đó.' });
    }
    return res.status(400).json({ error: 'Không thể tạo tài khoản Admin.' });
  }

  const token = createSession({
    userId: newUserId,
    ip: clientIp,
    userAgent: req.headers['user-agent'],
  });
  const user = getSafeUserById(newUserId);
  return res.status(201).json({ token, user, clientIp });
});

app.post('/api/auth/login', (req, res) => {
  const parsed = AuthLoginSchema.safeParse(req.body ?? {});
  if (!parsed.success) {
    return res.status(400).json({ error: 'Vui lòng nhập đầy đủ tên đăng nhập và mật khẩu.' });
  }
  const user = authenticateUserCredentials(parsed.data.username, parsed.data.password);
  if (!user) {
    return res.status(401).json({ error: 'Sai tên đăng nhập, mật khẩu hoặc tài khoản đang bị khóa.' });
  }

  const clientIp = getClientIp(req);
  const ipCheck = verifyOrRequestIp(user, clientIp);
  if (!ipCheck.allowed) {
    return res.status(403).json({
      error: ipCheck.message || 'IP hiện tại chưa được duyệt.',
      code: 'IP_NOT_APPROVED',
      ipStatus: ipCheck.status,
      clientIp,
    });
  }

  const token = createSession({
    userId: user.id,
    ip: clientIp,
    userAgent: req.headers['user-agent'],
  });
  return res.json({ token, user: getSafeUserById(user.id), clientIp });
});

// External push webhook to sync accounts (user, password, ip) using server-side ACCOUNT_SYNC_API_KEY
app.post('/api/external/sync-accounts', (req, res) => {
  const expectedKey = (process.env.ACCOUNT_SYNC_API_KEY || '').trim();
  if (!expectedKey) {
    return res.status(503).json({
      error: 'Chưa cấu hình ACCOUNT_SYNC_API_KEY trên server (.env hoặc Settings > Secrets).',
    });
  }
  const providedKey = String(req.headers['x-api-key'] || '').trim();
  if (!safeEqualString(providedKey, expectedKey)) {
    return res.status(401).json({ error: 'Khóa x-api-key không hợp lệ.' });
  }
  const records = parseExternalAccountsPayload(req.body);
  if (records.length === 0) {
    return res.status(400).json({ error: 'Không tìm thấy danh sách tài khoản hợp lệ trong body.' });
  }
  const summary = upsertSyncedAccounts(records);
  return res.json({ ok: true, ...summary });
});

// Global authentication gate for all remaining /api/* routes
app.use('/api', requireAuth);

// Role-based access guard for sensitive mutations & admin endpoints
app.use('/api', (req, res, next) => {
  const p = req.path;
  const m = req.method.toUpperCase();

  // Admin-only areas
  if (
    p.startsWith('/users') ||
    p.startsWith('/user-ips') ||
    p.startsWith('/settings') ||
    (m === 'DELETE' && (p.startsWith('/sites/') || p.startsWith('/links/')))
  ) {
    requireRole('admin')(req, res, next);
    return;
  }

  // Self-service auth routes allowed for all authenticated users
  if (p === '/auth/me' || p === '/auth/logout' || p === '/auth/change-password') {
    next();
    return;
  }

  // Editor or Admin required for all non-GET mutations
  if (m !== 'GET' && m !== 'HEAD' && m !== 'OPTIONS') {
    requireRole('editor', 'admin')(req, res, next);
    return;
  }

  next();
});

app.get('/api/auth/me', (req, res) => {
  res.json({
    user: req.auth!.user,
    clientIp: req.auth!.ip,
    ipCheckEnabled: isIpCheckEnabled(),
  });
});

app.post('/api/auth/logout', (req, res) => {
  if (req.auth) {
    deleteSessionByHash(req.auth.tokenHash);
  }
  res.json({ ok: true });
});

app.post('/api/auth/change-password', (req, res) => {
  const parsed = ChangePasswordSchema.safeParse(req.body ?? {});
  if (!parsed.success) {
    return res.status(400).json({ error: 'Mật khẩu mới phải có ít nhất 6 ký tự.' });
  }
  const userId = req.auth!.user.id;
  const row = db.prepare('SELECT password_hash, source FROM users WHERE id = ?').get(userId) as
    | { password_hash: string; source: string }
    | undefined;
  if (!row) {
    return res.status(404).json({ error: 'Không tìm thấy tài khoản.' });
  }
  if (row.source === 'env') {
    return res.status(400).json({
      error: 'Tài khoản Admin đang quản lý qua biến môi trường ADMIN_PASSWORD trên server.',
    });
  }
  if (!verifyPassword(parsed.data.currentPassword, row.password_hash)) {
    return res.status(400).json({ error: 'Mật khẩu hiện tại không đúng.' });
  }
  db.prepare('UPDATE users SET password_hash = ?, updated_at = ? WHERE id = ?').run(
    hashPassword(parsed.data.newPassword),
    new Date().toISOString(),
    userId
  );
  res.json({ ok: true });
});

// 0b. Admin User, Role & IP Approval Management
app.get('/api/users', (_req, res) => {
  res.json({
    users: listAllUsers(),
    pendingIps: listPendingIpRequests(),
    syncConfig: getAccountSyncConfigStatus(),
    ipCheckEnabled: isIpCheckEnabled(),
  });
});

app.post('/api/users', (req, res) => {
  const parsed = UserCreateSchema.safeParse(req.body ?? {});
  if (!parsed.success) {
    return res.status(400).json({ error: 'Thông tin tài khoản không hợp lệ (mật khẩu ≥ 6 ký tự).' });
  }
  const username = normalizeUsername(parsed.data.username);
  if (!username || username.length < 2) {
    return res.status(400).json({ error: 'Tên đăng nhập không hợp lệ.' });
  }
  const existing = db.prepare('SELECT id FROM users WHERE username = ?').get(username);
  if (existing) {
    return res.status(409).json({ error: `Tài khoản "${username}" đã tồn tại.` });
  }
  const now = new Date().toISOString();
  const info = db
    .prepare(
      `INSERT INTO users (username, display_name, password_hash, role, is_active, bypass_ip, source, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, 'local', ?, ?)`
    )
    .run(
      username,
      (parsed.data.display_name || username).trim(),
      hashPassword(parsed.data.password),
      parsed.data.role,
      parsed.data.is_active ? 1 : 0,
      parsed.data.bypass_ip ? 1 : 0,
      now,
      now
    );
  const newUserId = Number(info.lastInsertRowid);
  if (parsed.data.ips && parsed.data.ips.length > 0) {
    const insertIp = db.prepare(
      `INSERT OR IGNORE INTO user_ips (user_id, ip_address, status, source, note, reviewed_by, reviewed_at, created_at)
       VALUES (?, ?, 'approved', 'manual', 'Admin thêm khi tạo tài khoản', ?, ?, ?)`
    );
    for (const rawIp of parsed.data.ips) {
      const cleanIp = normalizeIp(rawIp);
      if (cleanIp) insertIp.run(newUserId, cleanIp, req.auth!.user.id, now, now);
    }
  }
  res.status(201).json({ user: getSafeUserById(newUserId) });
});

app.patch('/api/users/:id', (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) {
    return res.status(400).json({ error: 'ID tài khoản không hợp lệ.' });
  }
  const parsed = UserUpdateSchema.safeParse(req.body ?? {});
  if (!parsed.success) {
    return res.status(400).json({ error: 'Dữ liệu cập nhật không hợp lệ.' });
  }
  const existing = db.prepare('SELECT * FROM users WHERE id = ?').get(id) as
    | Record<string, unknown>
    | undefined;
  if (!existing) {
    return res.status(404).json({ error: 'Không tìm thấy tài khoản.' });
  }

  const nextRole = parsed.data.role ?? String(existing.role);
  const nextActive =
    parsed.data.is_active !== undefined ? (parsed.data.is_active ? 1 : 0) : Number(existing.is_active);
  const wasActiveAdmin = existing.role === 'admin' && Number(existing.is_active) === 1;
  const willStayActiveAdmin = nextRole === 'admin' && nextActive === 1;
  if (wasActiveAdmin && !willStayActiveAdmin && countActiveAdmins() <= 1 && !isEnvAdminConfigured()) {
    return res.status(400).json({ error: 'Không thể hạ quyền hoặc khóa Admin cuối cùng.' });
  }

  const nextDisplay = parsed.data.display_name ?? String(existing.display_name);
  const nextBypass =
    parsed.data.bypass_ip !== undefined ? (parsed.data.bypass_ip ? 1 : 0) : Number(existing.bypass_ip);
  const now = new Date().toISOString();

  if (parsed.data.password) {
    db.prepare(
      `UPDATE users
       SET display_name = ?, role = ?, is_active = ?, bypass_ip = ?, password_hash = ?, updated_at = ?
       WHERE id = ?`
    ).run(nextDisplay, nextRole, nextActive, nextBypass, hashPassword(parsed.data.password), now, id);
    revokeUserSessions(id);
  } else {
    db.prepare(
      `UPDATE users
       SET display_name = ?, role = ?, is_active = ?, bypass_ip = ?, updated_at = ?
       WHERE id = ?`
    ).run(nextDisplay, nextRole, nextActive, nextBypass, now, id);
    if (nextActive === 0) revokeUserSessions(id);
  }

  res.json({ user: getSafeUserById(id) });
});

app.delete('/api/users/:id', (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) {
    return res.status(400).json({ error: 'ID tài khoản không hợp lệ.' });
  }
  if (id === req.auth!.user.id) {
    return res.status(400).json({ error: 'Không thể tự xóa tài khoản đang đăng nhập.' });
  }
  const existing = db.prepare('SELECT role, is_active FROM users WHERE id = ?').get(id) as
    | { role: string; is_active: number }
    | undefined;
  if (!existing) {
    return res.status(404).json({ error: 'Không tìm thấy tài khoản.' });
  }
  if (existing.role === 'admin' && existing.is_active === 1 && countActiveAdmins() <= 1 && !isEnvAdminConfigured()) {
    return res.status(400).json({ error: 'Không thể xóa Admin cuối cùng.' });
  }
  db.prepare('DELETE FROM users WHERE id = ?').run(id);
  res.json({ ok: true });
});

app.post('/api/users/:id/ips', (req, res) => {
  const userId = Number(req.params.id);
  if (!Number.isInteger(userId) || userId <= 0) {
    return res.status(400).json({ error: 'ID tài khoản không hợp lệ.' });
  }
  const parsed = UserIpCreateSchema.safeParse(req.body ?? {});
  if (!parsed.success) {
    return res.status(400).json({ error: 'Địa chỉ IP không hợp lệ.' });
  }
  const ipAddress = normalizeIp(parsed.data.ip_address);
  if (!ipAddress) {
    return res.status(400).json({ error: 'Định dạng địa chỉ IP không hợp lệ.' });
  }
  const exists = db.prepare('SELECT id FROM users WHERE id = ?').get(userId);
  if (!exists) {
    return res.status(404).json({ error: 'Không tìm thấy tài khoản.' });
  }
  const now = new Date().toISOString();
  db.prepare(
    `INSERT INTO user_ips (user_id, ip_address, status, source, note, reviewed_by, reviewed_at, created_at)
     VALUES (?, ?, 'approved', 'manual', ?, ?, ?, ?)
     ON CONFLICT(user_id, ip_address) DO UPDATE SET
       status = 'approved',
       note = excluded.note,
       reviewed_by = excluded.reviewed_by,
       reviewed_at = excluded.reviewed_at`
  ).run(userId, ipAddress, (parsed.data.note || 'Admin duyệt thủ công').trim(), req.auth!.user.id, now, now);
  res.status(201).json({ user: getSafeUserById(userId) });
});

app.patch('/api/user-ips/:ipId', (req, res) => {
  const ipId = Number(req.params.ipId);
  if (!Number.isInteger(ipId) || ipId <= 0) {
    return res.status(400).json({ error: 'ID bản ghi IP không hợp lệ.' });
  }
  const parsed = UserIpPatchSchema.safeParse(req.body ?? {});
  if (!parsed.success) {
    return res.status(400).json({ error: 'Trạng thái duyệt IP không hợp lệ.' });
  }
  const existing = db.prepare('SELECT user_id, ip_address, note FROM user_ips WHERE id = ?').get(ipId) as
    | { user_id: number; ip_address: string; note: string }
    | undefined;
  if (!existing) {
    return res.status(404).json({ error: 'Không tìm thấy bản ghi IP.' });
  }
  const now = new Date().toISOString();
  db.prepare(
    `UPDATE user_ips
     SET status = ?, note = ?, reviewed_by = ?, reviewed_at = ?
     WHERE id = ?`
  ).run(
    parsed.data.status,
    parsed.data.note !== undefined ? parsed.data.note.trim() : existing.note,
    req.auth!.user.id,
    now,
    ipId
  );
  if (parsed.data.status === 'rejected') {
    revokeUserSessions(existing.user_id, existing.ip_address);
  }
  res.json({ ok: true, user: getSafeUserById(existing.user_id) });
});

app.delete('/api/user-ips/:ipId', (req, res) => {
  const ipId = Number(req.params.ipId);
  if (!Number.isInteger(ipId) || ipId <= 0) {
    return res.status(400).json({ error: 'ID bản ghi IP không hợp lệ.' });
  }
  const existing = db.prepare('SELECT user_id, ip_address FROM user_ips WHERE id = ?').get(ipId) as
    | { user_id: number; ip_address: string }
    | undefined;
  if (!existing) {
    return res.status(404).json({ error: 'Không tìm thấy bản ghi IP.' });
  }
  db.prepare('DELETE FROM user_ips WHERE id = ?').run(ipId);
  revokeUserSessions(existing.user_id, existing.ip_address);
  res.json({ ok: true });
});

app.post('/api/users/sync', async (_req, res) => {
  try {
    const records = await fetchAccountsFromExternalTool();
    const summary = upsertSyncedAccounts(records);
    return res.json({ ok: true, ...summary });
  } catch (err) {
    return res.status(502).json({
      error: err instanceof Error ? err.message : 'Đồng bộ tài khoản thất bại',
    });
  }
});

// 1. Overview KPI & Analytics
app.get('/api/overview', async (_req, res) => {
  try {
    const kpi = db
      .prepare(
        `SELECT
          (SELECT COUNT(*) FROM sites) AS total_sites,
          (SELECT COUNT(*) FROM sites WHERE last_status = 'ok') AS scanned_sites,
          (SELECT COUNT(*) FROM sites WHERE last_status = 'blocked' OR last_status = 'error') AS failed_sites,
          (SELECT COUNT(*) FROM extracted_links WHERE is_latest = 1 AND category IN ('banner', 'iframe_ad')) AS total_banners,
          (SELECT COUNT(*) FROM extracted_links WHERE is_latest = 1 AND category IN ('backlink', 'textlink')) AS total_backlinks,
          (SELECT COUNT(*) FROM extracted_links WHERE is_latest = 1 AND category = 'affiliate') AS total_affiliate,
          (SELECT COUNT(*) FROM extracted_links WHERE is_latest = 1) AS total_links,
          (SELECT COUNT(*) FROM extracted_links WHERE is_latest = 1 AND link_type = 'dofollow') AS dofollow_count,
          (SELECT COUNT(*) FROM extracted_links WHERE is_latest = 1 AND link_type != 'dofollow') AS nofollow_count,
          (SELECT COUNT(DISTINCT target_domain) FROM extracted_links WHERE is_latest = 1 AND is_external = 1) AS unique_domains,
          (SELECT COUNT(*) FROM scans) AS total_scans`
      )
      .get();

    const bySite = db
      .prepare(
        `SELECT
          s.id, s.domain, s.name, s.url, s.group_name, s.last_status, s.last_scanned_at, s.last_scan_mode,
          s.m5_brand, s.m5_pic, s.m5_status, s.qc_status, s.qc_note,
          COALESCE(SUM(CASE WHEN l.category IN ('banner', 'iframe_ad') THEN 1 ELSE 0 END), 0) AS banners,
          COALESCE(SUM(CASE WHEN l.category IN ('backlink', 'textlink') THEN 1 ELSE 0 END), 0) AS backlinks,
          COALESCE(SUM(CASE WHEN l.category = 'affiliate' THEN 1 ELSE 0 END), 0) AS affiliates,
          COALESCE(SUM(CASE WHEN l.category IN ('banner', 'iframe_ad') AND l.internal_check_status = 'internal' THEN 1 ELSE 0 END), 0) AS banner_ok_count,
          COALESCE(SUM(CASE WHEN l.category IN ('banner', 'iframe_ad') AND l.internal_check_status = 'external' THEN 1 ELSE 0 END), 0) AS banner_fail_count,
          COALESCE(SUM(CASE WHEN l.category IN ('backlink', 'textlink', 'affiliate') AND l.internal_check_status = 'internal' THEN 1 ELSE 0 END), 0) AS backlink_ok_count,
          COALESCE(SUM(CASE WHEN l.category IN ('backlink', 'textlink', 'affiliate') AND l.internal_check_status = 'external' THEN 1 ELSE 0 END), 0) AS backlink_fail_count,
          COUNT(l.id) AS total_links
        FROM sites s
        LEFT JOIN extracted_links l ON l.site_id = s.id AND l.is_latest = 1
        GROUP BY s.id
        ORDER BY total_links DESC, s.created_at DESC`
      )
      .all();

    const topTargets = db
      .prepare(
        `SELECT
          target_domain,
          COUNT(*) AS link_count,
          COUNT(DISTINCT site_id) AS site_count,
          SUM(CASE WHEN category IN ('banner', 'iframe_ad') THEN 1 ELSE 0 END) AS banner_count,
          SUM(CASE WHEN link_type = 'dofollow' THEN 1 ELSE 0 END) AS dofollow_count
        FROM extracted_links
        WHERE is_latest = 1 AND is_external = 1
        GROUP BY target_domain
        ORDER BY link_count DESC
        LIMIT 8`
      )
      .all();

    const topBrands = db
      .prepare(
        `SELECT
          brand_name,
          COUNT(*) AS link_count,
          COUNT(DISTINCT site_id) AS site_count
        FROM extracted_links
        WHERE is_latest = 1 AND brand_name != ''
        GROUP BY brand_name
        ORDER BY link_count DESC
        LIMIT 8`
      )
      .all();

    const recentScans = db
      .prepare(
        `SELECT sc.*, s.domain, s.name AS site_name
         FROM scans sc
         JOIN sites s ON s.id = sc.site_id
         ORDER BY sc.created_at DESC
         LIMIT 6`
      )
      .all();

    await refreshDiscoveredModels();
    const aiPool = getAiPoolStatus();
    res.json({ kpi, bySite, topTargets, topBrands, recentScans, aiPool });
  } catch (err) {
    console.error('Overview error:', err);
    res.status(500).json({ error: 'Không thể tải dữ liệu tổng quan từ SQLite' });
  }
});

// 1b. Non-secret AI provider pool & rotation status
app.get('/api/ai/status', async (req, res) => {
  try {
    await refreshDiscoveredModels(req.query.refresh === '1');
    res.json(getAiPoolStatus());
  } catch (err) {
    console.error('AI status error:', err);
    res.status(500).json({ error: 'Không thể đọc trạng thái nhóm AI' });
  }
});

// 2. Sites CRUD
app.get('/api/sites', (_req, res) => {
  try {
    const sites = db
      .prepare(
        `SELECT
          s.*,
          COALESCE(SUM(CASE WHEN l.category IN ('banner', 'iframe_ad') THEN 1 ELSE 0 END), 0) AS banner_count,
          COALESCE(SUM(CASE WHEN l.category IN ('banner', 'iframe_ad') AND l.internal_check_status = 'internal' THEN 1 ELSE 0 END), 0) AS banner_ok_count,
          COALESCE(SUM(CASE WHEN l.category IN ('banner', 'iframe_ad') AND l.internal_check_status = 'external' THEN 1 ELSE 0 END), 0) AS banner_fail_count,
          COALESCE(SUM(CASE WHEN l.category IN ('banner', 'iframe_ad') AND l.internal_check_status = 'pending' THEN 1 ELSE 0 END), 0) AS banner_pending_count,
          COALESCE(SUM(CASE WHEN l.category IN ('backlink', 'textlink') THEN 1 ELSE 0 END), 0) AS backlink_count,
          COALESCE(SUM(CASE WHEN l.category = 'affiliate' THEN 1 ELSE 0 END), 0) AS affiliate_count,
          COALESCE(SUM(CASE WHEN l.category IN ('backlink', 'textlink', 'affiliate') AND l.internal_check_status = 'internal' THEN 1 ELSE 0 END), 0) AS backlink_ok_count,
          COALESCE(SUM(CASE WHEN l.category IN ('backlink', 'textlink', 'affiliate') AND l.internal_check_status = 'external' THEN 1 ELSE 0 END), 0) AS backlink_fail_count,
          COALESCE(SUM(CASE WHEN l.category IN ('backlink', 'textlink', 'affiliate') AND l.internal_check_status = 'pending' THEN 1 ELSE 0 END), 0) AS backlink_pending_count,
          COALESCE(SUM(CASE WHEN l.link_type = 'dofollow' THEN 1 ELSE 0 END), 0) AS dofollow_count,
          COALESCE(SUM(CASE WHEN l.link_type != 'dofollow' THEN 1 ELSE 0 END), 0) AS nofollow_count,
          COUNT(l.id) AS total_links
        FROM sites s
        LEFT JOIN extracted_links l ON l.site_id = s.id AND l.is_latest = 1
        GROUP BY s.id
        ORDER BY s.created_at DESC`
      )
      .all();
    res.json({ sites });
  } catch (err) {
    console.error('List sites error:', err);
    res.status(500).json({ error: 'Lỗi đọc danh sách website' });
  }
});

app.post('/api/sites', (req, res) => {
  const parsed = SiteCreateSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: 'Dữ liệu website không hợp lệ' });
  }
  try {
    const { url, domain } = normalizeDomain(parsed.data.url);
    const existing = db.prepare('SELECT id FROM sites WHERE domain = ?').get(domain);
    if (existing) {
      return res.status(409).json({ error: `Website ${domain} đã tồn tại trong danh sách` });
    }
    const now = new Date().toISOString();
    const brand = (parsed.data.brand || '').trim() || null;
    const groupName = (parsed.data.group_name || '').trim() || brand || getEffectiveDefaultScanGroup();
    const info = db
      .prepare(
        `INSERT INTO sites (domain, url, name, group_name, m5_brand, notes, last_status, created_at)
         VALUES (?, ?, ?, ?, ?, ?, 'pending', ?)`
      )
      .run(
        domain,
        url,
        (parsed.data.name || '').trim() || domain,
        groupName,
        brand,
        (parsed.data.notes || '').trim(),
        now
      );
    const site = db.prepare('SELECT * FROM sites WHERE id = ?').get(info.lastInsertRowid);
    return res.status(201).json({ site });
  } catch (err) {
    return res.status(400).json({ error: err instanceof Error ? err.message : 'URL không hợp lệ' });
  }
});

app.post('/api/sites/bulk', (req, res) => {
  const parsed = SiteBulkSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: 'Danh sách URL không hợp lệ' });
  }
  const tokens = parsed.data.urls
    .split(/[\n,;]+/)
    .map((s) => s.trim())
    .filter(Boolean);

  const now = new Date().toISOString();
  const brand = (parsed.data.brand || '').trim() || null;
  const groupName = (parsed.data.group_name || '').trim() || brand || getEffectiveDefaultScanGroup();
  const updateExistingBrand = parsed.data.updateExistingBrand !== false;

  const insertStmt = db.prepare(
    `INSERT OR IGNORE INTO sites (domain, url, name, group_name, m5_brand, notes, last_status, created_at)
     VALUES (?, ?, ?, ?, ?, '', 'pending', ?)`
  );
  const updateBrandStmt = db.prepare(
    `UPDATE sites SET m5_brand = ?, group_name = ? WHERE domain = ?`
  );

  let added = 0;
  let skipped = 0;
  let updatedBrand = 0;
  const invalid: string[] = [];

  const runBulk = db.transaction(() => {
    for (const raw of tokens.slice(0, 200)) {
      try {
        const { url, domain } = normalizeDomain(raw);
        const info = insertStmt.run(domain, url, domain, groupName, brand, now);
        if (info.changes > 0) {
          added++;
        } else {
          skipped++;
          if (brand && updateExistingBrand) {
            const u = updateBrandStmt.run(brand, groupName, domain);
            if (u.changes > 0) updatedBrand++;
          }
        }
      } catch {
        invalid.push(raw);
      }
    }
  });
  runBulk();

  res.json({ added, skipped, updatedBrand, invalid });
});

app.put('/api/sites/:id', (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) {
    return res.status(400).json({ error: 'ID website không hợp lệ' });
  }
  const parsed = SiteUpdateSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: 'Thông tin cập nhật không hợp lệ' });
  }
  const existing = db.prepare('SELECT * FROM sites WHERE id = ?').get(id) as
    | Record<string, unknown>
    | undefined;
  if (!existing) {
    return res.status(404).json({ error: 'Không tìm thấy website' });
  }

  try {
    let nextUrl = String(existing.url);
    let nextDomain = String(existing.domain);
    if (parsed.data.url) {
      const normalized = normalizeDomain(parsed.data.url);
      nextUrl = normalized.url;
      nextDomain = normalized.domain;
    }
    const nextBrand =
      parsed.data.brand !== undefined
        ? parsed.data.brand.trim() || null
        : (existing.m5_brand as string | null);
    db.prepare(
      `UPDATE sites SET domain = ?, url = ?, name = ?, group_name = ?, m5_brand = ?, notes = ?, last_status = ? WHERE id = ?`
    ).run(
      nextDomain,
      nextUrl,
      parsed.data.name ?? existing.name,
      parsed.data.group_name ?? existing.group_name,
      nextBrand,
      parsed.data.notes ?? existing.notes,
      parsed.data.last_status ?? existing.last_status,
      id
    );
    const updated = db.prepare('SELECT * FROM sites WHERE id = ?').get(id);
    return res.json({ site: updated });
  } catch (err) {
    return res.status(400).json({ error: err instanceof Error ? err.message : 'Cập nhật thất bại' });
  }
});

// 2b. Inline site status toggle
app.patch('/api/sites/:id/status', (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) {
    return res.status(400).json({ error: 'ID website không hợp lệ' });
  }
  const parsed = SiteStatusSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: 'Trạng thái không hợp lệ' });
  }
  const existing = db.prepare('SELECT * FROM sites WHERE id = ?').get(id) as
    | Record<string, unknown>
    | undefined;
  if (!existing) {
    return res.status(404).json({ error: 'Không tìm thấy website' });
  }
  const nextStatus = parsed.data.status;
  const nextReason =
    nextStatus === 'inactive'
      ? parsed.data.reason ?? (existing.inactive_reason ? String(existing.inactive_reason) : 'Đánh dấu thủ công là Inactive')
      : null;
  db.prepare('UPDATE sites SET last_status = ?, inactive_reason = ? WHERE id = ?').run(
    nextStatus,
    nextReason,
    id
  );
  const updated = db.prepare('SELECT * FROM sites WHERE id = ?').get(id);
  return res.json({ site: updated });
});

// 2b2. Inline site QC status & note update
app.patch('/api/sites/:id/qc', (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) {
    return res.status(400).json({ error: 'ID website không hợp lệ' });
  }
  const parsed = SiteQcSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: 'Dữ liệu QC không hợp lệ' });
  }
  const existing = db.prepare('SELECT id, qc_status, qc_note FROM sites WHERE id = ?').get(id) as
    | { id: number; qc_status: string; qc_note: string }
    | undefined;
  if (!existing) {
    return res.status(404).json({ error: 'Không tìm thấy website' });
  }
  const nextQcStatus = parsed.data.qc_status ?? existing.qc_status ?? 'pending';
  const nextQcNote = parsed.data.qc_note !== undefined ? parsed.data.qc_note.trim() : existing.qc_note || '';
  db.prepare('UPDATE sites SET qc_status = ?, qc_note = ? WHERE id = ?').run(nextQcStatus, nextQcNote, id);
  const updated = db.prepare('SELECT * FROM sites WHERE id = ?').get(id);
  return res.json({ site: updated });
});

// 2b2b. Manual override for pre-crawl content readiness status
app.patch('/api/sites/:id/crawl-status', (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) {
    return res.status(400).json({ error: 'ID website không hợp lệ' });
  }
  const parsed = SiteCrawlStatusSchema.safeParse(req.body ?? {});
  if (!parsed.success) {
    return res.status(400).json({ error: 'Trạng thái sẵn sàng crawl không hợp lệ' });
  }
  const existing = db.prepare('SELECT id, crawl_reason FROM sites WHERE id = ?').get(id) as
    | { id: number; crawl_reason: string }
    | undefined;
  if (!existing) {
    return res.status(404).json({ error: 'Không tìm thấy website' });
  }
  const nextStatus = parsed.data.crawl_status;
  const nextReason =
    parsed.data.crawl_reason !== undefined
      ? parsed.data.crawl_reason.trim()
      : nextStatus === 'ready'
        ? 'Xác nhận thủ công: Ready to crawl'
        : nextStatus === 'not_ready'
          ? 'Xác nhận thủ công: Không sẵn sàng'
          : '';
  const now = new Date().toISOString();
  db.prepare(
    'UPDATE sites SET crawl_status = ?, crawl_reason = ?, crawl_checked_at = ? WHERE id = ?'
  ).run(nextStatus, nextReason.slice(0, 260), nextStatus === 'pending' ? null : now, id);
  const updated = db.prepare('SELECT * FROM sites WHERE id = ?').get(id);
  return res.json({ site: updated });
});

// 2b2c. Batch zero-cost content pre-check (local analysis + optional free-tier AI)
app.post('/api/sites/precheck', async (req, res) => {
  const parsed = SitePrecheckSchema.safeParse(req.body ?? {});
  if (!parsed.success) {
    return res.status(400).json({ error: 'Danh sách site kiểm tra không hợp lệ (tối đa 60 site/lượt)' });
  }
  const uniqueIds = Array.from(new Set(parsed.data.siteIds));
  const mode = parsed.data.mode;
  const placeholders = uniqueIds.map(() => '?').join(',');
  const siteRows = db
    .prepare(`SELECT id, domain, url FROM sites WHERE id IN (${placeholders})`)
    .all(...uniqueIds) as Array<{ id: number; domain: string; url: string }>;

  const updateStmt = db.prepare(
    `UPDATE sites
     SET crawl_status = ?,
         crawl_reason = ?,
         crawl_checked_at = ?,
         last_http_status = COALESCE(?, last_http_status),
         last_error = CASE
           WHEN ? = 'network' THEN ?
           WHEN ? = 'ready' AND (last_error LIKE 'DNS_%' OR last_error LIKE 'ERR_%' OR last_error LIKE 'Không thể truy cập%') THEN NULL
           ELSE last_error
         END
     WHERE id = ?`
  );

  const results: Array<{
    id: number;
    domain: string;
    crawlStatus: 'ready' | 'not_ready';
    reason: string;
    method: 'ai' | 'local' | 'network';
    httpStatus: number | null;
    providerUsed?: string;
  }> = [];

  let cursor = 0;
  const concurrency = Math.min(5, siteRows.length);
  const workers = Array.from({ length: concurrency }, async () => {
    while (cursor < siteRows.length) {
      const site = siteRows[cursor++];
      const outcome = await precheckSiteContent(site.url, mode);
      const now = new Date().toISOString();
      const shortReason = outcome.reason.slice(0, 260);
      updateStmt.run(
        outcome.crawlStatus,
        shortReason,
        now,
        outcome.httpStatus,
        outcome.method,
        shortReason,
        outcome.crawlStatus,
        site.id
      );
      results.push({
        id: site.id,
        domain: site.domain,
        crawlStatus: outcome.crawlStatus,
        reason: outcome.reason,
        method: outcome.method,
        httpStatus: outcome.httpStatus,
        providerUsed: outcome.providerUsed,
      });
    }
  });
  await Promise.all(workers);

  const readyCount = results.filter((r) => r.crawlStatus === 'ready').length;
  const notReadyCount = results.filter((r) => r.crawlStatus === 'not_ready').length;
  const aiCount = results.filter((r) => r.method === 'ai').length;
  const localCount = results.filter((r) => r.method === 'local').length;

  return res.json({
    ok: true,
    checkedCount: results.length,
    readyCount,
    notReadyCount,
    aiCount,
    localCount,
    results,
  });
});

// 2b3. Settings screen APIs (non-secret overrides in SQLite; secrets remain read-only server env)
app.get('/api/settings', (_req, res) => {
  res.json(listSettingsPayload());
});

app.patch('/api/settings', async (req, res) => {
  const parsed = SettingsUpdateSchema.safeParse(req.body ?? {});
  if (!parsed.success) {
    return res.status(400).json({ error: 'Dữ liệu cấu hình không hợp lệ' });
  }
  try {
    const { updatedKeys } = await updateNonSecretSettings(parsed.data.values);
    return res.json({
      ok: true,
      updatedKeys,
      settings: listSettingsPayload(),
      m5Status: getM5ConfigStatus(),
    });
  } catch (err) {
    return res.status(400).json({
      error: err instanceof Error ? err.message : 'Không thể lưu cấu hình',
    });
  }
});

app.delete('/api/settings/:key', (req, res) => {
  const key = String(req.params.key || '').trim();
  const ok = resetNonSecretSetting(key);
  if (!ok) {
    return res.status(400).json({ error: 'Không thể đặt lại biến này' });
  }
  return res.json({
    ok: true,
    settings: listSettingsPayload(),
    m5Status: getM5ConfigStatus(),
  });
});

app.post('/api/settings/test-m5', async (_req, res) => {
  const status = getM5ConfigStatus();
  if (!status.configured) {
    return res.status(400).json({
      ok: false,
      error: `Chưa đủ cấu hình: thiếu ${status.missing.join(', ')}.`,
      missing: status.missing,
    });
  }
  const started = Date.now();
  try {
    const domains = await fetchM5SeoDomains();
    return res.json({
      ok: true,
      count: domains.length,
      latencyMs: Date.now() - started,
      baseHost: status.baseHost,
    });
  } catch (err) {
    return res.status(502).json({
      ok: false,
      error: err instanceof Error ? err.message : 'Kết nối API M5 thất bại',
      latencyMs: Date.now() - started,
    });
  }
});

app.post('/api/settings/test-account-sync', async (_req, res) => {
  const started = Date.now();
  try {
    const accounts = await fetchAccountsFromExternalTool();
    return res.json({
      ok: true,
      count: accounts.length,
      latencyMs: Date.now() - started,
    });
  } catch (err) {
    return res.status(502).json({
      ok: false,
      error: err instanceof Error ? err.message : 'Kết nối API đồng bộ tài khoản thất bại',
      latencyMs: Date.now() - started,
    });
  }
});

// 2b4. External M5 API status, SEO domain sync & link verification
app.get('/api/m5/status', (_req, res) => {
  res.json(getM5ConfigStatus());
});

app.post('/api/m5/sync-seo-domains', async (req, res) => {
  const parsed = M5SyncSchema.safeParse(req.body ?? {});
  if (!parsed.success) {
    return res.status(400).json({ error: 'Bộ lọc đồng bộ M5 không hợp lệ' });
  }
  const replaceAll = parsed.data.replaceAll === true;
  if (replaceAll && req.auth?.user.role !== 'admin') {
    return res.status(403).json({
      error: 'Chỉ Admin mới có quyền xóa toàn bộ và đồng bộ lại danh sách SEO M5.',
    });
  }
  const status = getM5ConfigStatus();
  if (!status.configured) {
    return res.status(503).json({
      error: `Chưa cấu hình ${status.missing.join(', ')} trên server (Settings > Secrets hoặc .env).`,
      missing: status.missing,
    });
  }

  try {
    const records = await fetchM5SeoDomains({
      brand: replaceAll ? undefined : parsed.data.brand,
      status: replaceAll ? undefined : parsed.data.status,
      pic: replaceAll ? undefined : parsed.data.pic,
    });

    if (replaceAll && records.length === 0) {
      return res.status(409).json({
        error:
          'API M5 trả về 0 domain nên hệ thống giữ nguyên dữ liệu hiện có để tránh xóa nhầm. Vui lòng kiểm tra lại cấu hình M5.',
      });
    }

    const now = new Date().toISOString();
    let added = 0;
    let updated = 0;
    let deleted = 0;
    let oldScreenshotPaths: string[] = [];

    const findStmt = db.prepare('SELECT id, name, group_name, notes FROM sites WHERE domain = ?');
    const insertStmt = db.prepare(
      `INSERT INTO sites (domain, url, name, group_name, notes, last_status, qc_status, qc_note, m5_brand, m5_pic, m5_status, m5_synced_at, created_at)
       VALUES (?, ?, ?, ?, ?, 'pending', 'pending', '', ?, ?, ?, ?, ?)`
    );
    const updateStmt = db.prepare(
      `UPDATE sites
       SET url = ?, name = ?, group_name = ?, m5_brand = ?, m5_pic = ?, m5_status = ?, m5_synced_at = ?
       WHERE id = ?`
    );

    const runSync = db.transaction(() => {
      if (replaceAll) {
        const shots = db
          .prepare('SELECT screenshot_path FROM sites WHERE screenshot_path IS NOT NULL')
          .all() as Array<{ screenshot_path: string }>;
        oldScreenshotPaths = shots.map((r) => r.screenshot_path);
        const delInfo = db.prepare('DELETE FROM sites').run();
        deleted = delInfo.changes;

        const seenDomains = new Set<string>();
        for (const rec of records) {
          let normalizedUrl = rec.url;
          let normalizedDomain = rec.domain;
          try {
            const norm = normalizeDomain(rec.url);
            normalizedUrl = norm.url;
            normalizedDomain = norm.domain;
          } catch {
            // keep fallback
          }
          if (seenDomains.has(normalizedDomain)) continue;
          seenDomains.add(normalizedDomain);
          const groupName = rec.brand || 'SEO M5';
          insertStmt.run(
            normalizedDomain,
            normalizedUrl,
            rec.name || normalizedDomain,
            groupName,
            rec.notes || '',
            rec.brand || null,
            rec.pic || null,
            rec.status || null,
            now,
            now
          );
          added++;
        }
        return;
      }

      for (const rec of records) {
        let normalizedUrl = rec.url;
        let normalizedDomain = rec.domain;
        try {
          const norm = normalizeDomain(rec.url);
          normalizedUrl = norm.url;
          normalizedDomain = norm.domain;
        } catch {
          // keep fallback
        }
        const existing = findStmt.get(normalizedDomain) as
          | { id: number; name: string; group_name: string; notes: string }
          | undefined;
        const groupName = rec.brand || 'SEO M5';
        if (existing) {
          const nextName = existing.name && existing.name !== normalizedDomain ? existing.name : rec.name || normalizedDomain;
          updateStmt.run(
            normalizedUrl,
            nextName,
            rec.brand || existing.group_name || 'SEO M5',
            rec.brand || null,
            rec.pic || null,
            rec.status || null,
            now,
            existing.id
          );
          updated++;
        } else {
          insertStmt.run(
            normalizedDomain,
            normalizedUrl,
            rec.name || normalizedDomain,
            groupName,
            rec.notes || '',
            rec.brand || null,
            rec.pic || null,
            rec.status || null,
            now,
            now
          );
          added++;
        }
      }
    });
    runSync();

    if (replaceAll && oldScreenshotPaths.length > 0) {
      for (const rawPath of oldScreenshotPaths) {
        const safePath = resolveSafeScreenshotPath(rawPath);
        if (safePath && fs.existsSync(safePath)) {
          fs.unlink(safePath, () => {});
        }
      }
    }

    return res.json({
      ok: true,
      synced: records.length,
      added,
      updated,
      deleted,
      replaceAll,
      syncedAt: now,
    });
  } catch (err) {
    return res.status(502).json({
      error: err instanceof Error ? err.message : 'Không thể đồng bộ dữ liệu từ M5 SEO API',
    });
  }
});

// 2c. Serve & recapture site screenshots securely
app.get('/api/sites/:id/screenshot', (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) {
    return res.status(400).json({ error: 'ID website không hợp lệ' });
  }
  const row = db.prepare('SELECT screenshot_path FROM sites WHERE id = ?').get(id) as
    | { screenshot_path: string | null }
    | undefined;
  if (!row || !row.screenshot_path) {
    return res.status(404).json({ error: 'Chưa có ảnh chụp cho website này' });
  }
  const safePath = resolveSafeScreenshotPath(row.screenshot_path);
  if (!safePath || !fs.existsSync(safePath)) {
    return res.status(404).json({ error: 'Không tìm thấy tệp ảnh chụp' });
  }
  res.setHeader('Content-Type', 'image/jpeg');
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  return res.sendFile(safePath);
});

app.post('/api/sites/:id/screenshot', async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) {
    return res.status(400).json({ error: 'ID website không hợp lệ' });
  }
  const row = db.prepare('SELECT * FROM sites WHERE id = ?').get(id) as
    | { id: number; url: string; domain: string }
    | undefined;
  if (!row) {
    return res.status(404).json({ error: 'Không tìm thấy website' });
  }
  const cap = await captureSiteScreenshot({ siteId: row.id, url: row.url });
  if (!cap.ok || !cap.filename) {
    return res.status(502).json({ error: cap.error || 'Chụp hình thất bại' });
  }
  const now = new Date().toISOString();
  db.prepare('UPDATE sites SET screenshot_path = ?, screenshot_updated_at = ? WHERE id = ?').run(
    cap.filename,
    now,
    row.id
  );
  const updated = db.prepare('SELECT * FROM sites WHERE id = ?').get(row.id);
  return res.json({ ok: true, site: updated, screenshotUrl: `/api/sites/${row.id}/screenshot?t=${Date.now()}` });
});

// 2d. Bulk import + AI content presence check + automatic screenshot on inactive pages
app.post('/api/sites/bulk-check', async (req, res) => {
  const parsed = SiteBulkCheckSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: 'Dữ liệu kiểm tra hàng loạt không hợp lệ' });
  }

  let added = 0;
  let skipped = 0;
  const invalid: string[] = [];
  const targetSiteIds: number[] = [];

  if (parsed.data.urls && parsed.data.urls.trim()) {
    const tokens = parsed.data.urls
      .split(/[\n,;]+/)
      .map((s) => s.trim())
      .filter(Boolean)
      .slice(0, 50);

    const now = new Date().toISOString();
    const brand = (parsed.data.brand || '').trim() || null;
    const groupName = (parsed.data.group_name || '').trim() || brand || getEffectiveDefaultScanGroup();
    const updateExistingBrand = parsed.data.updateExistingBrand !== false;
    const insertStmt = db.prepare(
      `INSERT OR IGNORE INTO sites (domain, url, name, group_name, m5_brand, notes, last_status, created_at)
       VALUES (?, ?, ?, ?, ?, '', 'pending', ?)`
    );
    const updateBrandStmt = db.prepare(
      `UPDATE sites SET m5_brand = ?, group_name = ? WHERE domain = ?`
    );
    const getByDomain = db.prepare('SELECT id FROM sites WHERE domain = ?');

    const runBulk = db.transaction(() => {
      for (const raw of tokens) {
        try {
          const { url, domain } = normalizeDomain(raw);
          const info = insertStmt.run(domain, url, domain, groupName, brand, now);
          if (info.changes > 0) {
            added++;
            targetSiteIds.push(Number(info.lastInsertRowid));
          } else {
            skipped++;
            if (brand && updateExistingBrand) {
              updateBrandStmt.run(brand, groupName, domain);
            }
            const existing = getByDomain.get(domain) as { id: number } | undefined;
            if (existing) targetSiteIds.push(existing.id);
          }
        } catch {
          invalid.push(raw);
        }
      }
    });
    runBulk();
  }

  if (parsed.data.siteIds && parsed.data.siteIds.length > 0) {
    for (const id of parsed.data.siteIds) {
      if (!targetSiteIds.includes(id)) targetSiteIds.push(id);
    }
  }

  const uniqueIds = Array.from(new Set(targetSiteIds)).slice(0, 30);
  const strategy = parsed.data.aiStrategy as AiStrategy;

  const inspectOneSite = async (siteId: number) => {
    const site = db.prepare('SELECT * FROM sites WHERE id = ?').get(siteId) as
      | { id: number; domain: string; url: string; last_status: SiteStatus }
      | undefined;
    if (!site) return null;

    let fetched;
    try {
      fetched = await fetchPublicHtml(site.url);
    } catch (err) {
      const rawMsg = err instanceof Error ? err.message : 'lỗi kết nối';
      const reason = /^(DNS_|ERR_)/.test(rawMsg) ? rawMsg : `Không thể truy cập: ${rawMsg}`;
      const nowCheck = new Date().toISOString();
      db.prepare(
        `UPDATE sites SET last_status = 'error', crawl_status = 'not_ready', crawl_reason = ?, crawl_checked_at = ?, inactive_reason = NULL, last_http_status = NULL, last_error = ? WHERE id = ?`
      ).run(reason.slice(0, 260), nowCheck, reason.slice(0, 260), site.id);
      return {
        id: site.id,
        domain: site.domain,
        url: site.url,
        status: 'error' as SiteStatus,
        hasContent: false,
        reason,
        httpStatus: null,
        hasScreenshot: false,
        screenshotUrl: null,
      };
    }

    if (fetched.blockedByChallenge) {
      const msg = `Phát hiện tường lửa / Cloudflare (HTTP ${fetched.httpStatus}).`;
      db.prepare(
        `UPDATE sites SET last_status = 'blocked', last_http_status = ?, last_error = ?, inactive_reason = NULL WHERE id = ?`
      ).run(fetched.httpStatus, msg, site.id);
      return {
        id: site.id,
        domain: site.domain,
        url: site.url,
        status: 'blocked' as SiteStatus,
        hasContent: true,
        reason: msg,
        httpStatus: fetched.httpStatus,
        hasScreenshot: false,
        screenshotUrl: null,
      };
    }

    const $ = cheerio.load(fetched.html);
    const pageTitle = $('title').first().text().replace(/\s+/g, ' ').trim();
    const linksCount = $('a[href]').length;
    const imagesCount = $('img').length;
    const hasNextOrSpaData = /__next_f|__NEXT_DATA__|id="root"|id="app"/i.test(fetched.html);
    $('script, style, noscript, svg').remove();
    const bodyText = $('body').text().replace(/\s+/g, ' ').trim();

    const aiCheck = await checkSiteContentWithAiPool({
      url: fetched.finalUrl,
      httpStatus: fetched.httpStatus,
      pageTitle,
      textSnippet: bodyText.slice(0, 900),
      textLength: bodyText.length,
      linksCount,
      imagesCount,
      hasNextOrSpaData,
      strategy,
    });

    if (!aiCheck.ok || !aiCheck.hasContent) {
      const nowCheck = new Date().toISOString();
      db.prepare(
        `UPDATE sites SET last_status = 'error', crawl_status = 'not_ready', crawl_reason = ?, crawl_checked_at = ?, last_http_status = ?, last_error = ?, inactive_reason = NULL WHERE id = ?`
      ).run(aiCheck.reason.slice(0, 260), nowCheck, fetched.httpStatus, aiCheck.reason.slice(0, 260), site.id);
      return {
        id: site.id,
        domain: site.domain,
        url: site.url,
        status: 'error' as SiteStatus,
        hasContent: false,
        reason: aiCheck.reason,
        httpStatus: fetched.httpStatus,
        hasScreenshot: false,
        screenshotUrl: null,
      };
    }

    // Site has real content -> preserve 'ok' if previously scanned, else set 'pending' ready to scan
    const nextStatus: SiteStatus = site.last_status === 'ok' ? 'ok' : 'pending';
    const nowCheck = new Date().toISOString();
    db.prepare(
      `UPDATE sites SET last_status = ?, crawl_status = 'ready', crawl_reason = ?, crawl_checked_at = ?, last_http_status = ?, inactive_reason = NULL, last_error = NULL WHERE id = ?`
    ).run(nextStatus, aiCheck.reason.slice(0, 260), nowCheck, fetched.httpStatus, site.id);

    return {
      id: site.id,
      domain: site.domain,
      url: site.url,
      status: nextStatus,
      hasContent: true,
      reason: aiCheck.reason,
      httpStatus: fetched.httpStatus,
      hasScreenshot: false,
      screenshotUrl: null,
    };
  };

  // Run bounded concurrency of 3 so we finish quickly without overwhelming CPU/free AI quotas
  const checked: Array<NonNullable<Awaited<ReturnType<typeof inspectOneSite>>>> = [];
  let cursor = 0;
  const workerCount = Math.min(3, uniqueIds.length);
  const workers = Array.from({ length: workerCount }, async () => {
    while (cursor < uniqueIds.length) {
      const id = uniqueIds[cursor++];
      const item = await inspectOneSite(id);
      if (item) checked.push(item);
    }
  });
  await Promise.all(workers);

  const errorCount = checked.filter((c) => c.status === 'error').length;
  const blockedCount = checked.filter((c) => c.status === 'blocked').length;
  const activeCount = checked.filter((c) => c.hasContent && c.status !== 'blocked').length;

  return res.json({
    added,
    skipped,
    invalid,
    checkedCount: checked.length,
    activeCount,
    errorCount,
    blockedCount,
    checked,
  });
});

app.delete('/api/sites/:id', (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) {
    return res.status(400).json({ error: 'ID không hợp lệ' });
  }
  const existing = db.prepare('SELECT screenshot_path FROM sites WHERE id = ?').get(id) as
    | { screenshot_path: string | null }
    | undefined;
  const info = db.prepare('DELETE FROM sites WHERE id = ?').run(id);
  if (info.changes === 0) {
    return res.status(404).json({ error: 'Không tìm thấy website' });
  }
  if (existing?.screenshot_path) {
    const safePath = resolveSafeScreenshotPath(existing.screenshot_path);
    if (safePath && fs.existsSync(safePath)) {
      fs.unlink(safePath, () => {});
    }
  }
  res.json({ ok: true });
});

// 3. AI Scan from URL (Direct Fetch + Cheerio + Gemini, with optional URL Context fallback)
app.post('/api/scan', async (req, res) => {
  const parsed = ScanRequestSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: 'Yêu cầu quét không hợp lệ' });
  }

  if (getAiPoolStatus().totalConfiguredKeys === 0) {
    return res.status(503).json({
      error: 'Chưa cấu hình khóa AI nào (GEMINI_API_KEY, GROQ_API_KEY hoặc GROK_API_KEY) trong Settings > Secrets.',
    });
  }

  const startedAt = Date.now();
  let candidateUrl = parsed.data.url;
  if (!candidateUrl && parsed.data.siteId) {
    const existing = db
      .prepare('SELECT url FROM sites WHERE id = ?')
      .get(parsed.data.siteId) as { url: string } | undefined;
    candidateUrl = existing?.url;
  }

  if (candidateUrl) {
    try {
      const normalized = normalizeDomain(candidateUrl);
      await assertSafePublicUrl(normalized.url);
    } catch (err) {
      return res.status(400).json({
        ok: false,
        status: 'error',
        error: err instanceof Error ? err.message : 'URL không an toàn hoặc không hợp lệ',
      });
    }
  }

  let site: Record<string, unknown>;
  try {
    site = getOrCreateSite(parsed.data);
  } catch (err) {
    return res.status(400).json({ error: err instanceof Error ? err.message : 'URL không hợp lệ' });
  }

  const siteId = Number(site.id);
  const targetUrl = parsed.data.url ? normalizeDomain(parsed.data.url).url : String(site.url);
  const mode = parsed.data.mode;

  // Explicit URL Context mode
  if (mode === 'url_context') {
    try {
      const aiResult = await analyzeWithUrlContextFallback(targetUrl);
      const saved = persistScanSuccess({
        siteId,
        scanMode: 'url_context',
        sourceUrl: targetUrl,
        httpStatus: null,
        pageTitle: String(site.name || site.domain),
        totalCandidates: aiResult.items.length,
        summary: aiResult.summary,
        durationMs: Date.now() - startedAt,
        aiProvider: aiResult.providerUsed,
        aiModel: aiResult.modelUsed,
        items: aiResult.items,
      });
      return res.json({
        ok: true,
        siteId,
        scanMode: 'url_context',
        aiProvider: aiResult.providerUsed,
        aiModel: aiResult.modelUsed,
        estimatedTokens: aiResult.estimatedTokens,
        summary: aiResult.summary,
        ...saved,
        itemsCount: aiResult.items.length,
        durationMs: Date.now() - startedAt,
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Quét bằng AI URL Context thất bại';
      persistScanFailure({
        siteId,
        scanMode: 'url_context',
        sourceUrl: targetUrl,
        httpStatus: null,
        status: 'error',
        errorMessage: msg,
        durationMs: Date.now() - startedAt,
      });
      return res.status(502).json({ error: msg, siteId, status: 'error' });
    }
  }

  // Primary direct fetch + Cheerio + Gemini
  try {
    const fetched = await fetchPublicHtml(targetUrl);

    if (fetched.blockedByChallenge) {
      if (mode === 'auto') {
        try {
          const fallback = await analyzeWithUrlContextFallback(fetched.finalUrl);
          if (fallback.items.length > 0) {
            const saved = persistScanSuccess({
              siteId,
              scanMode: 'url_context',
              sourceUrl: fetched.finalUrl,
              httpStatus: fetched.httpStatus,
              pageTitle: String(site.name || site.domain),
              totalCandidates: fallback.items.length,
              summary: fallback.summary,
              durationMs: Date.now() - startedAt,
              aiProvider: fallback.providerUsed,
              aiModel: fallback.modelUsed,
              items: fallback.items,
            });
            return res.json({
              ok: true,
              siteId,
              scanMode: 'url_context',
              aiProvider: fallback.providerUsed,
              aiModel: fallback.modelUsed,
              estimatedTokens: fallback.estimatedTokens,
              note: `Kết nối trực tiếp bị chặn (HTTP ${fetched.httpStatus}), đã tự động chuyển sang AI URL Context.`,
              summary: fallback.summary,
              ...saved,
              itemsCount: fallback.items.length,
              durationMs: Date.now() - startedAt,
            });
          }
        } catch {
          // Fall through to honest blocked status below
        }
      }

      const blockMsg = `Website đang bật tường lửa / Cloudflare (HTTP ${fetched.httpStatus}). Hãy dùng chức năng "Quét từ HTML" (mở trang, nhấn Ctrl+U -> Copy mã nguồn và dán vào hệ thống).`;
      persistScanFailure({
        siteId,
        scanMode: 'direct_fetch',
        sourceUrl: fetched.finalUrl,
        httpStatus: fetched.httpStatus,
        status: 'blocked',
        errorMessage: blockMsg,
        durationMs: Date.now() - startedAt,
      });
      return res.status(422).json({
        ok: false,
        status: 'blocked',
        siteId,
        httpStatus: fetched.httpStatus,
        error: blockMsg,
      });
    }

    if (fetched.httpStatus >= 400) {
      const errMsg = `Website trả về mã lỗi HTTP ${fetched.httpStatus}`;
      persistScanFailure({
        siteId,
        scanMode: 'direct_fetch',
        sourceUrl: fetched.finalUrl,
        httpStatus: fetched.httpStatus,
        status: 'error',
        errorMessage: errMsg,
        durationMs: Date.now() - startedAt,
      });
      return res.status(422).json({ ok: false, status: 'error', siteId, error: errMsg });
    }

    const popupCleanup = await dismissFirstVisitPopups({
      html: fetched.html,
      pageUrl: fetched.finalUrl,
      aiStrategy: parsed.data.aiStrategy as AiStrategy,
    });

    const extracted = extractCandidatesFromHtml(popupCleanup.cleanedHtml, fetched.finalUrl);
    let finalCandidates = extracted.candidates;
    if (extracted.reviveZones.length > 0) {
      const reviveCandidates = await resolveReviveZones({
        pageUrl: fetched.finalUrl,
        reviveZones: extracted.reviveZones,
        reviveScriptUrls: extracted.reviveScriptUrls,
        scriptSrcs: extracted.scriptSrcs,
      });
      if (reviveCandidates.length > 0) {
        finalCandidates = mergeCandidates(finalCandidates, reviveCandidates, 120);
      }
    }

    const aiResult = await classifyCandidatesWithAiPool({
      sourceUrl: fetched.finalUrl,
      pageTitle: extracted.pageTitle,
      candidates: finalCandidates,
      strategy: parsed.data.aiStrategy as AiStrategy,
    });

    const fullSummary = popupCleanup.popupNote
      ? `${popupCleanup.popupNote} ${aiResult.summary}`
      : aiResult.summary;

    const saved = persistScanSuccess({
      siteId,
      scanMode: 'direct_fetch',
      sourceUrl: fetched.finalUrl,
      httpStatus: fetched.httpStatus,
      pageTitle: extracted.pageTitle,
      totalCandidates: finalCandidates.length,
      summary: fullSummary,
      durationMs: Date.now() - startedAt,
      aiProvider: aiResult.providerUsed,
      aiModel: aiResult.modelUsed,
      items: aiResult.items,
    });

    return res.json({
      ok: true,
      siteId,
      scanMode: 'direct_fetch',
      aiProvider: aiResult.providerUsed,
      aiModel: aiResult.modelUsed,
      estimatedTokens: aiResult.estimatedTokens,
      httpStatus: fetched.httpStatus,
      pageTitle: extracted.pageTitle,
      totalCandidates: finalCandidates.length,
      summary: fullSummary,
      popupsDismissed: popupCleanup.dismissedCount,
      keptAdPopups: popupCleanup.keptAdPopups,
      jsGatesDetected: popupCleanup.jsGatesDetected,
      note: popupCleanup.popupNote || undefined,
      ...saved,
      itemsCount: aiResult.items.length,
      durationMs: Date.now() - startedAt,
    });
  } catch (err) {
    const rawMsg = err instanceof Error ? err.message : 'Lỗi không xác định khi quét website';
    const isBlocked = /cloudflare|chặn|timeout|403|503/i.test(rawMsg);
    persistScanFailure({
      siteId,
      scanMode: 'direct_fetch',
      sourceUrl: targetUrl,
      httpStatus: null,
      status: isBlocked ? 'blocked' : 'error',
      errorMessage: rawMsg,
      durationMs: Date.now() - startedAt,
    });
    return res.status(502).json({
      ok: false,
      status: isBlocked ? 'blocked' : 'error',
      siteId,
      error: rawMsg,
    });
  }
});

// 4. AI Scan from Pasted HTML (bypasses Cloudflare & JS rendering limits cleanly)
app.post('/api/scan/html', async (req, res) => {
  const parsed = ScanHtmlSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: 'Vui lòng cung cấp URL nguồn và nội dung HTML hợp lệ.' });
  }
  if (getAiPoolStatus().totalConfiguredKeys === 0) {
    return res.status(503).json({
      error: 'Chưa cấu hình khóa AI nào (GEMINI_API_KEY, GROQ_API_KEY hoặc GROK_API_KEY) trong Settings > Secrets.',
    });
  }

  const startedAt = Date.now();
  let site: Record<string, unknown>;
  let normalizedUrl: string;
  try {
    normalizedUrl = normalizeDomain(parsed.data.url).url;
    site = getOrCreateSite({
      siteId: parsed.data.siteId,
      url: normalizedUrl,
      name: parsed.data.name,
      group_name: parsed.data.group_name,
    });
  } catch (err) {
    return res.status(400).json({ error: err instanceof Error ? err.message : 'URL không hợp lệ' });
  }

  const siteId = Number(site.id);
  try {
    const popupCleanup = await dismissFirstVisitPopups({
      html: parsed.data.html,
      pageUrl: normalizedUrl,
      aiStrategy: parsed.data.aiStrategy as AiStrategy,
    });

    const extracted = extractCandidatesFromHtml(popupCleanup.cleanedHtml, normalizedUrl);
    const aiResult = await classifyCandidatesWithAiPool({
      sourceUrl: normalizedUrl,
      pageTitle: extracted.pageTitle,
      candidates: extracted.candidates,
      strategy: parsed.data.aiStrategy as AiStrategy,
    });

    const fullSummary = popupCleanup.popupNote
      ? `${popupCleanup.popupNote} ${aiResult.summary}`
      : aiResult.summary;

    const saved = persistScanSuccess({
      siteId,
      scanMode: 'html_paste',
      sourceUrl: normalizedUrl,
      httpStatus: 200,
      pageTitle: extracted.pageTitle,
      totalCandidates: extracted.candidates.length,
      summary: fullSummary,
      durationMs: Date.now() - startedAt,
      aiProvider: aiResult.providerUsed,
      aiModel: aiResult.modelUsed,
      items: aiResult.items,
    });

    return res.json({
      ok: true,
      siteId,
      scanMode: 'html_paste',
      aiProvider: aiResult.providerUsed,
      aiModel: aiResult.modelUsed,
      estimatedTokens: aiResult.estimatedTokens,
      pageTitle: extracted.pageTitle,
      totalCandidates: extracted.candidates.length,
      summary: fullSummary,
      popupsDismissed: popupCleanup.dismissedCount,
      keptAdPopups: popupCleanup.keptAdPopups,
      jsGatesDetected: popupCleanup.jsGatesDetected,
      note: popupCleanup.popupNote || undefined,
      ...saved,
      itemsCount: aiResult.items.length,
      durationMs: Date.now() - startedAt,
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Phân tích HTML bằng AI thất bại';
    persistScanFailure({
      siteId,
      scanMode: 'html_paste',
      sourceUrl: normalizedUrl,
      httpStatus: null,
      status: 'error',
      errorMessage: msg,
      durationMs: Date.now() - startedAt,
    });
    return res.status(502).json({ error: msg, siteId });
  }
});

// 5. Links query, manual edit, delete
app.get('/api/links', (req, res) => {
  try {
    const scope = req.query.scope === 'all' ? 'all' : 'latest';
    const siteId = req.query.site_id ? Number(req.query.site_id) : null;
    const category = typeof req.query.category === 'string' ? req.query.category : '';
    const linkType = typeof req.query.link_type === 'string' ? req.query.link_type : '';
    const placement = typeof req.query.placement === 'string' ? req.query.placement : '';
    const userStatus = typeof req.query.user_status === 'string' ? req.query.user_status : '';
    const internalCheckStatus =
      typeof req.query.internal_check_status === 'string' ? req.query.internal_check_status : '';
    const redirectFilter =
      typeof req.query.redirect_filter === 'string' ? req.query.redirect_filter : '';
    const q = typeof req.query.q === 'string' ? req.query.q.trim() : '';
    const limit = Math.min(500, Math.max(10, Number(req.query.limit) || 250));

    // Base scope for quick-filter summary counts
    const baseWhere: string[] = [];
    const baseArgs: unknown[] = [];

    if (scope === 'latest') {
      baseWhere.push('l.is_latest = 1');
    }
    if (siteId && Number.isInteger(siteId) && siteId > 0) {
      baseWhere.push('l.site_id = ?');
      baseArgs.push(siteId);
    }
    if (category === 'banners_group') {
      baseWhere.push("l.category IN ('banner', 'iframe_ad')");
    } else if (category === 'backlinks_group') {
      baseWhere.push("l.category IN ('backlink', 'textlink', 'affiliate', 'internal_promo')");
    } else if (
      ['banner', 'textlink', 'backlink', 'affiliate', 'iframe_ad', 'internal_promo'].includes(category)
    ) {
      baseWhere.push('l.category = ?');
      baseArgs.push(category);
    }

    const where: string[] = [...baseWhere];
    const args: unknown[] = [...baseArgs];

    if (['dofollow', 'nofollow', 'sponsored', 'ugc'].includes(linkType)) {
      where.push('l.link_type = ?');
      args.push(linkType);
    }
    if (
      [
        'header',
        'catfish',
        'floating_side',
        'popup',
        'sidebar',
        'in_content',
        'footer',
        'menu',
        'unknown',
      ].includes(placement)
    ) {
      where.push('l.placement = ?');
      args.push(placement);
    }
    if (['active', 'verified', 'check', 'removed'].includes(userStatus)) {
      where.push('l.user_status = ?');
      args.push(userStatus);
    }
    if (['internal', 'external', 'pending'].includes(internalCheckStatus)) {
      where.push('l.internal_check_status = ?');
      args.push(internalCheckStatus);
    }
    if (redirectFilter === 'gt2') {
      where.push('COALESCE(l.redirect_count, 0) > 2');
    } else if (redirectFilter === 'gte2') {
      where.push('COALESCE(l.redirect_count, 0) >= 2');
    } else if (redirectFilter === 'gte1') {
      where.push('COALESCE(l.redirect_count, 0) >= 1');
    } else if (redirectFilter === 'zero') {
      where.push('l.redirect_checked_at IS NOT NULL AND COALESCE(l.redirect_count, 0) = 0');
    } else if (redirectFilter === 'changed_domain') {
      where.push(
        "l.redirect_checked_at IS NOT NULL AND l.final_domain IS NOT NULL AND l.final_domain != '' AND LOWER(l.final_domain) != LOWER(l.target_domain)"
      );
    } else if (redirectFilter === 'external_after_redirect') {
      where.push("l.redirect_checked_at IS NOT NULL AND l.internal_check_status = 'external'");
    } else if (redirectFilter === 'unchecked') {
      where.push('l.redirect_checked_at IS NULL');
    }
    if (q) {
      const like = `%${q}%`;
      where.push(
        '(l.target_url LIKE ? OR l.target_domain LIKE ? OR l.final_domain LIKE ? OR l.final_url LIKE ? OR l.anchor_text LIKE ? OR l.brand_name LIKE ? OR s.domain LIKE ? OR l.user_note LIKE ?)'
      );
      args.push(like, like, like, like, like, like, like, like);
    }

    const baseWhereSql = baseWhere.length > 0 ? `WHERE ${baseWhere.join(' AND ')}` : '';
    const summaryRow = db
      .prepare(
        `SELECT
          COUNT(*) AS total,
          SUM(CASE WHEN COALESCE(l.redirect_count, 0) > 2 THEN 1 ELSE 0 END) AS redirectGt2,
          SUM(CASE WHEN l.redirect_checked_at IS NOT NULL AND l.internal_check_status = 'external' THEN 1 ELSE 0 END) AS m5Fail,
          SUM(CASE WHEN l.redirect_checked_at IS NOT NULL AND l.final_domain IS NOT NULL AND l.final_domain != '' AND LOWER(l.final_domain) != LOWER(l.target_domain) THEN 1 ELSE 0 END) AS changedDomain,
          SUM(CASE WHEN l.user_status = 'check' THEN 1 ELSE 0 END) AS userCheck,
          SUM(CASE WHEN l.internal_check_status = 'pending' THEN 1 ELSE 0 END) AS m5Pending
         FROM extracted_links l
         ${baseWhereSql}`
      )
      .get(...baseArgs) as {
      total: number;
      redirectGt2: number | null;
      m5Fail: number | null;
      changedDomain: number | null;
      userCheck: number | null;
      m5Pending: number | null;
    };

    const whereSql = where.length > 0 ? `WHERE ${where.join(' AND ')}` : '';
    const rows = db
      .prepare(
        `SELECT l.*, s.domain AS site_domain, s.name AS site_name
         FROM extracted_links l
         JOIN sites s ON s.id = l.site_id
         ${whereSql}
         ORDER BY l.created_at DESC, l.id DESC
         LIMIT ?`
      )
      .all(...args, limit);

    res.json({
      links: rows,
      summary: {
        total: summaryRow.total || 0,
        redirectGt2: summaryRow.redirectGt2 || 0,
        m5Fail: summaryRow.m5Fail || 0,
        changedDomain: summaryRow.changedDomain || 0,
        userCheck: summaryRow.userCheck || 0,
        m5Pending: summaryRow.m5Pending || 0,
      },
    });
  } catch (err) {
    console.error('Links query error:', err);
    res.status(500).json({ error: 'Không thể tải danh sách liên kết' });
  }
});

app.patch('/api/links/:id', (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) {
    return res.status(400).json({ error: 'ID liên kết không hợp lệ' });
  }
  const parsed = LinkPatchSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: 'Dữ liệu cập nhật không hợp lệ' });
  }
  const existing = db.prepare('SELECT * FROM extracted_links WHERE id = ?').get(id) as
    | Record<string, unknown>
    | undefined;
  if (!existing) {
    return res.status(404).json({ error: 'Không tìm thấy liên kết' });
  }
  db.prepare(
    `UPDATE extracted_links
     SET category = ?, brand_name = ?, placement = ?, user_status = ?, user_note = ?
     WHERE id = ?`
  ).run(
    parsed.data.category ?? existing.category,
    parsed.data.brand_name ?? existing.brand_name,
    parsed.data.placement ?? existing.placement,
    parsed.data.user_status ?? existing.user_status,
    parsed.data.user_note ?? existing.user_note,
    id
  );
  const updated = db
    .prepare(
      `SELECT l.*, s.domain AS site_domain, s.name AS site_name
       FROM extracted_links l JOIN sites s ON s.id = l.site_id
       WHERE l.id = ?`
    )
    .get(id);
  res.json({ link: updated });
});

app.delete('/api/links/:id', (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) {
    return res.status(400).json({ error: 'ID liên kết không hợp lệ' });
  }
  const info = db.prepare('DELETE FROM extracted_links WHERE id = ?').run(id);
  if (info.changes === 0) {
    return res.status(404).json({ error: 'Không tìm thấy liên kết' });
  }
  res.json({ ok: true });
});

// Helper: Compare resolved redirect/target domains against external M5 check API
async function applyM5CheckToLinks(
  rows: Array<{ id: number; final_domain?: string | null; target_domain?: string | null }>
): Promise<{
  configured: boolean;
  checked: number;
  matched: number;
  unmatched: number;
  error: string | null;
}> {
  const status = getM5ConfigStatus();
  if (!status.configured) {
    return { configured: false, checked: 0, matched: 0, unmatched: 0, error: null };
  }
  const domainById = new Map<number, string>();
  const domains: string[] = [];
  for (const r of rows) {
    const d = normalizeBareDomain(r.final_domain || r.target_domain || '');
    if (d) {
      domainById.set(r.id, d);
      domains.push(d);
    }
  }
  if (domains.length === 0) {
    return { configured: true, checked: 0, matched: 0, unmatched: 0, error: null };
  }

  try {
    const checkMap = await checkDomainsInM5(domains);
    const now = new Date().toISOString();
    const updateStmt = db.prepare(
      'UPDATE extracted_links SET internal_check_status = ?, m5_checked_at = ? WHERE id = ?'
    );
    let matched = 0;
    let unmatched = 0;
    const runUpdates = db.transaction(() => {
      for (const [id, domain] of domainById.entries()) {
        const isMatch = checkMap.get(domain) === true;
        updateStmt.run(isMatch ? 'internal' : 'external', now, id);
        if (isMatch) matched++;
        else unmatched++;
      }
    });
    runUpdates();
    return { configured: true, checked: matched + unmatched, matched, unmatched, error: null };
  } catch (err) {
    return {
      configured: true,
      checked: 0,
      matched: 0,
      unmatched: 0,
      error: err instanceof Error ? err.message : 'Lỗi kiểm tra domain trên M5 API',
    };
  }
}

// 5b. Target link redirect chain tracer (single & batch) + automatic M5 check
app.post('/api/links/:id/trace-redirects', async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) {
    return res.status(400).json({ error: 'ID liên kết không hợp lệ' });
  }
  const existing = db.prepare('SELECT id, target_url, target_domain FROM extracted_links WHERE id = ?').get(id) as
    | { id: number; target_url: string; target_domain: string }
    | undefined;
  if (!existing) {
    return res.status(404).json({ error: 'Không tìm thấy liên kết' });
  }
  try {
    const trace = await traceRedirects(existing.target_url);
    db.prepare(
      `UPDATE extracted_links
       SET redirect_count = ?, final_url = ?, final_domain = ?,
           redirect_chain_json = ?, internal_check_status = ?, redirect_checked_at = ?
       WHERE id = ?`
    ).run(
      trace.redirectCount,
      trace.finalUrl,
      trace.finalDomain,
      JSON.stringify(trace.hops),
      trace.internalCheckStatus,
      trace.checkedAt,
      existing.id
    );

    const m5Result = await applyM5CheckToLinks([
      { id: existing.id, final_domain: trace.finalDomain, target_domain: existing.target_domain },
    ]);

    const updated = db
      .prepare(
        `SELECT l.*, s.domain AS site_domain, s.name AS site_name
         FROM extracted_links l JOIN sites s ON s.id = l.site_id
         WHERE l.id = ?`
      )
      .get(existing.id) as Record<string, unknown>;
    return res.json({ link: updated, trace, m5: m5Result });
  } catch (err) {
    return res.status(502).json({
      error: err instanceof Error ? err.message : 'Không thể kiểm tra chuỗi redirect',
    });
  }
});

app.post('/api/links/trace-redirects-batch', async (req, res) => {
  const parsed = TraceBatchSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: 'Yêu cầu kiểm tra redirect không hợp lệ' });
  }

  let rows: Array<{ id: number; target_url: string; target_domain: string }> = [];
  if (parsed.data.linkIds && parsed.data.linkIds.length > 0) {
    const placeholders = parsed.data.linkIds.map(() => '?').join(',');
    rows = db
      .prepare(`SELECT id, target_url, target_domain FROM extracted_links WHERE id IN (${placeholders})`)
      .all(...parsed.data.linkIds) as typeof rows;
  } else {
    const where = ['is_latest = 1'];
    const args: unknown[] = [];
    if (parsed.data.siteIds && parsed.data.siteIds.length > 0) {
      where.push(`site_id IN (${parsed.data.siteIds.map(() => '?').join(',')})`);
      args.push(...parsed.data.siteIds);
    } else if (parsed.data.siteId) {
      where.push('site_id = ?');
      args.push(parsed.data.siteId);
    }
    if (parsed.data.onlyUnchecked) {
      where.push('redirect_checked_at IS NULL');
    }
    rows = db
      .prepare(
        `SELECT id, target_url, target_domain FROM extracted_links WHERE ${where.join(' AND ')} ORDER BY id DESC LIMIT ?`
      )
      .all(...args, parsed.data.limit) as typeof rows;
  }

  const updateStmt = db.prepare(
    `UPDATE extracted_links
     SET redirect_count = ?, final_url = ?, final_domain = ?,
         redirect_chain_json = ?, internal_check_status = ?, redirect_checked_at = ?
     WHERE id = ?`
  );

  const results: Array<{
    id: number;
    redirectCount: number;
    finalUrl: string;
    finalDomain: string;
    error: string | null;
  }> = [];
  const forM5Check: Array<{ id: number; final_domain: string; target_domain: string }> = [];

  let cursor = 0;
  const workerCount = Math.min(4, rows.length);
  await Promise.all(
    Array.from({ length: workerCount }, async () => {
      while (cursor < rows.length) {
        const row = rows[cursor++];
        try {
          const trace = await traceRedirects(row.target_url);
          updateStmt.run(
            trace.redirectCount,
            trace.finalUrl,
            trace.finalDomain,
            JSON.stringify(trace.hops),
            trace.internalCheckStatus,
            trace.checkedAt,
            row.id
          );
          results.push({
            id: row.id,
            redirectCount: trace.redirectCount,
            finalUrl: trace.finalUrl,
            finalDomain: trace.finalDomain,
            error: trace.error,
          });
          forM5Check.push({
            id: row.id,
            final_domain: trace.finalDomain,
            target_domain: row.target_domain,
          });
        } catch (err) {
          const now = new Date().toISOString();
          updateStmt.run(0, row.target_url, row.target_domain, '[]', 'pending', now, row.id);
          results.push({
            id: row.id,
            redirectCount: 0,
            finalUrl: row.target_url,
            finalDomain: row.target_domain,
            error: err instanceof Error ? err.message : 'Lỗi kết nối',
          });
          forM5Check.push({
            id: row.id,
            final_domain: '',
            target_domain: row.target_domain,
          });
        }
      }
    })
  );

  const m5Result = await applyM5CheckToLinks(forM5Check);

  return res.json({
    traced: results.length,
    results,
    m5Configured: m5Result.configured,
    m5Checked: m5Result.checked,
    m5Matched: m5Result.matched,
    m5Unmatched: m5Result.unmatched,
    m5Error: m5Result.error,
  });
});

// 5c. Check existing links directly against M5 check API
app.post('/api/m5/check-links', async (req, res) => {
  const parsed = M5CheckLinksSchema.safeParse(req.body ?? {});
  if (!parsed.success) {
    return res.status(400).json({ error: 'Yêu cầu kiểm tra M5 không hợp lệ' });
  }
  const status = getM5ConfigStatus();
  if (!status.configured) {
    return res.status(503).json({
      error: `Chưa cấu hình ${status.missing.join(', ')} trên server (Settings > Secrets hoặc .env).`,
      missing: status.missing,
    });
  }

  let rows: Array<{ id: number; final_domain: string | null; target_domain: string | null }> = [];
  if (parsed.data.linkIds && parsed.data.linkIds.length > 0) {
    const placeholders = parsed.data.linkIds.map(() => '?').join(',');
    rows = db
      .prepare(`SELECT id, final_domain, target_domain FROM extracted_links WHERE id IN (${placeholders})`)
      .all(...parsed.data.linkIds) as typeof rows;
  } else {
    const where = ['is_latest = 1'];
    const args: unknown[] = [];
    if (parsed.data.siteIds && parsed.data.siteIds.length > 0) {
      where.push(`site_id IN (${parsed.data.siteIds.map(() => '?').join(',')})`);
      args.push(...parsed.data.siteIds);
    }
    if (parsed.data.scope === 'banners') {
      where.push("category IN ('banner', 'iframe_ad')");
    } else if (parsed.data.scope === 'backlinks') {
      where.push("category IN ('backlink', 'textlink', 'affiliate')");
    }
    rows = db
      .prepare(`SELECT id, final_domain, target_domain FROM extracted_links WHERE ${where.join(' AND ')} LIMIT 500`)
      .all(...args) as typeof rows;
  }

  const m5Result = await applyM5CheckToLinks(rows);
  if (m5Result.error) {
    return res.status(502).json({ error: m5Result.error });
  }
  return res.json(m5Result);
});

// 6. Scans History & Diff
app.get('/api/scans', (req, res) => {
  try {
    const siteId = req.query.site_id ? Number(req.query.site_id) : null;
    const rows =
      siteId && Number.isInteger(siteId) && siteId > 0
        ? db
            .prepare(
              `SELECT sc.*, s.domain, s.name AS site_name
               FROM scans sc JOIN sites s ON s.id = sc.site_id
               WHERE sc.site_id = ?
               ORDER BY sc.created_at DESC
               LIMIT 100`
            )
            .all(siteId)
        : db
            .prepare(
              `SELECT sc.*, s.domain, s.name AS site_name
               FROM scans sc JOIN sites s ON s.id = sc.site_id
               ORDER BY sc.created_at DESC
               LIMIT 100`
            )
            .all();
    res.json({ scans: rows });
  } catch (err) {
    console.error('Scans error:', err);
    res.status(500).json({ error: 'Không thể tải lịch sử quét' });
  }
});

app.get('/api/scans/:id/diff', (req, res) => {
  const scanId = Number(req.params.id);
  if (!Number.isInteger(scanId) || scanId <= 0) {
    return res.status(400).json({ error: 'ID lần quét không hợp lệ' });
  }
  const scan = db.prepare('SELECT * FROM scans WHERE id = ?').get(scanId) as
    | { id: number; site_id: number; status: string; created_at: string }
    | undefined;
  if (!scan) {
    return res.status(404).json({ error: 'Không tìm thấy lần quét' });
  }

  const currentLinks = db
    .prepare(
      'SELECT category, target_url, target_domain, brand_name, image_url, placement, link_type FROM extracted_links WHERE scan_id = ?'
    )
    .all(scan.id) as Array<{
    category: string;
    target_url: string;
    target_domain: string;
    brand_name: string;
    image_url: string | null;
    placement: string;
    link_type: string;
  }>;

  const prevScan = db
    .prepare(
      `SELECT id, created_at FROM scans
       WHERE site_id = ? AND status = 'ok' AND id < ?
       ORDER BY id DESC LIMIT 1`
    )
    .get(scan.site_id, scan.id) as { id: number; created_at: string } | undefined;

  if (!prevScan) {
    return res.json({
      hasPrevious: false,
      added: currentLinks,
      removed: [],
      unchangedCount: 0,
    });
  }

  const prevLinks = db
    .prepare(
      'SELECT category, target_url, target_domain, brand_name, image_url, placement, link_type FROM extracted_links WHERE scan_id = ?'
    )
    .all(prevScan.id) as typeof currentLinks;

  const keyOf = (l: (typeof currentLinks)[number]) => `${l.category}|${l.target_url}|${l.image_url || ''}`;
  const prevMap = new Map(prevLinks.map((l) => [keyOf(l), l]));
  const currMap = new Map(currentLinks.map((l) => [keyOf(l), l]));

  const added = currentLinks.filter((l) => !prevMap.has(keyOf(l)));
  const removed = prevLinks.filter((l) => !currMap.has(keyOf(l)));
  const unchangedCount = currentLinks.length - added.length;

  res.json({
    hasPrevious: true,
    previousScanId: prevScan.id,
    previousScannedAt: prevScan.created_at,
    added,
    removed,
    unchangedCount,
  });
});

// 7. CSV Export with UTF-8 BOM & formula injection neutralization
app.get('/api/export/csv', (req, res) => {
  try {
    const category = typeof req.query.category === 'string' ? req.query.category : '';
    const siteId = req.query.site_id ? Number(req.query.site_id) : null;

    const where: string[] = ['l.is_latest = 1'];
    const args: unknown[] = [];

    if (siteId && Number.isInteger(siteId) && siteId > 0) {
      where.push('l.site_id = ?');
      args.push(siteId);
    }
    if (category === 'banners_group') {
      where.push("l.category IN ('banner', 'iframe_ad')");
    } else if (category === 'backlinks_group') {
      where.push("l.category IN ('backlink', 'textlink', 'affiliate', 'internal_promo')");
    }

    const rows = db
      .prepare(
        `SELECT s.domain AS site_domain, l.category, l.brand_name, l.target_url, l.target_domain,
                l.redirect_count, l.final_url, l.final_domain, l.internal_check_status,
                l.anchor_text, l.image_url, l.image_size, l.link_type, l.rel_attr,
                l.placement, l.user_status, l.ai_note, l.user_note, l.created_at
         FROM extracted_links l
         JOIN sites s ON s.id = l.site_id
         WHERE ${where.join(' AND ')}
         ORDER BY s.domain ASC, l.category ASC`
      )
      .all(...args) as Array<Record<string, unknown>>;

    const headers = [
      'Site nguồn',
      'Loại liên kết',
      'Thương hiệu / Advertiser',
      'Link đích',
      'Domain đích',
      'Số lần redirect',
      'Link cuối cùng',
      'Domain cuối cùng',
      'Trạng thái domain nội bộ',
      'Anchor text',
      'URL ảnh banner',
      'Kích thước',
      'Thuộc tính SEO',
      'Rel gốc',
      'Vị trí',
      'Trạng thái theo dõi',
      'Ghi chú AI',
      'Ghi chú tay',
      'Ngày quét',
    ];

    const lines = [headers.map(formatCsvCell).join(',')];
    for (const r of rows) {
      lines.push(
        [
          r.site_domain,
          r.category,
          r.brand_name,
          r.target_url,
          r.target_domain,
          r.redirect_count ?? '',
          r.final_url || '',
          r.final_domain || '',
          r.internal_check_status === 'internal'
            ? 'Đúng'
            : r.internal_check_status === 'external'
              ? 'Sai'
              : 'Chưa check',
          r.anchor_text,
          r.image_url || '',
          r.image_size || '',
          r.link_type,
          r.rel_attr,
          r.placement,
          r.user_status,
          r.ai_note,
          r.user_note,
          r.created_at,
        ]
          .map(formatCsvCell)
          .join(',')
      );
    }

    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', 'attachment; filename="linklens-export.csv"');
    res.send(`\uFEFF${lines.join('\r\n')}`);
  } catch (err) {
    console.error('CSV export error:', err);
    res.status(500).json({ error: 'Không thể xuất file CSV' });
  }
});

// 8. Report SEO: aggregate domains with >=2 redirects or M5-check mismatch on banners/backlinks/textlinks/affiliates
function formatRedirectChainForCsv(rawJson: string | null | undefined): string {
  if (!rawJson) return '';
  try {
    const hops = JSON.parse(rawJson);
    if (!Array.isArray(hops) || hops.length === 0) return '';
    return hops
      .map((h: { step?: number; kind?: string; status?: number | null; url?: string; error?: string }) => {
        const idx = typeof h.step === 'number' ? h.step + 1 : '';
        const statusPart = h.status ? ` ${h.status}` : '';
        const kindLabel =
          h.kind === 'http'
            ? `HTTP${statusPart}`
            : h.kind === 'meta'
              ? 'META'
              : h.kind === 'js'
                ? 'JS'
                : h.kind === 'final'
                  ? `FINAL${statusPart}`
                  : h.kind === 'error'
                    ? 'ERR'
                    : 'START';
        const urlPart = h.url || '';
        const errPart = h.error ? ` (${h.error})` : '';
        return `${idx ? `#${idx} ` : ''}[${kindLabel}] ${urlPart}${errPart}`;
      })
      .join(' -> ');
  } catch {
    return '';
  }
}

function formatQcReportLabel(status: string | null | undefined): string {
  if (status === 'pass') return 'P';
  if (status === 'fail') return 'F';
  if (status === 'check') return 'Cần check';
  return 'Chưa QC';
}

function parsePositiveIdList(raw: string | undefined): number[] {
  if (!raw) return [];
  const ids = raw
    .split(',')
    .map((s) => Number(s.trim()))
    .filter((n) => Number.isInteger(n) && n > 0);
  return Array.from(new Set(ids)).slice(0, 5000);
}

function querySeoReportData(params: {
  issue?: string;
  category?: string;
  brand?: string;
  pic?: string;
  qcStatus?: string;
  q?: string;
  siteIds?: number[];
  linkIds?: number[];
}) {
  const issue = params.issue || 'all';
  const category = params.category || 'all';
  const brand = (params.brand || '').trim();
  const pic = (params.pic || '').trim();
  const qcStatus = (params.qcStatus || 'all').trim();
  const q = (params.q || '').trim();
  const siteIds = params.siteIds || [];
  const linkIds = params.linkIds || [];

  const where: string[] = [
    'l.is_latest = 1',
    "l.category IN ('banner', 'iframe_ad', 'backlink', 'textlink', 'affiliate')",
    "(COALESCE(l.redirect_count, 0) >= 2 OR l.internal_check_status = 'external')",
    "COALESCE(s.qc_status, 'pending') != 'pass'",
  ];
  const args: unknown[] = [];

  if (issue === 'redirect_ge2') {
    where.push('COALESCE(l.redirect_count, 0) >= 2');
  } else if (issue === 'm5_fail') {
    where.push("l.internal_check_status = 'external'");
  } else if (issue === 'both') {
    where.push("COALESCE(l.redirect_count, 0) >= 2 AND l.internal_check_status = 'external'");
  }

  if (category === 'banner') {
    where.push("l.category IN ('banner', 'iframe_ad')");
  } else if (category === 'backlink' || category === 'textlink' || category === 'affiliate') {
    where.push('l.category = ?');
    args.push(category);
  }

  if (brand) {
    where.push("COALESCE(s.m5_brand, '') = ?");
    args.push(brand);
  }
  if (pic) {
    where.push("COALESCE(s.m5_pic, '') = ?");
    args.push(pic);
  }
  if (qcStatus === 'fail' || qcStatus === 'pending' || qcStatus === 'check') {
    where.push("COALESCE(s.qc_status, 'pending') = ?");
    args.push(qcStatus);
  }
  if (siteIds.length > 0) {
    where.push(`s.id IN (${siteIds.map(() => '?').join(',')})`);
    args.push(...siteIds);
  }
  if (linkIds.length > 0) {
    where.push(`l.id IN (${linkIds.map(() => '?').join(',')})`);
    args.push(...linkIds);
  }
  if (q) {
    const like = `%${q}%`;
    where.push(
      '(s.domain LIKE ? OR s.name LIKE ? OR s.m5_brand LIKE ? OR s.m5_pic LIKE ? OR l.target_url LIKE ? OR l.target_domain LIKE ? OR l.final_domain LIKE ? OR l.brand_name LIKE ? OR l.anchor_text LIKE ? OR COALESCE(l.redirect_chain_json, \'\') LIKE ?)'
    );
    args.push(like, like, like, like, like, like, like, like, like, like);
  }

  const rows = db
    .prepare(
      `SELECT
        l.id,
        l.site_id,
        s.domain AS site_domain,
        s.url AS site_url,
        s.name AS site_name,
        s.m5_brand,
        s.m5_pic,
        s.m5_status,
        s.group_name,
        s.qc_status,
        s.qc_note,
        s.last_status,
        s.last_scanned_at,
        l.category,
        l.target_url,
        l.target_domain,
        l.final_url,
        l.final_domain,
        l.redirect_count,
        l.redirect_chain_json,
        l.internal_check_status,
        l.brand_name,
        l.anchor_text,
        l.placement,
        l.link_type,
        l.image_url,
        l.user_status,
        l.created_at
       FROM extracted_links l
       JOIN sites s ON s.id = l.site_id
       WHERE ${where.join(' AND ')}
       ORDER BY COALESCE(l.redirect_count, 0) DESC, s.domain ASC, l.id DESC`
    )
    .all(...args) as Array<Record<string, unknown>>;

  const filterRows = db
    .prepare(
      `SELECT DISTINCT s.m5_brand, s.m5_pic
       FROM extracted_links l
       JOIN sites s ON s.id = l.site_id
       WHERE l.is_latest = 1
         AND l.category IN ('banner', 'iframe_ad', 'backlink', 'textlink', 'affiliate')
         AND (COALESCE(l.redirect_count, 0) >= 2 OR l.internal_check_status = 'external')
         AND COALESCE(s.qc_status, 'pending') != 'pass'`
    )
    .all() as Array<{ m5_brand: string | null; m5_pic: string | null }>;

  const brands = Array.from(
    new Set(filterRows.map((r) => (r.m5_brand || '').trim()).filter(Boolean))
  ).sort((a, b) => a.localeCompare(b));
  const pics = Array.from(
    new Set(filterRows.map((r) => (r.m5_pic || '').trim()).filter(Boolean))
  ).sort((a, b) => a.localeCompare(b));

  const siteMap = new Map<
    number,
    {
      site_id: number;
      domain: string;
      url: string;
      name: string;
      m5_brand: string | null;
      m5_pic: string | null;
      m5_status: string | null;
      group_name: string;
      qc_status: string;
      qc_note: string;
      last_status: string;
      last_scanned_at: string | null;
      total_issues: number;
      redirect_ge2_count: number;
      m5_fail_count: number;
      both_count: number;
      max_redirects: number;
      banner_issues: number;
      backlink_issues: number;
      textlink_issues: number;
      affiliate_issues: number;
      badDomainSet: Set<string>;
      links: Array<Record<string, unknown>>;
    }
  >();

  const uniqueBadTargets = new Set<string>();
  let bannerIssues = 0;
  let backlinkIssues = 0;
  let textlinkIssues = 0;
  let affiliateIssues = 0;

  const normalizedLinks: Array<Record<string, unknown>> = [];

  for (const r of rows) {
    const redirectCount = Number(r.redirect_count ?? 0);
    const hasRedirectGe2 = redirectCount >= 2;
    const hasM5Fail = r.internal_check_status === 'external';
    const cat = String(r.category || '');
    const badDomain = String(r.final_domain || r.target_domain || '').trim();
    if (badDomain) uniqueBadTargets.add(badDomain);

    if (cat === 'banner' || cat === 'iframe_ad') bannerIssues++;
    else if (cat === 'backlink') backlinkIssues++;
    else if (cat === 'textlink') textlinkIssues++;
    else if (cat === 'affiliate') affiliateIssues++;

    const linkItem = {
      id: r.id,
      site_id: r.site_id,
      site_domain: r.site_domain,
      site_url: r.site_url,
      site_name: r.site_name,
      m5_brand: r.m5_brand || null,
      m5_pic: r.m5_pic || null,
      m5_status: r.m5_status || null,
      qc_status: r.qc_status || 'pending',
      qc_note: r.qc_note || '',
      category: cat,
      target_url: r.target_url,
      target_domain: r.target_domain,
      final_url: r.final_url || null,
      final_domain: r.final_domain || null,
      redirect_count: r.redirect_count ?? null,
      redirect_chain_json: r.redirect_chain_json || null,
      internal_check_status: r.internal_check_status || 'pending',
      brand_name: r.brand_name || '',
      anchor_text: r.anchor_text || '',
      placement: r.placement || 'unknown',
      link_type: r.link_type || 'dofollow',
      image_url: r.image_url || null,
      user_status: r.user_status || 'active',
      created_at: r.created_at,
      has_redirect_ge2: hasRedirectGe2,
      has_m5_fail: hasM5Fail,
    };
    normalizedLinks.push(linkItem);

    const siteId = Number(r.site_id);
    let entry = siteMap.get(siteId);
    if (!entry) {
      entry = {
        site_id: siteId,
        domain: String(r.site_domain || ''),
        url: String(r.site_url || ''),
        name: String(r.site_name || ''),
        m5_brand: (r.m5_brand as string) || null,
        m5_pic: (r.m5_pic as string) || null,
        m5_status: (r.m5_status as string) || null,
        group_name: String(r.group_name || ''),
        qc_status: String(r.qc_status || 'pending'),
        qc_note: String(r.qc_note || ''),
        last_status: String(r.last_status || 'pending'),
        last_scanned_at: (r.last_scanned_at as string) || null,
        total_issues: 0,
        redirect_ge2_count: 0,
        m5_fail_count: 0,
        both_count: 0,
        max_redirects: 0,
        banner_issues: 0,
        backlink_issues: 0,
        textlink_issues: 0,
        affiliate_issues: 0,
        badDomainSet: new Set<string>(),
        links: [],
      };
      siteMap.set(siteId, entry);
    }

    entry.total_issues++;
    if (hasRedirectGe2) entry.redirect_ge2_count++;
    if (hasM5Fail) entry.m5_fail_count++;
    if (hasRedirectGe2 && hasM5Fail) entry.both_count++;
    if (redirectCount > entry.max_redirects) entry.max_redirects = redirectCount;
    if (cat === 'banner' || cat === 'iframe_ad') entry.banner_issues++;
    else if (cat === 'backlink') entry.backlink_issues++;
    else if (cat === 'textlink') entry.textlink_issues++;
    else if (cat === 'affiliate') entry.affiliate_issues++;
    if (badDomain) entry.badDomainSet.add(badDomain);
    entry.links.push(linkItem);
  }

  const sites = Array.from(siteMap.values())
    .map(({ badDomainSet, ...rest }) => ({
      ...rest,
      bad_target_domains: Array.from(badDomainSet),
    }))
    .sort((a, b) => b.total_issues - a.total_issues || b.max_redirects - a.max_redirects || a.domain.localeCompare(b.domain));

  return {
    summary: {
      totalSites: sites.length,
      totalFlaggedLinks: normalizedLinks.length,
      redirectGe2Sites: sites.filter((s) => s.redirect_ge2_count > 0).length,
      m5FailSites: sites.filter((s) => s.m5_fail_count > 0).length,
      bothSites: sites.filter((s) => s.both_count > 0).length,
      bannerIssues,
      backlinkIssues,
      textlinkIssues,
      affiliateIssues,
      uniqueBadTargetDomains: uniqueBadTargets.size,
    },
    brands,
    pics,
    sites,
    links: normalizedLinks,
  };
}

app.get('/api/report/seo', (req, res) => {
  try {
    const data = querySeoReportData({
      issue: typeof req.query.issue === 'string' ? req.query.issue : 'all',
      category: typeof req.query.category === 'string' ? req.query.category : 'all',
      brand: typeof req.query.brand === 'string' ? req.query.brand : '',
      pic: typeof req.query.pic === 'string' ? req.query.pic : '',
      qcStatus: typeof req.query.qc_status === 'string' ? req.query.qc_status : 'all',
      q: typeof req.query.q === 'string' ? req.query.q : '',
    });
    res.json(data);
  } catch (err) {
    console.error('Report SEO query error:', err);
    res.status(500).json({ error: 'Không thể tổng hợp báo cáo SEO' });
  }
});

app.get('/api/export/report-seo-csv', (req, res) => {
  try {
    const siteIds = parsePositiveIdList(
      typeof req.query.site_ids === 'string' ? req.query.site_ids : undefined
    );
    const linkIds = parsePositiveIdList(
      typeof req.query.link_ids === 'string' ? req.query.link_ids : undefined
    );
    const data = querySeoReportData({
      issue: typeof req.query.issue === 'string' ? req.query.issue : 'all',
      category: typeof req.query.category === 'string' ? req.query.category : 'all',
      brand: typeof req.query.brand === 'string' ? req.query.brand : '',
      pic: typeof req.query.pic === 'string' ? req.query.pic : '',
      qcStatus: typeof req.query.qc_status === 'string' ? req.query.qc_status : 'all',
      q: typeof req.query.q === 'string' ? req.query.q : '',
      siteIds,
      linkIds,
    });

    const headers = [
      'Site nguồn',
      'Brand (M5)',
      'PIC',
      'Status M5',
      'QC Status (F/P)',
      'QC Note',
      'Loại liên kết',
      'Brand QC',
      'Anchor text',
      'Link đích',
      'Domain đích',
      'Số lần redirect',
      'Chi tiết chuỗi redirect',
      'Link cuối cùng',
      'Domain cuối',
      'Kết quả M5-check',
      'Lý do cảnh báo',
      'Vị trí',
      'Thuộc tính SEO',
      'Ngày quét',
    ];

    const lines = [headers.map(formatCsvCell).join(',')];
    for (const r of data.links) {
      const reasons: string[] = [];
      if (r.has_redirect_ge2) reasons.push(`Redirect >= 2 (${r.redirect_count ?? 0})`);
      if (r.has_m5_fail) reasons.push('Sai M5-check');
      lines.push(
        [
          r.site_domain,
          r.m5_brand || '',
          r.m5_pic || '',
          r.m5_status || '',
          formatQcReportLabel(String(r.qc_status || 'pending')),
          r.qc_note,
          r.category,
          r.brand_name,
          r.anchor_text,
          r.target_url,
          r.target_domain,
          r.redirect_count ?? '',
          formatRedirectChainForCsv(
            typeof r.redirect_chain_json === 'string' ? r.redirect_chain_json : null
          ),
          r.final_url || '',
          r.final_domain || '',
          r.internal_check_status === 'external'
            ? 'Sai'
            : r.internal_check_status === 'internal'
              ? 'Đúng'
              : 'Chưa check',
          reasons.join(' + '),
          r.placement,
          r.link_type,
          r.created_at,
        ]
          .map(formatCsvCell)
          .join(',')
      );
    }

    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', 'attachment; filename="linklens-report-seo.csv"');
    res.send(`\uFEFF${lines.join('\r\n')}`);
  } catch (err) {
    console.error('Report SEO CSV error:', err);
    res.status(500).json({ error: 'Không thể xuất file CSV Report SEO' });
  }
});

// Unknown API routes return clean JSON 404
app.use('/api', (_req, res) => {
  res.status(404).json({ error: 'API endpoint không tồn tại' });
});

async function startServer() {
  if (process.env.NODE_ENV !== 'production') {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(process.cwd(), 'dist');
    if (fs.existsSync(distDir)) {
      app.use(express.static(distDir));
      app.use('/assets', (_req, res) => {
        res.status(404).send('Asset not found');
      });
      app.get('*', (_req, res) => {
        res.sendFile(path.resolve(distDir, 'index.html'));
      });
    }
  }

  app.listen(PORT, HOST, () => {
    console.log(`LinkLens server running on http://${HOST === '0.0.0.0' ? 'localhost' : HOST}:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});

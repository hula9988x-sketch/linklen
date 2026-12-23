import 'dotenv/config';
import express from 'express';
import fs from 'node:fs';
import path from 'node:path';
import { createServer as createViteServer } from 'vite';
import { z } from 'zod';
import {
  analyzeWithUrlContextFallback,
  classifyCandidatesWithAiPool,
  getAiPoolStatus,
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
import { resolveReviveZones } from './server/revive.ts';
import { assertSafePublicUrl, fetchPublicHtml } from './server/ssrf.ts';

const app = express();
const PORT = Number(process.env.PORT) || 3000;

app.use(express.json({ limit: '5mb' }));

// Security headers
app.use((_req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  next();
});

const SiteCreateSchema = z.object({
  url: z.string().min(3).max(500),
  name: z.string().max(120).optional(),
  group_name: z.string().max(80).optional(),
  notes: z.string().max(500).optional(),
});

const SiteBulkSchema = z.object({
  urls: z.string().min(3).max(20000),
  group_name: z.string().max(80).optional(),
});

const SiteUpdateSchema = z.object({
  url: z.string().min(3).max(500).optional(),
  name: z.string().min(1).max(120).optional(),
  group_name: z.string().max(80).optional(),
  notes: z.string().max(500).optional(),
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
  const groupName = (params.group_name || '').trim() || 'SEO/Pub';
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

// 1. Overview KPI & Analytics
app.get('/api/overview', (_req, res) => {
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
          COALESCE(SUM(CASE WHEN l.category IN ('banner', 'iframe_ad') THEN 1 ELSE 0 END), 0) AS banners,
          COALESCE(SUM(CASE WHEN l.category IN ('backlink', 'textlink') THEN 1 ELSE 0 END), 0) AS backlinks,
          COALESCE(SUM(CASE WHEN l.category = 'affiliate' THEN 1 ELSE 0 END), 0) AS affiliates,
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

    const aiPool = getAiPoolStatus();
    res.json({ kpi, bySite, topTargets, topBrands, recentScans, aiPool });
  } catch (err) {
    console.error('Overview error:', err);
    res.status(500).json({ error: 'Không thể tải dữ liệu tổng quan từ SQLite' });
  }
});

// 1b. Non-secret AI provider pool & rotation status
app.get('/api/ai/status', (_req, res) => {
  try {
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
          COALESCE(SUM(CASE WHEN l.category IN ('backlink', 'textlink') THEN 1 ELSE 0 END), 0) AS backlink_count,
          COALESCE(SUM(CASE WHEN l.category = 'affiliate' THEN 1 ELSE 0 END), 0) AS affiliate_count,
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
    const info = db
      .prepare(
        `INSERT INTO sites (domain, url, name, group_name, notes, last_status, created_at)
         VALUES (?, ?, ?, ?, ?, 'pending', ?)`
      )
      .run(
        domain,
        url,
        (parsed.data.name || '').trim() || domain,
        (parsed.data.group_name || '').trim() || 'SEO/Pub',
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
  const groupName = (parsed.data.group_name || '').trim() || 'SEO/Pub';
  const insertStmt = db.prepare(
    `INSERT OR IGNORE INTO sites (domain, url, name, group_name, notes, last_status, created_at)
     VALUES (?, ?, ?, ?, '', 'pending', ?)`
  );

  let added = 0;
  let skipped = 0;
  const invalid: string[] = [];

  const runBulk = db.transaction(() => {
    for (const raw of tokens.slice(0, 100)) {
      try {
        const { url, domain } = normalizeDomain(raw);
        const info = insertStmt.run(domain, url, domain, groupName, now);
        if (info.changes > 0) added++;
        else skipped++;
      } catch {
        invalid.push(raw);
      }
    }
  });
  runBulk();

  res.json({ added, skipped, invalid });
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
    db.prepare(
      `UPDATE sites SET domain = ?, url = ?, name = ?, group_name = ?, notes = ? WHERE id = ?`
    ).run(
      nextDomain,
      nextUrl,
      parsed.data.name ?? existing.name,
      parsed.data.group_name ?? existing.group_name,
      parsed.data.notes ?? existing.notes,
      id
    );
    const updated = db.prepare('SELECT * FROM sites WHERE id = ?').get(id);
    return res.json({ site: updated });
  } catch (err) {
    return res.status(400).json({ error: err instanceof Error ? err.message : 'Cập nhật thất bại' });
  }
});

app.delete('/api/sites/:id', (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) {
    return res.status(400).json({ error: 'ID không hợp lệ' });
  }
  const info = db.prepare('DELETE FROM sites WHERE id = ?').run(id);
  if (info.changes === 0) {
    return res.status(404).json({ error: 'Không tìm thấy website' });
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

    const extracted = extractCandidatesFromHtml(fetched.html, fetched.finalUrl);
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

    const saved = persistScanSuccess({
      siteId,
      scanMode: 'direct_fetch',
      sourceUrl: fetched.finalUrl,
      httpStatus: fetched.httpStatus,
      pageTitle: extracted.pageTitle,
      totalCandidates: finalCandidates.length,
      summary: aiResult.summary,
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
      summary: aiResult.summary,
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
    const extracted = extractCandidatesFromHtml(parsed.data.html, normalizedUrl);
    const aiResult = await classifyCandidatesWithAiPool({
      sourceUrl: normalizedUrl,
      pageTitle: extracted.pageTitle,
      candidates: extracted.candidates,
      strategy: parsed.data.aiStrategy as AiStrategy,
    });

    const saved = persistScanSuccess({
      siteId,
      scanMode: 'html_paste',
      sourceUrl: normalizedUrl,
      httpStatus: 200,
      pageTitle: extracted.pageTitle,
      totalCandidates: extracted.candidates.length,
      summary: aiResult.summary,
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
      summary: aiResult.summary,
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
    const q = typeof req.query.q === 'string' ? req.query.q.trim() : '';
    const limit = Math.min(500, Math.max(10, Number(req.query.limit) || 250));

    const where: string[] = [];
    const args: unknown[] = [];

    if (scope === 'latest') {
      where.push('l.is_latest = 1');
    }
    if (siteId && Number.isInteger(siteId) && siteId > 0) {
      where.push('l.site_id = ?');
      args.push(siteId);
    }
    if (category === 'banners_group') {
      where.push("l.category IN ('banner', 'iframe_ad')");
    } else if (category === 'backlinks_group') {
      where.push("l.category IN ('backlink', 'textlink', 'affiliate', 'internal_promo')");
    } else if (
      ['banner', 'textlink', 'backlink', 'affiliate', 'iframe_ad', 'internal_promo'].includes(category)
    ) {
      where.push('l.category = ?');
      args.push(category);
    }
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
    if (q) {
      const like = `%${q}%`;
      where.push(
        '(l.target_url LIKE ? OR l.target_domain LIKE ? OR l.anchor_text LIKE ? OR l.brand_name LIKE ? OR s.domain LIKE ? OR l.user_note LIKE ?)'
      );
      args.push(like, like, like, like, like, like);
    }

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

    res.json({ links: rows });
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
      app.get('*', (_req, res) => {
        res.sendFile(path.resolve(distDir, 'index.html'));
      });
    }
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`LinkLens server running on http://localhost:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});

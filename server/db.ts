import Database from 'better-sqlite3';
import fs from 'node:fs';
import path from 'node:path';

export type SiteStatus = 'pending' | 'ok' | 'blocked' | 'error' | 'inactive';
export type CrawlStatus = 'pending' | 'ready' | 'not_ready';
export type ScanMode = 'direct_fetch' | 'url_context' | 'html_paste';
export type LinkCategory =
  | 'banner'
  | 'textlink'
  | 'backlink'
  | 'affiliate'
  | 'iframe_ad'
  | 'internal_promo';
export type LinkType = 'dofollow' | 'nofollow' | 'sponsored' | 'ugc';
export type PlacementType =
  | 'header'
  | 'catfish'
  | 'floating_side'
  | 'popup'
  | 'sidebar'
  | 'in_content'
  | 'footer'
  | 'menu'
  | 'unknown';
export type UserLinkStatus = 'active' | 'verified' | 'check' | 'removed';

const DATA_DIR = path.resolve(process.cwd(), 'data');
if (!fs.existsSync(DATA_DIR)) {
  fs.mkdirSync(DATA_DIR, { recursive: true });
}

export const SCREENSHOTS_DIR = path.resolve(DATA_DIR, 'screenshots');
if (!fs.existsSync(SCREENSHOTS_DIR)) {
  fs.mkdirSync(SCREENSHOTS_DIR, { recursive: true });
}

const DB_PATH = path.resolve(DATA_DIR, 'linklens.sqlite');
if (!DB_PATH.startsWith(DATA_DIR + path.sep)) {
  throw new Error('Invalid SQLite database path');
}

export const db = new Database(DB_PATH);

db.pragma('journal_mode = WAL');
db.pragma('foreign_keys = ON');

db.exec(`
  CREATE TABLE IF NOT EXISTS sites (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    domain TEXT NOT NULL UNIQUE,
    url TEXT NOT NULL,
    name TEXT NOT NULL,
    group_name TEXT NOT NULL DEFAULT 'SEO/Pub',
    notes TEXT NOT NULL DEFAULT '',
    last_scanned_at TEXT,
    last_status TEXT NOT NULL DEFAULT 'pending',
    last_http_status INTEGER,
    last_error TEXT,
    last_scan_mode TEXT,
    created_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS scans (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    site_id INTEGER NOT NULL REFERENCES sites(id) ON DELETE CASCADE,
    scan_mode TEXT NOT NULL,
    source_url TEXT NOT NULL,
    http_status INTEGER,
    page_title TEXT NOT NULL DEFAULT '',
    status TEXT NOT NULL,
    error_message TEXT,
    total_candidates INTEGER NOT NULL DEFAULT 0,
    banners_count INTEGER NOT NULL DEFAULT 0,
    backlinks_count INTEGER NOT NULL DEFAULT 0,
    dofollow_count INTEGER NOT NULL DEFAULT 0,
    nofollow_count INTEGER NOT NULL DEFAULT 0,
    ai_summary TEXT NOT NULL DEFAULT '',
    duration_ms INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS extracted_links (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    site_id INTEGER NOT NULL REFERENCES sites(id) ON DELETE CASCADE,
    scan_id INTEGER NOT NULL REFERENCES scans(id) ON DELETE CASCADE,
    is_latest INTEGER NOT NULL DEFAULT 1,
    category TEXT NOT NULL,
    target_url TEXT NOT NULL,
    target_domain TEXT NOT NULL,
    anchor_text TEXT NOT NULL DEFAULT '',
    image_url TEXT,
    image_alt TEXT NOT NULL DEFAULT '',
    image_size TEXT,
    rel_attr TEXT NOT NULL DEFAULT '',
    link_type TEXT NOT NULL DEFAULT 'dofollow',
    placement TEXT NOT NULL DEFAULT 'unknown',
    brand_name TEXT NOT NULL DEFAULT '',
    is_external INTEGER NOT NULL DEFAULT 1,
    is_ad INTEGER NOT NULL DEFAULT 0,
    confidence INTEGER NOT NULL DEFAULT 0,
    ai_note TEXT NOT NULL DEFAULT '',
    user_status TEXT NOT NULL DEFAULT 'active',
    user_note TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL
  );

  CREATE INDEX IF NOT EXISTS idx_scans_site_id ON scans(site_id, created_at DESC);
  CREATE INDEX IF NOT EXISTS idx_links_site_latest ON extracted_links(site_id, is_latest);
  CREATE INDEX IF NOT EXISTS idx_links_category ON extracted_links(category, is_latest);
  CREATE INDEX IF NOT EXISTS idx_links_target_domain ON extracted_links(target_domain, is_latest);

  CREATE TABLE IF NOT EXISTS ai_usage_logs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    provider TEXT NOT NULL,
    model TEXT NOT NULL,
    slot_label TEXT NOT NULL,
    status TEXT NOT NULL,
    candidates_count INTEGER NOT NULL DEFAULT 0,
    estimated_tokens INTEGER NOT NULL DEFAULT 0,
    latency_ms INTEGER NOT NULL DEFAULT 0,
    error_summary TEXT,
    created_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_ai_usage_provider ON ai_usage_logs(provider, created_at DESC);

  CREATE TABLE IF NOT EXISTS app_settings (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS users (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    username TEXT NOT NULL UNIQUE,
    display_name TEXT NOT NULL DEFAULT '',
    password_hash TEXT NOT NULL,
    role TEXT NOT NULL DEFAULT 'viewer',
    is_active INTEGER NOT NULL DEFAULT 1,
    bypass_ip INTEGER NOT NULL DEFAULT 0,
    source TEXT NOT NULL DEFAULT 'local',
    external_id TEXT,
    last_login_at TEXT,
    last_login_ip TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS user_ips (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    ip_address TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'pending',
    source TEXT NOT NULL DEFAULT 'login_request',
    note TEXT NOT NULL DEFAULT '',
    reviewed_by INTEGER,
    reviewed_at TEXT,
    created_at TEXT NOT NULL,
    UNIQUE(user_id, ip_address)
  );
  CREATE INDEX IF NOT EXISTS idx_user_ips_status ON user_ips(status, created_at DESC);

  CREATE TABLE IF NOT EXISTS sessions (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    token_hash TEXT NOT NULL UNIQUE,
    ip_address TEXT NOT NULL,
    user_agent TEXT NOT NULL DEFAULT '',
    expires_at TEXT NOT NULL,
    created_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions(user_id);
`);

// Safe migration for existing SQLite databases created before multi-provider AI tracking
const scanCols = db.prepare('PRAGMA table_info(scans)').all() as Array<{ name: string }>;
if (!scanCols.some((c) => c.name === 'ai_provider')) {
  db.exec("ALTER TABLE scans ADD COLUMN ai_provider TEXT NOT NULL DEFAULT 'gemini'");
}
if (!scanCols.some((c) => c.name === 'ai_model')) {
  db.exec("ALTER TABLE scans ADD COLUMN ai_model TEXT NOT NULL DEFAULT 'gemini-helium'");
}

// Safe migration for site inactive/screenshot fields
const siteCols = db.prepare('PRAGMA table_info(sites)').all() as Array<{ name: string }>;
if (!siteCols.some((c) => c.name === 'screenshot_path')) {
  db.exec('ALTER TABLE sites ADD COLUMN screenshot_path TEXT');
}
if (!siteCols.some((c) => c.name === 'inactive_reason')) {
  db.exec('ALTER TABLE sites ADD COLUMN inactive_reason TEXT');
}
if (!siteCols.some((c) => c.name === 'screenshot_updated_at')) {
  db.exec('ALTER TABLE sites ADD COLUMN screenshot_updated_at TEXT');
}

// Safe migration for extracted_links redirect trace fields
const linkCols = db.prepare('PRAGMA table_info(extracted_links)').all() as Array<{ name: string }>;
if (!linkCols.some((c) => c.name === 'redirect_count')) {
  db.exec('ALTER TABLE extracted_links ADD COLUMN redirect_count INTEGER');
}
if (!linkCols.some((c) => c.name === 'final_url')) {
  db.exec('ALTER TABLE extracted_links ADD COLUMN final_url TEXT');
}
if (!linkCols.some((c) => c.name === 'final_domain')) {
  db.exec('ALTER TABLE extracted_links ADD COLUMN final_domain TEXT');
}
if (!linkCols.some((c) => c.name === 'redirect_chain_json')) {
  db.exec('ALTER TABLE extracted_links ADD COLUMN redirect_chain_json TEXT');
}
if (!linkCols.some((c) => c.name === 'internal_check_status')) {
  db.exec("ALTER TABLE extracted_links ADD COLUMN internal_check_status TEXT NOT NULL DEFAULT 'pending'");
}
if (!linkCols.some((c) => c.name === 'redirect_checked_at')) {
  db.exec('ALTER TABLE extracted_links ADD COLUMN redirect_checked_at TEXT');
}
if (!linkCols.some((c) => c.name === 'm5_checked_at')) {
  db.exec('ALTER TABLE extracted_links ADD COLUMN m5_checked_at TEXT');
}

// Safe migration for M5 SEO domain metadata & QC review fields on sites
if (!siteCols.some((c) => c.name === 'm5_brand')) {
  db.exec('ALTER TABLE sites ADD COLUMN m5_brand TEXT');
}
if (!siteCols.some((c) => c.name === 'm5_pic')) {
  db.exec('ALTER TABLE sites ADD COLUMN m5_pic TEXT');
}
if (!siteCols.some((c) => c.name === 'm5_status')) {
  db.exec('ALTER TABLE sites ADD COLUMN m5_status TEXT');
}
if (!siteCols.some((c) => c.name === 'm5_synced_at')) {
  db.exec('ALTER TABLE sites ADD COLUMN m5_synced_at TEXT');
}
if (!siteCols.some((c) => c.name === 'qc_status')) {
  db.exec("ALTER TABLE sites ADD COLUMN qc_status TEXT NOT NULL DEFAULT 'pending'");
}
if (!siteCols.some((c) => c.name === 'qc_note')) {
  db.exec("ALTER TABLE sites ADD COLUMN qc_note TEXT NOT NULL DEFAULT ''");
}

// Safe migration for pre-crawl content readiness fields on sites
if (!siteCols.some((c) => c.name === 'crawl_status')) {
  db.exec("ALTER TABLE sites ADD COLUMN crawl_status TEXT NOT NULL DEFAULT 'pending'");
}
if (!siteCols.some((c) => c.name === 'crawl_reason')) {
  db.exec("ALTER TABLE sites ADD COLUMN crawl_reason TEXT NOT NULL DEFAULT ''");
}
if (!siteCols.some((c) => c.name === 'crawl_checked_at')) {
  db.exec('ALTER TABLE sites ADD COLUMN crawl_checked_at TEXT');
}
db.exec('CREATE INDEX IF NOT EXISTS idx_sites_crawl_status ON sites(crawl_status)');

// Seed the two example SEO/Pub domains mentioned by the user only when the table is empty
// (zero fabricated scan results — status starts as 'pending' until the user runs a real scan).
const siteCount = (db.prepare('SELECT COUNT(*) AS count FROM sites').get() as { count: number }).count;
if (siteCount === 0) {
  const now = new Date().toISOString();
  const insertSite = db.prepare(`
    INSERT OR IGNORE INTO sites (domain, url, name, group_name, notes, last_status, created_at)
    VALUES (?, ?, ?, ?, ?, 'pending', ?)
  `);
  insertSite.run(
    'soikeox.com',
    'https://soikeox.com/',
    'SoiKeoX',
    'Bóng đá / Soi kèo',
    'Site SEO mẫu để kiểm tra banner & backlink',
    now
  );
  insertSite.run(
    'biaomtv.pro',
    'https://biaomtv.pro/',
    'BiaOmTV',
    'Trực tiếp bóng đá',
    'Site Pub mẫu để kiểm tra banner & backlink',
    now
  );
}

export function normalizeDomain(rawUrl: string): { url: string; domain: string } {
  let candidate = rawUrl.trim();
  if (!/^https?:\/\//i.test(candidate)) {
    candidate = `https://${candidate}`;
  }
  const parsed = new URL(candidate);
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error('Chỉ hỗ trợ giao thức http:// hoặc https://');
  }
  if (parsed.username || parsed.password) {
    throw new Error('URL không được chứa thông tin đăng nhập');
  }
  const domain = parsed.hostname.toLowerCase().replace(/^www\./, '');
  return {
    url: parsed.toString(),
    domain,
  };
}

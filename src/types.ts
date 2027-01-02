export type SiteStatus = 'pending' | 'ok' | 'blocked' | 'error' | 'inactive';
export type CrawlStatus = 'pending' | 'ready' | 'not_ready';
export type ScanMode = 'direct_fetch' | 'url_context' | 'html_paste';
export type AiProvider = 'gemini' | 'groq' | 'grok';
export type AiStrategy = 'auto' | 'gemini_first' | 'groq_first' | 'grok_first';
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
export type QcStatus = 'pending' | 'pass' | 'fail' | 'check';
export type M5MatchStatus = 'pending' | 'internal' | 'external';

export type SettingSource = 'ui' | 'env' | 'default' | 'unset';

export interface M5ConfigStatus {
  configured: boolean;
  missing: string[];
  baseHost: string | null;
  baseUrlSource?: SettingSource;
}

export type UserRole = 'admin' | 'editor' | 'viewer';
export type IpApprovalStatus = 'approved' | 'pending' | 'rejected';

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

export interface AuthUser {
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

export interface AuthStatusResponse {
  needsSetup: boolean;
  ipCheckEnabled: boolean;
  clientIp: string;
  envAdminConfigured: boolean;
}

export interface AccountSyncConfigStatus {
  configured: boolean;
  hasUrl: boolean;
  hasApiKey: boolean;
  urlHost: string | null;
}

export interface UsersListResponse {
  users: AuthUser[];
  pendingIps: UserIpRecord[];
  syncConfig: AccountSyncConfigStatus;
  ipCheckEnabled: boolean;
}

export const USER_ROLE_LABELS: Record<UserRole, string> = {
  admin: 'Admin',
  editor: 'Biên tập / QC',
  viewer: 'Chỉ xem',
};

export interface EditableSettingItem {
  key: string;
  label: string;
  description: string;
  group: 'M5 API' | 'Đồng bộ User' | 'Bảo mật & Duyệt IP' | 'Hệ thống';
  type: 'url' | 'number' | 'text' | 'boolean';
  placeholder: string;
  defaultValue: string;
  min?: number;
  max?: number;
  value: string;
  overrideValue: string | null;
  hasEnvFallback: boolean;
  source: SettingSource;
  updatedAt: string | null;
}

export interface ServerEnvItem {
  key: string;
  label: string;
  description: string;
  group: 'M5 API' | 'Đồng bộ User' | 'Auth' | 'AI Providers' | 'Runtime';
  kind: 'secret' | 'model' | 'runtime';
  configured: boolean;
  keyCount?: number;
  activeEnvNames: string[];
  valuePreview: string | null;
}

export interface SettingsResponse {
  editable: EditableSettingItem[];
  serverEnv: ServerEnvItem[];
  envTemplate: string;
}

export interface SiteRecord {
  id: number;
  domain: string;
  url: string;
  name: string;
  group_name: string;
  notes: string;
  last_scanned_at: string | null;
  last_status: SiteStatus;
  last_http_status: number | null;
  last_error: string | null;
  last_scan_mode: ScanMode | null;
  created_at: string;
  screenshot_path?: string | null;
  inactive_reason?: string | null;
  screenshot_updated_at?: string | null;
  m5_brand?: string | null;
  m5_pic?: string | null;
  m5_status?: string | null;
  m5_synced_at?: string | null;
  qc_status?: QcStatus;
  qc_note?: string;
  crawl_status?: CrawlStatus;
  crawl_reason?: string;
  crawl_checked_at?: string | null;
  banner_count?: number;
  banner_ok_count?: number;
  banner_fail_count?: number;
  banner_pending_count?: number;
  backlink_count?: number;
  affiliate_count?: number;
  backlink_ok_count?: number;
  backlink_fail_count?: number;
  backlink_pending_count?: number;
  dofollow_count?: number;
  nofollow_count?: number;
  total_links?: number;
}

export interface RedirectHop {
  step: number;
  url: string;
  domain: string;
  status: number | null;
  kind: 'start' | 'http' | 'meta' | 'js' | 'final' | 'error';
  location?: string;
  error?: string;
}

export interface ExtractedLinkRecord {
  id: number;
  site_id: number;
  site_domain: string;
  site_name: string;
  scan_id: number;
  is_latest: number;
  category: LinkCategory;
  target_url: string;
  target_domain: string;
  anchor_text: string;
  image_url: string | null;
  image_alt: string;
  image_size: string | null;
  rel_attr: string;
  link_type: LinkType;
  placement: PlacementType;
  brand_name: string;
  is_external: number;
  is_ad: number;
  confidence: number;
  ai_note: string;
  user_status: UserLinkStatus;
  user_note: string;
  created_at: string;
  redirect_count?: number | null;
  final_url?: string | null;
  final_domain?: string | null;
  redirect_chain_json?: string | null;
  internal_check_status?: M5MatchStatus;
  redirect_checked_at?: string | null;
  m5_checked_at?: string | null;
}

export interface LinksFilterSummary {
  total: number;
  redirectGt2: number;
  m5Fail: number;
  changedDomain: number;
  userCheck: number;
  m5Pending: number;
}

export interface SeoReportLinkItem {
  id: number;
  site_id: number;
  site_domain: string;
  site_url: string;
  site_name: string;
  m5_brand: string | null;
  m5_pic: string | null;
  m5_status: string | null;
  qc_status: QcStatus;
  qc_note: string;
  category: LinkCategory;
  target_url: string;
  target_domain: string;
  final_url: string | null;
  final_domain: string | null;
  redirect_count: number | null;
  redirect_chain_json: string | null;
  internal_check_status: M5MatchStatus;
  brand_name: string;
  anchor_text: string;
  placement: PlacementType;
  link_type: LinkType;
  image_url: string | null;
  user_status: UserLinkStatus;
  created_at: string;
  has_redirect_ge2: boolean;
  has_m5_fail: boolean;
}

export interface SeoReportSiteItem {
  site_id: number;
  domain: string;
  url: string;
  name: string;
  m5_brand: string | null;
  m5_pic: string | null;
  m5_status: string | null;
  group_name: string;
  qc_status: QcStatus;
  qc_note: string;
  last_status: SiteStatus;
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
  bad_target_domains: string[];
  links: SeoReportLinkItem[];
}

export interface SeoReportResponse {
  summary: {
    totalSites: number;
    totalFlaggedLinks: number;
    redirectGe2Sites: number;
    m5FailSites: number;
    bothSites: number;
    bannerIssues: number;
    backlinkIssues: number;
    textlinkIssues: number;
    affiliateIssues: number;
    uniqueBadTargetDomains: number;
  };
  brands: string[];
  pics: string[];
  sites: SeoReportSiteItem[];
  links: SeoReportLinkItem[];
}

export interface ScanRecord {
  id: number;
  site_id: number;
  domain: string;
  site_name: string;
  scan_mode: ScanMode;
  source_url: string;
  http_status: number | null;
  page_title: string;
  status: 'ok' | 'blocked' | 'error';
  error_message: string | null;
  total_candidates: number;
  banners_count: number;
  backlinks_count: number;
  dofollow_count: number;
  nofollow_count: number;
  ai_summary: string;
  ai_provider?: AiProvider;
  ai_model?: string;
  duration_ms: number;
  created_at: string;
}

export interface ActiveScanJob {
  kind: 'single' | 'batch';
  label: string;
  mode: 'url' | 'html' | 'url_context';
  percent: number;
  stepText: string;
  startedAt: number;
  current?: number;
  total?: number;
  okCount?: number;
  failCount?: number;
}

export interface AiPoolStatus {
  totalConfiguredKeys: number;
  totalAvailableKeys: number;
  totalConfiguredSlots?: number;
  totalAvailableSlots?: number;
  providers: Array<{
    provider: AiProvider;
    label: string;
    configuredKeys: number;
    availableKeys: number;
    cooldownKeys: number;
    configuredSlots?: number;
    availableSlots?: number;
    cooldownSlots?: number;
    model: string;
    models?: string[];
    envHint: string;
  }>;
  usage: Array<{
    provider: AiProvider;
    total_calls: number;
    ok_calls: number;
    rate_limited_calls: number;
    error_calls: number;
    total_tokens: number;
    avg_latency_ms: number;
  }>;
}

export interface OverviewResponse {
  kpi: {
    total_sites: number;
    scanned_sites: number;
    failed_sites: number;
    total_banners: number;
    total_backlinks: number;
    total_affiliate: number;
    total_links: number;
    dofollow_count: number;
    nofollow_count: number;
    unique_domains: number;
    total_scans: number;
  };
  bySite: Array<{
    id: number;
    domain: string;
    name: string;
    url: string;
    group_name: string;
    last_status: SiteStatus;
    last_scanned_at: string | null;
    last_scan_mode: ScanMode | null;
    m5_brand?: string | null;
    m5_pic?: string | null;
    m5_status?: string | null;
    qc_status?: QcStatus;
    qc_note?: string;
    banners: number;
    backlinks: number;
    affiliates: number;
    banner_ok_count?: number;
    banner_fail_count?: number;
    backlink_ok_count?: number;
    backlink_fail_count?: number;
    total_links: number;
  }>;
  topTargets: Array<{
    target_domain: string;
    link_count: number;
    site_count: number;
    banner_count: number;
    dofollow_count: number;
  }>;
  topBrands: Array<{
    brand_name: string;
    link_count: number;
    site_count: number;
  }>;
  recentScans: ScanRecord[];
  aiPool?: AiPoolStatus;
}

export interface ScanDiffResponse {
  hasPrevious: boolean;
  previousScanId?: number;
  previousScannedAt?: string;
  added: Array<{
    category: string;
    target_url: string;
    target_domain: string;
    brand_name: string;
    image_url: string | null;
    placement: string;
    link_type: string;
  }>;
  removed: Array<{
    category: string;
    target_url: string;
    target_domain: string;
    brand_name: string;
    image_url: string | null;
    placement: string;
    link_type: string;
  }>;
  unchangedCount: number;
}

export function safeHttpUrl(raw: string | null | undefined): string | null {
  if (!raw) return null;
  try {
    const parsed = new URL(raw);
    if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
      return parsed.toString();
    }
    return null;
  } catch {
    return null;
  }
}

export const CATEGORY_LABELS: Record<LinkCategory, string> = {
  banner: 'Banner ảnh',
  iframe_ad: 'Iframe QC',
  affiliate: 'Affiliate / Redirect',
  textlink: 'Textlink QC',
  backlink: 'Backlink',
  internal_promo: 'Promo nội bộ',
};

export const PLACEMENT_LABELS: Record<PlacementType, string> = {
  header: 'Header / Top',
  catfish: 'Catfish đáy',
  floating_side: 'Trôi hai bên',
  popup: 'Popup / Modal',
  sidebar: 'Sidebar',
  in_content: 'Trong bài viết',
  footer: 'Footer',
  menu: 'Menu điều hướng',
  unknown: 'Chưa rõ vị trí',
};

export const LINK_TYPE_LABELS: Record<LinkType, string> = {
  dofollow: 'Dofollow',
  nofollow: 'Nofollow',
  sponsored: 'Sponsored',
  ugc: 'UGC',
};

export const USER_STATUS_LABELS: Record<UserLinkStatus, string> = {
  active: 'Đang treo',
  verified: 'Đã xác nhận',
  check: 'Cần kiểm tra',
  removed: 'Đã gỡ',
};

export const SITE_STATUS_LABELS: Record<SiteStatus, string> = {
  pending: 'Chưa quét',
  ok: 'Hoàn tất',
  inactive: 'Inactive (trống)',
  blocked: 'Bị chặn / WAF',
  error: 'Bị lỗi',
};

export const CRAWL_STATUS_LABELS: Record<CrawlStatus, string> = {
  pending: 'Chưa kiểm tra',
  ready: 'Ready to crawl',
  not_ready: 'Not ready',
};

export const QC_STATUS_LABELS: Record<QcStatus, string> = {
  pending: 'Chưa QC',
  pass: 'P (Đạt)',
  fail: 'F (Lỗi QC)',
  check: 'Cần kiểm tra',
};

export const M5_MATCH_LABELS: Record<M5MatchStatus, string> = {
  pending: 'Chưa check',
  internal: 'Đúng',
  external: 'Sai',
};

export const SCAN_MODE_LABELS: Record<ScanMode, string> = {
  direct_fetch: 'Fetch trực tiếp',
  url_context: 'AI URL Context',
  html_paste: 'Mã nguồn HTML',
};

export const AI_PROVIDER_LABELS: Record<AiProvider, string> = {
  gemini: 'Gemini',
  groq: 'Groq',
  grok: 'xAI Grok',
};

export const AI_STRATEGY_LABELS: Record<AiStrategy, string> = {
  auto: 'Tự động xoay vòng (Gemini · Groq · Grok)',
  gemini_first: 'Ưu tiên Gemini (tự chuyển nếu hết hạn mức)',
  groq_first: 'Ưu tiên Groq Free (tốc độ cao, tự chuyển dự phòng)',
  grok_first: 'Ưu tiên xAI Grok (tự chuyển dự phòng)',
};

export function formatRelativeTime(iso: string | null | undefined): string {
  if (!iso) return 'Chưa quét';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '—';
  const diffMin = Math.floor((Date.now() - date.getTime()) / 60000);
  if (diffMin < 1) return 'Vừa xong';
  if (diffMin < 60) return `${diffMin} phút trước`;
  const diffHour = Math.floor(diffMin / 60);
  if (diffHour < 24) return `${diffHour} giờ trước`;
  return date.toLocaleString('vi-VN', {
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

export function formatShortDateTime(iso: string | null | undefined): string {
  if (!iso) return '—';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '—';
  return date.toLocaleString('vi-VN', {
    day: '2-digit',
    month: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  });
}

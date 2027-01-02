import type {
  ExtractedLinkRecord,
  OverviewResponse,
  ScanDiffResponse,
  ScanRecord,
  SiteRecord,
} from './types.ts';

export function withBase(path: string): string {
  const base = (import.meta.env.BASE_URL || '/').replace(/\/+$/, '');
  const clean = path.startsWith('/') ? path : `/${path}`;
  if (base) return `${base}${clean}`;
  if (
    typeof window !== 'undefined' &&
    (window.location.pathname === '/linklen' || window.location.pathname.startsWith('/linklen/'))
  ) {
    return `/linklen${clean}`;
  }
  return clean;
}

let authToken: string | null = null;
let onUnauthorizedHandler: (() => void) | null = null;

export function setAuthToken(token: string | null) {
  authToken = token;
}

export function getAuthToken(): string | null {
  return authToken;
}

export function setOnUnauthorized(handler: (() => void) | null) {
  onUnauthorizedHandler = handler;
}

function authHeaders(extra?: HeadersInit): HeadersInit {
  const base: Record<string, string> = {};
  if (authToken) {
    base.Authorization = `Bearer ${authToken}`;
  }
  if (!extra) return base;
  if (extra instanceof Headers) {
    extra.forEach((v, k) => {
      base[k] = v;
    });
    return base;
  }
  if (Array.isArray(extra)) {
    for (const [k, v] of extra) base[k] = v;
    return base;
  }
  return { ...base, ...extra };
}

export async function fetchBlobWithAuth(url: string): Promise<Blob> {
  const response = await fetch(withBase(url), {
    headers: authHeaders(),
  });
  if (response.status === 401 && onUnauthorizedHandler) {
    onUnauthorizedHandler();
  }
  if (!response.ok) {
    throw new Error(`Không thể tải tệp (${response.status})`);
  }
  return response.blob();
}

async function requestJson<T>(url: string, options?: RequestInit): Promise<T> {
  const isPublicAuthCall =
    url === '/api/auth/status' || url === '/api/auth/login' || url === '/api/auth/setup';

  const response = await fetch(withBase(url), {
    ...options,
    headers: authHeaders({
      'Content-Type': 'application/json',
      ...(options?.headers || {}),
    }),
  });
  const data = await response.json().catch(() => ({}));
  if (response.status === 401 && !isPublicAuthCall && onUnauthorizedHandler) {
    onUnauthorizedHandler();
  }
  if (!response.ok) {
    const err = new Error(data.error || `Yêu cầu thất bại (${response.status})`) as Error & {
      status?: number;
      code?: string;
      clientIp?: string;
    };
    err.status = response.status;
    err.code = data.code || data.status;
    err.clientIp = data.clientIp;
    throw err;
  }
  return data as T;
}

export const api = {
  getAuthStatus: () => requestJson<import('./types.ts').AuthStatusResponse>('/api/auth/status'),
  setupAdmin: (payload: { username: string; password: string; display_name?: string }) =>
    requestJson<{ token: string; user: import('./types.ts').AuthUser; clientIp: string }>(
      '/api/auth/setup',
      {
        method: 'POST',
        body: JSON.stringify(payload),
      }
    ),
  login: (payload: { username: string; password: string }) =>
    requestJson<{ token: string; user: import('./types.ts').AuthUser; clientIp: string }>(
      '/api/auth/login',
      {
        method: 'POST',
        body: JSON.stringify(payload),
      }
    ),
  getMe: () =>
    requestJson<{ user: import('./types.ts').AuthUser; clientIp: string; ipCheckEnabled: boolean }>(
      '/api/auth/me'
    ),
  logout: () => requestJson<{ ok: boolean }>('/api/auth/logout', { method: 'POST' }),
  changePassword: (payload: { currentPassword: string; newPassword: string }) =>
    requestJson<{ ok: boolean }>('/api/auth/change-password', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  getUsers: () => requestJson<import('./types.ts').UsersListResponse>('/api/users'),
  createUser: (payload: {
    username: string;
    display_name?: string;
    password: string;
    role: import('./types.ts').UserRole;
    is_active?: boolean;
    bypass_ip?: boolean;
    ips?: string[];
  }) =>
    requestJson<{ user: import('./types.ts').AuthUser }>('/api/users', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  updateUser: (
    id: number,
    payload: {
      display_name?: string;
      password?: string;
      role?: import('./types.ts').UserRole;
      is_active?: boolean;
      bypass_ip?: boolean;
    }
  ) =>
    requestJson<{ user: import('./types.ts').AuthUser }>(`/api/users/${id}`, {
      method: 'PATCH',
      body: JSON.stringify(payload),
    }),
  deleteUser: (id: number) =>
    requestJson<{ ok: boolean }>(`/api/users/${id}`, { method: 'DELETE' }),
  addUserIp: (userId: number, payload: { ip_address: string; note?: string }) =>
    requestJson<{ user: import('./types.ts').AuthUser }>(`/api/users/${userId}/ips`, {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  updateUserIp: (
    ipId: number,
    payload: { status: import('./types.ts').IpApprovalStatus; note?: string }
  ) =>
    requestJson<{ ok: boolean; user: import('./types.ts').AuthUser }>(`/api/user-ips/${ipId}`, {
      method: 'PATCH',
      body: JSON.stringify(payload),
    }),
  deleteUserIp: (ipId: number) =>
    requestJson<{ ok: boolean }>(`/api/user-ips/${ipId}`, { method: 'DELETE' }),
  syncUsers: () =>
    requestJson<{
      ok: boolean;
      total: number;
      added: number;
      updated: number;
      skipped: number;
      ipsApproved: number;
    }>('/api/users/sync', { method: 'POST' }),
  testAccountSync: () =>
    requestJson<{
      ok: boolean;
      count?: number;
      latencyMs?: number;
      error?: string;
    }>('/api/settings/test-account-sync', { method: 'POST' }),

  getOverview: () => requestJson<OverviewResponse>('/api/overview'),
  getAiStatus: () => requestJson<import('./types.ts').AiPoolStatus>('/api/ai/status'),
  getSites: () => requestJson<{ sites: SiteRecord[] }>('/api/sites'),
  createSite: (payload: {
    url: string;
    name?: string;
    group_name?: string;
    brand?: string;
    notes?: string;
  }) =>
    requestJson<{ site: SiteRecord }>('/api/sites', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  bulkCreateSites: (payload: {
    urls: string;
    group_name?: string;
    brand?: string;
    updateExistingBrand?: boolean;
  }) =>
    requestJson<{ added: number; skipped: number; updatedBrand?: number; invalid: string[] }>(
      '/api/sites/bulk',
      {
        method: 'POST',
        body: JSON.stringify(payload),
      }
    ),
  bulkCheckSites: (payload: {
    urls?: string;
    siteIds?: number[];
    group_name?: string;
    brand?: string;
    updateExistingBrand?: boolean;
    aiStrategy?: import('./types.ts').AiStrategy;
  }) =>
    requestJson<{
      added: number;
      skipped: number;
      invalid: string[];
      checkedCount: number;
      activeCount: number;
      errorCount: number;
      blockedCount: number;
      checked: Array<{
        id: number;
        domain: string;
        url: string;
        status: import('./types.ts').SiteStatus;
        hasContent: boolean;
        reason: string;
        httpStatus: number | null;
        hasScreenshot: boolean;
        screenshotUrl: string | null;
      }>;
    }>('/api/sites/bulk-check', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  updateSite: (
    id: number,
    payload: {
      url?: string;
      name?: string;
      group_name?: string;
      brand?: string;
      notes?: string;
      last_status?: string;
    }
  ) =>
    requestJson<{ site: SiteRecord }>(`/api/sites/${id}`, {
      method: 'PUT',
      body: JSON.stringify(payload),
    }),
  updateSiteStatus: (id: number, payload: { status: import('./types.ts').SiteStatus; reason?: string }) =>
    requestJson<{ site: SiteRecord }>(`/api/sites/${id}/status`, {
      method: 'PATCH',
      body: JSON.stringify(payload),
    }),
  updateSiteQc: (
    id: number,
    payload: { qc_status?: import('./types.ts').QcStatus; qc_note?: string }
  ) =>
    requestJson<{ site: SiteRecord }>(`/api/sites/${id}/qc`, {
      method: 'PATCH',
      body: JSON.stringify(payload),
    }),
  updateSiteCrawlStatus: (
    id: number,
    payload: { crawl_status: import('./types.ts').CrawlStatus; crawl_reason?: string }
  ) =>
    requestJson<{ site: SiteRecord }>(`/api/sites/${id}/crawl-status`, {
      method: 'PATCH',
      body: JSON.stringify(payload),
    }),
  precheckSites: (payload: { siteIds: number[]; mode?: 'auto' | 'ai' | 'local' }) =>
    requestJson<{
      ok: boolean;
      checkedCount: number;
      readyCount: number;
      notReadyCount: number;
      aiCount: number;
      localCount: number;
      results: Array<{
        id: number;
        domain: string;
        crawlStatus: 'ready' | 'not_ready';
        reason: string;
        method: 'ai' | 'local' | 'network';
        httpStatus: number | null;
        providerUsed?: string;
      }>;
    }>('/api/sites/precheck', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  getM5Status: () => requestJson<import('./types.ts').M5ConfigStatus>('/api/m5/status'),
  getSettings: () => requestJson<import('./types.ts').SettingsResponse>('/api/settings'),
  updateSettings: (values: Record<string, string>) =>
    requestJson<{
      ok: boolean;
      updatedKeys: string[];
      settings: import('./types.ts').SettingsResponse;
      m5Status: import('./types.ts').M5ConfigStatus;
    }>('/api/settings', {
      method: 'PATCH',
      body: JSON.stringify({ values }),
    }),
  resetSetting: (key: string) =>
    requestJson<{
      ok: boolean;
      settings: import('./types.ts').SettingsResponse;
      m5Status: import('./types.ts').M5ConfigStatus;
    }>(`/api/settings/${encodeURIComponent(key)}`, {
      method: 'DELETE',
    }),
  testM5Connection: () =>
    requestJson<{
      ok: boolean;
      count?: number;
      latencyMs?: number;
      baseHost?: string | null;
      error?: string;
    }>('/api/settings/test-m5', {
      method: 'POST',
    }),
  syncM5SeoDomains: (payload?: {
    brand?: string;
    status?: string;
    pic?: string;
    replaceAll?: boolean;
  }) =>
    requestJson<{
      ok: boolean;
      synced: number;
      added: number;
      updated: number;
      deleted?: number;
      replaceAll?: boolean;
      syncedAt: string;
    }>('/api/m5/sync-seo-domains', {
      method: 'POST',
      body: JSON.stringify(payload || {}),
    }),
  checkLinksWithM5: (payload: {
    siteIds?: number[];
    linkIds?: number[];
    scope?: 'all' | 'banners' | 'backlinks';
  }) =>
    requestJson<{
      configured: boolean;
      checked: number;
      matched: number;
      unmatched: number;
      error: string | null;
    }>('/api/m5/check-links', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  recaptureSiteScreenshot: (id: number) =>
    requestJson<{ ok: boolean; site: SiteRecord; screenshotUrl: string }>(`/api/sites/${id}/screenshot`, {
      method: 'POST',
    }),
  deleteSite: (id: number) =>
    requestJson<{ ok: boolean }>(`/api/sites/${id}`, { method: 'DELETE' }),

  scanUrl: (payload: {
    siteId?: number;
    url?: string;
    name?: string;
    group_name?: string;
    mode?: 'auto' | 'direct_fetch' | 'url_context';
    aiStrategy?: import('./types.ts').AiStrategy;
  }) =>
    requestJson<{
      ok: boolean;
      siteId: number;
      scanId: number;
      scanMode: string;
      aiProvider?: string;
      aiModel?: string;
      estimatedTokens?: number;
      summary: string;
      bannersCount: number;
      backlinksCount: number;
      itemsCount: number;
      durationMs: number;
      note?: string;
      popupsDismissed?: number;
      keptAdPopups?: number;
      jsGatesDetected?: string[];
    }>('/api/scan', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  scanHtml: (payload: {
    siteId?: number;
    url: string;
    html: string;
    name?: string;
    group_name?: string;
    aiStrategy?: import('./types.ts').AiStrategy;
  }) =>
    requestJson<{
      ok: boolean;
      siteId: number;
      scanId: number;
      scanMode: string;
      aiProvider?: string;
      aiModel?: string;
      estimatedTokens?: number;
      summary: string;
      bannersCount: number;
      backlinksCount: number;
      itemsCount: number;
      durationMs: number;
      note?: string;
      popupsDismissed?: number;
      keptAdPopups?: number;
      jsGatesDetected?: string[];
    }>('/api/scan/html', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  getLinks: (params: Record<string, string | number | undefined>) => {
    const qs = new URLSearchParams();
    for (const [k, v] of Object.entries(params)) {
      if (v !== undefined && v !== '' && v !== 'all') {
        qs.set(k, String(v));
      }
    }
    return requestJson<{
      links: ExtractedLinkRecord[];
      summary?: import('./types.ts').LinksFilterSummary;
    }>(`/api/links?${qs.toString()}`);
  },

  getSeoReport: (params?: {
    issue?: 'all' | 'redirect_ge2' | 'm5_fail' | 'both';
    category?: 'all' | 'banner' | 'backlink' | 'textlink' | 'affiliate';
    brand?: string;
    pic?: string;
    qc_status?: string;
    q?: string;
  }) => {
    const qs = new URLSearchParams();
    if (params) {
      for (const [k, v] of Object.entries(params)) {
        if (v !== undefined && v !== '' && v !== 'all') {
          qs.set(k, String(v));
        }
      }
    }
    const query = qs.toString();
    return requestJson<import('./types.ts').SeoReportResponse>(
      `/api/report/seo${query ? `?${query}` : ''}`
    );
  },

  updateLink: (
    id: number,
    payload: {
      category?: string;
      brand_name?: string;
      placement?: string;
      user_status?: string;
      user_note?: string;
    }
  ) =>
    requestJson<{ link: ExtractedLinkRecord }>(`/api/links/${id}`, {
      method: 'PATCH',
      body: JSON.stringify(payload),
    }),

  deleteLink: (id: number) =>
    requestJson<{ ok: boolean }>(`/api/links/${id}`, { method: 'DELETE' }),

  traceLinkRedirects: (id: number) =>
    requestJson<{
      link: ExtractedLinkRecord;
      trace: {
        startUrl: string;
        finalUrl: string;
        finalDomain: string;
        redirectCount: number;
        hops: import('./types.ts').RedirectHop[];
        internalCheckStatus: 'pending' | 'internal' | 'external';
        error: string | null;
        checkedAt: string;
      };
    }>(`/api/links/${id}/trace-redirects`, {
      method: 'POST',
    }),

  traceLinksBatch: (payload: {
    siteId?: number;
    siteIds?: number[];
    linkIds?: number[];
    onlyUnchecked?: boolean;
    limit?: number;
  }) =>
    requestJson<{
      traced: number;
      m5Configured?: boolean;
      m5Checked?: number;
      m5Matched?: number;
      m5Unmatched?: number;
      m5Error?: string | null;
      results: Array<{
        id: number;
        redirectCount: number;
        finalUrl: string;
        finalDomain: string;
        error: string | null;
      }>;
    }>('/api/links/trace-redirects-batch', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  getScans: (siteId?: number) => {
    const qs = siteId ? `?site_id=${siteId}` : '';
    return requestJson<{ scans: ScanRecord[] }>(`/api/scans${qs}`);
  },

  getScanDiff: (scanId: number) => requestJson<ScanDiffResponse>(`/api/scans/${scanId}/diff`),
};

import type {
  ExtractedLinkRecord,
  OverviewResponse,
  ScanDiffResponse,
  ScanRecord,
  SiteRecord,
} from './types.ts';

async function requestJson<T>(url: string, options?: RequestInit): Promise<T> {
  const response = await fetch(url, {
    headers: {
      'Content-Type': 'application/json',
      ...(options?.headers || {}),
    },
    ...options,
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    const err = new Error(data.error || `Yêu cầu thất bại (${response.status})`) as Error & {
      status?: number;
      code?: string;
    };
    err.status = response.status;
    err.code = data.status;
    throw err;
  }
  return data as T;
}

export const api = {
  getOverview: () => requestJson<OverviewResponse>('/api/overview'),
  getAiStatus: () => requestJson<import('./types.ts').AiPoolStatus>('/api/ai/status'),
  getSites: () => requestJson<{ sites: SiteRecord[] }>('/api/sites'),
  createSite: (payload: { url: string; name?: string; group_name?: string; notes?: string }) =>
    requestJson<{ site: SiteRecord }>('/api/sites', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  bulkCreateSites: (payload: { urls: string; group_name?: string }) =>
    requestJson<{ added: number; skipped: number; invalid: string[] }>('/api/sites/bulk', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  updateSite: (
    id: number,
    payload: { url?: string; name?: string; group_name?: string; notes?: string }
  ) =>
    requestJson<{ site: SiteRecord }>(`/api/sites/${id}`, {
      method: 'PUT',
      body: JSON.stringify(payload),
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
    return requestJson<{ links: ExtractedLinkRecord[] }>(`/api/links?${qs.toString()}`);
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

  getScans: (siteId?: number) => {
    const qs = siteId ? `?site_id=${siteId}` : '';
    return requestJson<{ scans: ScanRecord[] }>(`/api/scans${qs}`);
  },

  getScanDiff: (scanId: number) => requestJson<ScanDiffResponse>(`/api/scans/${scanId}/diff`),
};

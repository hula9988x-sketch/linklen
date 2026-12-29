import { getEffectiveM5BaseUrl, getEffectiveM5TimeoutMs, type SettingSource } from './settings.ts';
import { assertSafePublicUrl } from './ssrf.ts';

export interface M5ConfigStatus {
  configured: boolean;
  missing: string[];
  baseHost: string | null;
  baseUrlSource: SettingSource;
}

export interface M5SeoDomainRecord {
  domain: string;
  url: string;
  name: string;
  brand: string;
  status: string;
  pic: string;
  notes: string;
}

export interface M5DomainCheckItem {
  domain: string;
  matched: boolean;
}

function readM5Config(): {
  baseUrl: string;
  baseUrlSource: SettingSource;
  apiKey: string;
  timeoutMs: number;
  missing: string[];
} {
  const { baseUrl, source: baseUrlSource } = getEffectiveM5BaseUrl();
  const apiKey = (process.env.M5_CHECK_API_KEY || '').trim();
  const timeoutMs = getEffectiveM5TimeoutMs();
  const missing: string[] = [];
  if (!baseUrl) missing.push('M5_API_BASE_URL');
  if (!apiKey) missing.push('M5_CHECK_API_KEY');
  return { baseUrl, baseUrlSource, apiKey, timeoutMs, missing };
}

export function getM5ConfigStatus(): M5ConfigStatus {
  const { baseUrl, baseUrlSource, missing } = readM5Config();
  let baseHost: string | null = null;
  if (baseUrl) {
    try {
      baseHost = new URL(baseUrl).host;
    } catch {
      baseHost = null;
    }
  }
  return {
    configured: missing.length === 0,
    missing,
    baseHost,
    baseUrlSource,
  };
}

export function normalizeBareDomain(raw: string | null | undefined): string {
  if (!raw) return '';
  const trimmed = String(raw).trim();
  if (!trimmed) return '';
  try {
    const withProto = /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
    const parsed = new URL(withProto);
    return parsed.hostname.toLowerCase().replace(/^www\./, '');
  } catch {
    return trimmed
      .toLowerCase()
      .replace(/^https?:\/\//, '')
      .replace(/^www\./, '')
      .split(/[/?#]/)[0]
      .trim();
  }
}

async function m5FetchJson(pathname: string, init?: { method?: 'GET' | 'POST'; body?: unknown }): Promise<unknown> {
  const { baseUrl, apiKey, timeoutMs, missing } = readM5Config();
  if (missing.length > 0) {
    throw new Error(
      `Chưa cấu hình ${missing.join(', ')} (đặt M5_API_BASE_URL ở màn hình Cài đặt và M5_CHECK_API_KEY trong file .env hoặc Settings > Secrets trên server).`
    );
  }

  const target = `${baseUrl}${pathname}`;
  const safeUrl = await assertSafePublicUrl(target);

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const response = await fetch(safeUrl.toString(), {
      method: init?.method || 'GET',
      signal: controller.signal,
      headers: {
        'x-api-key': apiKey,
        Accept: 'application/json',
        ...(init?.body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      },
      body: init?.body !== undefined ? JSON.stringify(init.body) : undefined,
    });

    const text = await response.text();
    let parsed: unknown = null;
    try {
      parsed = text ? JSON.parse(text) : null;
    } catch {
      parsed = null;
    }

    if (!response.ok) {
      const serverMsg =
        parsed && typeof parsed === 'object' && 'error' in parsed && typeof (parsed as { error?: unknown }).error === 'string'
          ? (parsed as { error: string }).error
          : `HTTP ${response.status}`;
      throw new Error(`API M5 trả lỗi (${serverMsg})`);
    }

    return parsed;
  } catch (err) {
    if (err instanceof Error && err.name === 'AbortError') {
      throw new Error(`Quá thời gian chờ phản hồi từ API M5 (${Math.round(timeoutMs / 1000)}s)`);
    }
    throw err;
  } finally {
    clearTimeout(timer);
  }
}

function extractArray(payload: unknown): unknown[] {
  if (Array.isArray(payload)) return payload;
  if (!payload || typeof payload !== 'object') return [];
  const obj = payload as Record<string, unknown>;
  for (const key of ['data', 'domains', 'items', 'results', 'rows', 'list']) {
    if (Array.isArray(obj[key])) return obj[key] as unknown[];
  }
  return [];
}

function pickString(obj: Record<string, unknown>, keys: string[]): string {
  for (const key of keys) {
    const val = obj[key];
    if (typeof val === 'string' && val.trim()) return val.trim();
  }
  return '';
}

export async function fetchM5SeoDomains(filters?: {
  brand?: string;
  status?: string;
  pic?: string;
}): Promise<M5SeoDomainRecord[]> {
  const qs = new URLSearchParams();
  if (filters?.brand?.trim()) qs.set('brand', filters.brand.trim());
  if (filters?.status?.trim()) qs.set('status', filters.status.trim());
  if (filters?.pic?.trim()) qs.set('pic', filters.pic.trim());
  const query = qs.toString() ? `?${qs.toString()}` : '';

  const payload = await m5FetchJson(`/api/external/m5-seo-domains${query}`, { method: 'GET' });
  const rawList = extractArray(payload);

  const byDomain = new Map<string, M5SeoDomainRecord>();
  for (const entry of rawList) {
    if (typeof entry === 'string') {
      const domain = normalizeBareDomain(entry);
      if (!domain) continue;
      if (!byDomain.has(domain)) {
        byDomain.set(domain, {
          domain,
          url: `https://${domain}/`,
          name: domain,
          brand: '',
          status: '',
          pic: '',
          notes: '',
        });
      }
      continue;
    }

    if (!entry || typeof entry !== 'object') continue;
    const obj = entry as Record<string, unknown>;
    const rawDomainOrUrl = pickString(obj, ['domain', 'url', 'site_url', 'website', 'host']);
    const domain = normalizeBareDomain(rawDomainOrUrl);
    if (!domain) continue;

    const rawUrl = pickString(obj, ['url', 'site_url', 'website']);
    const normalizedUrl =
      rawUrl && /^https?:\/\//i.test(rawUrl) ? rawUrl : `https://${domain}/`;

    const brand = pickString(obj, ['brand', 'brand_name', 'brandName', 'group', 'group_name']);
    const status = pickString(obj, ['status', 'site_status', 'm5_status']);
    const pic = pickString(obj, ['pic', 'owner', 'assignee', 'staff', 'pic_name']);
    const name = pickString(obj, ['name', 'title', 'label', 'site_name']) || domain;
    const notes = pickString(obj, ['note', 'notes', 'description', 'remark']);

    byDomain.set(domain, {
      domain,
      url: normalizedUrl,
      name,
      brand,
      status,
      pic,
      notes,
    });
  }

  return Array.from(byDomain.values());
}

function interpretBooleanFlag(obj: Record<string, unknown>): boolean | null {
  for (const key of ['exists', 'matched', 'match', 'found', 'inM5', 'in_m5', 'isM5', 'is_m5', 'isInternal', 'is_internal', 'valid', 'ok']) {
    if (typeof obj[key] === 'boolean') return obj[key] as boolean;
  }
  const status = typeof obj.status === 'string' ? obj.status.toLowerCase().trim() : '';
  if (status) {
    if (['found', 'matched', 'match', 'exists', 'internal', 'ok', 'valid', 'true', 'đúng', 'dung'].includes(status)) {
      return true;
    }
    if (['not_found', 'unmatched', 'missing', 'external', 'invalid', 'false', 'sai'].includes(status)) {
      return false;
    }
  }
  return null;
}

export async function checkDomainsInM5(rawDomains: string[]): Promise<Map<string, boolean>> {
  const unique = Array.from(
    new Set(rawDomains.map((d) => normalizeBareDomain(d)).filter(Boolean))
  );
  const resultMap = new Map<string, boolean>();
  if (unique.length === 0) return resultMap;

  const CHUNK_SIZE = 100;
  for (let i = 0; i < unique.length; i += CHUNK_SIZE) {
    const batch = unique.slice(i, i + CHUNK_SIZE);
    const payload = await m5FetchJson('/api/external/m5-check', {
      method: 'POST',
      body: { domains: batch },
    });

    const parsedChunk = new Map<string, boolean>();

    // Shape 1: Array or object containing array of items/strings
    const arr = extractArray(payload);
    if (arr.length > 0) {
      for (const item of arr) {
        if (typeof item === 'string') {
          const d = normalizeBareDomain(item);
          if (d) parsedChunk.set(d, true);
          continue;
        }
        if (item && typeof item === 'object') {
          const obj = item as Record<string, unknown>;
          const d = normalizeBareDomain(
            pickString(obj, ['domain', 'host', 'url', 'input', 'normalizedDomain', 'normalized_domain'])
          );
          if (!d) continue;
          const flag = interpretBooleanFlag(obj);
          parsedChunk.set(d, flag !== null ? flag : true);
        }
      }
    }

    // Shape 2: { matched: [...], unmatched: [...] } or { found: [...], missing: [...] }
    if (payload && typeof payload === 'object' && !Array.isArray(payload)) {
      const obj = payload as Record<string, unknown>;
      for (const matchedKey of ['matched', 'found', 'exists', 'valid', 'inM5', 'internal']) {
        const list = obj[matchedKey];
        if (Array.isArray(list)) {
          for (const entry of list) {
            const d =
              typeof entry === 'string'
                ? normalizeBareDomain(entry)
                : entry && typeof entry === 'object'
                  ? normalizeBareDomain(pickString(entry as Record<string, unknown>, ['domain', 'url', 'host']))
                  : '';
            if (d) parsedChunk.set(d, true);
          }
        }
      }
      for (const missKey of ['unmatched', 'notFound', 'not_found', 'missing', 'external']) {
        const list = obj[missKey];
        if (Array.isArray(list)) {
          for (const entry of list) {
            const d =
              typeof entry === 'string'
                ? normalizeBareDomain(entry)
                : entry && typeof entry === 'object'
                  ? normalizeBareDomain(pickString(entry as Record<string, unknown>, ['domain', 'url', 'host']))
                  : '';
            if (d) parsedChunk.set(d, false);
          }
        }
      }

      // Shape 3: Map/dictionary { map: { "abc.com": true } } or direct { "abc.com": true }
      const dictSource =
        obj.map && typeof obj.map === 'object' && !Array.isArray(obj.map)
          ? (obj.map as Record<string, unknown>)
          : obj.results && typeof obj.results === 'object' && !Array.isArray(obj.results)
            ? (obj.results as Record<string, unknown>)
            : parsedChunk.size === 0
              ? obj
              : null;

      if (dictSource) {
        for (const [key, val] of Object.entries(dictSource)) {
          if (!key.includes('.')) continue;
          const d = normalizeBareDomain(key);
          if (!d) continue;
          if (typeof val === 'boolean') {
            parsedChunk.set(d, val);
          } else if (val && typeof val === 'object') {
            const flag = interpretBooleanFlag(val as Record<string, unknown>);
            if (flag !== null) parsedChunk.set(d, flag);
          }
        }
      }
    }

    // Any queried domain absent from explicit matches defaults to false when API returned a positive response
    for (const d of batch) {
      resultMap.set(d, parsedChunk.get(d) === true);
    }
  }

  return resultMap;
}

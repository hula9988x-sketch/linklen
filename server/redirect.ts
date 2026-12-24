import { assertSafePublicUrl } from './ssrf.ts';

export type RedirectHopKind = 'start' | 'http' | 'meta' | 'js' | 'final' | 'error';

export interface RedirectHop {
  step: number;
  url: string;
  domain: string;
  status: number | null;
  kind: RedirectHopKind;
  location?: string;
  error?: string;
}

export interface RedirectTraceResult {
  startUrl: string;
  finalUrl: string;
  finalDomain: string;
  redirectCount: number;
  hops: RedirectHop[];
  internalCheckStatus: 'pending' | 'internal' | 'external';
  error: string | null;
  checkedAt: string;
}

const MAX_HOPS = 10;
const HOP_TIMEOUT_MS = 7000;
const MAX_HTML_INSPECT_BYTES = 160 * 1024;

function getHostname(urlStr: string): string {
  try {
    return new URL(urlStr).hostname.toLowerCase().replace(/^www\./, '');
  } catch {
    return '';
  }
}

function extractMetaRefreshUrl(html: string, baseUrl: string): string | null {
  const m =
    html.match(
      /<meta[^>]+http-equiv\s*=\s*['"]?refresh['"]?[^>]+content\s*=\s*['"]?\s*\d+\s*;\s*url\s*=\s*['"]?([^'">\s]+)/i
    ) ||
    html.match(
      /<meta[^>]+content\s*=\s*['"]?\s*\d+\s*;\s*url\s*=\s*['"]?([^'">\s]+)[^>]+http-equiv\s*=\s*['"]?refresh['"]?/i
    );
  if (!m || !m[1]) return null;
  try {
    const resolved = new URL(m[1].trim(), baseUrl);
    if (resolved.protocol === 'http:' || resolved.protocol === 'https:') {
      return resolved.toString();
    }
    return null;
  } catch {
    return null;
  }
}

function extractSimpleJsRedirectUrl(html: string, baseUrl: string): string | null {
  // Only inspect short interstitial/redirect pages so normal sites with inline analytics aren't misread
  if (html.length > 48_000) return null;
  const patterns = [
    /(?:window\.|self\.|top\.)?location(?:\.href)?\s*=\s*['"](https?:\/\/[^'"\s<>]+)['"]/i,
    /(?:window\.|self\.|top\.)?location\.replace\(\s*['"](https?:\/\/[^'"\s<>]+)['"]\s*\)/i,
  ];
  for (const re of patterns) {
    const m = html.match(re);
    if (m && m[1]) {
      try {
        const resolved = new URL(m[1].trim(), baseUrl);
        if (resolved.protocol === 'http:' || resolved.protocol === 'https:') {
          return resolved.toString();
        }
      } catch {
        // ignore malformed URL
      }
    }
  }
  return null;
}

// Placeholder hook for future internal domain API integration
export async function checkDomainOwnershipPlaceholder(_finalDomain: string): Promise<'pending' | 'internal' | 'external'> {
  return 'pending';
}

export async function traceRedirects(
  rawUrl: string,
  options?: { maxHops?: number; timeoutMs?: number }
): Promise<RedirectTraceResult> {
  const maxHops = Math.min(15, Math.max(1, options?.maxHops ?? MAX_HOPS));
  const timeoutMs = options?.timeoutMs ?? HOP_TIMEOUT_MS;
  const checkedAt = new Date().toISOString();

  const hops: RedirectHop[] = [];
  const visited = new Set<string>();
  let currentUrl = rawUrl.trim();
  let redirectCount = 0;
  let lastError: string | null = null;

  for (let step = 0; step <= maxHops; step++) {
    let safeUrl: URL;
    try {
      safeUrl = await assertSafePublicUrl(currentUrl);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'URL không hợp lệ hoặc bị chặn';
      lastError = msg;
      hops.push({
        step,
        url: currentUrl,
        domain: getHostname(currentUrl),
        status: null,
        kind: 'error',
        error: msg,
      });
      break;
    }

    const normalized = safeUrl.toString();
    if (visited.has(normalized)) {
      lastError = 'Phát hiện vòng lặp redirect (redirect loop)';
      hops.push({
        step,
        url: normalized,
        domain: getHostname(normalized),
        status: null,
        kind: 'error',
        error: lastError,
      });
      break;
    }
    visited.add(normalized);

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    let response: Response;
    try {
      response = await fetch(normalized, {
        method: 'GET',
        redirect: 'manual',
        signal: controller.signal,
        headers: {
          'User-Agent':
            'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
          Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
          'Accept-Language': 'vi-VN,vi;q=0.9,en-US;q=0.8,en;q=0.7',
        },
      });
    } catch (err) {
      clearTimeout(timer);
      const msg = err instanceof Error
        ? err.message.includes('abort')
          ? `Hết thời gian chờ (${timeoutMs}ms)`
          : err.message
        : String(err);
      lastError = msg;
      hops.push({
        step,
        url: normalized,
        domain: getHostname(normalized),
        status: null,
        kind: 'error',
        error: msg,
      });
      break;
    }

    // 1. HTTP 3xx Redirect
    if (response.status >= 300 && response.status < 400) {
      const loc = response.headers.get('location');
      clearTimeout(timer);
      try {
        await response.body?.cancel();
      } catch {
        // ignore
      }
      if (!loc) {
        hops.push({
          step,
          url: normalized,
          domain: getHostname(normalized),
          status: response.status,
          kind: 'final',
          error: `HTTP ${response.status} không có header Location`,
        });
        lastError = `HTTP ${response.status} thiếu Location`;
        break;
      }

      let nextUrl = '';
      try {
        nextUrl = new URL(loc, normalized).toString();
      } catch {
        lastError = `Location không hợp lệ: ${loc}`;
        hops.push({
          step,
          url: normalized,
          domain: getHostname(normalized),
          status: response.status,
          kind: 'error',
          location: loc,
          error: lastError,
        });
        break;
      }

      hops.push({
        step,
        url: normalized,
        domain: getHostname(normalized),
        status: response.status,
        kind: 'http',
        location: nextUrl,
      });
      redirectCount++;
      currentUrl = nextUrl;
      continue;
    }

    // 2. Inspect short HTML body for meta-refresh or simple JS redirects
    let bodySnippet = '';
    const contentType = (response.headers.get('content-type') || '').toLowerCase();
    try {
      if (contentType.includes('text/html') || contentType === '') {
        const reader = response.body?.getReader();
        if (reader) {
          const decoder = new TextDecoder('utf-8', { fatal: false });
          let total = 0;
          while (total < MAX_HTML_INSPECT_BYTES) {
            const { done, value } = await reader.read();
            if (done) break;
            total += value.byteLength;
            bodySnippet += decoder.decode(value, { stream: true });
          }
          bodySnippet += decoder.decode();
          await reader.cancel().catch(() => {});
        }
      } else {
        await response.body?.cancel().catch(() => {});
      }
    } finally {
      clearTimeout(timer);
    }

    const metaNext = bodySnippet ? extractMetaRefreshUrl(bodySnippet, normalized) : null;
    if (metaNext && metaNext !== normalized && step < maxHops) {
      hops.push({
        step,
        url: normalized,
        domain: getHostname(normalized),
        status: response.status,
        kind: 'meta',
        location: metaNext,
      });
      redirectCount++;
      currentUrl = metaNext;
      continue;
    }

    const jsNext = bodySnippet ? extractSimpleJsRedirectUrl(bodySnippet, normalized) : null;
    if (jsNext && jsNext !== normalized && step < maxHops) {
      hops.push({
        step,
        url: normalized,
        domain: getHostname(normalized),
        status: response.status,
        kind: 'js',
        location: jsNext,
      });
      redirectCount++;
      currentUrl = jsNext;
      continue;
    }

    hops.push({
      step,
      url: normalized,
      domain: getHostname(normalized),
      status: response.status,
      kind: 'final',
    });
    break;
  }

  const lastValidHop =
    [...hops].reverse().find((h) => h.kind === 'final') ||
    [...hops].reverse().find((h) => h.location) ||
    hops[hops.length - 1];
  const finalUrl = lastValidHop?.location && lastValidHop.kind !== 'final' ? lastValidHop.location : lastValidHop?.url || rawUrl;
  const finalDomain = getHostname(finalUrl);
  const internalCheckStatus = await checkDomainOwnershipPlaceholder(finalDomain);

  return {
    startUrl: rawUrl,
    finalUrl,
    finalDomain,
    redirectCount,
    hops,
    internalCheckStatus,
    error: lastError,
    checkedAt,
  };
}

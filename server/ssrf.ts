import dns from 'node:dns/promises';
import net from 'node:net';

const BLOCKED_HOSTNAMES = new Set([
  'localhost',
  'localhost.localdomain',
  'ip6-localhost',
  'ip6-loopback',
  'metadata.google.internal',
  'metadata',
]);

function isPrivateIPv4(ip: string): boolean {
  const parts = ip.split('.').map(Number);
  if (parts.length !== 4 || parts.some((n) => Number.isNaN(n) || n < 0 || n > 255)) {
    return true;
  }
  const [a, b] = parts;
  if (a === 0) return true; // 0.0.0.0/8
  if (a === 10) return true; // 10.0.0.0/8
  if (a === 100 && b >= 64 && b <= 127) return true; // 100.64.0.0/10 CGNAT
  if (a === 127) return true; // 127.0.0.0/8 loopback
  if (a === 169 && b === 254) return true; // 169.254.0.0/16 link-local & metadata
  if (a === 172 && b >= 16 && b <= 31) return true; // 172.16.0.0/12
  if (a === 192 && b === 168) return true; // 192.168.0.0/16
  if (a >= 224) return true; // multicast & reserved
  return false;
}

function isPrivateIPv6(ip: string): boolean {
  const lower = ip.toLowerCase();
  if (lower === '::' || lower === '::1') return true;
  // IPv4-mapped IPv6 e.g. ::ffff:127.0.0.1
  if (lower.startsWith('::ffff:')) {
    const v4 = lower.slice(7);
    if (net.isIPv4(v4)) {
      return isPrivateIPv4(v4);
    }
    return true;
  }
  // fc00::/7 unique local, fe80::/10 link-local, ff00::/8 multicast
  const firstHex = lower.split(':')[0] || '';
  const num = Number.parseInt(firstHex, 16);
  if (!Number.isNaN(num)) {
    if ((num & 0xfe00) === 0xfc00) return true;
    if ((num & 0xffc0) === 0xfe80) return true;
    if ((num & 0xff00) === 0xff00) return true;
  }
  return false;
}

export function isBlockedIp(address: string): boolean {
  const family = net.isIP(address);
  if (family === 4) return isPrivateIPv4(address);
  if (family === 6) return isPrivateIPv6(address);
  return true;
}

export function formatBrowserNetworkError(err: unknown, hostname?: string): string {
  const errObj = err as (Error & { code?: string; cause?: { code?: string; message?: string; errno?: number } }) | null;
  const code = String(errObj?.cause?.code || errObj?.code || '').toUpperCase();
  const rawMsg = `${errObj?.message || String(err || '')} ${errObj?.cause?.message || ''}`.trim();
  const hostSuffix = hostname ? `: ${hostname}` : '';

  if (
    code === 'ENOTFOUND' ||
    code === 'ENODATA' ||
    code === 'ESERVFAIL' ||
    /ENOTFOUND|NXDOMAIN|getaddrinfo/i.test(rawMsg)
  ) {
    return `DNS_PROBE_FINISHED_NXDOMAIN (không tồn tại tên miền${hostSuffix})`;
  }
  if (code === 'EAI_AGAIN' || /EAI_AGAIN/i.test(rawMsg)) {
    return `ERR_NAME_NOT_RESOLVED (lỗi phân giải DNS tạm thời${hostSuffix})`;
  }
  if (
    errObj?.name === 'AbortError' ||
    code === 'ETIMEDOUT' ||
    code === 'UND_ERR_CONNECT_TIMEOUT' ||
    code === 'UND_ERR_HEADERS_TIMEOUT' ||
    code === 'UND_ERR_BODY_TIMEOUT' ||
    /\babort|timeout|timed out\b/i.test(rawMsg)
  ) {
    return `ERR_CONNECTION_TIMED_OUT (hết thời gian chờ kết nối${hostSuffix})`;
  }
  if (code === 'ECONNREFUSED' || /ECONNREFUSED/i.test(rawMsg)) {
    return `ERR_CONNECTION_REFUSED (máy chủ từ chối kết nối${hostSuffix})`;
  }
  if (
    code === 'ECONNRESET' ||
    code === 'EPIPE' ||
    code === 'UND_ERR_SOCKET' ||
    /ECONNRESET|socket hang up/i.test(rawMsg)
  ) {
    return `ERR_CONNECTION_RESET (kết nối bị đóng đột ngột${hostSuffix})`;
  }
  if (code === 'CERT_HAS_EXPIRED' || /CERT_HAS_EXPIRED|certificate has expired/i.test(rawMsg)) {
    return `ERR_CERT_DATE_INVALID (chứng chỉ SSL hết hạn${hostSuffix})`;
  }
  if (
    code === 'DEPTH_ZERO_SELF_SIGNED_CERT' ||
    code === 'SELF_SIGNED_CERT_IN_CHAIN' ||
    code === 'UNABLE_TO_VERIFY_LEAF_SIGNATURE' ||
    code === 'UNABLE_TO_GET_ISSUER_CERT_LOCALLY' ||
    /self[- ]signed|unable to verify/i.test(rawMsg)
  ) {
    return `ERR_CERT_AUTHORITY_INVALID (chứng chỉ SSL không hợp lệ${hostSuffix})`;
  }
  if (code === 'ERR_TLS_CERT_ALTNAME_INVALID' || /altnames?|hostname\/IP does not match/i.test(rawMsg)) {
    return `ERR_CERT_COMMON_NAME_INVALID (chứng chỉ SSL không khớp tên miền${hostSuffix})`;
  }
  if (code.startsWith('ERR_SSL_') || /\bssl\b|\btls\b/i.test(rawMsg)) {
    return `ERR_SSL_PROTOCOL_ERROR (lỗi giao thức SSL/TLS${hostSuffix})`;
  }
  if (code === 'ENETUNREACH' || code === 'EHOSTUNREACH' || code === 'EADDRNOTAVAIL') {
    return `ERR_ADDRESS_UNREACHABLE (không thể định tuyến tới máy chủ${hostSuffix})`;
  }
  if (/too many redirects|chuyển hướng quá nhiều/i.test(rawMsg)) {
    return `ERR_TOO_MANY_REDIRECTS (chuyển hướng quá nhiều lần${hostSuffix})`;
  }
  if (/empty response|UND_ERR_RESPONSE_STATUS_CODE/i.test(rawMsg)) {
    return `ERR_EMPTY_RESPONSE (máy chủ không phản hồi dữ liệu${hostSuffix})`;
  }
  return `ERR_CONNECTION_FAILED (${rawMsg.slice(0, 140)})`;
}

export async function assertSafePublicUrl(rawUrl: string): Promise<URL> {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new Error('URL không hợp lệ');
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error('Chỉ cho phép URL http:// hoặc https://');
  }
  if (parsed.username || parsed.password) {
    throw new Error('URL không được chứa thông tin xác thực');
  }

  const hostname = parsed.hostname.toLowerCase();
  if (
    !hostname ||
    BLOCKED_HOSTNAMES.has(hostname) ||
    hostname.endsWith('.local') ||
    hostname.endsWith('.internal')
  ) {
    throw new Error('Không thể truy cập địa chỉ mạng nội bộ');
  }

  // If IP literal, validate directly
  if (net.isIP(hostname) !== 0) {
    if (isBlockedIp(hostname)) {
      throw new Error('Không thể truy cập địa chỉ IP nội bộ hoặc loopback');
    }
    return parsed;
  }

  // Resolve DNS and check every returned address
  let records: Array<{ address: string; family: number }>;
  try {
    records = await dns.lookup(hostname, { all: true, verbatim: true });
  } catch (err) {
    throw new Error(formatBrowserNetworkError(err, hostname));
  }

  if (!records || records.length === 0) {
    throw new Error(`DNS_PROBE_FINISHED_NXDOMAIN (không tìm thấy địa chỉ IP: ${hostname})`);
  }

  for (const rec of records) {
    if (isBlockedIp(rec.address)) {
      throw new Error(`Tên miền ${hostname} trỏ về địa chỉ IP bị chặn`);
    }
  }

  return parsed;
}

export interface FetchPageResult {
  finalUrl: string;
  httpStatus: number;
  contentType: string;
  html: string;
  blockedByChallenge: boolean;
}

const MAX_BYTES = 3 * 1024 * 1024; // 3 MB limit
const MAX_REDIRECTS = 5;
const REQUEST_TIMEOUT_MS = 12000;

function looksLikeBotChallenge(status: number, html: string, headers: Headers): boolean {
  const server = (headers.get('server') || '').toLowerCase();
  const cfMitigated = (headers.get('cf-mitigated') || '').toLowerCase();
  if (cfMitigated.includes('challenge')) return true;
  if (status === 403 || status === 503 || status === 429) {
    return true;
  }
  const sample = html.slice(0, 6000).toLowerCase();
  if (
    sample.includes('just a moment...') ||
    sample.includes('cf-browser-verification') ||
    sample.includes('challenge-platform') ||
    sample.includes('attention required! | cloudflare') ||
    sample.includes('enable javascript and cookies to continue') ||
    (server.includes('cloudflare') && sample.includes('_cf_chl_opt'))
  ) {
    return true;
  }
  return false;
}

export interface FetchTextOptions {
  timeoutMs?: number;
  maxBytes?: number;
  accept?: string;
  referer?: string;
}

export async function fetchPublicText(
  rawUrl: string,
  options?: FetchTextOptions
): Promise<{ finalUrl: string; httpStatus: number; contentType: string; text: string; headers: Headers }> {
  const timeoutMs = options?.timeoutMs ?? 8000;
  const maxBytes = options?.maxBytes ?? 1 * 1024 * 1024;
  let currentUrl = rawUrl;

  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    const safeUrl = await assertSafePublicUrl(currentUrl);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);

    let response: Response;
    try {
      const headers: Record<string, string> = {
        'User-Agent':
          'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
        Accept: options?.accept ?? '*/*',
        'Accept-Language': 'vi-VN,vi;q=0.9,en-US;q=0.8,en;q=0.7',
      };
      if (options?.referer) {
        headers.Referer = options.referer;
      }
      response = await fetch(safeUrl.toString(), {
        method: 'GET',
        redirect: 'manual',
        signal: controller.signal,
        headers,
      });
    } catch (err) {
      clearTimeout(timer);
      throw new Error(formatBrowserNetworkError(err, safeUrl.hostname));
    }

    if (response.status >= 300 && response.status < 400) {
      clearTimeout(timer);
      const location = response.headers.get('location');
      if (!location) {
        throw new Error(`Mã chuyển hướng ${response.status} không có URL đích`);
      }
      currentUrl = new URL(location, safeUrl.toString()).toString();
      continue;
    }

    try {
      const contentType = response.headers.get('content-type') || '';
      const reader = response.body?.getReader();
      let text = '';
      if (reader) {
        const decoder = new TextDecoder('utf-8', { fatal: false });
        let total = 0;
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          total += value.byteLength;
          if (total > maxBytes) {
            await reader.cancel();
            break;
          }
          text += decoder.decode(value, { stream: true });
        }
        text += decoder.decode();
      } else {
        text = (await response.text()).slice(0, maxBytes);
      }

      return {
        finalUrl: safeUrl.toString(),
        httpStatus: response.status,
        contentType,
        text,
        headers: response.headers,
      };
    } finally {
      clearTimeout(timer);
    }
  }

  throw new Error('ERR_TOO_MANY_REDIRECTS (chuyển hướng quá nhiều lần, vượt quá 5 bước)');
}

export async function fetchPublicHtml(rawUrl: string): Promise<FetchPageResult> {
  const res = await fetchPublicText(rawUrl, {
    timeoutMs: REQUEST_TIMEOUT_MS,
    maxBytes: MAX_BYTES,
    accept:
      'text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,*/*;q=0.8',
  });
  const blocked = looksLikeBotChallenge(res.httpStatus, res.text, res.headers);
  return {
    finalUrl: res.finalUrl,
    httpStatus: res.httpStatus,
    contentType: res.contentType,
    html: res.text,
    blockedByChallenge: blocked,
  };
}

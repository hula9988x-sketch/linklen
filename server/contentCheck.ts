import * as cheerio from 'cheerio';
import { checkSiteContentWithAiPool, getAiPoolStatus } from './ai.ts';
import type { CrawlStatus } from './db.ts';
import { fetchPublicHtml } from './ssrf.ts';

export type PrecheckMode = 'auto' | 'ai' | 'local';

export interface SitePrecheckOutcome {
  crawlStatus: Exclude<CrawlStatus, 'pending'>;
  reason: string;
  method: 'ai' | 'local' | 'network';
  httpStatus: number | null;
  providerUsed?: string;
}

const PARKED_OR_ERROR_PATTERNS: Array<{ re: RegExp; label: string }> = [
  { re: /\b(domain (is )?for sale|buy this domain|purchase this domain|acquire this domain|inquire about this domain)\b/i, label: 'Trang rao bán tên miền' },
  { re: /\b(this domain is parked|domain parked|parked free|parkingcrew|sedoparking|bodis|hugedomains|dan\.com|afternic|godaddy\.com\/domainsearch)\b/i, label: 'Tên miền đang đỗ (parked)' },
  { re: /\b(account (has been )?suspended|this account has been suspended|cgi-sys\/suspendedpage)\b/i, label: 'Hosting bị tạm ngưng (suspended)' },
  { re: /\b(welcome to nginx!?|apache2 (ubuntu|debian) default page|iis windows server|test page for the nginx|it works!)\b/i, label: 'Trang mặc định của server' },
  { re: /\b(index of \/|directory listing for)\b/i, label: 'Thư mục trống (Index of /)' },
  { re: /\b(coming soon|under construction|website is under maintenance|site is undergoing maintenance|be right back)\b/i, label: 'Trang đang xây dựng / bảo trì' },
  { re: /\b(domain (has )?expired|this domain has expired|renewal required)\b/i, label: 'Tên miền đã hết hạn' },
  { re: /(tên miền.*(hết hạn|rao bán|đang bán|chưa được kích hoạt)|website.*(đang bảo trì|đang xây dựng|tạm ngưng|bị khóa)|không tìm thấy trang)/i, label: 'Trang bảo trì / hết hạn / không tìm thấy' },
  { re: /\b(404 not found|page not found|403 forbidden|502 bad gateway|503 service unavailable|error 1016|error 1000|origin dns error)\b/i, label: 'Trang báo lỗi HTTP / DNS' },
];

const ERROR_TITLE_RE = /\b(404|403|500|502|503|not found|forbidden|bad gateway|suspended|expired|parked|domain for sale|coming soon|under construction|welcome to nginx|default page)\b/i;

function analyzeLocally(params: {
  httpStatus: number;
  pageTitle: string;
  bodyText: string;
  linksCount: number;
  imagesCount: number;
  hasNextOrSpaData: boolean;
  metaDescription: string;
}): {
  decision: 'ready' | 'not_ready' | 'ambiguous';
  reason: string;
} {
  const { httpStatus, pageTitle, bodyText, linksCount, imagesCount, hasNextOrSpaData, metaDescription } = params;
  const textLength = bodyText.length;
  const sample = `${pageTitle} ${metaDescription} ${bodyText.slice(0, 1200)}`;

  if (httpStatus >= 400) {
    return {
      decision: 'not_ready',
      reason: `Máy chủ trả lỗi HTTP ${httpStatus}`,
    };
  }

  for (const pat of PARKED_OR_ERROR_PATTERNS) {
    if (pat.re.test(sample) && textLength < 1200) {
      return {
        decision: 'not_ready',
        reason: `${pat.label} (HTTP ${httpStatus}, ${textLength} ký tự)`,
      };
    }
  }

  if (ERROR_TITLE_RE.test(pageTitle) && textLength < 500 && linksCount < 8) {
    return {
      decision: 'not_ready',
      reason: `Tiêu đề trang lỗi/trống: "${pageTitle.slice(0, 60)}"`,
    };
  }

  // Clearly empty / blank page
  if (textLength < 40 && linksCount < 2 && imagesCount < 1 && !hasNextOrSpaData) {
    return {
      decision: 'not_ready',
      reason: `Trang gần như trống (${textLength} ký tự, ${linksCount} link, ${imagesCount} ảnh)`,
    };
  }

  // Very rich content -> definitely ready without spending any AI call
  if (textLength >= 350 && linksCount >= 5) {
    return {
      decision: 'ready',
      reason: `Có nội dung rõ ràng (${textLength} ký tự, ${linksCount} link, ${imagesCount} ảnh)`,
    };
  }

  // SPA / Next.js app with proper title or metadata
  if (hasNextOrSpaData && (pageTitle.length >= 4 || metaDescription.length >= 15)) {
    return {
      decision: 'ready',
      reason: `Website SPA/SSR hoạt động (${pageTitle ? `"${pageTitle.slice(0, 45)}"` : 'có metadata'})`,
    };
  }

  // Decent text or multiple banners/images & links
  if (textLength >= 180 && (linksCount >= 3 || imagesCount >= 2)) {
    return {
      decision: 'ready',
      reason: `Có nội dung cơ bản (${textLength} ký tự, ${linksCount} link, ${imagesCount} ảnh)`,
    };
  }

  // Ambiguous short page -> let free AI decide if available
  if (textLength < 100 && linksCount < 3 && !hasNextOrSpaData) {
    return {
      decision: 'not_ready',
      reason: `Nội dung quá ít để crawl (${textLength} ký tự, ${linksCount} link)`,
    };
  }

  return {
    decision: 'ambiguous',
    reason: `Trang ngắn (${textLength} ký tự, ${linksCount} link, ${imagesCount} ảnh)`,
  };
}

export async function precheckSiteContent(
  url: string,
  mode: PrecheckMode = 'auto'
): Promise<SitePrecheckOutcome> {
  let fetched;
  try {
    fetched = await fetchPublicHtml(url);
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'lỗi kết nối';
    const reason = /^(DNS_|ERR_)/.test(msg) ? msg : `Không truy cập được: ${msg}`;
    return {
      crawlStatus: 'not_ready',
      reason: reason.slice(0, 220),
      method: 'network',
      httpStatus: null,
    };
  }

  if (fetched.blockedByChallenge) {
    return {
      crawlStatus: 'not_ready',
      reason: `Bị chặn Cloudflare/WAF (HTTP ${fetched.httpStatus}) — xác nhận thủ công nếu cần`,
      method: 'network',
      httpStatus: fetched.httpStatus,
    };
  }

  const $ = cheerio.load(fetched.html);
  const pageTitle = $('title').first().text().replace(/\s+/g, ' ').trim();
  const metaDescription = ($('meta[name="description"]').attr('content') || '').replace(/\s+/g, ' ').trim();
  const linksCount = $('a[href]').length;
  const imagesCount = $('img').length;
  const hasNextOrSpaData = /__next_f|__NEXT_DATA__|id="root"|id="app"/i.test(fetched.html);
  $('script, style, noscript, svg').remove();
  const bodyText = $('body').text().replace(/\s+/g, ' ').trim();

  const local = analyzeLocally({
    httpStatus: fetched.httpStatus,
    pageTitle,
    bodyText,
    linksCount,
    imagesCount,
    hasNextOrSpaData,
    metaDescription,
  });

  const hasAiPool = getAiPoolStatus().totalConfiguredKeys > 0;
  const shouldCallAi =
    hasAiPool &&
    (mode === 'ai' || (mode === 'auto' && local.decision === 'ambiguous'));

  if (shouldCallAi) {
    const aiRes = await checkSiteContentWithAiPool({
      url: fetched.finalUrl,
      httpStatus: fetched.httpStatus,
      pageTitle,
      textSnippet: bodyText.slice(0, 900),
      textLength: bodyText.length,
      linksCount,
      imagesCount,
      hasNextOrSpaData,
      // Prefer free-tier Groq first to keep cost at $0 and latency low
      strategy: 'groq_first',
    });

    if (aiRes.ok) {
      return {
        crawlStatus: aiRes.hasContent ? 'ready' : 'not_ready',
        reason: aiRes.reason,
        method: 'ai',
        httpStatus: fetched.httpStatus,
        providerUsed: aiRes.providerUsed,
      };
    }
  }

  // Zero-cost local fallback (always works even without AI keys or when rate-limited)
  if (local.decision === 'ambiguous') {
    const fallbackReady = bodyText.length >= 120 || linksCount >= 4 || (imagesCount >= 2 && pageTitle.length >= 3);
    return {
      crawlStatus: fallbackReady ? 'ready' : 'not_ready',
      reason: fallbackReady
        ? `${local.reason} — ước lượng có nội dung (kiểm tra thủ công nếu cần)`
        : `${local.reason} — nội dung ít (kiểm tra thủ công nếu cần)`,
      method: 'local',
      httpStatus: fetched.httpStatus,
    };
  }

  return {
    crawlStatus: local.decision,
    reason: local.reason,
    method: 'local',
    httpStatus: fetched.httpStatus,
  };
}

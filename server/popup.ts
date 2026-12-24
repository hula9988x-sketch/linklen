import * as cheerio from 'cheerio';
import type { Element } from 'domhandler';
import {
  detectPopupsWithAiPool,
  type AiProvider,
  type AiStrategy,
  type PopupCandidateSummary,
  type PopupDecision,
} from './ai.ts';

export interface PopupCleanupResult {
  cleanedHtml: string;
  dismissedCount: number;
  keptAdPopups: number;
  jsGatesDetected: string[];
  usedAi: boolean;
  aiProvider?: AiProvider;
  aiModel?: string;
  popupReport: Array<{ label: string; action: 'dismiss' | 'keep_ad'; reason: string }>;
  popupNote: string | null;
}

const POPUP_HINT_RE =
  /(?:^|[-_\s])(popup|modal|overlay|age[-_]?gate|verify[-_]?age|adult[-_]?gate|disclaimer|cookie|consent|interstitial|lightbox|welcome[-_]?modal|notice[-_]?popup|splash|dialog|backdrop)(?:$|[-_\s])/i;

const DISMISS_TEXT_RE =
  /(18\+|trên 18|đủ 18|xác nhận tuổi|tôi đồng ý|đồng ý|tiếp tục|bỏ qua|đóng lại|chấp nhận cookie|privacy|cookie|điều khoản|cảnh báo nội dung|over 18|enter site|i agree|accept all|continue|dismiss|close)/i;

const AD_BRAND_RE =
  /(khuyến mãi|đăng ký|nạp đầu|nhà cái|casino|thưởng|giftcode|cược|slot|bắn cá|nổ hũ|tải app nhận|vip|adlink|clickqc|adslink|banner)/i;

const MAX_OVERLAY_CANDIDATES = 8;

function cleanText(raw: string | undefined, maxLen = 220): string {
  return (raw || '').replace(/\s+/g, ' ').trim().slice(0, maxLen);
}

function getHostname(urlStr: string): string {
  try {
    return new URL(urlStr).hostname.toLowerCase().replace(/^www\./, '');
  } catch {
    return '';
  }
}

function isFixedFullOverlay(style: string, cls: string): boolean {
  const s = style.toLowerCase();
  const c = cls.toLowerCase();
  const isFixed =
    /position\s*:\s*fixed/.test(s) || /\bfixed\b/.test(c);
  if (!isFixed) return false;
  const highZ =
    /z-index\s*:\s*(\d+)/.test(s)
      ? Number(s.match(/z-index\s*:\s*(\d+)/)?.[1] || 0) >= 40
      : /\bz-(?:50|\[(?:[5-9]\d|\d{3,})\])\b/.test(c);
  const fullScreen =
    /inset\s*:\s*0/.test(s) ||
    /\binset-0\b/.test(c) ||
    (/\btop-0\b/.test(c) && /\bleft-0\b/.test(c) && (/\bw-full\b|\bw-screen\b/.test(c)));
  return highZ && fullScreen;
}

function detectJsGates(html: string): string[] {
  const gates = new Set<string>();
  if (/AgeGateLink|age[-_]?gate/i.test(html)) {
    gates.add('Cổng xác nhận 18+ (Age Gate)');
  }
  if (/cookie[-_]?consent|OneTrust|CookieYes|qc-cmp/i.test(html)) {
    gates.add('Cookie Consent');
  }
  return Array.from(gates);
}

function fallbackPopupDecision(item: PopupCandidateSummary): PopupDecision {
  const textCombined = `${item.idAttr} ${item.classAttr} ${item.buttons.join(' ')} ${item.textSnippet}`;
  if (item.hasAdSignals || (item.externalLinks > 0 && item.imageCount > 0 && AD_BRAND_RE.test(textCombined))) {
    return {
      id: item.id,
      action: 'keep_ad',
      label: 'Popup quảng cáo',
      reason: 'Chứa ảnh và liên kết quảng cáo bên ngoài, giữ lại để kiểm toán.',
    };
  }
  if (
    item.externalLinks === 0 &&
    (item.role === 'dialog' || /age[-_]?gate|cookie|consent|disclaimer/i.test(textCombined)) &&
    DISMISS_TEXT_RE.test(textCombined)
  ) {
    return {
      id: item.id,
      action: 'dismiss',
      label: /18\+|age/i.test(textCombined)
        ? 'Popup xác nhận 18+'
        : /cookie|consent/i.test(textCombined)
          ? 'Popup cookie'
          : 'Popup thông báo đầu trang',
      reason: 'Nhận diện tự động là popup chắn nội dung không chứa banner QC.',
    };
  }
  return {
    id: item.id,
    action: 'ignore',
    label: 'Thành phần thường',
    reason: 'Không đủ tín hiệu là popup chắn màn hình.',
  };
}

export async function dismissFirstVisitPopups(params: {
  html: string;
  pageUrl: string;
  aiStrategy: AiStrategy;
  allowAi?: boolean;
}): Promise<PopupCleanupResult> {
  const $ = cheerio.load(params.html);
  const siteDomain = getHostname(params.pageUrl);
  const totalLinksOnPage = Math.max(1, $('a[href]').length);
  const jsGatesDetected = detectJsGates(params.html);

  const matchedElements: Element[] = [];
  const matchedSet = new Set<Element>();

  const candidateSelector =
    '[role="dialog"], [aria-modal="true"], dialog[open], [class*="popup" i], [id*="popup" i], [class*="modal" i], [id*="modal" i], [class*="age-gate" i], [id*="age-gate" i], [class*="agegate" i], [id*="agegate" i], [class*="interstitial" i], [class*="disclaimer" i], [id*="cookie" i], [class*="cookie" i], [class*="consent" i], [class*="overlay" i], [style*="position:fixed" i], [style*="position: fixed" i], .fixed.inset-0';

  $(candidateSelector).each((_, el) => {
    if (matchedElements.length >= MAX_OVERLAY_CANDIDATES * 3) return;
    const tag = (el.tagName || '').toLowerCase();
    if (tag === 'html' || tag === 'body' || tag === 'head' || tag === 'script' || tag === 'style' || tag === 'a' || tag === 'img') {
      return;
    }

    const $el = $(el);
    // Never remove main page chrome or wrappers that hold most of the site's content
    if ($el.find('main, header, footer').length > 0 && tag !== 'dialog' && $el.attr('role') !== 'dialog') {
      return;
    }
    const linksInside = $el.find('a[href]').length;
    if (linksInside > Math.max(12, totalLinksOnPage * 0.45)) {
      return;
    }

    const idAttr = $el.attr('id') || '';
    const classAttr = $el.attr('class') || '';
    const styleAttr = $el.attr('style') || '';
    const roleAttr = ($el.attr('role') || '').toLowerCase();
    const ariaModal = ($el.attr('aria-modal') || '').toLowerCase();

    const isSemanticDialog = roleAttr === 'dialog' || ariaModal === 'true' || tag === 'dialog';
    const hasHint = POPUP_HINT_RE.test(`${idAttr} ${classAttr}`);
    const isFixedOverlay = isFixedFullOverlay(styleAttr, classAttr);

    if (!isSemanticDialog && !hasHint && !isFixedOverlay) return;

    // Skip empty decorative gradient overlays
    const text = cleanText($el.text(), 240);
    const imgCount = $el.find('img').length;
    const buttonCount = $el.find('button, [role="button"], input[type="button"], input[type="submit"]').length;
    if (!text && imgCount === 0 && buttonCount === 0 && linksInside === 0) return;

    // Avoid picking nested children when an outer overlay already matches
    let p = el.parent;
    while (p && p.type === 'tag') {
      if (matchedSet.has(p as Element)) return;
      p = p.parent;
    }

    // Avoid picking pure inline balloon/catfish banner slots as non-ad popups
    if (/catfish|balloon/i.test(`${idAttr} ${classAttr}`) || $el.find('[data-banner-slot]').length > 0) {
      return;
    }

    matchedSet.add(el);
    matchedElements.push(el);
  });

  if (matchedElements.length === 0) {
    const popupNote =
      jsGatesDetected.length > 0
        ? `Phát hiện ${jsGatesDetected.join(', ')} chạy phía trình duyệt — đã tự động bỏ qua khi tải HTML & giải mã banner.`
        : null;
    return {
      cleanedHtml: params.html,
      dismissedCount: 0,
      keptAdPopups: 0,
      jsGatesDetected,
      usedAi: false,
      popupReport: [],
      popupNote,
    };
  }

  const selected = matchedElements.slice(0, MAX_OVERLAY_CANDIDATES);
  const summaries: PopupCandidateSummary[] = selected.map((el, idx) => {
    const $el = $(el);
    const buttons: string[] = [];
    $el.find('button, [role="button"], a').each((__, b) => {
      if (buttons.length >= 6) return;
      const t = cleanText($(b).text(), 40);
      if (t) buttons.push(t);
    });

    let externalLinks = 0;
    $el.find('a[href]').each((__, a) => {
      const href = $(a).attr('href') || '';
      if (!/^https?:\/\//i.test(href)) return;
      const host = getHostname(href);
      if (host && siteDomain && host !== siteDomain && !host.endsWith(`.${siteDomain}`)) {
        externalLinks++;
      }
    });

    const imageCount = $el.find('img').length;
    const textSnippet = cleanText($el.text(), 220);
    const idAttr = cleanText($el.attr('id'), 60);
    const classAttr = cleanText($el.attr('class'), 100);
    const role = ($el.attr('role') || '').toLowerCase();
    const hasAdSignals =
      externalLinks > 0 && imageCount > 0 && AD_BRAND_RE.test(`${idAttr} ${classAttr} ${textSnippet}`);

    return {
      id: `p${idx + 1}`,
      tag: (el.tagName || 'div').toLowerCase(),
      idAttr,
      classAttr,
      role,
      buttons,
      textSnippet,
      externalLinks,
      imageCount,
      hasAdSignals,
    };
  });

  let decisions: PopupDecision[] = [];
  let usedAi = false;
  let aiProvider: AiProvider | undefined;
  let aiModel: string | undefined;

  if (params.allowAi !== false) {
    try {
      const aiRes = await detectPopupsWithAiPool({
        sourceUrl: params.pageUrl,
        candidates: summaries,
        strategy: params.aiStrategy,
      });
      decisions = aiRes.decisions;
      usedAi = true;
      aiProvider = aiRes.providerUsed;
      aiModel = aiRes.modelUsed;
    } catch {
      decisions = summaries.map(fallbackPopupDecision);
    }
  } else {
    decisions = summaries.map(fallbackPopupDecision);
  }

  const decisionMap = new Map(decisions.map((d) => [d.id, d]));
  let dismissedCount = 0;
  let keptAdPopups = 0;
  const popupReport: Array<{ label: string; action: 'dismiss' | 'keep_ad'; reason: string }> = [];

  selected.forEach((el, idx) => {
    const id = `p${idx + 1}`;
    const d = decisionMap.get(id) ?? fallbackPopupDecision(summaries[idx]);
    if (d.action === 'dismiss') {
      $(el).remove();
      dismissedCount++;
      popupReport.push({ label: d.label, action: 'dismiss', reason: d.reason });
    } else if (d.action === 'keep_ad') {
      $(el).attr('data-linklens-popup-ad', '1');
      keptAdPopups++;
      popupReport.push({ label: d.label, action: 'keep_ad', reason: d.reason });
    }
  });

  const parts: string[] = [];
  if (dismissedCount > 0) {
    parts.push(
      `Đã tắt ${dismissedCount} popup đầu trang${usedAi ? ` (AI ${aiProvider?.toUpperCase()})` : ''}`
    );
  }
  if (keptAdPopups > 0) {
    parts.push(`giữ lại ${keptAdPopups} popup QC`);
  }
  if (dismissedCount === 0 && keptAdPopups === 0 && jsGatesDetected.length > 0) {
    parts.push(`đã bỏ qua ${jsGatesDetected.join(', ')} phía trình duyệt`);
  }

  return {
    cleanedHtml: dismissedCount > 0 || keptAdPopups > 0 ? $.html() : params.html,
    dismissedCount,
    keptAdPopups,
    jsGatesDetected,
    usedAi,
    aiProvider,
    aiModel,
    popupReport,
    popupNote: parts.length > 0 ? parts.join(', ') + '.' : null,
  };
}

import * as cheerio from 'cheerio';
import type { Element } from 'domhandler';
import type { LinkType, PlacementType } from './db.ts';

export interface CandidateLink {
  id: string;
  source_kind: 'anchor_image' | 'anchor_text' | 'iframe';
  target_url: string;
  target_domain: string;
  anchor_text: string;
  image_url: string | null;
  image_alt: string;
  image_size: string | null;
  rel_attr: string;
  target_attr: string;
  link_type: LinkType;
  is_external: boolean;
  placement_hint: PlacementType;
  context_hint: string;
  is_redirect_path: boolean;
}

export interface PageExtractionResult {
  pageTitle: string;
  metaDescription: string;
  totalAnchors: number;
  totalImages: number;
  candidates: CandidateLink[];
}

const SKIP_PROTOCOLS = /^(javascript:|mailto:|tel:|data:|vbscript:|#)/i;
const REDIRECT_PATH_REGEX = /\/(go|out|redirect|link|click|visit|ref|aff|jump|r|ads|banner)(\/|$|\?)/i;
const AD_KEYWORD_REGEX =
  /(banner|adv|ads|ad-|_ad|qc|quang-cao|quangcao|sponsor|partner|doitac|catfish|floating|popup|modal|sticky|sidebar|widget|promo|bet|nhacai|nha-cai|casino|gamebai|khuyenmai|khuyen-mai|giftcode|dangky|dang-ky)/i;
const STATIC_ASSET_EXT = /\.(css|js|ico|woff2?|ttf|eot|json|xml)(\?|$)/i;
const SOCIAL_DOMAINS = new Set([
  'facebook.com',
  'fb.com',
  'twitter.com',
  'x.com',
  'instagram.com',
  'youtube.com',
  'tiktok.com',
  'zalo.me',
  't.me',
  'telegram.me',
  'pinterest.com',
  'linkedin.com',
  'dmca.com',
  'googletagmanager.com',
  'google.com',
  'fonts.googleapis.com',
  'w3.org',
]);

function cleanText(text: string | undefined, maxLen = 180): string {
  return (text || '').replace(/\s+/g, ' ').trim().slice(0, maxLen);
}

function getHostname(urlStr: string): string {
  try {
    return new URL(urlStr).hostname.toLowerCase().replace(/^www\./, '');
  } catch {
    return '';
  }
}

function resolveHttpUrl(raw: string | undefined, baseUrl: string): string | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (!trimmed || SKIP_PROTOCOLS.test(trimmed)) return null;
  try {
    const resolved = new URL(trimmed, baseUrl);
    if (resolved.protocol !== 'http:' && resolved.protocol !== 'https:') return null;
    if (STATIC_ASSET_EXT.test(resolved.pathname)) return null;
    return resolved.toString();
  } catch {
    return null;
  }
}

function parseLinkType(relAttr: string): LinkType {
  const tokens = relAttr.toLowerCase().split(/\s+/).filter(Boolean);
  if (tokens.includes('sponsored')) return 'sponsored';
  if (tokens.includes('ugc')) return 'ugc';
  if (tokens.includes('nofollow')) return 'nofollow';
  return 'dofollow';
}

function extractImageUrl($img: cheerio.Cheerio<Element>, baseUrl: string): string | null {
  const candidates = [
    $img.attr('src'),
    $img.attr('data-src'),
    $img.attr('data-lazy-src'),
    $img.attr('data-original'),
    $img.attr('data-url'),
  ];
  for (const c of candidates) {
    if (c && !c.startsWith('data:')) {
      const resolved = resolveHttpUrl(c, baseUrl);
      if (resolved) return resolved;
    }
  }
  const srcset = $img.attr('srcset') || $img.attr('data-srcset');
  if (srcset) {
    const first = srcset.split(',')[0]?.trim().split(/\s+/)[0];
    const resolved = resolveHttpUrl(first, baseUrl);
    if (resolved) return resolved;
  }
  return null;
}

function extractBackgroundImageUrl(style: string | undefined, baseUrl: string): string | null {
  if (!style) return null;
  const match = style.match(/background-image\s*:\s*url\(\s*['"]?([^'")]+)['"]?\s*\)/i);
  if (!match) return null;
  return resolveHttpUrl(match[1], baseUrl);
}

function inferPlacement($: cheerio.CheerioAPI, el: Element): {
  placement: PlacementType;
  contextHint: string;
} {
  let current: Element | null = el;
  const traits: string[] = [];
  let depth = 0;

  while (current && depth < 6) {
    const tag = (current.tagName || '').toLowerCase();
    const id = $(current).attr('id') || '';
    const cls = $(current).attr('class') || '';
    const style = ($(current).attr('style') || '').toLowerCase();
    const combined = `${tag} ${id} ${cls}`.toLowerCase();

    if (id) traits.push(`#${id.slice(0, 32)}`);
    if (cls) {
      const firstClasses = cls.trim().split(/\s+/).slice(0, 3).join('.');
      if (firstClasses) traits.push(`.${firstClasses.slice(0, 48)}`);
    }

    if (/catfish|bottom-ad|ad-bottom|sticky-bottom/.test(combined)) {
      return { placement: 'catfish', contextHint: traits.slice(0, 3).join(' ') };
    }
    if (/popup|modal|lightbox|interstitial/.test(combined)) {
      return { placement: 'popup', contextHint: traits.slice(0, 3).join(' ') };
    }
    if (
      /float|sticky|fixed/.test(combined) ||
      style.includes('position:fixed') ||
      style.includes('position: fixed')
    ) {
      if (style.includes('bottom') || /bottom|catfish/.test(combined)) {
        return { placement: 'catfish', contextHint: traits.slice(0, 3).join(' ') };
      }
      return { placement: 'floating_side', contextHint: traits.slice(0, 3).join(' ') };
    }
    if (tag === 'header' || /header|top-bar|topbar|masthead/.test(combined)) {
      return { placement: 'header', contextHint: traits.slice(0, 3).join(' ') };
    }
    if (tag === 'footer' || /footer|colophon|copyright/.test(combined)) {
      return { placement: 'footer', contextHint: traits.slice(0, 3).join(' ') };
    }
    if (tag === 'aside' || /sidebar|widget-area|side-col/.test(combined)) {
      return { placement: 'sidebar', contextHint: traits.slice(0, 3).join(' ') };
    }
    if (tag === 'nav' || /\bmenu\b|navbar|navigation/.test(combined)) {
      return { placement: 'menu', contextHint: traits.slice(0, 3).join(' ') };
    }
    if (tag === 'article' || tag === 'main' || /content|entry|post-body/.test(combined)) {
      return { placement: 'in_content', contextHint: traits.slice(0, 3).join(' ') };
    }

    current = current.parent && current.parent.type === 'tag' ? (current.parent as Element) : null;
    depth++;
  }

  return { placement: 'unknown', contextHint: traits.slice(0, 3).join(' ') };
}

function getSizeString($el: cheerio.Cheerio<Element>): string | null {
  const w = $el.attr('width');
  const h = $el.attr('height');
  if (w && h && /^\d+/.test(w) && /^\d+/.test(h)) {
    return `${w.replace(/px$/i, '')}×${h.replace(/px$/i, '')}`;
  }
  const style = $el.attr('style') || '';
  const mw = style.match(/width\s*:\s*(\d+)px/i);
  const mh = style.match(/height\s*:\s*(\d+)px/i);
  if (mw && mh) {
    return `${mw[1]}×${mh[1]}`;
  }
  return null;
}

export function extractCandidatesFromHtml(html: string, baseUrl: string): PageExtractionResult {
  const $ = cheerio.load(html);
  const siteDomain = getHostname(baseUrl);
  const pageTitle = cleanText($('title').first().text(), 160);
  const metaDescription = cleanText(
    $('meta[name="description"]').attr('content') ||
      $('meta[property="og:description"]').attr('content'),
    240
  );

  const anchors = $('a[href]');
  const totalImages = $('img').length;
  const dedup = new Map<string, CandidateLink>();

  const pushCandidate = (item: Omit<CandidateLink, 'id'>) => {
    const key = `${item.source_kind}|${item.target_url}|${item.image_url || ''}`;
    if (dedup.has(key)) return;
    dedup.set(key, {
      ...item,
      id: `c${dedup.size + 1}`,
    });
  };

  anchors.each((_, node) => {
    const $a = $(node);
    const rawHref = $a.attr('href');
    const targetUrl = resolveHttpUrl(rawHref, baseUrl);
    if (!targetUrl) return;

    const targetDomain = getHostname(targetUrl);
    if (!targetDomain) return;

    const isExternal =
      targetDomain !== siteDomain &&
      !targetDomain.endsWith(`.${siteDomain}`) &&
      !siteDomain.endsWith(`.${targetDomain}`);
    const parsedTarget = new URL(targetUrl);
    const isRedirectPath =
      REDIRECT_PATH_REGEX.test(parsedTarget.pathname) ||
      parsedTarget.searchParams.has('ref') ||
      parsedTarget.searchParams.has('aff') ||
      parsedTarget.searchParams.has('banner') ||
      parsedTarget.searchParams.has('utm_campaign');

    const relAttr = cleanText($a.attr('rel'), 80);
    const targetAttr = cleanText($a.attr('target'), 20);
    const linkType = parseLinkType(relAttr);
    const { placement, contextHint } = inferPlacement($, node);
    const combinedSignals = `${contextHint} ${rawHref || ''} ${$a.attr('class') || ''} ${$a.attr('id') || ''} ${$a.attr('title') || ''}`;
    const hasAdSignal = AD_KEYWORD_REGEX.test(combinedSignals);

    const $img = $a.find('img').first();
    const bgImgUrl = extractBackgroundImageUrl($a.attr('style'), baseUrl);
    const imageUrl = $img.length > 0 ? extractImageUrl($img, baseUrl) : bgImgUrl;
    const imageAlt = cleanText(
      $img.attr('alt') || $img.attr('title') || $a.attr('title') || '',
      140
    );
    const anchorText = cleanText($a.text(), 160);
    const imageSize = $img.length > 0 ? getSizeString($img) : getSizeString($a);

    // Keep:
    // 1. All external links (except noisy social-share links unless they carry an image banner)
    // 2. Any internal link with redirect/affiliate patterns or explicit ad/banner wrapper signals + image
    const isGenericSocial =
      SOCIAL_DOMAINS.has(targetDomain) && !imageUrl && !hasAdSignal;

    if (imageUrl && (isExternal || isRedirectPath || hasAdSignal || targetAttr === '_blank')) {
      pushCandidate({
        source_kind: 'anchor_image',
        target_url: targetUrl,
        target_domain: targetDomain,
        anchor_text: anchorText || imageAlt,
        image_url: imageUrl,
        image_alt: imageAlt,
        image_size: imageSize,
        rel_attr: relAttr,
        target_attr: targetAttr,
        link_type: linkType,
        is_external: isExternal,
        placement_hint: placement,
        context_hint: contextHint,
        is_redirect_path: isRedirectPath,
      });
      return;
    }

    if ((isExternal && !isGenericSocial) || (isRedirectPath && !isExternal) || (hasAdSignal && targetAttr === '_blank')) {
      // Skip tiny empty anchors with no text and no image
      if (!anchorText && !imageAlt && !isRedirectPath && !hasAdSignal) return;
      pushCandidate({
        source_kind: 'anchor_text',
        target_url: targetUrl,
        target_domain: targetDomain,
        anchor_text: anchorText || imageAlt || targetDomain,
        image_url: null,
        image_alt: imageAlt,
        image_size: null,
        rel_attr: relAttr,
        target_attr: targetAttr,
        link_type: linkType,
        is_external: isExternal,
        placement_hint: placement,
        context_hint: contextHint,
        is_redirect_path: isRedirectPath,
      });
    }
  });

  // Also check external ad iframes (banner networks, ad widgets)
  $('iframe[src]').each((_, node) => {
    const $iframe = $(node);
    const src = resolveHttpUrl($iframe.attr('src'), baseUrl);
    if (!src) return;
    const iframeDomain = getHostname(src);
    if (!iframeDomain || iframeDomain === siteDomain) return;
    const { placement, contextHint } = inferPlacement($, node);
    const lowerSrc = src.toLowerCase();
    // Skip normal video embeds unless clearly ad-related
    if (
      /youtube\.com|youtu\.be|vimeo\.com|facebook\.com\/plugins|google\.com\/maps/.test(lowerSrc) &&
      !AD_KEYWORD_REGEX.test(contextHint)
    ) {
      return;
    }
    pushCandidate({
      source_kind: 'iframe',
      target_url: src,
      target_domain: iframeDomain,
      anchor_text: cleanText($iframe.attr('title') || `Iframe ${iframeDomain}`, 120),
      image_url: null,
      image_alt: '',
      image_size: getSizeString($iframe),
      rel_attr: '',
      target_attr: '',
      link_type: 'nofollow',
      is_external: true,
      placement_hint: placement,
      context_hint: contextHint,
      is_redirect_path: false,
    });
  });

  // Sort prioritizing banner/image links and ad-signal items first, capped at 120 items for AI efficiency
  const sorted = Array.from(dedup.values()).sort((a, b) => {
    const score = (c: CandidateLink) =>
      (c.source_kind === 'anchor_image' ? 10 : 0) +
      (c.is_redirect_path ? 6 : 0) +
      (c.source_kind === 'iframe' ? 4 : 0) +
      (AD_KEYWORD_REGEX.test(c.context_hint) ? 5 : 0) +
      (c.is_external ? 3 : 0);
    return score(b) - score(a);
  });

  return {
    pageTitle,
    metaDescription,
    totalAnchors: anchors.length,
    totalImages,
    candidates: sorted.slice(0, 120),
  };
}

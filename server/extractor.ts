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

export interface ReviveZoneRef {
  zoneId: string;
  reviveId: string;
  slotKey: string;
  brand: string;
  alt: string;
  placement: PlacementType;
}

export interface PageExtractionResult {
  pageTitle: string;
  metaDescription: string;
  totalAnchors: number;
  totalImages: number;
  candidates: CandidateLink[];
  reviveZones: ReviveZoneRef[];
  reviveScriptUrls: string[];
  scriptSrcs: string[];
}

const SKIP_PROTOCOLS = /^(javascript:|mailto:|tel:|data:|vbscript:|#)/i;
const REDIRECT_PATH_REGEX = /\/(go|out|redirect|link|click|visit|ref|aff|jump|r|ads|banner)(\/|$|\?)/i;
const AD_KEYWORD_REGEX =
  /(?:^|[-_\s./])(banner|adv|ads|ad|qc|quang-cao|quangcao|sponsor|partner|doitac|catfish|floating|popup|modal|sticky|sidebar|widget|promo|bet|betting|nhacai|nha-cai|casino|gamebai|khuyenmai|khuyen-mai|giftcode|dangky|dang-ky)(?:$|[-_\s./])/i;
const AD_SLOT_KEY_REGEX =
  /(slot|banner|ads?|promo|sponsor|popup|catfish|float|sidebar|betting|affiliate|partner|qc)/i;
const IMAGE_URL_REGEX = /\.(gif|png|jpe?g|webp|avif|svg)(\?|$)/i;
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

export function inferPlacementFromSlotKey(slotKey: string): PlacementType {
  const lower = slotKey.toLowerCase();
  if (/catfish|footer.*popup|bottom.*ad|sticky.*bottom/.test(lower)) return 'catfish';
  if (/popup|modal|lightbox|interstitial/.test(lower)) return 'popup';
  if (/left|right|float|sticky/.test(lower)) return 'floating_side';
  if (/top|header|masthead/.test(lower)) return 'header';
  if (/sidebar|side-col|widget/.test(lower)) return 'sidebar';
  if (/footer|colophon/.test(lower)) return 'footer';
  if (/menu|navbar|nav/.test(lower)) return 'menu';
  if (/live|index|content|middle|article|home/.test(lower)) return 'in_content';
  return 'unknown';
}

function stripHtmlTags(raw: string): string {
  return cleanText(raw.replace(/<[^>]+>/g, ' '), 120);
}

function extractBalancedJson(source: string, startIndex: number): unknown | null {
  const opener = source[startIndex];
  const closer = opener === '[' ? ']' : '}';
  let depth = 0;
  let inStr = false;
  let esc = false;

  for (let i = startIndex; i < source.length; i++) {
    const ch = source[i];
    if (esc) {
      esc = false;
      continue;
    }
    if (ch === '\\') {
      esc = true;
      continue;
    }
    if (ch === '"') {
      inStr = !inStr;
      continue;
    }
    if (inStr) continue;
    if (ch === opener) depth++;
    else if (ch === closer) {
      depth--;
      if (depth === 0) {
        try {
          return JSON.parse(source.slice(startIndex, i + 1));
        } catch {
          return null;
        }
      }
    }
  }
  return null;
}

function extractNextFStrings(scriptContent: string): string[] {
  const out: string[] = [];
  const marker = '__next_f.push(';
  let pos = 0;
  while (pos < scriptContent.length) {
    const idx = scriptContent.indexOf(marker, pos);
    if (idx === -1) break;
    const arrStart = scriptContent.indexOf('[', idx + marker.length);
    if (arrStart === -1) break;
    const parsed = extractBalancedJson(scriptContent, arrStart);
    if (Array.isArray(parsed) && parsed.length >= 2 && typeof parsed[1] === 'string') {
      out.push(parsed[1]);
    }
    pos = arrStart + 1;
  }
  return out;
}

function collectReviveFromString(
  raw: string,
  meta: { slotKey: string; brand: string; alt: string; placement: PlacementType },
  reviveMap: Map<string, ReviveZoneRef>
) {
  const re = /data-revive-zoneid\s*=\s*['"]?(\d+)['"]?[^>]*data-revive-id\s*=\s*['"]?([a-f0-9]{16,64})['"]?/gi;
  for (const m of raw.matchAll(re)) {
    const zoneId = m[1];
    const reviveId = m[2];
    if (!reviveMap.has(zoneId)) {
      reviveMap.set(zoneId, {
        zoneId,
        reviveId,
        slotKey: meta.slotKey,
        brand: meta.brand,
        alt: meta.alt,
        placement: meta.placement,
      });
    }
  }
  // Handle reversed attribute order
  const reRev = /data-revive-id\s*=\s*['"]?([a-f0-9]{16,64})['"]?[^>]*data-revive-zoneid\s*=\s*['"]?(\d+)['"]?/gi;
  for (const m of raw.matchAll(reRev)) {
    const reviveId = m[1];
    const zoneId = m[2];
    if (!reviveMap.has(zoneId)) {
      reviveMap.set(zoneId, {
        zoneId,
        reviveId,
        slotKey: meta.slotKey,
        brand: meta.brand,
        alt: meta.alt,
        placement: meta.placement,
      });
    }
  }
}

function walkEmbeddedAdObject(
  node: unknown,
  ctx: {
    baseUrl: string;
    siteDomain: string;
    brand: string;
    slotKey: string;
    depth: number;
    inAdContext: boolean;
  },
  pushCandidate: (item: Omit<CandidateLink, 'id'>) => void,
  reviveMap: Map<string, ReviveZoneRef>,
  visited: Set<unknown>
) {
  if (!node || typeof node !== 'object' || ctx.depth > 14) return;
  if (visited.has(node)) return;
  visited.add(node);

  if (Array.isArray(node)) {
    for (const item of node) {
      walkEmbeddedAdObject(item, { ...ctx, depth: ctx.depth + 1 }, pushCandidate, reviveMap, visited);
    }
    return;
  }

  const obj = node as Record<string, unknown>;
  const nextBrand =
    typeof obj.brand === 'string' && obj.brand.trim().length > 0 && obj.brand.length <= 40
      ? obj.brand.trim()
      : ctx.brand;
  const placement = inferPlacementFromSlotKey(ctx.slotKey);

  // 1. Revive Adserver invocation snippets inside embedded JSON
  if (typeof obj.invocation === 'string' && obj.invocation.includes('data-revive-zoneid')) {
    collectReviveFromString(
      obj.invocation,
      {
        slotKey: typeof obj.zoneId === 'string' ? obj.zoneId : ctx.slotKey,
        brand: nextBrand,
        alt: typeof obj.alt === 'string' ? cleanText(obj.alt, 100) : '',
        placement: inferPlacementFromSlotKey(typeof obj.zoneId === 'string' ? obj.zoneId : ctx.slotKey),
      },
      reviveMap
    );
  }

  // 2. Direct banner / CTA objects inside ad-slot configs
  const rawHref =
    typeof obj.href === 'string'
      ? obj.href
      : typeof obj.clickUrl === 'string'
        ? obj.clickUrl
        : typeof obj.targetUrl === 'string'
          ? obj.targetUrl
          : undefined;
  const rawSrc =
    typeof obj.src === 'string'
      ? obj.src
      : typeof obj.image === 'string'
        ? obj.image
        : typeof obj.imageUrl === 'string'
          ? obj.imageUrl
          : undefined;

  if (rawHref && (ctx.inAdContext || (rawSrc && IMAGE_URL_REGEX.test(rawSrc)))) {
    const targetUrl = resolveHttpUrl(rawHref, ctx.baseUrl);
    if (targetUrl) {
      const targetDomain = getHostname(targetUrl);
      const isExternal =
        Boolean(targetDomain) &&
        targetDomain !== ctx.siteDomain &&
        !targetDomain.endsWith(`.${ctx.siteDomain}`) &&
        !ctx.siteDomain.endsWith(`.${targetDomain}`);
      const isSocial = SOCIAL_DOMAINS.has(targetDomain);

      const imageUrl = rawSrc ? resolveHttpUrl(rawSrc, ctx.baseUrl) : null;
      const isImageLike = Boolean(imageUrl && (IMAGE_URL_REGEX.test(rawSrc || '') || ctx.inAdContext));
      const altText = cleanText(
        (typeof obj.alt === 'string' ? obj.alt : '') ||
          (typeof obj.title === 'string' ? obj.title : ''),
        140
      );
      const htmlLabel = typeof obj.html === 'string' ? stripHtmlTags(obj.html) : '';
      const w = typeof obj.width === 'number' || typeof obj.width === 'string' ? String(obj.width) : '';
      const h = typeof obj.height === 'number' || typeof obj.height === 'string' ? String(obj.height) : '';
      const imageSize = w && h && /^\d+$/.test(w) && /^\d+$/.test(h) ? `${w}×${h}` : null;

      const contextParts = [
        nextBrand ? `brand:${nextBrand}` : '',
        ctx.slotKey ? `slot:${ctx.slotKey}` : '',
        'embedded_config',
      ].filter(Boolean);

      if (targetDomain && isExternal && !isSocial) {
        const parsedTarget = new URL(targetUrl);
        const isRedirectPath =
          REDIRECT_PATH_REGEX.test(parsedTarget.pathname) ||
          parsedTarget.searchParams.has('ref') ||
          parsedTarget.searchParams.has('aff') ||
          parsedTarget.searchParams.has('banner') ||
          parsedTarget.searchParams.has('utm_campaign') ||
          /adlink|clickqc|adslink|track|redirect/i.test(targetDomain);

        if (imageUrl && isImageLike && !/\.mp4(\?|$)/i.test(imageUrl)) {
          pushCandidate({
            source_kind: 'anchor_image',
            target_url: targetUrl,
            target_domain: targetDomain,
            anchor_text: altText || htmlLabel || (nextBrand && nextBrand !== 'Default' ? nextBrand : targetDomain),
            image_url: imageUrl,
            image_alt: altText,
            image_size: imageSize,
            rel_attr: '',
            target_attr: '_blank',
            link_type: 'dofollow',
            is_external: true,
            placement_hint: placement,
            context_hint: contextParts.join(' '),
            is_redirect_path: isRedirectPath,
          });
        } else if (ctx.inAdContext) {
          pushCandidate({
            source_kind: 'anchor_text',
            target_url: targetUrl,
            target_domain: targetDomain,
            anchor_text: htmlLabel || altText || (nextBrand && nextBrand !== 'Default' ? nextBrand : targetDomain),
            image_url: null,
            image_alt: altText,
            image_size: null,
            rel_attr: '',
            target_attr: '_blank',
            link_type: 'dofollow',
            is_external: true,
            placement_hint: placement,
            context_hint: contextParts.join(' '),
            is_redirect_path: isRedirectPath,
          });
        }
      }
    }
  }

  for (const [key, value] of Object.entries(obj)) {
    if (!value || typeof value !== 'object') continue;
    const keyIsAd = AD_SLOT_KEY_REGEX.test(key);
    walkEmbeddedAdObject(
      value,
      {
        ...ctx,
        brand: nextBrand,
        slotKey: keyIsAd ? key : ctx.slotKey,
        depth: ctx.depth + 1,
        inAdContext: ctx.inAdContext || keyIsAd,
      },
      pushCandidate,
      reviveMap,
      visited
    );
  }
}

function extractEmbeddedPayloads(
  $: cheerio.CheerioAPI,
  baseUrl: string,
  siteDomain: string,
  pushCandidate: (item: Omit<CandidateLink, 'id'>) => void,
  reviveMap: Map<string, ReviveZoneRef>,
  reviveScriptUrls: Set<string>,
  scriptSrcs: Set<string>
) {
  // Check static DOM revive tags
  $('ins[data-revive-zoneid]').each((_, el) => {
    const $ins = $(el);
    const zoneId = $ins.attr('data-revive-zoneid') || '';
    const reviveId = $ins.attr('data-revive-id') || '';
    if (!/^\d+$/.test(zoneId) || !reviveId) return;
    const $parent = $ins.closest('[data-banner-id],[data-ads-slot],section,div');
    const slotKey = $parent.attr('data-banner-id') || $parent.attr('data-ads-slot') || '';
    const alt = $parent.attr('data-banner-name') || '';
    if (!reviveMap.has(zoneId)) {
      reviveMap.set(zoneId, {
        zoneId,
        reviveId,
        slotKey,
        brand: '',
        alt,
        placement: inferPlacementFromSlotKey(slotKey),
      });
    }
  });

  const visited = new Set<unknown>();
  const scanJsonRoot = (text: string) => {
    // Check for any asyncjs.php references
    for (const m of text.matchAll(/(?:https?:)?\/\/[a-z0-9.-]+\/[^\s"'`<>)]*asyncjs\.php/gi)) {
      const normalized = m[0].startsWith('//') ? `https:${m[0]}` : m[0];
      reviveScriptUrls.add(normalized);
    }

    // Look for embedded JSON arrays/objects that actually mention ad/banner/revive/href+src keys
    if (!/(data-revive-zoneid|"href"\s*:|"invocation"\s*:|adlink|banner|slot)/i.test(text)) {
      return;
    }

    // Fast direct parse when the whole string is JSON (e.g. __NEXT_DATA__)
    const trimmed = text.trim();
    if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
      try {
        walkEmbeddedAdObject(
          JSON.parse(trimmed),
          { baseUrl, siteDomain, brand: '', slotKey: '', depth: 0, inAdContext: false },
          pushCandidate,
          reviveMap,
          visited
        );
        return;
      } catch {
        // Fall through to targeted JSON object extraction
      }
    }

    // Targeted extraction for Next.js RSC lines containing `"data":[` or `"config":{` or `revive`
    const keyRe = /"(?:data|config|ads|banners|slots|items)"\s*:\s*([\[{])/g;
    for (const m of text.matchAll(keyRe)) {
      const valIdx = (m.index ?? 0) + m[0].length - 1;
      const parsed = extractBalancedJson(text, valIdx);
      if (parsed) {
        walkEmbeddedAdObject(
          parsed,
          {
            baseUrl,
            siteDomain,
            brand: '',
            slotKey: m[0].includes('ads') || m[0].includes('banner') ? 'banner' : '',
            depth: 0,
            inAdContext: /"ads"|"banners"|"slots"/i.test(m[0]),
          },
          pushCandidate,
          reviveMap,
          visited
        );
      }
    }

    // Catch standalone revive tags embedded in raw inline scripts
    if (text.includes('data-revive-zoneid')) {
      collectReviveFromString(text, { slotKey: '', brand: '', alt: '', placement: 'unknown' }, reviveMap);
    }
  };

  $('script').each((_, node) => {
    const $s = $(node);
    const src = $s.attr('src');
    if (src) {
      try {
        const resolved = new URL(src.startsWith('//') ? `https:${src}` : src, baseUrl);
        if (resolved.protocol === 'http:' || resolved.protocol === 'https:') {
          const resolvedStr = resolved.toString();
          if (/asyncjs\.php/i.test(resolved.pathname)) {
            reviveScriptUrls.add(resolvedStr);
          } else {
            const scriptDomain = getHostname(resolvedStr);
            if (scriptDomain === siteDomain || scriptDomain.endsWith(`.${siteDomain}`)) {
              scriptSrcs.add(resolvedStr);
            }
          }
        }
      } catch {
        // Ignore malformed script src
      }
      return;
    }

    const content = $s.html() || '';
    if (!content) return;

    if (content.includes('__next_f.push(')) {
      const chunks = extractNextFStrings(content);
      for (const chunk of chunks) {
        scanJsonRoot(chunk);
      }
    } else {
      scanJsonRoot(content);
    }
  });
}

function candidateScore(c: CandidateLink): number {
  return (
    (c.source_kind === 'anchor_image' ? 10 : 0) +
    (c.is_external ? 8 : 0) +
    (c.is_redirect_path ? 6 : 0) +
    (c.source_kind === 'iframe' ? 4 : 0) +
    (c.context_hint.includes('revive:') || c.context_hint.includes('embedded_config') ? 7 : 0) +
    (AD_KEYWORD_REGEX.test(c.context_hint) ? 5 : 0)
  );
}

export function mergeCandidates(base: CandidateLink[], extra: CandidateLink[], maxItems = 120): CandidateLink[] {
  const dedup = new Map<string, CandidateLink>();
  for (const item of [...extra, ...base]) {
    const key = `${item.source_kind}|${item.target_url}|${item.image_url || ''}`;
    if (!dedup.has(key)) {
      dedup.set(key, item);
    }
  }
  const sorted = Array.from(dedup.values()).sort((a, b) => candidateScore(b) - candidateScore(a));
  return sorted.slice(0, maxItems).map((item, idx) => ({
    ...item,
    id: `c${idx + 1}`,
  }));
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
  const reviveMap = new Map<string, ReviveZoneRef>();
  const reviveScriptUrls = new Set<string>();
  const scriptSrcs = new Set<string>();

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

  // Also extract client-hydrated ad configs (Next.js RSC __next_f, __NEXT_DATA__, inline JSON) and Revive zones
  extractEmbeddedPayloads($, baseUrl, siteDomain, pushCandidate, reviveMap, reviveScriptUrls, scriptSrcs);

  // Sort prioritizing banner/image links and external ad-config items first, capped at 120 items
  const sorted = Array.from(dedup.values())
    .sort((a, b) => candidateScore(b) - candidateScore(a))
    .slice(0, 120)
    .map((item, idx) => ({ ...item, id: `c${idx + 1}` }));

  return {
    pageTitle,
    metaDescription,
    totalAnchors: anchors.length,
    totalImages,
    candidates: sorted,
    reviveZones: Array.from(reviveMap.values()),
    reviveScriptUrls: Array.from(reviveScriptUrls),
    scriptSrcs: Array.from(scriptSrcs),
  };
}

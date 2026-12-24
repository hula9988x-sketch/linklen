import * as cheerio from 'cheerio';
import type { CandidateLink, ReviveZoneRef } from './extractor.ts';
import { fetchPublicText } from './ssrf.ts';

const ASYNC_JS_RE = /(?:https?:)?\/\/([a-z0-9.-]+)(\/[^\s"'`<>)]*\/delivery\/)(?:asyncjs|ajs|avw)\.php/i;
const MAX_SCRIPT_PROBES = 40;
const SCRIPT_CONCURRENCY = 6;
const ZONE_BATCH_SIZE = 25;

function getHostname(urlStr: string): string {
  try {
    return new URL(urlStr).hostname.toLowerCase().replace(/^www\./, '');
  } catch {
    return '';
  }
}

function normalizeAsyncSpcEndpoint(rawScriptUrl: string): string | null {
  try {
    const normalized = rawScriptUrl.startsWith('//') ? `https:${rawScriptUrl}` : rawScriptUrl;
    const parsed = new URL(normalized);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
    if (!/(?:asyncjs|ajs|avw)\.php$/i.test(parsed.pathname)) return null;
    parsed.pathname = parsed.pathname.replace(/(?:asyncjs|ajs|avw)\.php$/i, 'asyncspc.php');
    parsed.search = '';
    parsed.hash = '';
    return parsed.toString();
  } catch {
    return null;
  }
}

function unwrapReviveClickUrl(rawHref: string): string {
  try {
    const parsed = new URL(rawHref);
    if (/\/cl\.php$/i.test(parsed.pathname)) {
      const dest = parsed.searchParams.get('dest');
      if (dest) {
        const decoded = new URL(dest);
        if (decoded.protocol === 'http:' || decoded.protocol === 'https:') {
          return decoded.toString();
        }
      }
    }
    return parsed.toString();
  } catch {
    return rawHref;
  }
}

function isTrackingPixel($img: cheerio.Cheerio<any>, imgSrc: string): boolean {
  if (/\/lg\.php(\?|$)/i.test(imgSrc)) return true;
  const w = Number($img.attr('width') || '');
  const h = Number($img.attr('height') || '');
  if ((w === 0 || w === 1) && (h === 0 || h === 1)) return true;
  const style = ($img.attr('style') || '').toLowerCase();
  if (style.includes('width: 0px') || style.includes('width:0px')) return true;
  return false;
}

async function discoverAsyncSpcUrl(
  reviveScriptUrls: string[],
  scriptSrcs: string[],
  pageUrl: string
): Promise<string | null> {
  for (const s of reviveScriptUrls) {
    const ep = normalizeAsyncSpcEndpoint(s);
    if (ep) return ep;
  }

  // Probe same-origin script bundles (bounded & concurrent, SSRF-safe) to locate dynamic Revive loader
  const candidates = scriptSrcs
    .filter((u) => !/turbopack|polyfill|webpack|runtime/i.test(u))
    .slice(0, MAX_SCRIPT_PROBES);

  let found: string | null = null;
  let index = 0;

  async function worker() {
    while (!found && index < candidates.length) {
      const current = candidates[index++];
      try {
        const res = await fetchPublicText(current, {
          timeoutMs: 4000,
          maxBytes: 400 * 1024,
          referer: pageUrl,
        });
        if (res.httpStatus >= 400 || found) continue;
        const match = res.text.match(ASYNC_JS_RE);
        if (match) {
          const ep = normalizeAsyncSpcEndpoint(`https://${match[1]}${match[2]}asyncjs.php`);
          if (ep) {
            found = ep;
            return;
          }
        }
      } catch {
        // Ignore individual script fetch failures
      }
    }
  }

  const workers = Array.from({ length: Math.min(SCRIPT_CONCURRENCY, candidates.length) }, () =>
    worker()
  );
  await Promise.all(workers);
  return found;
}

export async function resolveReviveZones(params: {
  pageUrl: string;
  reviveZones: ReviveZoneRef[];
  reviveScriptUrls: string[];
  scriptSrcs: string[];
}): Promise<CandidateLink[]> {
  if (params.reviveZones.length === 0) return [];

  const defaultAsyncSpcUrl = await discoverAsyncSpcUrl(
    params.reviveScriptUrls,
    params.scriptSrcs,
    params.pageUrl
  );

  // Group zones by normalized asyncspc.php endpoint so multi-adserver pages all resolve
  const byEndpoint = new Map<string, ReviveZoneRef[]>();
  for (const zone of params.reviveZones) {
    const ep = (zone.deliveryUrl ? normalizeAsyncSpcEndpoint(zone.deliveryUrl) : null) || defaultAsyncSpcUrl;
    if (!ep) continue;
    const list = byEndpoint.get(ep) || [];
    list.push(zone);
    byEndpoint.set(ep, list);
  }
  if (byEndpoint.size === 0) return [];

  const siteDomain = getHostname(params.pageUrl);
  const results: CandidateLink[] = [];
  const dedup = new Set<string>();

  for (const [asyncSpcUrl, zonesForEndpoint] of byEndpoint.entries()) {
    for (let offset = 0; offset < zonesForEndpoint.length; offset += ZONE_BATCH_SIZE) {
      const batch = zonesForEndpoint.slice(offset, offset + ZONE_BATCH_SIZE);
      const zoneIdsParam = batch.map((z) => z.zoneId).join('|');
      const endpoint = new URL(asyncSpcUrl);
      endpoint.searchParams.set('zones', zoneIdsParam);
      endpoint.searchParams.set('prefix', 'revive-0-');
      endpoint.searchParams.set('loc', params.pageUrl);

    try {
      const res = await fetchPublicText(endpoint.toString(), {
        timeoutMs: 8000,
        maxBytes: 1 * 1024 * 1024,
        referer: params.pageUrl,
        accept: 'application/json,text/plain,*/*',
      });
      if (res.httpStatus >= 400) continue;

      const payload = JSON.parse(res.text) as Record<
        string,
        { html?: string; width?: string | number; height?: string | number }
      >;

      batch.forEach((zone, idx) => {
        const entry = payload[`revive-0-${idx}`];
        if (!entry || !entry.html) return;
        const $ = cheerio.load(entry.html);

        $('a[href]').each((_, el) => {
          const $a = $(el);
          const rawHref = $a.attr('href');
          if (!rawHref) return;

          const resolvedHref = (() => {
            try {
              return new URL(rawHref, endpoint.toString()).toString();
            } catch {
              return '';
            }
          })();
          if (!resolvedHref) return;

          const targetUrl = unwrapReviveClickUrl(resolvedHref);
          const targetDomain = getHostname(targetUrl);
          if (!targetDomain) return;

          const relAttr = ($a.attr('rel') || '').trim();
          const linkType = relAttr.toLowerCase().includes('sponsored')
            ? 'sponsored'
            : relAttr.toLowerCase().includes('ugc')
              ? 'ugc'
              : relAttr.toLowerCase().includes('nofollow')
                ? 'nofollow'
                : 'dofollow';

          let imageUrl: string | null = null;
          let imageAlt = zone.alt || '';
          let imageSize: string | null = null;

          $a.find('img[src]').each((__, imgEl) => {
            if (imageUrl) return;
            const $img = $(imgEl);
            const rawSrc = $img.attr('src') || '';
            let resolvedSrc = '';
            try {
              resolvedSrc = new URL(rawSrc, endpoint.toString()).toString();
            } catch {
              return;
            }
            if (!/^https?:\/\//i.test(resolvedSrc) || isTrackingPixel($img, resolvedSrc)) return;
            imageUrl = resolvedSrc;
            imageAlt = ($img.attr('alt') || $img.attr('title') || zone.alt || '').trim().slice(0, 140);
            const w = $img.attr('width') || String(entry.width || '');
            const h = $img.attr('height') || String(entry.height || '');
            const altOrUrl = `${imageAlt} ${resolvedSrc.split('/').pop() || ''}`;
            const dimMatch = altOrUrl.match(/(?:^|[^0-9])(\d{2,4})\s*[x×X]\s*(\d{2,4})(?:[^0-9]|$)/);
            if (w === '500' && h === '500' && dimMatch) {
              imageSize = `${dimMatch[1]}×${dimMatch[2]}`;
            } else if (w === '500' && h === '500' && zone.sizeHint) {
              imageSize = zone.sizeHint;
            } else if (w && h && /^\d+$/.test(w) && /^\d+$/.test(h) && Number(w) > 1 && Number(h) > 1) {
              imageSize = `${w}×${h}`;
            } else if (dimMatch) {
              imageSize = `${dimMatch[1]}×${dimMatch[2]}`;
            } else if (zone.sizeHint) {
              imageSize = zone.sizeHint;
            }
          });

          const isExternal =
            targetDomain !== siteDomain &&
            !targetDomain.endsWith(`.${siteDomain}`) &&
            !siteDomain.endsWith(`.${targetDomain}`);
          const anchorText = ($a.text().trim() || imageAlt || zone.brand || targetDomain).slice(0, 160);
          const sourceKind = imageUrl ? 'anchor_image' : 'anchor_text';
          const dedupKey = `${sourceKind}|${targetUrl}|${imageUrl || ''}`;
          if (dedup.has(dedupKey)) return;
          dedup.add(dedupKey);

          const contextParts = [
            `revive:${zone.zoneId}`,
            zone.brand ? `brand:${zone.brand}` : '',
            zone.slotKey ? `slot:${zone.slotKey}` : '',
          ].filter(Boolean);

          results.push({
            id: `rv${results.length + 1}`,
            source_kind: sourceKind,
            target_url: targetUrl,
            target_domain: targetDomain,
            anchor_text: anchorText,
            image_url: imageUrl,
            image_alt: imageAlt,
            image_size: imageSize,
            rel_attr: relAttr,
            target_attr: $a.attr('target') || '_blank',
            link_type: linkType,
            is_external: isExternal,
            placement_hint: zone.placement,
            context_hint: contextParts.join(' '),
            is_redirect_path:
              /adlink|clickqc|adslink|track|redirect/i.test(targetDomain) ||
              /\/(go|out|ref|aff|click)(\/|$|\?)/i.test(targetUrl),
          });
        });
      });
    } catch {
      // Ignore failing zone batch and continue
    }
    }
  }

  return results;
}

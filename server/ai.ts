import { GoogleGenAI } from '@google/genai';
import { db, type LinkCategory, type LinkType, type PlacementType } from './db.ts';
import type { CandidateLink } from './extractor.ts';

export type AiProvider = 'gemini' | 'groq' | 'grok';
export type AiStrategy = 'auto' | 'gemini_first' | 'groq_first' | 'grok_first';

interface KeySlot {
  id: string; // non-secret slot identifier e.g. "gemini-1", "groq-2"
  provider: AiProvider;
  apiKey: string;
  model: string;
  cooldownUntil: number;
  consecutiveErrors: number;
  lastError: string | null;
}

export interface ClassifiedLink {
  category: LinkCategory;
  target_url: string;
  target_domain: string;
  anchor_text: string;
  image_url: string | null;
  image_alt: string;
  image_size: string | null;
  rel_attr: string;
  link_type: LinkType;
  placement: PlacementType;
  brand_name: string;
  is_external: boolean;
  is_ad: boolean;
  confidence: number;
  ai_note: string;
}

export interface AiAnalysisOutput {
  summary: string;
  items: ClassifiedLink[];
  providerUsed: AiProvider;
  modelUsed: string;
  rotatedAttempts: number;
  estimatedTokens: number;
}

const VALID_CATEGORIES = new Set([
  'banner',
  'textlink',
  'backlink',
  'affiliate',
  'iframe_ad',
  'internal_promo',
  'ignore',
]);

const VALID_PLACEMENTS = new Set<PlacementType>([
  'header',
  'catfish',
  'floating_side',
  'popup',
  'sidebar',
  'in_content',
  'footer',
  'menu',
  'unknown',
]);

const VALID_LINK_TYPES = new Set<LinkType>(['dofollow', 'nofollow', 'sponsored', 'ugc']);

const COOLDOWN_RATE_LIMIT_MS = 65_000;
const COOLDOWN_ERROR_MS = 20_000;
const COOLDOWN_UNSUPPORTED_MODEL_MS = 15 * 60_000;
const DISCOVERY_TTL_MS = 30 * 60_000;
const BATCH_SIZE = 55;
const REQUEST_TIMEOUT_MS = 25_000;

const DEFAULT_GEMINI_MODELS = [
  'gemini-helium',
  'gemini-3.5-flash-lite',
  'gemini-4-hydrogen',
];

const DEFAULT_GROQ_MODELS = [
  'llama-3.3-70b-versatile',
  'llama-3.1-8b-instant',
  'qwen/qwen3-32b',
  'meta-llama/llama-4-scout-17b-16e-instruct',
];

const DEFAULT_GROK_MODELS = [
  'grok-3-mini',
  'grok-3-mini-fast',
  'grok-2-latest',
];

const NON_CHAT_MODEL_RE =
  /(whisper|tts|audio|speech|orpheus|playai|guard|safeguard|embed|rerank|moderation|vision-only|image|video|flux|dall-e|distil|compound-beta|allam)/i;

const discoveredModelsCache = new Map<AiProvider, { models: string[]; fetchedAt: number }>();

let roundRobinCursor = 0;

// In-memory health tracking per non-secret slot ID ("provider-keyIdx:model")
const slotHealth = new Map<
  string,
  { cooldownUntil: number; consecutiveErrors: number; lastError: string | null }
>();

function splitKeys(raw: string | undefined): string[] {
  if (!raw) return [];
  return raw
    .split(/[\n,;]+/)
    .map((k) => k.trim())
    .filter((k) => k.length > 0 && !k.startsWith('MY_'));
}

function splitModels(rawList: string | undefined, single: string | undefined, defaults: string[]): string[] {
  const fromList = (rawList || '')
    .split(/[\n,;]+/)
    .map((m) => m.trim())
    .filter(Boolean);
  if (fromList.length > 0) {
    return Array.from(new Set(fromList));
  }
  const preferred = (single || '').trim();
  if (preferred) {
    return Array.from(new Set([preferred, ...defaults]));
  }
  return [...defaults];
}

function scoreDiscoveredModel(id: string): number {
  const lower = id.toLowerCase();
  if (/llama-3\.3-70b|qwen3-32b|gpt-oss-120b|grok-4|grok-3-mini(?!-fast)/.test(lower)) return 100;
  if (/llama-4-maverick|llama-4-scout|gpt-oss-20b|kimi-k2|grok-3/.test(lower)) return 90;
  if (/llama-3\.1-8b|qwen|deepseek|grok-2/.test(lower)) return 80;
  if (/gemma|mistral|mixtral|llama/.test(lower)) return 70;
  return 50;
}

async function discoverOpenAiCompatModels(provider: 'groq' | 'grok', apiKey: string): Promise<string[]> {
  const cached = discoveredModelsCache.get(provider);
  if (cached && Date.now() - cached.fetchedAt < DISCOVERY_TTL_MS && cached.models.length > 0) {
    return cached.models;
  }

  const endpoint =
    provider === 'groq'
      ? 'https://api.groq.com/openai/v1/models'
      : 'https://api.x.ai/v1/models';

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 6000);
  try {
    const res = await fetch(endpoint, {
      method: 'GET',
      signal: controller.signal,
      headers: { Authorization: `Bearer ${apiKey}` },
    });
    if (!res.ok) return cached?.models ?? [];
    const json = (await res.json()) as {
      data?: Array<{ id?: string; active?: boolean }>;
    };
    const ids = Array.from(
      new Set(
        (json.data || [])
          .filter((m) => m && typeof m.id === 'string' && m.active !== false)
          .map((m) => m.id!.trim())
          .filter((id) => id.length > 0 && !NON_CHAT_MODEL_RE.test(id))
      )
    )
      .sort((a, b) => scoreDiscoveredModel(b) - scoreDiscoveredModel(a))
      .slice(0, 12);

    if (ids.length > 0) {
      discoveredModelsCache.set(provider, { models: ids, fetchedAt: Date.now() });
      return ids;
    }
    return cached?.models ?? [];
  } catch {
    return cached?.models ?? [];
  } finally {
    clearTimeout(timer);
  }
}

export async function refreshDiscoveredModels(force = false): Promise<void> {
  if (force) {
    discoveredModelsCache.clear();
  }
  const tasks: Array<Promise<unknown>> = [];

  if (!process.env.GROQ_MODELS?.trim()) {
    const groqKeys = [...splitKeys(process.env.GROQ_API_KEY), ...splitKeys(process.env.GROQ_API_KEYS)];
    if (groqKeys.length > 0) {
      tasks.push(discoverOpenAiCompatModels('groq', groqKeys[0]));
    }
  }
  if (!process.env.GROK_MODELS?.trim()) {
    const grokKeys = [
      ...splitKeys(process.env.GROK_API_KEY),
      ...splitKeys(process.env.XAI_API_KEY),
      ...splitKeys(process.env.GROK_API_KEYS),
      ...splitKeys(process.env.XAI_API_KEYS),
    ];
    if (grokKeys.length > 0) {
      tasks.push(discoverOpenAiCompatModels('grok', grokKeys[0]));
    }
  }
  if (tasks.length > 0) {
    await Promise.allSettled(tasks);
  }
}

function getConfiguredModels(): Record<AiProvider, string[]> {
  const groqDiscovered = discoveredModelsCache.get('groq')?.models;
  const grokDiscovered = discoveredModelsCache.get('grok')?.models;

  const groqModels = process.env.GROQ_MODELS?.trim()
    ? splitModels(process.env.GROQ_MODELS, process.env.GROQ_MODEL, DEFAULT_GROQ_MODELS)
    : groqDiscovered && groqDiscovered.length > 0
      ? process.env.GROQ_MODEL?.trim()
        ? Array.from(new Set([process.env.GROQ_MODEL.trim(), ...groqDiscovered]))
        : groqDiscovered
      : splitModels(undefined, process.env.GROQ_MODEL, DEFAULT_GROQ_MODELS);

  const grokModels = process.env.GROK_MODELS?.trim()
    ? splitModels(process.env.GROK_MODELS, process.env.GROK_MODEL, DEFAULT_GROK_MODELS)
    : grokDiscovered && grokDiscovered.length > 0
      ? process.env.GROK_MODEL?.trim()
        ? Array.from(new Set([process.env.GROK_MODEL.trim(), ...grokDiscovered]))
        : grokDiscovered
      : splitModels(undefined, process.env.GROK_MODEL, DEFAULT_GROK_MODELS);

  return {
    gemini: splitModels(process.env.GEMINI_MODELS, process.env.GEMINI_MODEL, DEFAULT_GEMINI_MODELS),
    groq: groqModels,
    grok: grokModels,
  };
}

function buildKeyPool(): KeySlot[] {
  const slots: KeySlot[] = [];
  const modelsByProvider = getConfiguredModels();

  const pushProviderSlots = (provider: AiProvider, keys: string[]) => {
    const models = modelsByProvider[provider];
    // Order model-major across keys so consecutive requests spread across different models AND keys
    models.forEach((model) => {
      keys.forEach((apiKey, keyIdx) => {
        const id = `${provider}-${keyIdx + 1}:${model}`;
        const health = slotHealth.get(id);
        slots.push({
          id,
          provider,
          apiKey,
          model,
          cooldownUntil: health?.cooldownUntil ?? 0,
          consecutiveErrors: health?.consecutiveErrors ?? 0,
          lastError: health?.lastError ?? null,
        });
      });
    });
  };

  const geminiKeys = Array.from(
    new Set([...splitKeys(process.env.GEMINI_API_KEY), ...splitKeys(process.env.GEMINI_API_KEYS)])
  );
  pushProviderSlots('gemini', geminiKeys);

  const groqKeys = Array.from(
    new Set([...splitKeys(process.env.GROQ_API_KEY), ...splitKeys(process.env.GROQ_API_KEYS)])
  );
  pushProviderSlots('groq', groqKeys);

  const grokKeys = Array.from(
    new Set([
      ...splitKeys(process.env.GROK_API_KEY),
      ...splitKeys(process.env.XAI_API_KEY),
      ...splitKeys(process.env.GROK_API_KEYS),
      ...splitKeys(process.env.XAI_API_KEYS),
    ])
  );
  pushProviderSlots('grok', grokKeys);

  return slots;
}

export function getAiPoolStatus() {
  const now = Date.now();
  const slots = buildKeyPool();
  const modelsByProvider = getConfiguredModels();

  const keyCounts: Record<AiProvider, number> = {
    gemini: new Set([...splitKeys(process.env.GEMINI_API_KEY), ...splitKeys(process.env.GEMINI_API_KEYS)]).size,
    groq: new Set([...splitKeys(process.env.GROQ_API_KEY), ...splitKeys(process.env.GROQ_API_KEYS)]).size,
    grok: new Set([
      ...splitKeys(process.env.GROK_API_KEY),
      ...splitKeys(process.env.XAI_API_KEY),
      ...splitKeys(process.env.GROK_API_KEYS),
      ...splitKeys(process.env.XAI_API_KEYS),
    ]).size,
  };

  const providers: Array<{
    provider: AiProvider;
    label: string;
    configuredKeys: number;
    availableKeys: number;
    cooldownKeys: number;
    configuredSlots: number;
    availableSlots: number;
    cooldownSlots: number;
    model: string;
    models: string[];
    envHint: string;
  }> = [
    {
      provider: 'gemini',
      label: 'Gemini',
      configuredKeys: keyCounts.gemini,
      availableKeys: 0,
      cooldownKeys: 0,
      configuredSlots: 0,
      availableSlots: 0,
      cooldownSlots: 0,
      model: modelsByProvider.gemini[0] || 'gemini-helium',
      models: modelsByProvider.gemini,
      envHint: 'GEMINI_API_KEY / GEMINI_MODELS',
    },
    {
      provider: 'groq',
      label: 'Groq (Free tốc độ cao)',
      configuredKeys: keyCounts.groq,
      availableKeys: 0,
      cooldownKeys: 0,
      configuredSlots: 0,
      availableSlots: 0,
      cooldownSlots: 0,
      model: modelsByProvider.groq[0] || 'llama-3.3-70b-versatile',
      models: modelsByProvider.groq,
      envHint: 'GROQ_API_KEY / GROQ_MODELS',
    },
    {
      provider: 'grok',
      label: 'xAI Grok',
      configuredKeys: keyCounts.grok,
      availableKeys: 0,
      cooldownKeys: 0,
      configuredSlots: 0,
      availableSlots: 0,
      cooldownSlots: 0,
      model: modelsByProvider.grok[0] || 'grok-3-mini',
      models: modelsByProvider.grok,
      envHint: 'GROK_API_KEY / GROK_MODELS',
    },
  ];

  const byProv = new Map(providers.map((p) => [p.provider, p]));
  const healthyKeyIds = new Map<AiProvider, Set<string>>([
    ['gemini', new Set()],
    ['groq', new Set()],
    ['grok', new Set()],
  ]);
  for (const s of slots) {
    const entry = byProv.get(s.provider);
    if (!entry) continue;
    entry.configuredSlots++;
    const keyPart = s.id.split(':')[0];
    if (s.cooldownUntil > now) {
      entry.cooldownSlots++;
    } else {
      entry.availableSlots++;
      healthyKeyIds.get(s.provider)?.add(keyPart);
    }
  }
  for (const p of providers) {
    p.availableKeys = healthyKeyIds.get(p.provider)?.size ?? 0;
    p.cooldownKeys = Math.max(0, p.configuredKeys - p.availableKeys);
  }

  const usageRows = db
    .prepare(
      `SELECT
        provider,
        COUNT(*) AS total_calls,
        SUM(CASE WHEN status = 'ok' THEN 1 ELSE 0 END) AS ok_calls,
        SUM(CASE WHEN status = 'rate_limited' THEN 1 ELSE 0 END) AS rate_limited_calls,
        SUM(CASE WHEN status = 'error' THEN 1 ELSE 0 END) AS error_calls,
        COALESCE(SUM(estimated_tokens), 0) AS total_tokens,
        COALESCE(AVG(CASE WHEN status = 'ok' THEN latency_ms END), 0) AS avg_latency_ms
      FROM ai_usage_logs
      GROUP BY provider`
    )
    .all() as Array<{
    provider: string;
    total_calls: number;
    ok_calls: number;
    rate_limited_calls: number;
    error_calls: number;
    total_tokens: number;
    avg_latency_ms: number;
  }>;

  const totalConfiguredKeys = keyCounts.gemini + keyCounts.groq + keyCounts.grok;
  const totalAvailableKeys = providers.reduce((sum, p) => sum + p.availableKeys, 0);

  return {
    totalConfiguredKeys,
    totalAvailableKeys,
    totalConfiguredSlots: slots.length,
    totalAvailableSlots: slots.filter((s) => s.cooldownUntil <= now).length,
    providers,
    usage: usageRows.map((u) => ({
      ...u,
      avg_latency_ms: Math.round(u.avg_latency_ms || 0),
    })),
  };
}

function orderSlotsForStrategy(slots: KeySlot[], strategy: AiStrategy): KeySlot[] {
  const now = Date.now();
  const rotated: KeySlot[] = [];
  if (slots.length > 0) {
    const start = roundRobinCursor % slots.length;
    roundRobinCursor = (roundRobinCursor + 1) % slots.length;
    for (let i = 0; i < slots.length; i++) {
      rotated.push(slots[(start + i) % slots.length]);
    }
  }

  const priorityOrder: Record<AiStrategy, AiProvider[] | null> = {
    auto: null,
    gemini_first: ['gemini', 'groq', 'grok'],
    groq_first: ['groq', 'gemini', 'grok'],
    grok_first: ['grok', 'groq', 'gemini'],
  };

  const order = priorityOrder[strategy];
  const healthy = rotated.filter((s) => s.cooldownUntil <= now);
  const cooling = rotated.filter((s) => s.cooldownUntil > now).sort((a, b) => a.cooldownUntil - b.cooldownUntil);

  const sortByProvider = (list: KeySlot[]) => {
    if (!order) return list;
    return [...list].sort((a, b) => order.indexOf(a.provider) - order.indexOf(b.provider));
  };

  return [...sortByProvider(healthy), ...sortByProvider(cooling)];
}

function recordUsage(params: {
  slot: KeySlot;
  status: 'ok' | 'rate_limited' | 'error';
  candidatesCount: number;
  estimatedTokens: number;
  latencyMs: number;
  errorSummary?: string;
}) {
  try {
    db.prepare(
      `INSERT INTO ai_usage_logs (
        provider, model, slot_label, status, candidates_count,
        estimated_tokens, latency_ms, error_summary, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      params.slot.provider,
      params.slot.model,
      params.slot.id,
      params.status,
      params.candidatesCount,
      params.estimatedTokens,
      params.latencyMs,
      params.errorSummary ? params.errorSummary.slice(0, 200) : null,
      new Date().toISOString()
    );
  } catch (err) {
    console.error('Failed to log AI usage:', err);
  }
}

function markSlotSuccess(slot: KeySlot) {
  slotHealth.set(slot.id, { cooldownUntil: 0, consecutiveErrors: 0, lastError: null });
}

function isUnsupportedModelError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err);
  return /404|model_not_found|does not exist|not found|decommissioned|unsupported/i.test(msg);
}

function markSlotFailure(slot: KeySlot, isRateLimit: boolean, message: string, isUnsupported = false) {
  const prev = slotHealth.get(slot.id);
  const nextCount = (prev?.consecutiveErrors ?? 0) + 1;
  const duration = isUnsupported
    ? COOLDOWN_UNSUPPORTED_MODEL_MS
    : isRateLimit
      ? COOLDOWN_RATE_LIMIT_MS
      : COOLDOWN_ERROR_MS;
  slotHealth.set(slot.id, {
    cooldownUntil: Date.now() + duration,
    consecutiveErrors: nextCount,
    lastError: message.slice(0, 160),
  });
}

function isRateLimitError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err);
  return /429|rate.?limit|resource_exhausted|quota|too many requests/i.test(msg);
}

function heuristicFallbackBrand(c: CandidateLink): string {
  const fromAlt = c.image_alt.trim();
  if (fromAlt && fromAlt.length <= 40) return fromAlt;
  const fromText = c.anchor_text.trim();
  if (fromText && fromText.length <= 36) return fromText;
  return c.target_domain.split('.')[0] || c.target_domain;
}

function getHostname(urlStr: string): string {
  try {
    return new URL(urlStr).hostname.toLowerCase().replace(/^www\./, '');
  } catch {
    return '';
  }
}

function shortenUrlForPrompt(raw: string): string {
  try {
    const u = new URL(raw);
    const shortPath = u.pathname.length > 48 ? `${u.pathname.slice(0, 46)}…` : u.pathname;
    const hasQuery = u.search ? '?...' : '';
    return `${u.hostname}${shortPath}${hasQuery}`;
  } catch {
    return raw.slice(0, 72);
  }
}

function extractJsonObject(text: string): string {
  const trimmed = text.trim();
  const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fenced) return fenced[1].trim();
  const start = trimmed.indexOf('{');
  const end = trimmed.lastIndexOf('}');
  if (start !== -1 && end > start) {
    return trimmed.slice(start, end + 1);
  }
  return trimmed;
}

function estimateTokens(inputText: string, outputText: string): number {
  return Math.max(1, Math.round((inputText.length + outputText.length) / 4));
}

const SYSTEM_PROMPT =
  'Bạn là chuyên gia kiểm toán SEO & quảng cáo Publisher tại Việt Nam (web bóng đá, soi kèo, tin tức, SEO/Pub). Hãy phân loại các liên kết trích xuất từ DOM thành: "banner" (thẻ <a> bọc ảnh quảng cáo), "affiliate" (link /go/, /out/, /ref/, ?aff=), "textlink" (link văn bản quảng cáo/SEO), "backlink" (liên kết sang domain khác), "iframe_ad" (iframe QC), "internal_promo" (quảng bá nội bộ), hoặc "ignore" (link rác kỹ thuật như w3.org, CDN, font, chính sách). Tuyệt đối không bịa thêm URL. Trả lời bằng JSON hợp lệ và tiếng Việt ngắn gọn.';

function buildCompactPrompt(sourceUrl: string, pageTitle: string, candidates: CandidateLink[]): string {
  // Compact keys save ~45–55% tokens on free-tier APIs while keeping full target URLs in SQLite
  const compact = candidates.map((c) => {
    const obj: Record<string, unknown> = {
      i: c.id,
      k: c.source_kind === 'anchor_image' ? 'img' : c.source_kind === 'iframe' ? 'if' : 'txt',
      u: shortenUrlForPrompt(c.target_url),
      e: c.is_external ? 1 : 0,
      p: c.placement_hint,
    };
    if (c.anchor_text) obj.t = c.anchor_text.slice(0, 80);
    if (c.image_url) obj.m = shortenUrlForPrompt(c.image_url);
    if (c.image_alt) obj.a = c.image_alt.slice(0, 60);
    if (c.rel_attr) obj.r = c.rel_attr;
    if (c.is_redirect_path) obj.rd = 1;
    if (c.context_hint) obj.c = c.context_hint.slice(0, 60);
    return obj;
  });

  return `Trang: ${sourceUrl} | Tiêu đề: ${pageTitle || 'không có'}
Phân loại từng item theo ID ("i"). Trả JSON đúng schema:
{"summary":"2 câu tóm tắt tiếng Việt","classifications":[{"id":"c1","category":"banner|textlink|backlink|affiliate|iframe_ad|internal_promo|ignore","brand_name":"tên brand","placement":"header|catfish|floating_side|popup|sidebar|in_content|footer|menu|unknown","is_ad":true,"confidence":85,"note":"lý do ngắn"}]}

Data (${compact.length} items):
${JSON.stringify(compact)}`;
}

async function callGeminiSlot(slot: KeySlot, promptText: string): Promise<{ text: string }> {
  const client = new GoogleGenAI({
    apiKey: slot.apiKey,
    httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
  });

  const interaction = await client.interactions.create({
    model: slot.model,
    store: false,
    system_instruction: SYSTEM_PROMPT,
    input: [{ type: 'text', text: promptText }],
    response_format: {
      type: 'text',
      mime_type: 'application/json',
      schema: {
        type: 'object',
        properties: {
          summary: { type: 'string' },
          classifications: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                id: { type: 'string' },
                category: {
                  type: 'string',
                  enum: [
                    'banner',
                    'textlink',
                    'backlink',
                    'affiliate',
                    'iframe_ad',
                    'internal_promo',
                    'ignore',
                  ],
                },
                brand_name: { type: 'string' },
                placement: {
                  type: 'string',
                  enum: [
                    'header',
                    'catfish',
                    'floating_side',
                    'popup',
                    'sidebar',
                    'in_content',
                    'footer',
                    'menu',
                    'unknown',
                  ],
                },
                is_ad: { type: 'boolean' },
                confidence: { type: 'integer' },
                note: { type: 'string' },
              },
              required: ['id', 'category', 'brand_name', 'placement', 'is_ad', 'confidence', 'note'],
            },
          },
        },
        required: ['summary', 'classifications'],
      },
    },
  });

  return { text: interaction.output_text?.trim() || '{}' };
}

async function callOpenAiCompatSlot(
  slot: KeySlot,
  endpoint: string,
  promptText: string
): Promise<{ text: string }> {
  const runRequest = async (useJsonMode: boolean) => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
    try {
      const body: Record<string, unknown> = {
        model: slot.model,
        temperature: 0.1,
        messages: [
          { role: 'system', content: SYSTEM_PROMPT },
          { role: 'user', content: promptText },
        ],
      };
      if (useJsonMode) {
        body.response_format = { type: 'json_object' };
      }

      const res = await fetch(endpoint, {
        method: 'POST',
        signal: controller.signal,
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${slot.apiKey}`,
        },
        body: JSON.stringify(body),
      });

      if (!res.ok) {
        const errBody = await res.text().catch(() => '');
        throw new Error(`HTTP ${res.status}: ${errBody.slice(0, 180)}`);
      }

      const data = (await res.json()) as {
        choices?: Array<{ message?: { content?: string } }>;
      };
      const content = data.choices?.[0]?.message?.content?.trim() || '{}';
      return { text: extractJsonObject(content) };
    } finally {
      clearTimeout(timer);
    }
  };

  try {
    return await runRequest(true);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (/HTTP 400.*(response_format|json_validate_failed|json mode|structured)/i.test(msg)) {
      return await runRequest(false);
    }
    throw err;
  }
}

async function invokeSlot(slot: KeySlot, promptText: string): Promise<string> {
  if (slot.provider === 'gemini') {
    return (await callGeminiSlot(slot, promptText)).text;
  }
  if (slot.provider === 'groq') {
    return (
      await callOpenAiCompatSlot(
        slot,
        'https://api.groq.com/openai/v1/chat/completions',
        promptText
      )
    ).text;
  }
  return (
    await callOpenAiCompatSlot(slot, 'https://api.x.ai/v1/chat/completions', promptText)
  ).text;
}

interface RawAiBatchResponse {
  summary?: string;
  classifications?: Array<{
    id: string;
    category: string;
    brand_name?: string;
    placement?: string;
    is_ad?: boolean;
    confidence?: number;
    note?: string;
  }>;
}

async function classifyBatchWithRotation(params: {
  sourceUrl: string;
  pageTitle: string;
  batch: CandidateLink[];
  strategy: AiStrategy;
}): Promise<{
  parsed: RawAiBatchResponse;
  slot: KeySlot;
  attempts: number;
  tokens: number;
}> {
  await refreshDiscoveredModels();
  const allSlots = buildKeyPool();
  if (allSlots.length === 0) {
    throw new Error(
      'Chưa cấu hình khóa AI nào (GEMINI_API_KEY / GROQ_API_KEY / GROK_API_KEY) trong Settings > Secrets.'
    );
  }

  const ordered = orderSlotsForStrategy(allSlots, params.strategy);
  const promptText = buildCompactPrompt(params.sourceUrl, params.pageTitle, params.batch);
  const errors: string[] = [];

  for (let i = 0; i < ordered.length; i++) {
    const slot = ordered[i];
    const started = Date.now();
    try {
      const rawText = await invokeSlot(slot, promptText);
      const parsed = JSON.parse(extractJsonObject(rawText)) as RawAiBatchResponse;
      const tokens = estimateTokens(promptText, rawText);
      markSlotSuccess(slot);
      recordUsage({
        slot,
        status: 'ok',
        candidatesCount: params.batch.length,
        estimatedTokens: tokens,
        latencyMs: Date.now() - started,
      });
      return { parsed, slot, attempts: i + 1, tokens };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      const rateLimited = isRateLimitError(err);
      const unsupported = isUnsupportedModelError(err);
      markSlotFailure(slot, rateLimited, msg, unsupported);
      recordUsage({
        slot,
        status: rateLimited ? 'rate_limited' : 'error',
        candidatesCount: params.batch.length,
        estimatedTokens: 0,
        latencyMs: Date.now() - started,
        errorSummary: msg,
      });
      errors.push(
        `${slot.provider.toUpperCase()}:${slot.model} (${
          unsupported ? 'model không hỗ trợ' : rateLimited ? 'giới hạn token' : 'lỗi'
        })`
      );
    }
  }

  throw new Error(
    `Tất cả khóa AI đều tạm hết hạn mức hoặc gặp lỗi (${errors.join(', ')}). Vui lòng thử lại sau ít phút hoặc bổ sung khóa miễn phí trong Settings > Secrets.`
  );
}

export async function classifyCandidatesWithAiPool(params: {
  sourceUrl: string;
  pageTitle: string;
  candidates: CandidateLink[];
  strategy?: AiStrategy;
}): Promise<AiAnalysisOutput> {
  const { sourceUrl, pageTitle, candidates, strategy = 'auto' } = params;

  if (candidates.length === 0) {
    return {
      summary:
        'Không phát hiện liên kết banner, backlink ngoài hoặc quảng cáo nào trong mã HTML của trang.',
      items: [],
      providerUsed: 'gemini',
      modelUsed: 'none',
      rotatedAttempts: 0,
      estimatedTokens: 0,
    };
  }

  const mapById = new Map(candidates.map((c) => [c.id, c]));
  const seenIds = new Set<string>();
  const items: ClassifiedLink[] = [];
  const summaries: string[] = [];

  let totalAttempts = 0;
  let totalTokens = 0;
  let primaryProvider: AiProvider = 'gemini';
  let primaryModel = 'gemini-helium';

  // Split large candidate lists into compact chunks to maximize free-tier TPM compatibility
  for (let offset = 0; offset < candidates.length; offset += BATCH_SIZE) {
    const batch = candidates.slice(offset, offset + BATCH_SIZE);
    const result = await classifyBatchWithRotation({
      sourceUrl,
      pageTitle,
      batch,
      strategy,
    });

    totalAttempts += result.attempts;
    totalTokens += result.tokens;
    primaryProvider = result.slot.provider;
    primaryModel = result.slot.model;

    if (result.parsed.summary?.trim()) {
      summaries.push(result.parsed.summary.trim());
    }

    for (const row of result.parsed.classifications || []) {
      const candidate = mapById.get(row.id);
      if (!candidate || seenIds.has(row.id)) continue;
      seenIds.add(row.id);

      const cat = VALID_CATEGORIES.has(row.category) ? row.category : 'backlink';
      if (cat === 'ignore') continue;

      const placement: PlacementType = VALID_PLACEMENTS.has(row.placement as PlacementType)
        ? (row.placement as PlacementType)
        : candidate.placement_hint;

      items.push({
        category: cat as LinkCategory,
        target_url: candidate.target_url,
        target_domain: candidate.target_domain,
        anchor_text: candidate.anchor_text,
        image_url: candidate.image_url,
        image_alt: candidate.image_alt,
        image_size: candidate.image_size,
        rel_attr: candidate.rel_attr,
        link_type: candidate.link_type,
        placement,
        brand_name: (row.brand_name || '').trim().slice(0, 80) || heuristicFallbackBrand(candidate),
        is_external: candidate.is_external,
        is_ad: Boolean(row.is_ad || cat === 'banner' || cat === 'affiliate' || cat === 'iframe_ad'),
        confidence: Math.max(0, Math.min(100, Math.round(Number(row.confidence) || 75))),
        ai_note: (row.note || '').trim().slice(0, 240),
      });
    }
  }

  // Keep any external image banner accidentally omitted by AI
  for (const c of candidates) {
    if (!seenIds.has(c.id) && c.source_kind === 'anchor_image' && c.is_external) {
      items.push({
        category: 'banner',
        target_url: c.target_url,
        target_domain: c.target_domain,
        anchor_text: c.anchor_text,
        image_url: c.image_url,
        image_alt: c.image_alt,
        image_size: c.image_size,
        rel_attr: c.rel_attr,
        link_type: c.link_type,
        placement: c.placement_hint,
        brand_name: heuristicFallbackBrand(c),
        is_external: c.is_external,
        is_ad: true,
        confidence: 70,
        ai_note: 'Tự động giữ lại vì là liên kết bọc ảnh trỏ ra domain ngoài.',
      });
    }
  }

  return {
    summary:
      summaries[0] ||
      `Đã phân tích ${candidates.length} liên kết bằng ${primaryProvider.toUpperCase()} và ghi nhận ${items.length} banner/backlink.`,
    items,
    providerUsed: primaryProvider,
    modelUsed: primaryModel,
    rotatedAttempts: totalAttempts,
    estimatedTokens: totalTokens,
  };
}

// URL Context fallback strictly uses Gemini pool keys (with rotation across multiple Gemini keys)
export async function analyzeWithUrlContextFallback(targetUrl: string): Promise<AiAnalysisOutput> {
  const siteDomain = getHostname(targetUrl);
  const geminiSlots = buildKeyPool().filter((s) => s.provider === 'gemini');
  if (geminiSlots.length === 0) {
    throw new Error('Chế độ URL Context yêu cầu ít nhất 1 khóa GEMINI_API_KEY trong Settings > Secrets.');
  }

  const ordered = orderSlotsForStrategy(geminiSlots, 'gemini_first');
  const promptText = `Hãy truy cập trực tiếp URL: ${targetUrl}
Liệt kê tất cả link banner quảng cáo, đối tác/nhà tài trợ, link affiliate (/go/, /out/, ?ref=) và backlink trỏ ra domain ngoài thực sự có trên trang.
Trả JSON: {"summary":"tóm tắt tiếng Việt","items":[{"category":"banner|textlink|backlink|affiliate|iframe_ad|internal_promo","target_url":"https://...","anchor_text":"","image_url":"","image_alt":"","rel_attr":"","link_type":"dofollow|nofollow|sponsored|ugc","placement":"header|catfish|floating_side|popup|sidebar|in_content|footer|menu|unknown","brand_name":"","is_ad":true,"confidence":80,"ai_note":""}]}`;

  let lastErr: unknown = null;

  for (let i = 0; i < ordered.length; i++) {
    const slot = ordered[i];
    const started = Date.now();
    try {
      const client = new GoogleGenAI({
        apiKey: slot.apiKey,
        httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
      });

      const interaction = await client.interactions.create({
        model: slot.model,
        store: false,
        tools: [{ type: 'url_context' }],
        system_instruction:
          'Chỉ trả về các liên kết, banner thực sự xuất hiện trên trang qua url_context. Nếu bị chặn, trả items rỗng và giải thích bằng tiếng Việt.',
        input: promptText,
        response_format: {
          type: 'text',
          mime_type: 'application/json',
          schema: {
            type: 'object',
            properties: {
              summary: { type: 'string' },
              items: {
                type: 'array',
                items: {
                  type: 'object',
                  properties: {
                    category: {
                      type: 'string',
                      enum: [
                        'banner',
                        'textlink',
                        'backlink',
                        'affiliate',
                        'iframe_ad',
                        'internal_promo',
                      ],
                    },
                    target_url: { type: 'string' },
                    anchor_text: { type: 'string' },
                    image_url: { type: 'string' },
                    image_alt: { type: 'string' },
                    rel_attr: { type: 'string' },
                    link_type: {
                      type: 'string',
                      enum: ['dofollow', 'nofollow', 'sponsored', 'ugc'],
                    },
                    placement: {
                      type: 'string',
                      enum: [
                        'header',
                        'catfish',
                        'floating_side',
                        'popup',
                        'sidebar',
                        'in_content',
                        'footer',
                        'menu',
                        'unknown',
                      ],
                    },
                    brand_name: { type: 'string' },
                    is_ad: { type: 'boolean' },
                    confidence: { type: 'integer' },
                    ai_note: { type: 'string' },
                  },
                  required: ['category', 'target_url', 'brand_name', 'placement', 'link_type'],
                },
              },
            },
            required: ['summary', 'items'],
          },
        },
      });

      const rawText = interaction.output_text?.trim() || '{}';
      const parsed = JSON.parse(extractJsonObject(rawText)) as {
        summary?: string;
        items?: Array<Record<string, unknown>>;
      };

      const safeItems: ClassifiedLink[] = [];
      for (const row of parsed.items || []) {
        const rawHref = String(row.target_url || '').trim();
        if (!/^https?:\/\//i.test(rawHref)) continue;
        let parsedHref: URL;
        try {
          parsedHref = new URL(rawHref);
        } catch {
          continue;
        }
        const targetDomain = parsedHref.hostname.toLowerCase().replace(/^www\./, '');
        const rawImg =
          typeof row.image_url === 'string' && /^https?:\/\//i.test(row.image_url.trim())
            ? row.image_url.trim()
            : null;
        const category =
          VALID_CATEGORIES.has(String(row.category)) && row.category !== 'ignore'
            ? (String(row.category) as LinkCategory)
            : 'backlink';
        const linkType = VALID_LINK_TYPES.has(row.link_type as LinkType)
          ? (row.link_type as LinkType)
          : 'dofollow';
        const placement = VALID_PLACEMENTS.has(row.placement as PlacementType)
          ? (row.placement as PlacementType)
          : 'unknown';

        safeItems.push({
          category,
          target_url: parsedHref.toString(),
          target_domain: targetDomain,
          anchor_text: String(row.anchor_text || '').trim().slice(0, 160),
          image_url: rawImg,
          image_alt: String(row.image_alt || '').trim().slice(0, 140),
          image_size: null,
          rel_attr: String(row.rel_attr || '').trim().slice(0, 60),
          link_type: linkType,
          placement,
          brand_name: String(row.brand_name || targetDomain).trim().slice(0, 80),
          is_external: targetDomain !== siteDomain,
          is_ad: Boolean(row.is_ad ?? (category === 'banner' || category === 'affiliate')),
          confidence: Math.max(0, Math.min(100, Math.round(Number(row.confidence) || 70))),
          ai_note: String(row.ai_note || 'Trích xuất qua Gemini URL Context.').trim().slice(0, 240),
        });
      }

      const tokens = estimateTokens(promptText, rawText);
      markSlotSuccess(slot);
      recordUsage({
        slot,
        status: 'ok',
        candidatesCount: safeItems.length,
        estimatedTokens: tokens,
        latencyMs: Date.now() - started,
      });

      return {
        summary:
          String(parsed.summary || '').trim() ||
          `Chế độ AI URL Context đã tìm thấy ${safeItems.length} liên kết.`,
        items: safeItems,
        providerUsed: slot.provider,
        modelUsed: slot.model,
        rotatedAttempts: i + 1,
        estimatedTokens: tokens,
      };
    } catch (err) {
      lastErr = err;
      const msg = err instanceof Error ? err.message : String(err);
      const rateLimited = isRateLimitError(err);
      const unsupported = isUnsupportedModelError(err);
      markSlotFailure(slot, rateLimited, msg, unsupported);
      recordUsage({
        slot,
        status: rateLimited ? 'rate_limited' : 'error',
        candidatesCount: 0,
        estimatedTokens: 0,
        latencyMs: Date.now() - started,
        errorSummary: msg,
      });
    }
  }

  throw lastErr instanceof Error ? lastErr : new Error('Tất cả khóa Gemini đều không khả dụng.');
}

export interface PopupCandidateSummary {
  id: string;
  tag: string;
  idAttr: string;
  classAttr: string;
  role: string;
  buttons: string[];
  textSnippet: string;
  externalLinks: number;
  imageCount: number;
  hasAdSignals: boolean;
}

export interface PopupDecision {
  id: string;
  action: 'dismiss' | 'keep_ad' | 'ignore';
  label: string;
  reason: string;
}

const POPUP_SYSTEM_PROMPT =
  'Bạn là chuyên gia phân tích giao diện web để loại bỏ popup chắn màn hình lần đầu trước khi quét banner & quảng cáo. Với mỗi phần tử overlay/modal/popup ứng viên, hãy chọn đúng 1 hành động: "dismiss" (popup xác nhận tuổi 18+, cookie consent, điều khoản, thông báo chào mừng, yêu cầu đăng nhập/tải app chắn trang — KHÔNG phải banner QC nhà tài trợ), "keep_ad" (popup chứa banner/link quảng cáo nhà cái/nhãn hàng bên ngoài cần giữ lại để kiểm toán QC), hoặc "ignore" (không phải popup chắn màn hình, chỉ là thành phần trang bình thường). Trả JSON hợp lệ và ngắn gọn bằng tiếng Việt.';

async function runCustomJsonPromptWithPool(params: {
  systemPrompt: string;
  userPrompt: string;
  strategy: AiStrategy;
  timeoutMs?: number;
}): Promise<{ text: string; slot: KeySlot; tokens: number }> {
  await refreshDiscoveredModels();
  const allSlots = buildKeyPool();
  if (allSlots.length === 0) {
    throw new Error('Không có khóa AI nào khả dụng.');
  }

  const ordered = orderSlotsForStrategy(allSlots, params.strategy);
  const timeoutMs = params.timeoutMs ?? 15_000;
  let lastErr: unknown = null;

  for (const slot of ordered) {
    const started = Date.now();
    try {
      let rawText = '{}';
      if (slot.provider === 'gemini') {
        const client = new GoogleGenAI({
          apiKey: slot.apiKey,
          httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
        });
        const interaction = await client.interactions.create({
          model: slot.model,
          store: false,
          system_instruction: params.systemPrompt,
          input: [{ type: 'text', text: params.userPrompt }],
          response_format: {
            type: 'text',
            mime_type: 'application/json',
          },
        });
        rawText = interaction.output_text?.trim() || '{}';
      } else {
        const endpoint =
          slot.provider === 'groq'
            ? 'https://api.groq.com/openai/v1/chat/completions'
            : 'https://api.x.ai/v1/chat/completions';

        const runReq = async (useJsonMode: boolean) => {
          const controller = new AbortController();
          const timer = setTimeout(() => controller.abort(), timeoutMs);
          try {
            const body: Record<string, unknown> = {
              model: slot.model,
              temperature: 0.1,
              messages: [
                { role: 'system', content: params.systemPrompt },
                { role: 'user', content: params.userPrompt },
              ],
            };
            if (useJsonMode) {
              body.response_format = { type: 'json_object' };
            }
            const res = await fetch(endpoint, {
              method: 'POST',
              signal: controller.signal,
              headers: {
                'Content-Type': 'application/json',
                Authorization: `Bearer ${slot.apiKey}`,
              },
              body: JSON.stringify(body),
            });
            if (!res.ok) {
              const errBody = await res.text().catch(() => '');
              throw new Error(`HTTP ${res.status}: ${errBody.slice(0, 180)}`);
            }
            const data = (await res.json()) as {
              choices?: Array<{ message?: { content?: string } }>;
            };
            return extractJsonObject(data.choices?.[0]?.message?.content?.trim() || '{}');
          } finally {
            clearTimeout(timer);
          }
        };

        try {
          rawText = await runReq(true);
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          if (/HTTP 400.*(response_format|json_validate_failed|json mode|structured)/i.test(msg)) {
            rawText = await runReq(false);
          } else {
            throw err;
          }
        }
      }

      const tokens = estimateTokens(params.systemPrompt + params.userPrompt, rawText);
      markSlotSuccess(slot);
      recordUsage({
        slot,
        status: 'ok',
        candidatesCount: 1,
        estimatedTokens: tokens,
        latencyMs: Date.now() - started,
      });
      return { text: extractJsonObject(rawText), slot, tokens };
    } catch (err) {
      lastErr = err;
      const msg = err instanceof Error ? err.message : String(err);
      const rateLimited = isRateLimitError(err);
      const unsupported = isUnsupportedModelError(err);
      markSlotFailure(slot, rateLimited, msg, unsupported);
      recordUsage({
        slot,
        status: rateLimited ? 'rate_limited' : 'error',
        candidatesCount: 0,
        estimatedTokens: 0,
        latencyMs: Date.now() - started,
        errorSummary: msg,
      });
    }
  }

  throw lastErr instanceof Error ? lastErr : new Error('Tất cả slot AI đều thất bại khi phân tích popup.');
}

export async function detectPopupsWithAiPool(params: {
  sourceUrl: string;
  candidates: PopupCandidateSummary[];
  strategy: AiStrategy;
}): Promise<{ decisions: PopupDecision[]; providerUsed: AiProvider; modelUsed: string }> {
  const userPrompt = `Trang: ${params.sourceUrl}
Phân loại các phần tử có thể là popup/modal/overlay đầu trang sau:
${JSON.stringify(params.candidates)}

Trả về JSON đúng định dạng:
{"decisions":[{"id":"p1","action":"dismiss|keep_ad|ignore","label":"tên ngắn popup (ví dụ: Popup 18+)","reason":"lý do ngắn"}]}`;

  const result = await runCustomJsonPromptWithPool({
    systemPrompt: POPUP_SYSTEM_PROMPT,
    userPrompt,
    strategy: params.strategy,
    timeoutMs: 12_000,
  });

  const parsed = JSON.parse(result.text) as { decisions?: Array<Record<string, unknown>> };
  const validActions = new Set(['dismiss', 'keep_ad', 'ignore']);
  const decisions: PopupDecision[] = (parsed.decisions || []).map((row) => {
    const rawAction = String(row.action || 'ignore');
    return {
      id: String(row.id || ''),
      action: validActions.has(rawAction) ? (rawAction as PopupDecision['action']) : 'ignore',
      label: String(row.label || 'Popup đầu trang').trim().slice(0, 60),
      reason: String(row.reason || '').trim().slice(0, 140),
    };
  });

  return {
    decisions,
    providerUsed: result.slot.provider,
    modelUsed: result.slot.model,
  };
}

export interface SiteContentCheckResult {
  ok: boolean;
  hasContent: boolean;
  reason: string;
  usedAi: boolean;
  providerUsed?: AiProvider;
  modelUsed?: string;
}

const CONTENT_CHECK_SYSTEM_PROMPT =
  'Bạn là chuyên gia kiểm duyệt website SEO/Pub. Dựa trên dữ liệu thô lấy được từ trang web (URL, mã HTTP, tiêu đề, độ dài văn bản, số liên kết, số ảnh, cờ SPA/SSR và đoạn trích nội dung), hãy tự phân tích và quyết định trang web này có đang hoạt động với nội dung thực sự để quét quảng cáo/backlink hay không (has_content: true hoặc false). Trả về JSON hợp lệ với lý do ngắn gọn, rõ ràng bằng tiếng Việt.';

export async function checkSiteContentWithAiPool(params: {
  url: string;
  httpStatus: number;
  pageTitle: string;
  textSnippet: string;
  textLength: number;
  linksCount: number;
  imagesCount: number;
  hasNextOrSpaData?: boolean;
  strategy: AiStrategy;
}): Promise<SiteContentCheckResult> {
  const payload = {
    url: params.url,
    http_status: params.httpStatus,
    title: params.pageTitle.slice(0, 120),
    text_length: params.textLength,
    links_count: params.linksCount,
    images_count: params.imagesCount,
    spa_data: Boolean(params.hasNextOrSpaData),
    snippet: params.textSnippet.slice(0, 900),
  };

  try {
    const res = await runCustomJsonPromptWithPool({
      systemPrompt: CONTENT_CHECK_SYSTEM_PROMPT,
      userPrompt: `Tự phân tích và quyết định cho trang web sau:\n${JSON.stringify(payload)}\n\nTrả JSON: {"has_content":true,"reason":"lý do ngắn gọn tiếng Việt"}`,
      strategy: params.strategy,
      timeoutMs: 12_000,
    });
    const parsed = JSON.parse(res.text) as { has_content?: unknown; reason?: unknown };
    if (typeof parsed.has_content !== 'boolean') {
      return {
        ok: false,
        hasContent: false,
        reason: 'AI trả về kết quả không hợp lệ, chưa thể đánh giá trang.',
        usedAi: true,
        providerUsed: res.slot.provider,
        modelUsed: res.slot.model,
      };
    }
    const reasonText = String(parsed.reason || '').trim().slice(0, 220);
    return {
      ok: true,
      hasContent: parsed.has_content,
      reason:
        reasonText ||
        (parsed.has_content
          ? 'AI đánh giá trang có nội dung hoạt động.'
          : 'AI đánh giá trang không có nội dung hợp lệ để quét.'),
      usedAi: true,
      providerUsed: res.slot.provider,
      modelUsed: res.slot.model,
    };
  } catch (err) {
    const detail = err instanceof Error ? err.message : 'lỗi không xác định';
    return {
      ok: false,
      hasContent: false,
      reason: `Không thể gọi AI kiểm tra trang: ${detail.slice(0, 160)}`,
      usedAi: false,
    };
  }
}


import { db } from './db.ts';
import { assertSafePublicUrl } from './ssrf.ts';

export type SettingValueType = 'url' | 'number' | 'text';
export type SettingSource = 'ui' | 'env' | 'default' | 'unset';

export interface NonSecretSettingDef {
  key: string;
  label: string;
  description: string;
  group: 'M5 API' | 'Hệ thống';
  type: SettingValueType;
  placeholder: string;
  defaultValue: string;
  min?: number;
  max?: number;
}

export interface SecretEnvDef {
  key: string;
  label: string;
  description: string;
  group: 'M5 API' | 'AI Providers' | 'Runtime';
  kind: 'secret' | 'model' | 'runtime';
  altEnvKeys?: string[];
  multiKey?: boolean;
}

/**
 * Registry of non-secret configuration variables that can be safely edited in the Settings UI.
 * To expose another non-secret env variable in the future, append an entry here.
 * NEVER add API keys, tokens, passwords, or private credentials to this list.
 */
export const NON_SECRET_SETTING_DEFS: NonSecretSettingDef[] = [
  {
    key: 'M5_API_BASE_URL',
    label: 'M5 API Base URL',
    description:
      'Địa chỉ gốc của hệ thống M5 (ví dụ: https://m5.example.com). Dùng cho đồng bộ SEO M5 và đối chiếu domain.',
    group: 'M5 API',
    type: 'url',
    placeholder: 'https://m5.example.com',
    defaultValue: '',
  },
  {
    key: 'M5_REQUEST_TIMEOUT_MS',
    label: 'Timeout gọi API M5 (ms)',
    description: 'Thời gian chờ tối đa cho mỗi request tới M5 API (từ 3000 đến 60000 ms).',
    group: 'M5 API',
    type: 'number',
    placeholder: '15000',
    defaultValue: '15000',
    min: 3000,
    max: 60000,
  },
  {
    key: 'DEFAULT_SCAN_GROUP',
    label: 'Nhóm mặc định khi thêm website',
    description: 'Nhóm gắn mặc định cho website mới khi không nhập tên nhóm hoặc đồng bộ không có brand.',
    group: 'Hệ thống',
    type: 'text',
    placeholder: 'SEO/Pub',
    defaultValue: 'SEO/Pub',
  },
];

/**
 * Read-only catalog of server-side secrets and runtime env variables.
 * Values of secrets are NEVER returned to the client and NEVER written via UI/API.
 */
export const SERVER_ENV_DEFS: SecretEnvDef[] = [
  {
    key: 'M5_CHECK_API_KEY',
    label: 'M5 Check API Key',
    description: 'Khóa xác thực header x-api-key khi gọi /api/external/m5-seo-domains và /api/external/m5-check.',
    group: 'M5 API',
    kind: 'secret',
  },
  {
    key: 'GEMINI_API_KEY',
    label: 'Gemini API Key',
    description: 'Khóa API Google Gemini (có thể thêm nhiều khóa qua GEMINI_API_KEYS phân tách dấu phẩy).',
    group: 'AI Providers',
    kind: 'secret',
    altEnvKeys: ['GEMINI_API_KEYS'],
    multiKey: true,
  },
  {
    key: 'GEMINI_MODEL',
    label: 'Gemini Model / Rotation',
    description: 'Tên model mặc định hoặc danh sách xoay vòng (GEMINI_MODELS).',
    group: 'AI Providers',
    kind: 'model',
    altEnvKeys: ['GEMINI_MODELS'],
  },
  {
    key: 'GROQ_API_KEY',
    label: 'Groq API Key',
    description: 'Khóa API Groq Free (có thể thêm nhiều khóa qua GROQ_API_KEYS).',
    group: 'AI Providers',
    kind: 'secret',
    altEnvKeys: ['GROQ_API_KEYS'],
    multiKey: true,
  },
  {
    key: 'GROQ_MODEL',
    label: 'Groq Model / Rotation',
    description: 'Model mặc định hoặc danh sách xoay vòng (GROQ_MODELS).',
    group: 'AI Providers',
    kind: 'model',
    altEnvKeys: ['GROQ_MODELS'],
  },
  {
    key: 'GROK_API_KEY',
    label: 'xAI Grok API Key',
    description: 'Khóa API xAI Grok (hỗ trợ XAI_API_KEY, GROK_API_KEYS, XAI_API_KEYS).',
    group: 'AI Providers',
    kind: 'secret',
    altEnvKeys: ['XAI_API_KEY', 'GROK_API_KEYS', 'XAI_API_KEYS'],
    multiKey: true,
  },
  {
    key: 'GROK_MODEL',
    label: 'xAI Grok Model / Rotation',
    description: 'Model mặc định hoặc danh sách xoay vòng (GROK_MODELS).',
    group: 'AI Providers',
    kind: 'model',
    altEnvKeys: ['GROK_MODELS'],
  },
  {
    key: 'PORT',
    label: 'Server Port',
    description: 'Cổng chạy Express server trên máy chủ (mặc định 3000 hoặc 3200).',
    group: 'Runtime',
    kind: 'runtime',
  },
  {
    key: 'VITE_BASE_PATH',
    label: 'Base Path',
    description: 'Đường dẫn subpath triển khai ứng dụng (mặc định /linklen/).',
    group: 'Runtime',
    kind: 'runtime',
  },
  {
    key: 'HMR_PORT',
    label: 'Vite HMR Port',
    description: 'Cổng WebSocket HMR khi chạy dev để tránh xung đột port.',
    group: 'Runtime',
    kind: 'runtime',
  },
  {
    key: 'CHROMIUM_EXECUTABLE_PATH',
    label: 'Chromium Executable Path',
    description: 'Đường dẫn trình duyệt Chromium tùy chỉnh (nếu không dùng mặc định của Playwright).',
    group: 'Runtime',
    kind: 'runtime',
  },
];

const NON_SECRET_DEF_MAP = new Map(NON_SECRET_SETTING_DEFS.map((d) => [d.key, d]));

function splitKeyCount(raw: string | undefined): number {
  if (!raw) return 0;
  return raw
    .split(/[,\n;\r]+/)
    .map((s) => s.trim())
    .filter(Boolean).length;
}

function getStoredOverrides(): Map<string, { value: string; updated_at: string }> {
  const rows = db
    .prepare('SELECT key, value, updated_at FROM app_settings')
    .all() as Array<{ key: string; value: string; updated_at: string }>;
  const map = new Map<string, { value: string; updated_at: string }>();
  for (const row of rows) {
    if (NON_SECRET_DEF_MAP.has(row.key)) {
      map.set(row.key, { value: row.value, updated_at: row.updated_at });
    }
  }
  return map;
}

export function getEffectiveSetting(key: string): {
  value: string;
  source: SettingSource;
  envValuePresent: boolean;
  updatedAt: string | null;
} {
  const def = NON_SECRET_DEF_MAP.get(key);
  if (!def) {
    return { value: '', source: 'unset', envValuePresent: false, updatedAt: null };
  }
  const row = db
    .prepare('SELECT value, updated_at FROM app_settings WHERE key = ?')
    .get(key) as { value: string; updated_at: string } | undefined;

  const envRaw = (process.env[key] || '').trim();
  const envValuePresent = envRaw.length > 0;

  if (row && row.value.trim().length > 0) {
    return {
      value: row.value.trim(),
      source: 'ui',
      envValuePresent,
      updatedAt: row.updated_at,
    };
  }
  if (envValuePresent) {
    return {
      value: envRaw,
      source: 'env',
      envValuePresent: true,
      updatedAt: null,
    };
  }
  if (def.defaultValue) {
    return {
      value: def.defaultValue,
      source: 'default',
      envValuePresent: false,
      updatedAt: null,
    };
  }
  return { value: '', source: 'unset', envValuePresent: false, updatedAt: null };
}

export function getEffectiveM5BaseUrl(): { baseUrl: string; source: SettingSource } {
  const res = getEffectiveSetting('M5_API_BASE_URL');
  return {
    baseUrl: res.value.replace(/\/+$/, ''),
    source: res.source,
  };
}

export function getEffectiveM5TimeoutMs(): number {
  const res = getEffectiveSetting('M5_REQUEST_TIMEOUT_MS');
  const num = Number(res.value);
  if (!Number.isFinite(num) || num < 3000 || num > 60000) return 15_000;
  return Math.round(num);
}

export function getEffectiveDefaultScanGroup(): string {
  const res = getEffectiveSetting('DEFAULT_SCAN_GROUP');
  return res.value || 'SEO/Pub';
}

export function listSettingsPayload() {
  const overrides = getStoredOverrides();

  const editable = NON_SECRET_SETTING_DEFS.map((def) => {
    const ov = overrides.get(def.key);
    const envRaw = (process.env[def.key] || '').trim();
    const hasEnv = envRaw.length > 0;
    const effective = getEffectiveSetting(def.key);
    return {
      key: def.key,
      label: def.label,
      description: def.description,
      group: def.group,
      type: def.type,
      placeholder: def.placeholder,
      defaultValue: def.defaultValue,
      min: def.min,
      max: def.max,
      value: effective.value,
      overrideValue: ov ? ov.value : null,
      hasEnvFallback: hasEnv,
      source: effective.source,
      updatedAt: effective.updatedAt,
    };
  });

  const serverEnv = SERVER_ENV_DEFS.map((def) => {
    const keysToCheck = [def.key, ...(def.altEnvKeys || [])];
    if (def.kind === 'secret') {
      const configuredKeys = new Set<string>();
      for (const k of keysToCheck) {
        const val = (process.env[k] || '').trim();
        if (!val) continue;
        if (def.multiKey) {
          for (const part of val.split(/[,\n;\r]+/)) {
            const trimmed = part.trim();
            if (trimmed) configuredKeys.add(trimmed);
          }
        } else {
          configuredKeys.add(k);
        }
      }
      const keyCount = def.multiKey ? configuredKeys.size : configuredKeys.size > 0 ? 1 : 0;
      const activeEnvNames = keysToCheck.filter((k) => splitKeyCount(process.env[k]) > 0);
      return {
        key: def.key,
        label: def.label,
        description: def.description,
        group: def.group,
        kind: def.kind,
        configured: keyCount > 0,
        keyCount: def.multiKey ? keyCount : undefined,
        activeEnvNames,
        valuePreview: null as string | null,
      };
    }

    // Non-secret model/runtime display values (read-only)
    const activeEntries = keysToCheck
      .map((k) => ({ k, v: (process.env[k] || '').trim() }))
      .filter((x) => x.v.length > 0);

    const preview =
      activeEntries.length > 0
        ? activeEntries.map((x) => x.v).join(' · ')
        : def.key === 'VITE_BASE_PATH'
          ? '/linklen/ (mặc định)'
          : def.key === 'PORT'
            ? '3000 (mặc định)'
            : null;

    return {
      key: def.key,
      label: def.label,
      description: def.description,
      group: def.group,
      kind: def.kind,
      configured: activeEntries.length > 0,
      keyCount: undefined,
      activeEnvNames: activeEntries.map((x) => x.k),
      valuePreview: preview,
    };
  });

  const envTemplate = [
    '# External M5 SEO & Domain Check API (server-side only)',
    'M5_API_BASE_URL=',
    'M5_CHECK_API_KEY=',
    '',
    '# AI Provider API Keys (at least one required)',
    'GEMINI_API_KEY=',
    'GROQ_API_KEY=',
    'GROK_API_KEY=',
    '',
    '# Optional Models',
    'GEMINI_MODEL=gemini-helium',
    'GROQ_MODEL=llama-3.3-70b-versatile',
    'GROK_MODEL=grok-3-mini',
    '',
    '# Server Runtime',
    'PORT=3200',
    'VITE_BASE_PATH=/linklen/',
    'HMR_PORT=24688',
  ].join('\n');

  return {
    editable,
    serverEnv,
    envTemplate,
  };
}

export async function updateNonSecretSettings(
  updates: Record<string, string>
): Promise<{ updatedKeys: string[] }> {
  const entries = Object.entries(updates);
  if (entries.length === 0) {
    throw new Error('Không có thiết lập nào để cập nhật');
  }

  const normalized: Array<{ key: string; value: string }> = [];

  for (const [key, rawValue] of entries) {
    const def = NON_SECRET_DEF_MAP.get(key);
    if (!def) {
      throw new Error(
        `Biến "${key}" không được phép chỉnh sửa qua giao diện web (chỉ biến không nhạy cảm trong danh sách mới được hỗ trợ).`
      );
    }

    const trimmed = String(rawValue ?? '').trim();

    if (trimmed === '') {
      normalized.push({ key, value: '' });
      continue;
    }

    if (def.type === 'url') {
      if (trimmed.length > 500) {
        throw new Error(`${def.label} quá dài (tối đa 500 ký tự).`);
      }
      let candidate = trimmed;
      if (!/^https?:\/\//i.test(candidate)) {
        candidate = `https://${candidate}`;
      }
      const parsed = await assertSafePublicUrl(candidate);
      if (parsed.username || parsed.password) {
        throw new Error(`${def.label} không được chứa thông tin đăng nhập.`);
      }
      const cleanBase = `${parsed.protocol}//${parsed.host}${parsed.pathname}`.replace(/\/+$/, '');
      normalized.push({ key, value: cleanBase });
      continue;
    }

    if (def.type === 'number') {
      const num = Number(trimmed);
      if (!Number.isFinite(num)) {
        throw new Error(`${def.label} phải là số hợp lệ.`);
      }
      const rounded = Math.round(num);
      if (def.min !== undefined && rounded < def.min) {
        throw new Error(`${def.label} tối thiểu là ${def.min}.`);
      }
      if (def.max !== undefined && rounded > def.max) {
        throw new Error(`${def.label} tối đa là ${def.max}.`);
      }
      normalized.push({ key, value: String(rounded) });
      continue;
    }

    if (trimmed.length > 100) {
      throw new Error(`${def.label} quá dài (tối đa 100 ký tự).`);
    }
    normalized.push({ key, value: trimmed });
  }

  const now = new Date().toISOString();
  const upsertStmt = db.prepare(`
    INSERT INTO app_settings (key, value, updated_at)
    VALUES (?, ?, ?)
    ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at
  `);
  const deleteStmt = db.prepare('DELETE FROM app_settings WHERE key = ?');

  const tx = db.transaction(() => {
    for (const item of normalized) {
      if (item.value === '') {
        deleteStmt.run(item.key);
      } else {
        upsertStmt.run(item.key, item.value, now);
      }
    }
  });
  tx();

  return { updatedKeys: normalized.map((n) => n.key) };
}

export function resetNonSecretSetting(key: string): boolean {
  if (!NON_SECRET_DEF_MAP.has(key)) {
    return false;
  }
  db.prepare('DELETE FROM app_settings WHERE key = ?').run(key);
  return true;
}

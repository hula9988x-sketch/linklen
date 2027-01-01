import fs from 'node:fs';
import path from 'node:path';
import type { Browser } from 'playwright-core';
import { SCREENSHOTS_DIR } from './db.ts';
import { assertSafePublicUrl } from './ssrf.ts';

const CANDIDATE_EXECUTABLES = [
  process.env.CHROMIUM_EXECUTABLE_PATH,
  '/ms-playwright/chrome-headless-shell-linux64/chrome-headless-shell',
  '/ms-playwright/chromium_headless_shell-1247/chrome-headless-shell-linux64/chrome-headless-shell',
  '/usr/bin/chromium',
  '/usr/bin/chromium-browser',
  '/usr/bin/google-chrome',
].filter((p): p is string => Boolean(p));

function findExecutablePath(): string | null {
  for (const candidate of CANDIDATE_EXECUTABLES) {
    try {
      if (fs.existsSync(candidate)) {
        return candidate;
      }
    } catch {
      // ignore
    }
  }
  return null;
}

export function resolveSafeScreenshotPath(filename: string): string | null {
  if (!/^[a-zA-Z0-9._-]+\.(?:jpe?g|png)$/.test(filename)) return null;
  const resolved = path.resolve(SCREENSHOTS_DIR, filename);
  if (!resolved.startsWith(SCREENSHOTS_DIR + path.sep)) return null;
  return resolved;
}

let activeCaptures = 0;
const MAX_CONCURRENT_CAPTURES = 2;
const captureQueue: Array<() => void> = [];

function acquireSlot(): Promise<void> {
  if (activeCaptures < MAX_CONCURRENT_CAPTURES) {
    activeCaptures++;
    return Promise.resolve();
  }
  return new Promise((resolve) => {
    captureQueue.push(() => {
      activeCaptures++;
      resolve();
    });
  });
}

function releaseSlot() {
  activeCaptures = Math.max(0, activeCaptures - 1);
  const next = captureQueue.shift();
  if (next) next();
}

export async function captureSiteScreenshot(params: {
  siteId: number;
  url: string;
  timeoutMs?: number;
}): Promise<{ ok: boolean; filename?: string; error?: string }> {
  const safeSiteId = Math.floor(Number(params.siteId));
  if (!Number.isInteger(safeSiteId) || safeSiteId <= 0) {
    return { ok: false, error: 'ID site không hợp lệ' };
  }

  let safeUrl: URL;
  try {
    safeUrl = await assertSafePublicUrl(params.url);
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : 'URL không hợp lệ' };
  }

  const executablePath = findExecutablePath();
  if (!executablePath) {
    return { ok: false, error: 'Máy chủ chưa có trình duyệt headless Chromium để chụp hình.' };
  }

  const filename = `site-${safeSiteId}.jpg`;
  const targetPath = resolveSafeScreenshotPath(filename);
  if (!targetPath) {
    return { ok: false, error: 'Đường dẫn ảnh chụp không hợp lệ' };
  }

  await acquireSlot();
  let browser: Browser | null = null;
  try {
    const { chromium } = await import('playwright-core');
    browser = await chromium.launch({
      executablePath,
      headless: true,
      args: [
        '--no-sandbox',
        '--disable-setuid-sandbox',
        '--disable-dev-shm-usage',
        '--disable-gpu',
      ],
    });

    const context = await browser.newContext({
      viewport: { width: 1280, height: 720 },
      userAgent:
        'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
      ignoreHTTPSErrors: true,
    });

    const page = await context.newPage();

    // Validate document navigations against SSRF blocklist and skip heavy media downloads
    await page.route('**/*', async (route) => {
      const req = route.request();
      const resourceType = req.resourceType();
      if (resourceType === 'media' || resourceType === 'websocket') {
        await route.abort();
        return;
      }
      if (resourceType === 'document') {
        try {
          await assertSafePublicUrl(req.url());
        } catch {
          await route.abort();
          return;
        }
      }
      await route.continue();
    });

    await page.goto(safeUrl.toString(), {
      waitUntil: 'domcontentloaded',
      timeout: params.timeoutMs ?? 12_000,
    });

    // Brief settle for client-side parked-domain scripts/styles
    await page.waitForTimeout(1200);

    await page.screenshot({
      path: targetPath,
      type: 'jpeg',
      quality: 75,
      fullPage: false,
      timeout: 8000,
    });

    return { ok: true, filename };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message.slice(0, 180) : 'Không thể chụp hình trang web',
    };
  } finally {
    if (browser) {
      await browser.close().catch(() => {});
    }
    releaseSlot();
  }
}

import { logger } from '../config/logger';

export interface AuthorisedBrowserTarget {
  url: string;
  allowedDomain: string;
  selector?: string;
}

interface PlaywrightLike {
  chromium: {
    launch(opts: { headless: boolean }): Promise<{
      newContext(opts: { userAgent: string }): Promise<{
        newPage(): Promise<{
          goto(
            url: string,
            opts: { waitUntil: string; timeout: number }
          ): Promise<{ status(): number } | null>;
          title(): Promise<string>;
          locator(selector: string): { first(): { innerText(): Promise<string> } };
        }>;
      }>;
      close(): Promise<void>;
    }>;
  };
}

/**
 * Runs an authorised browser workflow ONLY for explicitly permitted organisation URLs
 * (for example, an organisation's own public resource portal or permitted public pages).
 * Strictly refuses credentialed/anti-bot bypass or third-party scraping outside allowlist.
 */
export async function runAuthorisedBrowserWorkflow(target: AuthorisedBrowserTarget): Promise<{
  title: string;
  textExcerpt: string;
  status: number;
}> {
  const parsed = new URL(target.url);
  if (
    parsed.hostname !== target.allowedDomain &&
    !parsed.hostname.endsWith(`.${target.allowedDomain}`)
  ) {
    throw new Error(
      `Target domain ${parsed.hostname} is not in authorised domain ${target.allowedDomain}`
    );
  }

  // Dynamic require so core API remains bootable even if Playwright browser binaries are absent.
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const playwright = require('playwright') as PlaywrightLike;
  const browser = await playwright.chromium.launch({ headless: true });
  try {
    const context = await browser.newContext({
      userAgent: 'SocialIntelligenceOS/1.0 AuthorisedWorkflow',
    });
    const page = await context.newPage();
    const response = await page.goto(target.url, {
      waitUntil: 'domcontentloaded',
      timeout: 15000,
    });
    const status = response?.status() ?? 0;

    if (status === 401 || status === 403 || status === 429) {
      throw new Error(`Authorised target returned HTTP ${status}; aborting without bypass.`);
    }

    const title = await page.title();
    const textContent = target.selector
      ? await page.locator(target.selector).first().innerText()
      : await page.locator('body').first().innerText();

    logger.info('Authorised Playwright workflow completed', { url: target.url, status });
    return {
      title,
      textExcerpt: textContent.slice(0, 4000).trim(),
      status,
    };
  } finally {
    await browser.close();
  }
}

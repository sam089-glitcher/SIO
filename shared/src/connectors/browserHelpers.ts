import { Page } from 'playwright';

const CAPTCHA_SIGNALS = [
  'captcha',
  'verify you are human',
  'are you a robot',
  'security check',
  'challenge',
  'arkose',
  'unusual activity',
  'confirm you’re human',
  "confirm you're human",
];

const RATE_LIMIT_SIGNALS = [
  'too many requests',
  'rate limit exceeded',
  'slow down',
  'try again in a few minutes',
];

export async function detectPageRestrictions(page: Page): Promise<{
  captchaDetected: boolean;
  rateLimited: boolean;
  url: string;
}> {
  const url = page.url();
  const bodyText = await page
    .evaluate(() => (document.body?.innerText || '').slice(0, 4000).toLowerCase())
    .catch(() => '');

  const hasCaptchaFrame =
    (await page
      .locator('iframe[src*="recaptcha"], iframe[src*="hcaptcha"], iframe[src*="turnstile"], iframe[src*="arkose"]')
      .count()
      .catch(() => 0)) > 0;

  const captchaDetected =
    hasCaptchaFrame ||
    url.toLowerCase().includes('/challenge') ||
    url.toLowerCase().includes('/checkpoint') ||
    CAPTCHA_SIGNALS.some((s) => bodyText.includes(s));

  const rateLimited = RATE_LIMIT_SIGNALS.some((s) => bodyText.includes(s));

  return { captchaDetected, rateLimited, url };
}

export function extractHashtags(text: string): string[] {
  const matches = text.match(/#[A-Za-z0-9_]+/g) || [];
  return Array.from(new Set(matches.map((t) => t.toLowerCase())));
}

export function politeDelay(ms = 1200): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** Let client-rendered results settle, with a hard bound for busy social feeds. */
export async function settleSearchPage(page: Page): Promise<void> {
  await page.waitForLoadState('domcontentloaded', { timeout: 5000 }).catch(() => {});
  await page.waitForLoadState('networkidle', { timeout: 1800 }).catch(() => {});
  await page.waitForTimeout(350);
}

/** Scroll only the visible results page to trigger ordinary lazy loading. */
export async function scrollVisibleResults(
  page: Page,
  selector: string,
  maxScrolls = 4
): Promise<void> {
  let previousCount = await page.locator(selector).count().catch(() => 0);
  let stablePasses = 0;
  for (let i = 0; i < Math.min(Math.max(maxScrolls, 0), 6); i += 1) {
    await page.evaluate(() => window.scrollBy(0, Math.max(500, window.innerHeight * 0.7)));
    await page.waitForTimeout(500);
    const currentCount = await page.locator(selector).count().catch(() => previousCount);
    stablePasses = currentCount <= previousCount ? stablePasses + 1 : 0;
    previousCount = Math.max(previousCount, currentCount);
    if (stablePasses >= 2) break;
  }
}

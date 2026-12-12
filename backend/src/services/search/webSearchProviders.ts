import { NormalizedQuery } from '@sio/shared';

export interface WebIndexSearchHit {
  title: string | null;
  url: string;
  text: string;
  author: string | null;
  publishedAt: Date | null;
  providerId: string;
  raw?: Record<string, unknown>;
}

export interface WebIndexSearchResponse {
  ok: boolean;
  providerId: string;
  providerLabel: string;
  items: WebIndexSearchHit[];
  rateLimited: boolean;
  notConfigured: boolean;
  errorMessage?: string;
}

export interface WebSearchRequestOptions {
  query: string;
  normalizedQuery?: NormalizedQuery;
  includeDomains: string[];
  limit: number;
  dateFrom?: string;
  dateTo?: string;
}

const EXA_MCP_URL = 'https://mcp.exa.ai/mcp';
let exaFreeCooldownUntil = 0;

export function getConfiguredWebSearchProviderNames(): string[] {
  const names: string[] = [];
  if (process.env.EXA_API_KEY?.trim()) names.push('exa_api');
  if (process.env.TAVILY_API_KEY?.trim()) names.push('tavily_api');
  if (process.env.SERPER_API_KEY?.trim()) names.push('serper_api');
  if (process.env.BRAVE_SEARCH_API_KEY?.trim()) names.push('brave_search_api');
  if (process.env.GOOGLE_CSE_API_KEY?.trim() && process.env.GOOGLE_CSE_CX?.trim()) {
    names.push('google_cse_api');
  }
  return names;
}

export function isExaFreeMcpInCooldown(): boolean {
  return Date.now() < exaFreeCooldownUntil;
}

export function resetExaFreeMcpCooldownForTests(): void {
  exaFreeCooldownUntil = 0;
}

function safeDate(value: unknown): Date | null {
  if (!value || typeof value !== 'string') return null;
  const parsed = new Date(value);
  return Number.isFinite(parsed.getTime()) ? parsed : null;
}

function matchesAnyDomain(rawUrl: string, includeDomains: string[]): boolean {
  try {
    const host = new URL(rawUrl).hostname.toLowerCase();
    return includeDomains.some((d) => {
      const domain = d.toLowerCase();
      return host === domain || host.endsWith(`.${domain}`);
    });
  } catch {
    return false;
  }
}

export function parseExaTextBlocks(text: string, providerId: string): WebIndexSearchHit[] {
  const items: WebIndexSearchHit[] = [];
  const headerRe = /^(Title|URL|Published|Author):\s*(.*)$/;
  const blocks = (`\n${text.trim()}`).split(/\n(?=Title: )/);
  for (const rawBlock of blocks) {
    const block = rawBlock.trim();
    if (!block.startsWith('Title:')) continue;
    const fields: Record<string, string> = {};
    const body: string[] = [];
    const lines = block.split(/\r?\n/);
    let i = 0;
    while (i < lines.length) {
      const m = headerRe.exec(lines[i]);
      if (!m) break;
      fields[m[1].toLowerCase()] = m[2].trim();
      i += 1;
    }
    for (; i < lines.length; i += 1) {
      const trimmed = lines[i].trim();
      if (trimmed === 'Highlights:' || trimmed === 'Text:') continue;
      body.push(lines[i]);
    }
    const cleanField = (val?: string) => (!val || val === 'N/A' ? null : val);
    const url = cleanField(fields.url);
    if (!url) continue;
    items.push({
      title: cleanField(fields.title),
      url,
      text: body.join('\n').trim(),
      author: cleanField(fields.author),
      publishedAt: safeDate(cleanField(fields.published)),
      providerId,
      raw: fields,
    });
  }
  return items;
}

async function searchWithExaApi(opts: WebSearchRequestOptions): Promise<WebIndexSearchResponse> {
  const apiKey = process.env.EXA_API_KEY?.trim();
  if (!apiKey) {
    return {
      ok: false,
      providerId: 'exa_api',
      providerLabel: 'Exa Search API',
      items: [],
      rateLimited: false,
      notConfigured: true,
    };
  }
  const res = await fetch('https://api.exa.ai/search', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-api-key': apiKey },
    body: JSON.stringify({
      query: opts.query,
      numResults: Math.min(20, Math.max(3, opts.limit)),
      includeDomains: opts.includeDomains,
      ...(opts.dateFrom ? { startPublishedDate: new Date(opts.dateFrom).toISOString() } : {}),
      ...(opts.dateTo ? { endPublishedDate: new Date(opts.dateTo).toISOString() } : {}),
      contents: { text: { maxCharacters: 1800 } },
    }),
    signal: AbortSignal.timeout(12_000),
  });
  if (res.status === 429) {
    return {
      ok: false,
      providerId: 'exa_api',
      providerLabel: 'Exa Search API',
      items: [],
      rateLimited: true,
      notConfigured: false,
      errorMessage: 'Exa API rate limit reached (HTTP 429).',
    };
  }
  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    return {
      ok: false,
      providerId: 'exa_api',
      providerLabel: 'Exa Search API',
      items: [],
      rateLimited: false,
      notConfigured: false,
      errorMessage: `Exa API HTTP ${res.status}: ${errText.slice(0, 180)}`,
    };
  }
  const data = (await res.json()) as { results?: Array<Record<string, unknown>> };
  const hits: WebIndexSearchHit[] = [];
  for (const r of data.results || []) {
    const url = typeof r.url === 'string' ? r.url : '';
    if (!url || !matchesAnyDomain(url, opts.includeDomains)) continue;
    hits.push({
      title: typeof r.title === 'string' ? r.title : null,
      url,
      text: typeof r.text === 'string' ? r.text : '',
      author: typeof r.author === 'string' ? r.author : null,
      publishedAt: safeDate(r.publishedDate),
      providerId: 'exa_api',
      raw: r,
    });
  }
  return {
    ok: true,
    providerId: 'exa_api',
    providerLabel: 'Exa Search API',
    items: hits,
    rateLimited: false,
    notConfigured: false,
  };
}

async function searchWithTavily(opts: WebSearchRequestOptions): Promise<WebIndexSearchResponse> {
  const apiKey = process.env.TAVILY_API_KEY?.trim();
  if (!apiKey) {
    return {
      ok: false,
      providerId: 'tavily_api',
      providerLabel: 'Tavily Search API',
      items: [],
      rateLimited: false,
      notConfigured: true,
    };
  }
  const res = await fetch('https://api.tavily.com/search', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      api_key: apiKey,
      query: opts.query,
      max_results: Math.min(20, Math.max(3, opts.limit)),
      include_domains: opts.includeDomains,
      search_depth: 'advanced',
    }),
    signal: AbortSignal.timeout(12_000),
  });
  if (res.status === 429) {
    return {
      ok: false,
      providerId: 'tavily_api',
      providerLabel: 'Tavily Search API',
      items: [],
      rateLimited: true,
      notConfigured: false,
      errorMessage: 'Tavily API rate limit reached (HTTP 429).',
    };
  }
  if (!res.ok) {
    return {
      ok: false,
      providerId: 'tavily_api',
      providerLabel: 'Tavily Search API',
      items: [],
      rateLimited: false,
      notConfigured: false,
      errorMessage: `Tavily HTTP ${res.status}`,
    };
  }
  const data = (await res.json()) as { results?: Array<Record<string, unknown>> };
  const hits: WebIndexSearchHit[] = [];
  for (const r of data.results || []) {
    const url = typeof r.url === 'string' ? r.url : '';
    if (!url || !matchesAnyDomain(url, opts.includeDomains)) continue;
    hits.push({
      title: typeof r.title === 'string' ? r.title : null,
      url,
      text: typeof r.content === 'string' ? r.content : '',
      author: null,
      publishedAt: safeDate(r.published_date),
      providerId: 'tavily_api',
      raw: r,
    });
  }
  return {
    ok: true,
    providerId: 'tavily_api',
    providerLabel: 'Tavily Search API',
    items: hits,
    rateLimited: false,
    notConfigured: false,
  };
}

async function searchWithSerper(opts: WebSearchRequestOptions): Promise<WebIndexSearchResponse> {
  const apiKey = process.env.SERPER_API_KEY?.trim();
  if (!apiKey) {
    return {
      ok: false,
      providerId: 'serper_api',
      providerLabel: 'Serper Search API',
      items: [],
      rateLimited: false,
      notConfigured: true,
    };
  }
  const siteExpr = opts.includeDomains.map((d) => `site:${d}`).join(' OR ');
  const res = await fetch('https://google.serper.dev/search', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-API-KEY': apiKey },
    body: JSON.stringify({
      q: `(${siteExpr}) ${opts.query}`,
      num: Math.min(20, Math.max(3, opts.limit)),
    }),
    signal: AbortSignal.timeout(12_000),
  });
  if (res.status === 429) {
    return {
      ok: false,
      providerId: 'serper_api',
      providerLabel: 'Serper Search API',
      items: [],
      rateLimited: true,
      notConfigured: false,
      errorMessage: 'Serper API rate limit reached.',
    };
  }
  if (!res.ok) {
    return {
      ok: false,
      providerId: 'serper_api',
      providerLabel: 'Serper Search API',
      items: [],
      rateLimited: false,
      notConfigured: false,
      errorMessage: `Serper HTTP ${res.status}`,
    };
  }
  const data = (await res.json()) as { organic?: Array<Record<string, unknown>> };
  const hits: WebIndexSearchHit[] = [];
  for (const r of data.organic || []) {
    const url = typeof r.link === 'string' ? r.link : '';
    if (!url || !matchesAnyDomain(url, opts.includeDomains)) continue;
    hits.push({
      title: typeof r.title === 'string' ? r.title : null,
      url,
      text: typeof r.snippet === 'string' ? r.snippet : '',
      author: null,
      publishedAt: safeDate(r.date),
      providerId: 'serper_api',
      raw: r,
    });
  }
  return {
    ok: true,
    providerId: 'serper_api',
    providerLabel: 'Serper Search API',
    items: hits,
    rateLimited: false,
    notConfigured: false,
  };
}

async function searchWithBrave(opts: WebSearchRequestOptions): Promise<WebIndexSearchResponse> {
  const apiKey = process.env.BRAVE_SEARCH_API_KEY?.trim();
  if (!apiKey) {
    return {
      ok: false,
      providerId: 'brave_search_api',
      providerLabel: 'Brave Search API',
      items: [],
      rateLimited: false,
      notConfigured: true,
    };
  }
  const siteExpr = opts.includeDomains.map((d) => `site:${d}`).join(' OR ');
  const u = new URL('https://api.search.brave.com/res/v1/web/search');
  u.searchParams.set('q', `(${siteExpr}) ${opts.query}`);
  u.searchParams.set('count', String(Math.min(20, Math.max(3, opts.limit))));
  const res = await fetch(u.toString(), {
    headers: { Accept: 'application/json', 'X-Subscription-Token': apiKey },
    signal: AbortSignal.timeout(12_000),
  });
  if (res.status === 429) {
    return {
      ok: false,
      providerId: 'brave_search_api',
      providerLabel: 'Brave Search API',
      items: [],
      rateLimited: true,
      notConfigured: false,
      errorMessage: 'Brave Search API rate limit reached.',
    };
  }
  if (!res.ok) {
    return {
      ok: false,
      providerId: 'brave_search_api',
      providerLabel: 'Brave Search API',
      items: [],
      rateLimited: false,
      notConfigured: false,
      errorMessage: `Brave Search HTTP ${res.status}`,
    };
  }
  const data = (await res.json()) as { web?: { results?: Array<Record<string, unknown>> } };
  const hits: WebIndexSearchHit[] = [];
  for (const r of data.web?.results || []) {
    const url = typeof r.url === 'string' ? r.url : '';
    if (!url || !matchesAnyDomain(url, opts.includeDomains)) continue;
    hits.push({
      title: typeof r.title === 'string' ? r.title : null,
      url,
      text: typeof r.description === 'string' ? r.description : '',
      author: null,
      publishedAt: safeDate(r.page_age),
      providerId: 'brave_search_api',
      raw: r,
    });
  }
  return {
    ok: true,
    providerId: 'brave_search_api',
    providerLabel: 'Brave Search API',
    items: hits,
    rateLimited: false,
    notConfigured: false,
  };
}

async function searchWithGoogleCse(opts: WebSearchRequestOptions): Promise<WebIndexSearchResponse> {
  const apiKey = process.env.GOOGLE_CSE_API_KEY?.trim();
  const cx = process.env.GOOGLE_CSE_CX?.trim();
  if (!apiKey || !cx) {
    return {
      ok: false,
      providerId: 'google_cse_api',
      providerLabel: 'Google Custom Search API',
      items: [],
      rateLimited: false,
      notConfigured: true,
    };
  }
  const siteExpr = opts.includeDomains.map((d) => `site:${d}`).join(' OR ');
  const u = new URL('https://www.googleapis.com/customsearch/v1');
  u.searchParams.set('key', apiKey);
  u.searchParams.set('cx', cx);
  u.searchParams.set('q', `(${siteExpr}) ${opts.query}`);
  u.searchParams.set('num', String(Math.min(10, Math.max(3, opts.limit))));
  const res = await fetch(u.toString(), { signal: AbortSignal.timeout(12_000) });
  if (res.status === 429) {
    return {
      ok: false,
      providerId: 'google_cse_api',
      providerLabel: 'Google Custom Search API',
      items: [],
      rateLimited: true,
      notConfigured: false,
      errorMessage: 'Google CSE quota/rate limit reached.',
    };
  }
  if (!res.ok) {
    return {
      ok: false,
      providerId: 'google_cse_api',
      providerLabel: 'Google Custom Search API',
      items: [],
      rateLimited: false,
      notConfigured: false,
      errorMessage: `Google CSE HTTP ${res.status}`,
    };
  }
  const data = (await res.json()) as { items?: Array<Record<string, unknown>> };
  const hits: WebIndexSearchHit[] = [];
  for (const r of data.items || []) {
    const url = typeof r.link === 'string' ? r.link : '';
    if (!url || !matchesAnyDomain(url, opts.includeDomains)) continue;
    hits.push({
      title: typeof r.title === 'string' ? r.title : null,
      url,
      text: typeof r.snippet === 'string' ? r.snippet : '',
      author: null,
      publishedAt: null,
      providerId: 'google_cse_api',
      raw: r,
    });
  }
  return {
    ok: true,
    providerId: 'google_cse_api',
    providerLabel: 'Google Custom Search API',
    items: hits,
    rateLimited: false,
    notConfigured: false,
  };
}

async function searchWithExaFreeMcp(opts: WebSearchRequestOptions): Promise<WebIndexSearchResponse> {
  if (isExaFreeMcpInCooldown()) {
    return {
      ok: false,
      providerId: 'exa_free_mcp',
      providerLabel: 'Agent Reach Exa Web Index',
      items: [],
      rateLimited: true,
      notConfigured: false,
      errorMessage: 'Exa free hosted MCP is in shared rate-limit cooldown.',
    };
  }

  const siteExpr = opts.includeDomains.map((d) => `site:${d}`).join(' OR ');
  const fullQuery = `${siteExpr} ${opts.query}`.trim();
  const payload = {
    jsonrpc: '2.0',
    id: 1,
    method: 'tools/call',
    params: {
      name: 'web_search_exa',
      arguments: {
        query: fullQuery,
        objective: fullQuery,
        numResults: Math.min(12, Math.max(3, opts.limit)),
      },
    },
  };

  try {
    const res = await fetch(EXA_MCP_URL, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json, text/event-stream',
      },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(10_000),
    });

    if (res.status === 429) {
      exaFreeCooldownUntil = Date.now() + 15 * 60 * 1000;
      return {
        ok: false,
        providerId: 'exa_free_mcp',
        providerLabel: 'Agent Reach Exa Web Index',
        items: [],
        rateLimited: true,
        notConfigured: false,
        errorMessage: 'Exa free MCP rate limit reached (HTTP 429).',
      };
    }

    const raw = await res.text();
    const lines = raw
      .split(/\r?\n/)
      .filter((l) => l.startsWith('data:'))
      .map((l) => l.slice(5).trim());
    const lastJson = lines.length > 0 ? lines[lines.length - 1] : raw;
    const rpc = JSON.parse(lastJson) as {
      error?: { code?: number; message?: string };
      result?: { isError?: boolean; content?: Array<{ type?: string; text?: string }> };
    };
    const msgText =
      rpc.error?.message ||
      (rpc.result?.content || [])
        .filter((c) => c.type === 'text')
        .map((c) => c.text || '')
        .join('\n');

    if (rpc.error || rpc.result?.isError) {
      const isLimit = /429|rate[ _-]?limit|too many requests|quota|exhaust/i.test(msgText);
      if (isLimit) {
        exaFreeCooldownUntil = Date.now() + 15 * 60 * 1000;
      }
      return {
        ok: false,
        providerId: 'exa_free_mcp',
        providerLabel: 'Agent Reach Exa Web Index',
        items: [],
        rateLimited: isLimit,
        notConfigured: false,
        errorMessage: msgText.slice(0, 220) || 'Exa MCP returned an error.',
      };
    }

    const parsed = parseExaTextBlocks(msgText, 'exa_free_mcp').filter((it) =>
      matchesAnyDomain(it.url, opts.includeDomains)
    );
    return {
      ok: true,
      providerId: 'exa_free_mcp',
      providerLabel: 'Agent Reach Exa Web Index',
      items: parsed,
      rateLimited: false,
      notConfigured: false,
    };
  } catch (err) {
    return {
      ok: false,
      providerId: 'exa_free_mcp',
      providerLabel: 'Agent Reach Exa Web Index',
      items: [],
      rateLimited: false,
      notConfigured: false,
      errorMessage: err instanceof Error ? err.message : 'Exa MCP request failed.',
    };
  }
}

export async function executeCompliantWebSearch(
  opts: WebSearchRequestOptions
): Promise<WebIndexSearchResponse> {
  const configuredFns = [
    searchWithExaApi,
    searchWithTavily,
    searchWithSerper,
    searchWithBrave,
    searchWithGoogleCse,
  ];

  let lastFailure: WebIndexSearchResponse | null = null;
  for (const fn of configuredFns) {
    const res = await fn(opts).catch((err) => ({
      ok: false,
      providerId: 'web_search',
      providerLabel: 'Web Search API',
      items: [],
      rateLimited: false,
      notConfigured: false,
      errorMessage: err instanceof Error ? err.message : 'Web search failed.',
    }));
    if (res.notConfigured) continue;
    if (res.ok) return res;
    lastFailure = res;
  }

  // Fallback to free unauthenticated Exa MCP only when configured providers weren't available
  const mcpRes = await searchWithExaFreeMcp(opts);
  if (mcpRes.ok) return mcpRes;

  return (
    lastFailure || {
      ...mcpRes,
      notConfigured: getConfiguredWebSearchProviderNames().length === 0 && !mcpRes.rateLimited,
    }
  );
}

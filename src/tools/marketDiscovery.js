import { queryExternalSearchMcps } from '../mcp/clientBridge.js';

const DEFAULT_SOURCES = ['yc', 'producthunt', 'techcrunch', 'crunchbase', 'acquisition'];

/**
 * Query open-source yc-oss dataset (https://yc-oss.github.io/api/companies/top.json)
 * to dynamically discover popular YC companies matching a category/keyword without hardcoding.
 * @param {string} topic
 */
async function searchYcOssTopCompanies(topic) {
  try {
    const res = await fetch('https://yc-oss.github.io/api/companies/top.json', {
      signal: AbortSignal.timeout(4500),
    });
    if (!res.ok) return [];
    const companies = await res.json();
    if (!Array.isArray(companies)) return [];

    const terms = String(topic || '')
      .toLowerCase()
      .split(/\s+/)
      .filter((t) => t.length > 2);

    const scored = companies
      .map((c) => {
        const hay = `${c.name || ''} ${c.one_liner || ''} ${c.long_description || ''} ${(
          c.tags || []
        ).join(' ')} ${(c.industries || []).join(' ')}`.toLowerCase();
        let hits = 0;
        for (const term of terms) {
          if (hay.includes(term)) hits += 1;
        }
        return { c, hits };
      })
      .filter((x) => x.hits > 0)
      .sort((a, b) => b.hits - a.hits)
      .slice(0, 8);

    return scored.map(({ c }) => ({
      source: 'YC Top Companies (yc-oss)',
      title: `${c.name} — ${c.one_liner || ''}`.trim(),
      url: c.website || c.url || '',
      snippet: (c.one_liner || c.long_description || '').slice(0, 220),
      extractedName: c.name || '',
    }));
  } catch {
    return [];
  }
}

/**
 * Search Hacker News Algolia API (zero-key open API) for Launch YC / Show HN companies in the category.
 * @param {string} topic
 */
async function searchHnAndYc(topic) {
  try {
    const q = encodeURIComponent(`${topic} Launch YC OR Show HN`);
    const res = await fetch(`https://hn.algolia.com/api/v1/search?query=${q}&tags=story&hitsPerPage=10`, {
      signal: AbortSignal.timeout(4500),
    });
    if (!res.ok) return [];
    const data = await res.json();
    return (data.hits || []).map((h) => ({
      source: /Launch YC|YC/i.test(h.title || '') ? 'Y Combinator (HN)' : 'Hacker News (Show HN)',
      title: h.title || '',
      url: h.url || `https://news.ycombinator.com/item?id=${h.objectID}`,
      snippet: (h.story_text || '').replace(/<[^>]+>/g, '').slice(0, 220),
      points: h.points || 0,
    }));
  } catch {
    return [];
  }
}

/**
 * Search open-source SearXNG (if SEARXNG_URL is set) across startup ecosystems
 * (YC, Product Hunt, TechCrunch, Crunchbase, Acquisition.com).
 * @param {string} query
 */
async function searchViaSearxng(query) {
  const baseUrl = process.env.SEARXNG_URL;
  if (!baseUrl) return [];
  try {
    const res = await fetch(
      `${baseUrl.replace(/\/$/, '')}/search?q=${encodeURIComponent(query)}&format=json`,
      { signal: AbortSignal.timeout(5000) }
    );
    if (!res.ok) return [];
    const data = await res.json();
    return (data.results || []).slice(0, 8).map((r) => ({
      source: 'SearXNG',
      title: r.title || '',
      url: r.url || '',
      snippet: (r.content || '').slice(0, 220),
    }));
  } catch {
    return [];
  }
}

/**
 * Zero-key DuckDuckGo HTML/Lite fallback targeted at startup ecosystems when SearXNG isn't configured.
 * @param {string} query
 * @param {string} sourceLabel
 */
async function searchDuckDuckGoLite(query, sourceLabel) {
  try {
    const res = await fetch(`https://html.duckduckgo.com/html/?q=${encodeURIComponent(query)}`, {
      headers: {
        'User-Agent': 'Mozilla/5.0 (compatible; BrandForge/0.1; +https://github.com/brandforge)',
      },
      signal: AbortSignal.timeout(5000),
    });
    if (!res.ok) return [];
    const html = await res.text();
    const hits = [];
    const linkRe = /<a[^>]*class="result__a"[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/gi;
    let match;
    while ((match = linkRe.exec(html)) !== null && hits.length < 5) {
      const url = match[1];
      const title = match[2].replace(/<[^>]+>/g, '').trim();
      if (title && !/duckduckgo\.com/i.test(url)) {
        hits.push({ source: sourceLabel, title, url, snippet: '' });
      }
    }
    return hits;
  } catch {
    return [];
  }
}

/**
 * Extract plausible company/product name candidates from search result titles.
 * e.g. "Launch YC: MuNo – Zero-friction data pipelines" -> "MuNo"
 * @param {string} title
 */
export function extractCompanyNameFromTitle(title) {
  const cleaned = String(title || '')
    .replace(/^(Launch YC:|Launch HN:|Show HN:|Ask HN:)\s*/i, '')
    .trim();
  const splitMatch = cleaned.match(/^([A-Z][A-Za-z0-9.+-]{1,24})(?:\s*[-–:|(,])/);
  if (splitMatch) return splitMatch[1].trim();
  const firstWord = cleaned.split(/\s+/)[0] || '';
  return /^[A-Za-z][A-Za-z0-9.-]{2,20}$/.test(firstWord) ? firstWord : '';
}

/**
 * Discover popular/breakout companies in a target category across open web startup sources
 * (Y Combinator, Product Hunt, TechCrunch, Crunchbase, Acquisition.com, GitHub, and any plugged-in search MCP).
 *
 * @param {{
 *   category: string,
 *   sources?: string[],
 *   useExternalMcp?: boolean
 * }} params
 */
export async function discoverPopularCompanies({ category, sources = DEFAULT_SOURCES, useExternalMcp = true }) {
  const siteMap = {
    yc: { label: 'Y Combinator', site: 'site:ycombinator.com/companies' },
    producthunt: { label: 'Product Hunt', site: 'site:producthunt.com/products' },
    techcrunch: { label: 'TechCrunch', site: 'site:techcrunch.com' },
    crunchbase: { label: 'Crunchbase', site: 'site:crunchbase.com/organization' },
    acquisition: { label: 'Acquisition.com', site: 'site:acquisition.com' },
  };

  const tasks = [searchHnAndYc(category)];
  if (sources.includes('yc')) {
    tasks.push(searchYcOssTopCompanies(category));
  }

  if (process.env.SEARXNG_URL) {
    const siteFilter = sources
      .map((s) => siteMap[s]?.site)
      .filter(Boolean)
      .join(' OR ');
    tasks.push(searchViaSearxng(`${category} startups (${siteFilter})`));
  } else {
    for (const src of sources.slice(0, 4)) {
      const cfg = siteMap[src];
      if (cfg) {
        tasks.push(searchDuckDuckGoLite(`${cfg.site} ${category}`, cfg.label));
      }
    }
  }

  const [externalMcp, ...webGroups] = await Promise.all([
    useExternalMcp ? queryExternalSearchMcps(`${category} top startups ycombinator producthunt`) : Promise.resolve({ usedExternalMcp: false, results: [] }),
    ...tasks,
  ]);

  const findings = webGroups.flat().map((item) => ({
    ...item,
    extractedName: item.extractedName || extractCompanyNameFromTitle(item.title),
  }));

  // Deduplicate by URL or extractedName
  const seen = new Set();
  const deduped = [];
  for (const f of findings) {
    const key = (f.extractedName || f.url || f.title).toLowerCase();
    if (!key || seen.has(key)) continue;
    seen.add(key);
    deduped.push(f);
  }

  return {
    category,
    discoveredCount: deduped.length,
    companies: deduped.slice(0, 18),
    externalMcp,
  };
}

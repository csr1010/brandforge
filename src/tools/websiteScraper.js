import fs from 'node:fs';
import { chromium } from 'playwright-core';
import { generateObject } from 'ai';
import { z } from 'zod';

const WebsiteBrandExtractionSchema = z.object({
  businessSummary: z.string(),
  underlyingIntention: z.string().describe('The core broken reality or problem the site is attacking'),
  customerOutcome: z.string().describe('The concrete transformation or value promised on the landing page'),
  northStarMetrics: z.array(z.string()).describe('Metrics, speed/accuracy/cost claims, or outcomes emphasized'),
  targetAudience: z.string(),
  categoryWedge: z.string(),
  toneAndVoice: z.array(z.string()),
  existingBrandName: z.string().optional(),
  philosophyHypothesis: z.string(),
});

const CHROME_PATHS = [
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/Applications/Chromium.app/Contents/MacOS/Chromium',
  '/usr/bin/google-chrome',
  '/usr/bin/chromium',
  '/usr/bin/chromium-browser',
];

/**
 * Normalize and validate an external URL, blocking loopback/private SSRF targets by default.
 * @param {string} rawUrl
 * @param {{ allowPrivateHosts?: boolean }} [options]
 */
export function normalizeTargetUrl(rawUrl, options = {}) {
  let candidate = String(rawUrl || '').trim();
  if (!candidate) throw new Error('Website URL is required.');
  if (!/^https?:\/\//i.test(candidate)) {
    candidate = `https://${candidate}`;
  }
  const parsed = new URL(candidate);
  if (!['http:', 'https:'].includes(parsed.protocol)) {
    throw new Error('Only http:// and https:// URLs are supported.');
  }

  const host = parsed.hostname.toLowerCase();
  if (!options.allowPrivateHosts) {
    if (
      host === 'localhost' ||
      host === '0.0.0.0' ||
      host === '::1' ||
      host.endsWith('.local') ||
      /^127\./.test(host) ||
      /^10\./.test(host) ||
      /^192\.168\./.test(host) ||
      /^169\.254\./.test(host) ||
      /^172\.(1[6-9]|2\d|3[0-1])\./.test(host)
    ) {
      throw new Error(`Blocked private/local host "${host}" for SSRF safety.`);
    }
  }
  return parsed;
}

function decodeHtmlEntities(text) {
  return String(text || '')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&nbsp;/gi, ' ')
    .replace(/&#(\d+);/g, (_, code) => String.fromCharCode(Number(code)));
}

/**
 * Parse robots.txt rules for User-agent: * and Sitemap directives.
 * @param {string} raw
 * @param {string} targetPath
 */
export function parseRobotsTxt(raw, targetPath = '/') {
  const lines = String(raw || '').split(/\r?\n/);
  const sitemaps = [];
  const disallowed = [];
  let inStar = false;

  for (const line of lines) {
    const clean = line.split('#')[0].trim();
    if (!clean) continue;
    const [keyRaw, ...rest] = clean.split(':');
    const key = keyRaw.trim().toLowerCase();
    const val = rest.join(':').trim();

    if (key === 'sitemap' && val) {
      sitemaps.push(val);
    } else if (key === 'user-agent') {
      inStar = val === '*';
    } else if (inStar && key === 'disallow' && val) {
      disallowed.push(val);
    }
  }

  const blocked = disallowed.some((rule) => rule === '/' || (rule.length > 1 && targetPath.startsWith(rule)));
  return {
    present: lines.some((l) => l.trim().length > 0),
    allowsLandingPath: !blocked,
    disallowedPaths: disallowed.slice(0, 15),
    sitemaps: sitemaps.slice(0, 5),
  };
}

/**
 * Extract structured meta tags, OpenGraph/Twitter tags, JSON-LD, SPA hydration data,
 * tech stack clues, and visible copy from raw HTML.
 * @param {string} html
 * @param {string} url
 */
export function parseLandingHtml(html, url = '') {
  const raw = String(html || '');

  // 1. Title & Canonical
  const titleMatch = raw.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
  const title = decodeHtmlEntities(titleMatch?.[1] || '').replace(/\s+/g, ' ').trim();
  const canonicalMatch = raw.match(/<link[^>]+rel=["']canonical["'][^>]+href=["']([^"']+)["']/i);

  // 2. Meta tags (name / property)
  const meta = {};
  const metaTagRe = /<meta\s+([^>]+)>/gi;
  let m;
  while ((m = metaTagRe.exec(raw)) !== null) {
    const attrs = m[1];
    const nameMatch = attrs.match(/(?:name|property)=["']([^"']+)["']/i);
    const contentMatch = attrs.match(/content=["']([^"']*)["']/i);
    if (nameMatch && contentMatch) {
      meta[nameMatch[1].toLowerCase()] = decodeHtmlEntities(contentMatch[1]).trim();
    }
  }

  // 3. JSON-LD structured data ("behind all")
  const jsonLd = [];
  const jsonLdRe = /<script[^>]+type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi;
  while ((m = jsonLdRe.exec(raw)) !== null) {
    try {
      jsonLd.push(JSON.parse(m[1].trim()));
    } catch {
      // Ignore invalid JSON-LD
    }
  }

  // 4. Embedded SPA hydration payloads (__NEXT_DATA__, Nuxt, Astro/Remix JSON)
  const hydrationTextSnippets = [];
  const nextDataMatch = raw.match(/<script[^>]+id=["']__NEXT_DATA__["'][^>]*>([\s\S]*?)<\/script>/i);
  if (nextDataMatch) {
    try {
      const parsed = JSON.parse(nextDataMatch[1]);
      collectStringsFromJson(parsed, hydrationTextSnippets, 0);
    } catch {
      // Ignore
    }
  }

  // 5. Tech stack & framework clues behind the page
  const techSignals = [];
  if (/__NEXT_DATA__|_next\/static/i.test(raw)) techSignals.push('Next.js');
  if (/__NUXT__|_nuxt\//i.test(raw)) techSignals.push('Nuxt');
  if (/data-wf-site|webflow/i.test(raw)) techSignals.push('Webflow');
  if (/framerusercontent|framer/i.test(raw)) techSignals.push('Framer');
  if (/cdn\.shopify\.com/i.test(raw)) techSignals.push('Shopify');
  if (/wp-content\//i.test(raw)) techSignals.push('WordPress');
  if (/astro-island/i.test(raw)) techSignals.push('Astro');
  if (/type=["']module["'][^>]*src=[^>]*vite|@vite\/client/i.test(raw)) techSignals.push('Vite/SPA');

  // 6. Visible DOM extraction (headings, nav/CTAs, body text)
  const withoutHidden = raw
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<noscript[\s\S]*?<\/noscript>/gi, ' ')
    .replace(/<svg[\s\S]*?<\/svg>/gi, ' ')
    .replace(/<!--[\s\S]*?-->/g, ' ');

  const headings = [];
  const headingRe = /<(h[1-3])[^>]*>([\s\S]*?)<\/\1>/gi;
  while ((m = headingRe.exec(withoutHidden)) !== null && headings.length < 25) {
    const cleanText = decodeHtmlEntities(m[2].replace(/<[^>]+>/g, ' '))
      .replace(/\s+/g, ' ')
      .trim();
    if (cleanText) headings.push({ level: m[1].toLowerCase(), text: cleanText });
  }

  const ctaLabels = [];
  const ctaRe = /<(?:button|a)[^>]*>([\s\S]*?)<\/(?:button|a)>/gi;
  while ((m = ctaRe.exec(withoutHidden)) !== null && ctaLabels.length < 30) {
    const cleanText = decodeHtmlEntities(m[1].replace(/<[^>]+>/g, ' '))
      .replace(/\s+/g, ' ')
      .trim();
    if (cleanText && cleanText.length >= 2 && cleanText.length <= 45) {
      ctaLabels.push(cleanText);
    }
  }

  const visibleText = decodeHtmlEntities(
    withoutHidden
      .replace(/<\/(p|div|section|li|tr|h[1-6]|article|header|footer)>/gi, '\n')
      .replace(/<[^>]+>/g, ' ')
  )
    .replace(/[ \t]+/g, ' ')
    .replace(/\n{2,}/g, '\n')
    .trim();

  // Extract quantified claims/metrics visible on the landing page (e.g. "10x faster", "99.9%", "60s")
  const metricMatches = [
    ...new Set(
      (visibleText.match(/\b\d+(?:\.\d+)?(?:%|x|ms|s|sec|seconds|min|minutes|hrs|hours|\+)\b[^.\n]{0,40}/gi) ||
        [])
        .map((s) => s.trim())
    ),
  ].slice(0, 10);

  const scriptCount = (raw.match(/<script\b/gi) || []).length;
  const looksLikeEmptyJsShell = visibleText.length < 220 && scriptCount >= 1;

  return {
    url,
    visible: {
      title,
      headings,
      ctaLabels: [...new Set(ctaLabels)].slice(0, 15),
      metricClaims: metricMatches,
      visibleText: visibleText.slice(0, 8000),
      visibleCharCount: visibleText.length,
    },
    behindTheScenes: {
      canonical: canonicalMatch?.[1] || '',
      meta,
      openGraph: {
        title: meta['og:title'] || '',
        description: meta['og:description'] || '',
        siteName: meta['og:site_name'] || '',
      },
      jsonLd,
      hydrationSnippets: hydrationTextSnippets.slice(0, 30),
      techSignals,
      scriptCount,
      looksLikeEmptyJsShell,
    },
  };
}

function collectStringsFromJson(obj, out, depth) {
  if (depth > 5 || out.length >= 40 || obj == null) return;
  if (typeof obj === 'string') {
    const t = obj.replace(/\s+/g, ' ').trim();
    if (t.length >= 12 && t.length <= 240 && !/^https?:\/\/|^\/_next\//.test(t)) {
      out.push(t);
    }
    return;
  }
  if (Array.isArray(obj)) {
    for (const item of obj.slice(0, 20)) collectStringsFromJson(item, out, depth + 1);
    return;
  }
  if (typeof obj === 'object') {
    for (const val of Object.values(obj).slice(0, 25)) collectStringsFromJson(val, out, depth + 1);
  }
}

/**
 * Render a full landing page with Playwright (headless Chromium/Chrome), waiting for
 * JS hydration & networkidle so dynamic SPAs are captured completely.
 * @param {string} url
 */
async function scrapeWithPlaywright(url) {
  const executablePath = CHROME_PATHS.find((p) => fs.existsSync(p));
  let browser = null;
  try {
    browser = await chromium.launch({
      headless: true,
      ...(executablePath ? { executablePath } : {}),
      args: ['--no-sandbox', '--disable-gpu'],
    });
    const page = await browser.newPage({
      userAgent: 'Mozilla/5.0 (compatible; BrandForge/0.1; +open-source-branding)',
    });
    await page.goto(url, { waitUntil: 'networkidle', timeout: 14000 }).catch(async () => {
      await page.waitForLoadState('domcontentloaded', { timeout: 6000 }).catch(() => {});
    });
    const html = await page.content();
    const renderedText = await page.evaluate(() => document.body?.innerText || '').catch(() => '');
    return { html, renderedText };
  } catch {
    return null;
  } finally {
    if (browser) await browser.close().catch(() => {});
  }
}

/**
 * Scrape a landing page (visible copy + meta + OpenGraph + JSON-LD + SPA hydration + robots.txt + optional JS render)
 * and distill a Brand Blueprint seed so founders don't have to type everything manually.
 *
 * @param {string} rawUrl
 * @param {{
 *   model?: import('ai').LanguageModel | null,
 *   allowPrivateHosts?: boolean,
 *   enableJsFallback?: boolean,
 *   respectRobots?: boolean
 * }} [options]
 */
export async function scrapeLandingPage(rawUrl, options = {}) {
  const parsed = normalizeTargetUrl(rawUrl, { allowPrivateHosts: options.allowPrivateHosts });
  const origin = parsed.origin;
  const landingUrl = parsed.toString();

  // 1. Inspect robots.txt first
  let robots = { present: false, allowsLandingPath: true, disallowedPaths: [], sitemaps: [] };
  try {
    const robRes = await fetch(`${origin}/robots.txt`, {
      headers: { 'User-Agent': 'BrandForgeBot/0.1 (+open-source-branding)' },
      signal: AbortSignal.timeout(4000),
    });
    if (robRes.ok) {
      robots = parseRobotsTxt(await robRes.text(), parsed.pathname);
    }
  } catch {
    // No robots.txt accessible
  }

  if (options.respectRobots !== false && robots.present && !robots.allowsLandingPath) {
    return {
      url: landingUrl,
      blockedByRobots: true,
      robots,
      error: `robots.txt disallows crawling ${parsed.pathname} on ${origin}.`,
    };
  }

  // 2. Fetch static HTML first, then upgrade with Playwright if JS-heavy (or if preferPlaywright)
  const res = await fetch(landingUrl, {
    headers: {
      'User-Agent': 'Mozilla/5.0 (compatible; BrandForge/0.1; +open-source-branding)',
      Accept: 'text/html,application/xhtml+xml',
    },
    signal: AbortSignal.timeout(8000),
  });
  if (!res.ok) {
    throw new Error(`Failed to fetch ${landingUrl} (HTTP ${res.status})`);
  }

  let html = await res.text();
  let renderMode = 'static-html';
  let extracted = parseLandingHtml(html, landingUrl);

  // 3. Playwright full JS render when page is a client-rendered SPA or enableJsFallback is true
  if (
    options.enableJsFallback !== false &&
    (options.preferPlaywright || extracted.behindTheScenes.looksLikeEmptyJsShell || extracted.behindTheScenes.scriptCount >= 3)
  ) {
    const pw = await scrapeWithPlaywright(landingUrl);
    if (pw?.html && pw.html.length > 200) {
      const rendered = parseLandingHtml(pw.html, landingUrl);
      if (pw.renderedText && pw.renderedText.trim().length > rendered.visible.visibleText.length) {
        rendered.visible.visibleText = pw.renderedText.trim().slice(0, 8000);
        rendered.visible.visibleCharCount = pw.renderedText.trim().length;
      }
      if (rendered.visible.visibleCharCount >= extracted.visible.visibleCharCount) {
        extracted = rendered;
        renderMode = 'playwright-rendered';
      }
    }
  }

  // 4. Distill Brand Blueprint fields (via LLM if provided, else deterministic synthesis from visible + meta)
  let blueprintDraft = buildDeterministicBlueprint(extracted);
  if (options.model) {
    try {
      const { object } = await generateObject({
        model: options.model,
        schema: WebsiteBrandExtractionSchema,
        prompt: `Analyze this scraped landing page (both what is visible to visitors and what is behind the scenes in meta tags, OpenGraph, JSON-LD, and hydration payloads).
Extract the founder's underlying business intention, customer outcome, north-star metrics, audience, and brand philosophy so we can create/evaluate branding without making the founder type everything manually.

URL: ${landingUrl}
Title: ${extracted.visible.title}
Meta Description: ${extracted.behindTheScenes.meta.description || extracted.behindTheScenes.openGraph.description || 'N/A'}
Headings: ${extracted.visible.headings.map((h) => `${h.level}: ${h.text}`).join(' | ')}
Metric Claims Found: ${extracted.visible.metricClaims.join(', ') || 'None'}
JSON-LD: ${JSON.stringify(extracted.behindTheScenes.jsonLd).slice(0, 1200)}
Visible Copy:
${extracted.visible.visibleText.slice(0, 4000)}`,
      });
      blueprintDraft = object;
    } catch {
      // Keep deterministic draft on LLM error
    }
  }

  return {
    url: landingUrl,
    blockedByRobots: false,
    renderMode,
    robots,
    ...extracted,
    blueprintDraft,
  };
}

function buildDeterministicBlueprint(extracted) {
  const { visible, behindTheScenes } = extracted;
  const h1 = visible.headings.find((h) => h.level === 'h1')?.text || '';
  const desc = behindTheScenes.meta.description || behindTheScenes.openGraph.description || '';
  const siteName = behindTheScenes.openGraph.siteName || visible.title.split(/[-|–:]/)[0]?.trim() || '';

  return {
    existingBrandName: siteName,
    businessSummary: desc || visible.title || h1,
    underlyingIntention: h1 ? `Address the core problem implied by: "${h1}"` : desc,
    customerOutcome: h1 || desc || visible.title,
    northStarMetrics: visible.metricClaims,
    targetAudience: '',
    categoryWedge: behindTheScenes.headings?.[0]?.text || visible.headings[1]?.text || '',
    toneAndVoice: [],
    philosophyHypothesis: desc || h1 || '',
  };
}

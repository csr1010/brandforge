import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { compareBrandSounds } from './phonetics.js';
import { checkCulturalAndSlangRisk } from './slangCheck.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const FAMOUS_BRANDS_PATH = path.resolve(__dirname, '../../knowledge/famous-brands.json');

let cachedBrands = null;

function loadFamousBrands() {
  if (!cachedBrands) {
    cachedBrands = JSON.parse(fs.readFileSync(FAMOUS_BRANDS_PATH, 'utf8'));
  }
  return cachedBrands;
}

/**
 * Query Wikipedia API for notable entities/companies matching the name.
 * @param {string} name
 */
async function checkWikipediaConflict(name) {
  try {
    const url = `https://en.wikipedia.org/w/api.php?action=query&list=search&srsearch=${encodeURIComponent(
      name
    )}&srlimit=5&format=json&origin=*`;
    const res = await fetch(url, {
      headers: { 'User-Agent': 'BrandForge/0.1 (open-source branding research)' },
      signal: AbortSignal.timeout(4000),
    });
    if (!res.ok) return { checked: false, hits: [] };
    const data = await res.json();
    const results = data?.query?.search || [];
    const normalized = name.toLowerCase().replace(/[^a-z0-9]/g, '');

    const hits = results
      .map((item) => {
        const titleClean = item.title.toLowerCase().replace(/[^a-z0-9]/g, '');
        const snippet = item.snippet.replace(/<[^>]+>/g, '');
        const isCompanyOrProduct = /company|software|startup|platform|corporation|brand|app|inc\.|founded/i.test(
          snippet
        );
        const exactTitle = titleClean === normalized;
        return {
          title: item.title,
          snippet,
          exactTitle,
          isCompanyOrProduct,
        };
      })
      .filter((h) => h.exactTitle || h.isCompanyOrProduct);

    return { checked: true, hits: hits.slice(0, 3) };
  } catch {
    return { checked: false, hits: [] };
  }
}

/**
 * Query npm registry for exact tech/JS package collisions.
 * @param {string} name
 */
async function checkNpmConflict(name) {
  const pkg = name.toLowerCase().replace(/[^a-z0-9-]/g, '');
  if (!pkg) return { checked: false, exists: false };
  try {
    const res = await fetch(`https://registry.npmjs.org/${encodeURIComponent(pkg)}`, {
      method: 'HEAD',
      signal: AbortSignal.timeout(3500),
    });
    return { checked: true, exists: res.status === 200, packageName: pkg };
  } catch {
    return { checked: false, exists: false };
  }
}

/**
 * Query GitHub repositories/users API for open-source ecosystem collisions.
 * @param {string} name
 */
async function checkGitHubConflict(name) {
  try {
    const res = await fetch(
      `https://api.github.com/search/repositories?q=${encodeURIComponent(name)}+in:name&sort=stars&per_page=3`,
      {
        headers: {
          Accept: 'application/vnd.github+json',
          'User-Agent': 'BrandForge/0.1',
        },
        signal: AbortSignal.timeout(4000),
      }
    );
    if (!res.ok) return { checked: false, hits: [] };
    const data = await res.json();
    const normalized = name.toLowerCase().replace(/[^a-z0-9]/g, '');
    const hits = (data.items || [])
      .filter((repo) => {
        const repoClean = repo.name.toLowerCase().replace(/[^a-z0-9]/g, '');
        return repoClean === normalized && repo.stargazers_count >= 50;
      })
      .map((repo) => ({
        fullName: repo.full_name,
        stars: repo.stargazers_count,
        description: repo.description || '',
      }));
    return { checked: true, hits };
  } catch {
    return { checked: false, hits: [] };
  }
}

/**
 * Optional external self-hosted SearXNG search check (set SEARXNG_URL env var).
 * @param {string} name
 * @param {string} industry
 */
async function checkSearxng(name, industry) {
  const baseUrl = process.env.SEARXNG_URL;
  if (!baseUrl) return { checked: false, hits: [] };
  try {
    const q = industry ? `"${name}" ${industry}` : `"${name}" company`;
    const res = await fetch(`${baseUrl.replace(/\/$/, '')}/search?q=${encodeURIComponent(q)}&format=json`, {
      signal: AbortSignal.timeout(4500),
    });
    if (!res.ok) return { checked: false, hits: [] };
    const data = await res.json();
    const hits = (data.results || []).slice(0, 3).map((r) => ({
      title: r.title,
      url: r.url,
    }));
    return { checked: true, hits };
  } catch {
    return { checked: false, hits: [] };
  }
}

/**
 * Run comprehensive multi-signal conflict detection on a brand candidate:
 *  1. Famous global/tech brand index (exact, substring, Damerau-Levenshtein, AND phonetic match)
 *  2. Regional slang & cross-cultural risk screening
 *  3. Optional live public registry signals (Wikipedia, npm, GitHub, optional SearXNG)
 *
 * @param {string} name
 * @param {{ industry?: string, targetRegions?: string[], liveLookup?: boolean }} [options]
 */
export async function checkBrandConflicts(name, options = {}) {
  const brands = loadFamousBrands();
  const cleanName = String(name || '').toLowerCase().replace(/[^a-z0-9]/g, '');
  const industry = options.industry || '';
  const liveLookup = options.liveLookup !== false;

  const brandMatches = [];
  for (const b of brands) {
    const cmp = compareBrandSounds(name, b.name);
    const bClean = b.name.toLowerCase().replace(/[^a-z0-9]/g, '');
    const containsFamous =
      bClean.length >= 4 && (cleanName.includes(bClean) || (cleanName.length >= 4 && bClean.includes(cleanName)));

    if (cmp.similarity >= 0.78 || cmp.phoneticMatch || (cmp.editDistance <= 2 && cleanName.length >= 4) || containsFamous) {
      let severity = 'medium';
      if (cmp.editDistance === 0 || (cmp.phoneticMatch && cmp.similarity >= 0.9)) {
        severity = b.tier === 'global' ? 'critical' : 'high';
      } else if (cmp.similarity >= 0.85 || cmp.editDistance === 1) {
        severity = 'high';
      } else if (containsFamous && cleanName !== bClean) {
        severity = 'medium';
      }

      brandMatches.push({
        existingBrand: b.name,
        category: b.category,
        tier: b.tier,
        severity,
        similarity: cmp.similarity,
        phoneticMatch: cmp.phoneticMatch,
        reason: cmp.reason || `Overlaps with well-known brand "${b.name}"`,
      });
    }
  }

  brandMatches.sort((a, b) => b.similarity - a.similarity);

  const cultural = checkCulturalAndSlangRisk(name, { targetRegions: options.targetRegions });

  const [wiki, npm, github, searxng] = liveLookup
    ? await Promise.all([
        checkWikipediaConflict(name),
        checkNpmConflict(name),
        checkGitHubConflict(name),
        checkSearxng(name, industry),
      ])
    : [
        { checked: false, hits: [] },
        { checked: false, hits: [] },
        { checked: false, hits: [] },
        { checked: false, hits: [] },
      ];

  let penalty = 0;
  for (const m of brandMatches.slice(0, 3)) {
    if (m.severity === 'critical') penalty += 65;
    else if (m.severity === 'high') penalty += 40;
    else penalty += 20;
  }

  if (wiki.hits.some((h) => h.exactTitle && h.isCompanyOrProduct)) penalty += 30;
  else if (wiki.hits.some((h) => h.exactTitle)) penalty += 15;

  if (github.hits.length > 0) penalty += Math.min(20, github.hits.length * 10);
  if (npm.exists) penalty += 8;

  // Fold cultural penalty in with high weight
  const culturalPenalty = 100 - cultural.culturalSafetyScore;
  penalty += Math.round(culturalPenalty * 0.85);

  const conflictSafetyScore = Math.max(0, 100 - penalty);

  let riskLevel = 'low';
  if (
    cultural.riskLevel === 'critical' ||
    brandMatches.some((m) => m.severity === 'critical') ||
    conflictSafetyScore < 35
  ) {
    riskLevel = 'critical';
  } else if (
    cultural.riskLevel === 'high' ||
    brandMatches.some((m) => m.severity === 'high') ||
    conflictSafetyScore < 60
  ) {
    riskLevel = 'high';
  } else if (brandMatches.length > 0 || wiki.hits.length > 0 || github.hits.length > 0 || cultural.findings.length > 0) {
    riskLevel = 'medium';
  }

  return {
    name,
    riskLevel,
    conflictSafetyScore,
    famousBrandCollisions: brandMatches.slice(0, 5),
    culturalRisk: cultural,
    ecosystemSignals: {
      wikipedia: wiki,
      github,
      npm,
      searxng,
    },
  };
}

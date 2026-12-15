import { discoverPopularCompanies } from './marketDiscovery.js';
import { reverseEngineerCompanyNames } from './reverseEngineer.js';
import { evaluateBrandBatch } from './scoring.js';
import { scrapeLandingPage } from './websiteScraper.js';

/**
 * Shared Cache-First & Memory-Promoting wrappers so neither the Agent Harness
 * nor MCP tools redo expensive external/LLM research already stored in our DB.
 */

/**
 * Check research_cache first for category benchmark discovery; fetch live only on miss or forceRefresh.
 */
export async function discoverCompaniesCacheFirst({
  projectId = 'default',
  category,
  sources,
  forceRefresh = false,
  memoryStore,
}) {
  const cacheKey = `${category}::${(sources || ['default']).slice().sort().join(',')}`;
  let result;
  let cacheHit = false;
  let cachedAt = null;

  if (!forceRefresh && memoryStore) {
    const cached = memoryStore.getCachedResearch('market_discovery', cacheKey);
    if (cached) {
      result = cached.payload;
      cacheHit = true;
      cachedAt = cached.cachedAt;
    }
  }

  if (!result) {
    result = await discoverPopularCompanies({ category, sources });
    if (memoryStore && result.discoveredCount > 0) {
      memoryStore.setCachedResearch('market_discovery', cacheKey, result, 168);
    }
  }

  if (memoryStore) {
    const project = memoryStore.getProject(projectId);
    const bb = project.blackboard;
    bb.blueprint.discoveredBenchmarks = (result.companies || [])
      .filter((c) => c.extractedName)
      .slice(0, 12)
      .map((c) => ({ name: c.extractedName, source: c.source, title: c.title, url: c.url }));
    memoryStore.saveProject(projectId, project.title, bb);
  }

  return { ...result, cacheHit, cachedAt };
}

/**
 * Check research_cache first for name reverse-engineering; promote extracted formulas into Memory-RAG.
 */
export async function reverseEngineerCacheFirst({
  projectId = 'default',
  companies,
  blueprint = {},
  model = null,
  forceRefresh = false,
  memoryStore,
}) {
  const namesKey = companies
    .map((c) => (typeof c === 'string' ? c : c.name).toLowerCase().trim())
    .sort()
    .join('|');
  const cacheKey = `${namesKey}::${blueprint.businessSummary || 'generic'}`;

  let analysis;
  let cacheHit = false;
  let cachedAt = null;

  if (!forceRefresh && memoryStore) {
    const cached = memoryStore.getCachedResearch('reverse_engineering', cacheKey);
    if (cached) {
      analysis = cached.payload;
      cacheHit = true;
      cachedAt = cached.cachedAt;
    }
  }

  if (!analysis) {
    analysis = await reverseEngineerCompanyNames({ companies, blueprint, model });
    if (memoryStore && analysis.mode === 'deep-cognitive') {
      memoryStore.setCachedResearch('reverse_engineering', cacheKey, analysis, 168);
    }
  }

  if (memoryStore) {
    const project = memoryStore.getProject(projectId);
    const bb = project.blackboard;

    if (analysis.transferableFormulas?.length) {
      bb.blueprint.reverseEngineeredPatterns = analysis.transferableFormulas;
      memoryStore.saveProject(projectId, project.title, bb);

      for (const f of analysis.transferableFormulas) {
        memoryStore.indexRagMemory({
          projectId,
          kind: 'worked_strategy',
          category: blueprint.businessSummary || 'naming-formula',
          title: `Formula: ${f.formulaName}`,
          content: `${f.blueprint} — Application: ${f.howToApplyToUserVenture}`,
          tags: ['reverse-engineering', 'formula', f.formulaName],
          score: 85,
        });
      }
    }

    await memoryStore.addMemory(projectId, {
      kind: 'reverse-engineering',
      content: `Reverse-engineered [${companies.map((c) => (typeof c === 'string' ? c : c.name)).join(', ')}]${
        cacheHit ? ' (from cache)' : ''
      }`,
      tags: ['reverse-engineering'],
    });
  }

  return { ...analysis, cacheHit, cachedAt };
}

/**
 * Cache-first candidate verification & scoring (checks research_cache per candidate before hitting RDAP/Wikipedia/GitHub).
 */
export async function evaluateCandidatesCacheFirst({
  projectId = 'default',
  candidates,
  tlds,
  industry,
  targetRegions,
  liveLookup = true,
  forceRefresh = false,
  memoryStore,
}) {
  const tldSig = Array.isArray(tlds) ? tlds.slice().sort().join(',') : 'default';
  const regionSig = (targetRegions || ['Global']).slice().sort().join(',');

  const cachedResults = [];
  const toEvaluate = [];

  for (const c of candidates) {
    const obj = typeof c === 'string' ? { name: c } : c;
    const key = `${obj.name.toLowerCase().trim()}::${tldSig}::${regionSig}::${liveLookup}`;
    const hit = !forceRefresh && memoryStore ? memoryStore.getCachedResearch('candidate_eval', key) : null;
    if (hit) {
      cachedResults.push({
        ...hit.payload,
        territory: obj.territory || hit.payload.territory || '',
        rationale: obj.rationale || hit.payload.rationale || '',
        cacheHit: true,
        cachedAt: hit.cachedAt,
      });
    } else {
      toEvaluate.push({ obj, key });
    }
  }

  let freshResults = [];
  if (toEvaluate.length > 0) {
    freshResults = await evaluateBrandBatch(
      toEvaluate.map((x) => x.obj),
      { tlds, industry, targetRegions, liveLookup }
    );
    if (memoryStore) {
      for (const r of freshResults) {
        const key = `${r.name.toLowerCase().trim()}::${tldSig}::${regionSig}::${liveLookup}`;
        memoryStore.setCachedResearch('candidate_eval', key, r, 24);
      }
    }
  }

  const allEvaluated = [...cachedResults, ...freshResults].sort((a, b) => b.totalScore - a.totalScore);

  if (memoryStore) {
    const project = memoryStore.getProject(projectId);
    const bb = project.blackboard;
    const existingMap = new Map(bb.candidates.map((c) => [c.name.toLowerCase(), c]));
    for (const item of allEvaluated) {
      const prev = existingMap.get(item.name.toLowerCase());
      const merged = prev?.personaSummary ? { ...item, personaSummary: prev.personaSummary } : item;
      existingMap.set(item.name.toLowerCase(), merged);
      memoryStore.recordNameDecision(projectId, {
        name: item.name,
        status: 'proposed',
        territory: item.territory,
        score: item.totalScore,
        rationale: item.rationale,
      });
    }
    bb.candidates = [...existingMap.values()].sort((a, b) => b.totalScore - a.totalScore);
    memoryStore.saveProject(projectId, project.title, bb);
  }

  return {
    evaluatedCount: allEvaluated.length,
    cacheHits: cachedResults.length,
    freshEvaluations: freshResults.length,
    results: allEvaluated,
  };
}

/**
 * Cache-first landing page scraper that auto-populates the Brand Blackboard & Memory-RAG
 * from visible copy, meta tags, OpenGraph, JSON-LD, SPA hydration data, and robots.txt.
 */
export async function scrapeWebsiteCacheFirst({
  projectId = 'default',
  url,
  model = null,
  forceRefresh = false,
  allowPrivateHosts = false,
  memoryStore,
}) {
  const cacheKey = `${String(url || '').trim().toLowerCase()}::${Boolean(model)}`;
  let result = null;
  let cacheHit = false;
  let cachedAt = null;

  if (!forceRefresh && memoryStore) {
    const cached = memoryStore.getCachedResearch('website_scrape', cacheKey);
    if (cached) {
      result = cached.payload;
      cacheHit = true;
      cachedAt = cached.cachedAt;
    }
  }

  if (!result) {
    result = await scrapeLandingPage(url, { model, allowPrivateHosts });
    if (memoryStore && !result.blockedByRobots) {
      memoryStore.setCachedResearch('website_scrape', cacheKey, result, 24);
    }
  }

  if (memoryStore && !result.blockedByRobots && result.blueprintDraft) {
    const project = memoryStore.getProject(projectId);
    const bb = project.blackboard;
    const d = result.blueprintDraft;

    bb.blueprint.sourceWebsite = result.url;
    if (d.businessSummary) bb.blueprint.businessSummary = d.businessSummary;
    if (d.underlyingIntention) bb.blueprint.underlyingIntention = d.underlyingIntention;
    if (d.customerOutcome) bb.blueprint.customerOutcome = d.customerOutcome;
    if (d.northStarMetrics?.length) bb.blueprint.northStarMetrics = d.northStarMetrics;
    if (d.targetAudience) bb.blueprint.targetAudience = d.targetAudience;
    if (d.categoryWedge) bb.blueprint.categoryWedge = d.categoryWedge;
    if (d.toneAndVoice?.length) bb.blueprint.toneAndVoice = d.toneAndVoice;
    if (d.philosophyHypothesis && !bb.blueprint.philosophyStatement) {
      bb.blueprint.philosophyStatement = d.philosophyHypothesis;
    }

    bb.epistemic.knowns = [
      ...new Set([
        ...(bb.epistemic.knowns || []),
        `Imported landing page context from ${result.url} (${result.renderMode})`,
      ]),
    ];

    memoryStore.saveProject(projectId, d.existingBrandName || project.title, bb);
    memoryStore.indexRagMemory({
      projectId,
      kind: 'worked_strategy',
      category: 'website-import',
      title: `Website Context: ${result.url}`,
      content: `${d.businessSummary || ''}. Outcome: ${d.customerOutcome || ''}. Visible metrics: ${(
        d.northStarMetrics || []
      ).join(', ')}. Meta description: ${result.behindTheScenes?.meta?.description || ''}`,
      tags: ['website', result.url, d.existingBrandName || ''].filter(Boolean),
      score: 85,
    });
  }

  return { ...result, cacheHit, cachedAt };
}

import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { LocalRagEngine } from '../src/rag/engine.js';
import { BrandMemoryStore } from '../src/memory/store.js';
import { compareBrandSounds, analyzePronounceability } from '../src/tools/phonetics.js';
import { checkCulturalAndSlangRisk } from '../src/tools/slangCheck.js';
import { checkBrandConflicts } from '../src/tools/conflictCheck.js';
import { evaluateBrandBatch } from '../src/tools/scoring.js';
import { buildBrandCharter } from '../src/agent/charter.js';
import { createApp } from '../src/server.js';
import { reverseEngineerCompanyNames } from '../src/tools/reverseEngineer.js';
import { extractCompanyNameFromTitle } from '../src/tools/marketDiscovery.js';
import { evaluateCandidatesCacheFirst } from '../src/tools/cachedWorkflows.js';
import { classifyNamePhilosophy, selectNamingPhilosophies } from '../src/tools/philosophyMatcher.js';
import { normalizeTargetUrl, parseRobotsTxt, scrapeLandingPage } from '../src/tools/websiteScraper.js';

test('LocalRagEngine indexes markdown corpus and retrieves relevant sections', async () => {
  const rag = new LocalRagEngine();
  const count = rag.load();
  assert.ok(count >= 6, `Expected >= 6 chunks, got ${count}`);

  const hits = await rag.search('outcome metaphor radio test sound symbolism', { topK: 3 });
  assert.ok(hits.length > 0, 'Expected RAG search hits');
  assert.ok(
    hits.some((h) => h.source.includes('naming-semiotics')),
    'Expected naming-semiotics document in top results'
  );
});

test('BrandMemoryStore persists projects, name history, preferences, and recalls insights', async () => {
  const store = new BrandMemoryStore({ dbPath: ':memory:' });
  const proj = store.getProject('venture-1');
  assert.equal(proj.blackboard.projectId, 'venture-1');

  store.recordNameDecision('venture-1', {
    name: 'CloudFlow',
    status: 'rejected',
    feedback: 'Too generic A+B mashup',
  });
  store.recordNameDecision('venture-1', {
    name: 'Vektoris',
    status: 'shortlisted',
    score: 84,
  });
  store.recordPreference('venture-1', {
    category: 'anti-pattern',
    key: 'no-suffix-ify',
    value: 'Founder dislikes -ify and -ly endings',
  });
  await store.addMemory('venture-1', {
    kind: 'strategy',
    content: 'Pivoting toward precision metrology metaphors.',
    tags: ['metrology', 'precision'],
  });

  const summary = store.buildContextSummary('venture-1');
  assert.ok(summary.rejectedNames.some((r) => r.includes('CloudFlow')));
  assert.deepEqual(summary.shortlistedNames, ['Vektoris']);
  assert.ok(summary.preferences.some((p) => p.includes('no-suffix-ify')));

  const recalled = await store.recall('venture-1', 'metrology precision');
  assert.equal(recalled.memories[0].kind, 'strategy');
  store.close();
});

test('Phonetics catches sound-alike brand lookalikes (Strype ~ Stripe, Qwik ~ Quick)', () => {
  const strype = compareBrandSounds('Strype', 'Stripe');
  assert.equal(strype.phoneticMatch, true);
  assert.ok(strype.similarity >= 0.85, `Expected high similarity, got ${strype.similarity}`);

  const lynear = compareBrandSounds('Lynear', 'Linear');
  assert.equal(lynear.phoneticMatch, true);

  const radio = analyzePronounceability('Kestrel');
  assert.ok(radio.radioTestScore >= 85, `Expected high radio score for Kestrel, got ${radio.radioTestScore}`);
});

test('Regional slang & homophone check catches traps without naive false positives', () => {
  // Should catch phonetic homophone "Phuc" ~ "Fuck"
  const phuc = checkCulturalAndSlangRisk('PhucFlow', { targetRegions: ['US', 'UK'] });
  assert.equal(phuc.riskLevel, 'critical');

  // Should catch German "Mist" compound trap
  const mistOps = checkCulturalAndSlangRisk('MistOps', { targetRegions: ['DE', 'EU'] });
  assert.ok(['high', 'critical'].includes(mistOps.riskLevel));

  // Should catch cross-lingual "Kaka"
  const kaka = checkCulturalAndSlangRisk('KakaPay', { targetRegions: ['Global'] });
  assert.equal(kaka.riskLevel, 'critical');

  // Should NOT falsely fail standard word "Compass" just because it ends in "ass"
  const compass = checkCulturalAndSlangRisk('Compass', { targetRegions: ['US', 'UK'] });
  assert.equal(compass.riskLevel, 'clean');
});

test('Conflict & scoring engine penalizes famous-brand lookalikes and rewards clean candidates', async () => {
  const strypeConflict = await checkBrandConflicts('Strype', { liveLookup: false });
  assert.ok(['high', 'critical'].includes(strypeConflict.riskLevel));
  assert.ok(
    strypeConflict.famousBrandCollisions.some((m) => m.existingBrand === 'Stripe'),
    'Expected Stripe collision'
  );

  const batch = await evaluateBrandBatch(
    [
      { name: 'Strype', territory: 'Copycat' },
      { name: 'DataFlowify', territory: 'Generic mashup' },
      { name: 'Kestrel', territory: 'Outcome metaphor', philosophyFitScore: 88 },
    ],
    { liveLookup: false, tlds: [] }
  );

  assert.equal(batch[0].name, 'Kestrel');
  assert.ok(batch[0].totalScore > batch[batch.length - 1].totalScore);
});

test('Brand Charter compiles philosophy, direction, verified names, and visual seed', () => {
  const store = new BrandMemoryStore({ dbPath: ':memory:' });
  const { blackboard } = store.getProject('charter-test');
  blackboard.blueprint.businessSummary = 'Incident root-cause engine';
  blackboard.blueprint.underlyingIntention = 'End 3am alert fatigue';
  blackboard.blueprint.northStarMetrics = ['Mean time to clarity'];
  blackboard.blueprint.philosophyStatement = 'Signal over noise when every second counts.';
  blackboard.blueprint.visualSeed = {
    moodKeywords: ['calm', 'razor-sharp'],
    colorDirection: 'Deep slate with crisp amber alert accent',
    typographyFeel: 'Geometric grotesque',
  };

  const { charter, markdown } = buildBrandCharter(blackboard, {
    shortlistedNames: ['Kestrel'],
    rejectedNames: ['Alertify'],
  });
  assert.equal(charter.schemaVersion, 'brandforge.charter/v1');
  assert.ok(markdown.includes('End 3am alert fatigue'));
  assert.ok(markdown.includes('Deep slate with crisp amber alert accent'));
  store.close();
});

test('Reverse-engineering decomposes MuNo (Mu + No) and extracts company names from startup headlines', async () => {
  const analysis = await reverseEngineerCompanyNames({
    companies: [{ name: 'MuNo', description: 'Zero-friction data pipeline' }, { name: 'Vercel' }],
  });
  const muno = analysis.structural.find((s) => s.companyName === 'MuNo');
  assert.ok(muno, 'Expected MuNo in structural decomposition');
  assert.ok(muno.matchedMorphemes.some((m) => m.morpheme === 'mu'));
  assert.ok(muno.matchedMorphemes.some((m) => m.morpheme === 'no'));

  assert.equal(extractCompanyNameFromTitle('Launch YC: MuNo – Zero-friction pipelines'), 'MuNo');
  assert.equal(extractCompanyNameFromTitle('Launch HN: Skyvern (YC S23) – AI browser agent'), 'Skyvern');
  assert.equal(extractCompanyNameFromTitle('Show HN: Kestrel — Instant incident triage'), 'Kestrel');
});

test('Memory-First RAG and research cache reuse worked strategies and prior evaluations without redoing research', async () => {
  const store = new BrandMemoryStore({ dbPath: ':memory:' });
  const rag = new LocalRagEngine();
  rag.load();

  // Record a user like + worked strategy in Memory-RAG
  store.recordNameDecision('proj-a', {
    name: 'Vektoris',
    status: 'shortlisted',
    territory: 'precision metrology',
    score: 89,
    rationale: 'Clean 3-syllable precision metaphor',
  });
  store.indexRagMemory({
    projectId: '_global',
    kind: 'worked_strategy',
    category: 'devtools',
    title: 'Formula: Physics Constant + Negation',
    content: 'Use physics symbols like Mu + No (zero friction) for developer reliability tools.',
    tags: ['physics', 'friction', 'devtools'],
    score: 92,
  });

  const unified = await rag.searchWithMemory('precision metrology friction devtools Vektoris', store, {
    projectId: 'proj-a',
    topK: 4,
  });
  assert.ok(unified.memoryFirstHits.length >= 2, 'Expected Memory-RAG hits to surface first');
  assert.ok(unified.doctrineHits.length > 0, 'Expected complementary static doctrine hits');

  // Cache-first candidate verification: first run computes & caches, second run hits cache
  const firstRun = await evaluateCandidatesCacheFirst({
    projectId: 'proj-a',
    candidates: [{ name: 'Vektoris', territory: 'precision metrology' }],
    tlds: [],
    liveLookup: false,
    memoryStore: store,
  });
  assert.equal(firstRun.freshEvaluations, 1);
  assert.equal(firstRun.cacheHits, 0);

  const secondRun = await evaluateCandidatesCacheFirst({
    projectId: 'proj-a',
    candidates: [{ name: 'Vektoris', territory: 'precision metrology' }],
    tlds: [],
    liveLookup: false,
    memoryStore: store,
  });
  assert.equal(secondRun.cacheHits, 1);
  assert.equal(secondRun.freshEvaluations, 0);
  assert.equal(secondRun.results[0].cacheHit, true);

  store.close();
});

test('Declarative Naming Philosophy Matrix dynamically classifies Lyft/TinyTroupe/MuNo and selects metric-aligned philosophies', async () => {
  const lyft = classifyNamePhilosophy('Lyft');
  assert.ok(lyft.candidatePhilosophies.some((p) => p.id === 'intentional-misspelling'));

  const tinyTroupe = classifyNamePhilosophy('TinyTroupe');
  assert.ok(tinyTroupe.candidatePhilosophies.some((p) => p.id === 'scale-or-concept-contrast'));

  const flickr = classifyNamePhilosophy('Flickr');
  assert.ok(flickr.candidatePhilosophies.some((p) => p.id === 'dropped-vowel'));

  const selected = selectNamingPhilosophies({
    businessSummary: 'Multi-agent customer persona simulation platform',
    northStarMetrics: ['collaboration', 'simulation', 'zero-friction'],
    targetAudience: 'Product teams and founders',
    topK: 4,
  });
  assert.equal(selected.length, 4);
  assert.ok(
    selected.some((p) => p.id === 'scale-or-concept-contrast' || p.id === 'symbol-plus-negation'),
    'Expected simulation/zero-friction aligned philosophy'
  );
});

test('Naming philosophies can be updated, scored from usage outcomes, and dynamically re-ranked', async () => {
  const store = new BrandMemoryStore({ dbPath: ':memory:' });
  const initial = store.listNamingPhilosophies();
  assert.ok(initial.length >= 12);

  // Add a custom philosophy
  const custom = store.upsertNamingPhilosophy({
    id: 'acoustic-alliteration',
    name: 'Acoustic Alliteration',
    mechanism: 'Pair crisp rhythmic initial consonants for instant podcast recall',
    bestForMetrics: ['recall', 'voice'],
    examples: ['PayPal', 'Coca-Cola'],
  });
  assert.equal(custom.source, 'custom');

  // Simulate candidates generated & shortlisted under acoustic-alliteration vs rejected under dropped-vowel
  store.recordNameDecision('p1', {
    name: 'KestrelKit',
    status: 'proposed',
    territory: 'acoustic-alliteration',
    score: 88,
  });
  store.recordNameDecision('p1', {
    name: 'KestrelKit',
    status: 'shortlisted',
  });
  store.recordNameDecision('p1', {
    name: 'Bldrr',
    status: 'proposed',
    territory: 'dropped-vowel',
    score: 45,
  });
  store.recordNameDecision('p1', {
    name: 'Bldrr',
    status: 'rejected',
  });

  const ranked = store.listNamingPhilosophies();
  const winner = ranked.find((p) => p.id === 'acoustic-alliteration');
  const loser = ranked.find((p) => p.id === 'dropped-vowel');

  assert.equal(winner.usageStats.shortlistedCount, 1);
  assert.equal(loser.usageStats.rejectedCount, 1);
  assert.ok(
    winner.effectivenessScore > loser.effectivenessScore,
    `Expected ${winner.effectivenessScore} > ${loser.effectivenessScore}`
  );
  assert.ok(winner.rank < loser.rank, 'Expected acoustic-alliteration to outrank dropped-vowel');

  store.close();
});

test('Website scraper extracts visible copy, meta tags, JSON-LD, SPA payload, and enforces SSRF + robots.txt rules', async () => {
  assert.throws(() => normalizeTargetUrl('http://127.0.0.1:8080'), /Blocked private\/local host/);

  const rob = parseRobotsTxt('User-agent: *\nDisallow: /private\nSitemap: https://example.com/sitemap.xml', '/');
  assert.equal(rob.allowsLandingPath, true);
  assert.deepEqual(rob.sitemaps, ['https://example.com/sitemap.xml']);

  const fixtureServer = http.createServer((req, res) => {
    if (req.url === '/robots.txt') {
      res.writeHead(200, { 'Content-Type': 'text/plain' });
      res.end('User-agent: *\nDisallow: /admin\nSitemap: http://127.0.0.1/sitemap.xml');
      return;
    }
    res.writeHead(200, { 'Content-Type': 'text/html' });
    res.end(`<!DOCTYPE html>
      <html>
        <head>
          <title>Kestrel — Incident Clarity in 60 Seconds</title>
          <meta name="description" content="End 3am alert storms with automated root-cause precision." />
          <meta property="og:site_name" content="Kestrel" />
          <script type="application/ld+json">{"@type":"SoftwareApplication","name":"Kestrel"}</script>
          <script id="__NEXT_DATA__" type="application/json">{"props":{"tagline":"Zero noise incident triage"}}</script>
        </head>
        <body>
          <h1>Turn 3am alert storms into a 60s root-cause fix.</h1>
          <p>Trusted by SRE teams seeking 99.9% uptime.</p>
          <a href="/start">Start Free</a>
        </body>
      </html>`);
  });

  await new Promise((resolve) => fixtureServer.listen(0, resolve));
  const { port } = fixtureServer.address();
  try {
    const scraped = await scrapeLandingPage(`http://127.0.0.1:${port}/`, {
      allowPrivateHosts: true,
      enableJsFallback: false,
    });
    assert.equal(scraped.blockedByRobots, false);
    assert.equal(scraped.visible.headings[0].text, 'Turn 3am alert storms into a 60s root-cause fix.');
    assert.ok(scraped.visible.metricClaims.some((m) => /60s|99\.9%/.test(m)));
    assert.equal(scraped.behindTheScenes.openGraph.siteName, 'Kestrel');
    assert.ok(scraped.behindTheScenes.techSignals.includes('Next.js'));
    assert.ok(scraped.behindTheScenes.hydrationSnippets.includes('Zero noise incident triage'));
    assert.equal(scraped.blueprintDraft.existingBrandName, 'Kestrel');
  } finally {
    await new Promise((resolve) => fixtureServer.close(resolve));
  }
});

test('Express HTTP API serves health, verification, and MCP endpoints', async () => {
  const app = createApp();
  const server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, resolve));
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;

  try {
    const healthRes = await fetch(`${baseUrl}/api/health`);
    assert.equal(healthRes.status, 200);
    const health = await healthRes.json();
    assert.equal(health.ok, true);
    assert.ok(health.ragChunks >= 6);

    const verifyRes = await fetch(`${baseUrl}/api/tools/verify`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        names: ['Strype', 'Kestrel'],
        tlds: [],
        liveLookup: false,
      }),
    });
    assert.equal(verifyRes.status, 200);
    const verified = await verifyRes.json();
    assert.equal(verified.results[0].name, 'Kestrel');

    // Verify Streamable HTTP MCP initialization
    const mcpRes = await fetch(`${baseUrl}/mcp`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json, text/event-stream',
      },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'initialize',
        params: {
          protocolVersion: '2025-03-26',
          capabilities: {},
          clientInfo: { name: 'brandforge-test', version: '0.1.0' },
        },
      }),
    });
    assert.equal(mcpRes.status, 200);
    const mcpBody = await mcpRes.text();
    assert.ok(mcpBody.includes('brandforge'), `Expected brandforge serverInfo in MCP response: ${mcpBody}`);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

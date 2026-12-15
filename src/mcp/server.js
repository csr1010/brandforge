import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { defaultRagEngine } from '../rag/engine.js';
import { defaultMemoryStore } from '../memory/store.js';
import { checkDomainAvailability } from '../tools/domainCheck.js';
import { checkBrandConflicts } from '../tools/conflictCheck.js';
import { checkCulturalAndSlangRisk } from '../tools/slangCheck.js';
import { runPersonaSimulation } from '../agent/personas.js';
import { buildBrandCharter } from '../agent/charter.js';
import { resolveLanguageModel } from '../agent/providers.js';
import {
  discoverCompaniesCacheFirst,
  reverseEngineerCacheFirst,
  evaluateCandidatesCacheFirst,
  scrapeWebsiteCacheFirst,
} from '../tools/cachedWorkflows.js';
import { selectNamingPhilosophies } from '../tools/philosophyMatcher.js';

function textResult(data) {
  return {
    content: [
      {
        type: 'text',
        text: typeof data === 'string' ? data : JSON.stringify(data, null, 2),
      },
    ],
  };
}

/**
 * Create a fresh McpServer instance wired to BrandForge's local RAG, SQLite memory,
 * phonetic/slang/conflict detector, RDAP domain verifier, persona simulator, and charter exporter.
 */
export function createBrandForgeMcpServer() {
  const server = new McpServer({
    name: 'brandforge',
    version: '0.1.0',
  });

  // 1. Inspect persistent memory & epistemic gaps
  server.tool(
    'brandforge_inspect_context',
    'Inspect persistent SQLite memory & current Brand Blackboard (knowns, epistemic gaps, rejected/proposed names, user preferences, and taste trends). Call at any point to decide the highest-leverage next move.',
    {
      projectId: z.string().default('default'),
      query: z.string().optional(),
    },
    async ({ projectId, query }) => {
      const summary = defaultMemoryStore.buildContextSummary(projectId);
      const recalled = await defaultMemoryStore.recall(projectId, query || '', { limit: 10 });
      return textResult({
        goal: 'Arrive at a grounded Brand Philosophy, Positioning Direction, and verified, conflict-free, culturally safe, persona-tested brand names.',
        summary,
        recalled,
      });
    }
  );

  // 2. Update beliefs, gaps, and user taste memory
  server.tool(
    'brandforge_update_beliefs_and_memory',
    'Persist newly discovered company intention, north-star metrics, customer outcome, philosophy, semantic territories, visual seed, active epistemic gaps, user preferences, or rejected/shortlisted name decisions.',
    {
      projectId: z.string().default('default'),
      title: z.string().optional(),
      businessSummary: z.string().optional(),
      underlyingIntention: z.string().optional(),
      customerOutcome: z.string().optional(),
      northStarMetrics: z.array(z.string()).optional(),
      targetAudience: z.string().optional(),
      categoryWedge: z.string().optional(),
      philosophyStatement: z.string().optional(),
      brandArchetype: z.string().optional(),
      toneAndVoice: z.array(z.string()).optional(),
      targetRegions: z.array(z.string()).optional(),
      antiPatterns: z.array(z.string()).optional(),
      semanticTerritories: z.array(z.string()).optional(),
      activeGaps: z.array(z.string()).optional(),
      nextStrategy: z.string().optional(),
      nameDecision: z
        .object({
          name: z.string(),
          status: z.enum(['proposed', 'shortlisted', 'rejected', 'selected']),
          feedback: z.string().optional(),
          territory: z.string().optional(),
        })
        .optional(),
      preference: z
        .object({
          category: z.enum(['style', 'direction', 'territory', 'anti-pattern', 'region']),
          key: z.string(),
          value: z.string(),
        })
        .optional(),
      observation: z.string().optional(),
    },
    async (args) => {
      const { projectId, nameDecision, preference, observation, ...updates } = args;
      const project = defaultMemoryStore.getProject(projectId);
      const bb = project.blackboard;

      for (const field of [
        'businessSummary',
        'underlyingIntention',
        'customerOutcome',
        'northStarMetrics',
        'targetAudience',
        'categoryWedge',
        'philosophyStatement',
        'brandArchetype',
        'toneAndVoice',
        'targetRegions',
        'antiPatterns',
        'semanticTerritories',
      ]) {
        if (updates[field] !== undefined) bb.blueprint[field] = updates[field];
      }
      if (updates.activeGaps !== undefined) bb.epistemic.activeGaps = updates.activeGaps;
      if (updates.nextStrategy !== undefined) bb.epistemic.nextStrategy = updates.nextStrategy;

      defaultMemoryStore.saveProject(projectId, updates.title || project.title, bb);

      if (nameDecision) defaultMemoryStore.recordNameDecision(projectId, nameDecision);
      if (preference) defaultMemoryStore.recordPreference(projectId, preference);
      if (observation) {
        await defaultMemoryStore.addMemory(projectId, {
          kind: 'observation',
          content: observation,
          tags: ['mcp'],
        });
      }

      return textResult({
        saved: true,
        blueprint: bb.blueprint,
        epistemic: bb.epistemic,
      });
    }
  );

  // 2b. Full-page website landing scraper (visible + behind-the-scenes meta/JSON-LD/SPA/robots.txt)
  server.tool(
    'brandforge_analyze_website',
    'Scrape a landing page URL (visible copy, headings, metrics + behind-the-scenes meta tags, OpenGraph, JSON-LD, SPA payloads, and robots.txt) to auto-populate the Brand Blueprint without manual typing.',
    {
      projectId: z.string().default('default'),
      url: z.string(),
      forceRefresh: z.boolean().default(false),
    },
    async ({ projectId, url, forceRefresh }) => {
      let model = null;
      try {
        if (
          process.env.OPENAI_API_KEY ||
          process.env.ANTHROPIC_API_KEY ||
          process.env.GOOGLE_GENERATIVE_AI_API_KEY ||
          process.env.OPENROUTER_API_KEY ||
          process.env.OLLAMA_BASE_URL
        ) {
          model = resolveLanguageModel().model;
        }
      } catch {
        model = null;
      }
      const result = await scrapeWebsiteCacheFirst({
        projectId,
        url,
        model,
        forceRefresh,
        memoryStore: defaultMemoryStore,
      });
      return textResult(result);
    }
  );

  // 3. Memory-First RAG lookup (checks Memory DB worked strategies & user likes FIRST, then doctrine)
  server.tool(
    'brandforge_retrieve_knowledge',
    'Memory-First RAG retrieval: searches BrandForge Memory DB FIRST (worked strategies, reverse-engineered formulas, user likes/dislikes, recommended names) alongside branding & naming semiotics doctrine.',
    {
      projectId: z.string().default('default'),
      query: z.string(),
      topK: z.number().int().min(1).max(8).optional(),
    },
    async ({ projectId, query, topK }) => {
      const result = await defaultRagEngine.searchWithMemory(query, defaultMemoryStore, {
        projectId,
        topK: topK ?? 5,
      });
      return textResult(result);
    }
  );

  // 3a. Deliberate Naming Philosophy selector (live ranked SQLite Skill Matrix)
  server.tool(
    'brandforge_select_naming_philosophies',
    'Select top-ranked naming philosophies from the persistent SQLite Skill Matrix (blending venture metrics/tone fit with empirical usage effectiveness scores).',
    {
      projectId: z.string().default('default'),
      topK: z.number().int().min(1).max(15).optional(),
    },
    async ({ projectId, topK }) => {
      const project = defaultMemoryStore.getProject(projectId);
      const philosophies = selectNamingPhilosophies({
        ...project.blackboard.blueprint,
        topK: topK ?? 5,
        memoryStore: defaultMemoryStore,
        recordSelection: true,
      });
      return textResult({ philosophies });
    }
  );

  // 3a-2. Update / Add / Rate a naming philosophy
  server.tool(
    'brandforge_update_naming_philosophy',
    'Create, update, or rate a naming philosophy in the persistent SQLite Skill Matrix (recalculates effectiveness score & ranking automatically).',
    {
      id: z.string().optional(),
      name: z.string(),
      mechanism: z.string().optional(),
      whenToUse: z.string().optional(),
      tradeoffs: z.string().optional(),
      bestForMetrics: z.array(z.string()).optional(),
      examples: z.array(z.string()).optional(),
      ratingDelta: z.number().min(-5).max(5).optional(),
    },
    async (input) => {
      const updated = defaultMemoryStore.upsertNamingPhilosophy({
        ...input,
        source: 'mcp',
      });
      return textResult({
        updated,
        rankedCount: defaultMemoryStore.listNamingPhilosophies().length,
      });
    }
  );

  // 3b. Open-source market discovery (Cache-first)
  server.tool(
    'brandforge_discover_popular_companies',
    'Cache-first discovery of popular/breakout companies in a category from Y Combinator / HN, Product Hunt, TechCrunch, Crunchbase, Acquisition.com, SearXNG, and connected external search MCPs.',
    {
      projectId: z.string().default('default'),
      category: z.string(),
      sources: z.array(z.enum(['yc', 'producthunt', 'techcrunch', 'crunchbase', 'acquisition'])).optional(),
      forceRefresh: z.boolean().default(false),
    },
    async ({ projectId, category, sources, forceRefresh }) => {
      const result = await discoverCompaniesCacheFirst({
        projectId,
        category,
        sources,
        forceRefresh,
        memoryStore: defaultMemoryStore,
      });
      return textResult(result);
    }
  );

  // 3c. Name reverse-engineering engine (Cache-first + promotes formulas to Memory-RAG)
  server.tool(
    'brandforge_reverse_engineer_names',
    'Cache-first reverse-engineering of popular company names (e.g., MuNo = Mu [friction] + No [less]) to decode morphemes and promote transferable naming formulas into Memory-RAG.',
    {
      projectId: z.string().default('default'),
      companies: z
        .array(
          z.object({
            name: z.string(),
            source: z.string().optional(),
            description: z.string().optional(),
          })
        )
        .min(1)
        .max(12),
      forceRefresh: z.boolean().default(false),
    },
    async ({ projectId, companies, forceRefresh }) => {
      const project = defaultMemoryStore.getProject(projectId);
      let model = null;
      try {
        if (
          process.env.OPENAI_API_KEY ||
          process.env.ANTHROPIC_API_KEY ||
          process.env.GOOGLE_GENERATIVE_AI_API_KEY ||
          process.env.OPENROUTER_API_KEY ||
          process.env.OLLAMA_BASE_URL
        ) {
          model = resolveLanguageModel().model;
        }
      } catch {
        model = null;
      }
      const analysis = await reverseEngineerCacheFirst({
        projectId,
        companies,
        blueprint: project.blackboard.blueprint,
        model,
        forceRefresh,
        memoryStore: defaultMemoryStore,
      });
      return textResult(analysis);
    }
  );

  // 4. Domain availability check
  server.tool(
    'brandforge_check_domain_availability',
    'Check live domain availability for candidate brand names using official RDAP registries with DNS fallback.',
    {
      names: z.array(z.string()).min(1).max(10),
      tlds: z.array(z.string()).optional(),
    },
    async ({ names, tlds }) => {
      const results = await Promise.all(
        names.map((name) => checkDomainAvailability(name, { tlds }))
      );
      return textResult({ results });
    }
  );

  // 5. Conflict, phonetic collision, and regional slang check
  server.tool(
    'brandforge_check_brand_conflicts',
    'Analyze candidate names for exact & phonetic collisions with popular companies (e.g. Strype ~ Stripe), regional slang & cross-cultural homophone traps, and Wikipedia/GitHub/npm ecosystem collisions.',
    {
      names: z.array(z.string()).min(1).max(10),
      industry: z.string().optional(),
      targetRegions: z.array(z.string()).optional(),
      liveLookup: z.boolean().default(true),
    },
    async ({ names, industry, targetRegions, liveLookup }) => {
      const results = await Promise.all(
        names.map((name) =>
          checkBrandConflicts(name, { industry, targetRegions, liveLookup })
        )
      );
      return textResult({ results });
    }
  );

  // 6. Dedicated regional slang & cultural risk check
  server.tool(
    'brandforge_check_cultural_slang',
    'Screen candidate names for regionally bothering slang, profanity, negative trust connotations, and phonetic homophones across target launch markets.',
    {
      names: z.array(z.string()).min(1).max(15),
      targetRegions: z.array(z.string()).optional(),
    },
    async ({ names, targetRegions }) => {
      const results = names.map((name) =>
        checkCulturalAndSlangRisk(name, { targetRegions })
      );
      return textResult({ results });
    }
  );

  // 7. Full verification + composite scoring + cache-first memory persistence
  server.tool(
    'brandforge_score_candidates',
    'Cache-first end-to-end verification and transparent 0-100 scoring (Conflict & Phonetic Safety, Cultural/Slang Safety, RDAP Domain Availability, Radio Test, Differentiation, Philosophy Fit) with SQLite memory persistence.',
    {
      projectId: z.string().default('default'),
      candidates: z
        .array(
          z.object({
            name: z.string(),
            territory: z.string().optional(),
            rationale: z.string().optional(),
            philosophyFitScore: z.number().min(0).max(100).optional(),
            personaFitScore: z.number().min(0).max(100).optional(),
          })
        )
        .min(1)
        .max(10),
      tlds: z.array(z.string()).optional(),
      liveLookup: z.boolean().default(true),
      forceRefresh: z.boolean().default(false),
    },
    async ({ projectId, candidates, tlds, liveLookup, forceRefresh }) => {
      const project = defaultMemoryStore.getProject(projectId);
      const res = await evaluateCandidatesCacheFirst({
        projectId,
        candidates,
        tlds,
        industry: project.blackboard.blueprint.businessSummary,
        targetRegions: project.blackboard.blueprint.targetRegions,
        liveLookup,
        forceRefresh,
        memoryStore: defaultMemoryStore,
      });
      return textResult(res);
    }
  );

  // 8. MiroFish / TinyTroupe-inspired Persona Simulation
  server.tool(
    'brandforge_simulate_persona_panel',
    'Run a MiroFish / TinyTroupe-style blind persona focus group to stress-test candidate names & brand philosophy. Uses configured server LLM/Ollama if available, or returns a grounded cognitive simulation pack for the host chat agent to execute.',
    {
      projectId: z.string().default('default'),
      candidateNames: z.array(z.string()).min(1).max(6),
    },
    async ({ projectId, candidateNames }) => {
      const project = defaultMemoryStore.getProject(projectId);
      let model = null;
      try {
        // Only use autonomous model if an API key or explicit OLLAMA_BASE_URL is configured
        if (
          process.env.OPENAI_API_KEY ||
          process.env.ANTHROPIC_API_KEY ||
          process.env.GOOGLE_GENERATIVE_AI_API_KEY ||
          process.env.OPENROUTER_API_KEY ||
          process.env.OLLAMA_BASE_URL
        ) {
          model = resolveLanguageModel().model;
        }
      } catch {
        model = null;
      }

      const sim = await runPersonaSimulation({
        model,
        blueprint: project.blackboard.blueprint,
        candidates: candidateNames.map((name) => ({ name })),
      });
      return textResult(sim);
    }
  );

  // 9. Export Step-1 Company Formation Brand Charter
  server.tool(
    'brandforge_export_brand_charter',
    'Compile and export the Step-1 Company Formation Brand Charter (JSON + Markdown) including Philosophy, Positioning Direction, Verified Names, Persona Feedback, and Visual Seed.',
    {
      projectId: z.string().default('default'),
    },
    async ({ projectId }) => {
      const project = defaultMemoryStore.getProject(projectId);
      const summary = defaultMemoryStore.buildContextSummary(projectId);
      return textResult(buildBrandCharter(project.blackboard, summary));
    }
  );

  // MCP Resources
  server.resource(
    'philosophy-frameworks',
    'brandforge://knowledge/philosophy-frameworks',
    async (uri) => ({
      contents: [
        {
          uri: uri.href,
          mimeType: 'text/markdown',
          text: defaultRagEngine.readSourceFile('brand-philosophy-frameworks.md') || '',
        },
      ],
    })
  );

  server.resource(
    'naming-semiotics',
    'brandforge://knowledge/naming-semiotics',
    async (uri) => ({
      contents: [
        {
          uri: uri.href,
          mimeType: 'text/markdown',
          text: defaultRagEngine.readSourceFile('naming-semiotics-and-phonetics.md') || '',
        },
      ],
    })
  );

  server.resource(
    'conflict-cultural-guide',
    'brandforge://knowledge/conflict-cultural-guide',
    async (uri) => ({
      contents: [
        {
          uri: uri.href,
          mimeType: 'text/markdown',
          text: defaultRagEngine.readSourceFile('conflict-trademark-and-cultural-risk.md') || '',
        },
      ],
    })
  );

  server.resource(
    'reverse-engineered-archetypes',
    'brandforge://knowledge/reverse-engineered-archetypes',
    async (uri) => ({
      contents: [
        {
          uri: uri.href,
          mimeType: 'text/markdown',
          text: defaultRagEngine.readSourceFile('reverse-engineered-archetypes.md') || '',
        },
      ],
    })
  );

  server.resource(
    'naming-philosophies-matrix',
    'brandforge://knowledge/naming-philosophies',
    async (uri) => ({
      contents: [
        {
          uri: uri.href,
          mimeType: 'application/json',
          text: defaultRagEngine.readSourceFile('naming-philosophies.json') || '[]',
        },
      ],
    })
  );

  // Cognitive MCP Prompt for host agents (ChatGPT, Claude, Cursor, etc.)
  server.prompt(
    'brandforge_cognitive_strategist',
    'Cognitive goal-driven brand creation workflow for any MCP host agent.',
    {
      ventureIdea: z.string().optional(),
      projectId: z.string().optional(),
    },
    ({ ventureIdea, projectId }) => ({
      messages: [
        {
          role: 'user',
          content: {
            type: 'text',
            text: `You are running BrandForge as a cognitive, non-sequential brand strategist (projectId: "${
              projectId || 'default'
            }").
Terminal Goal: Co-create a defensible Brand Philosophy, Positioning Direction, and verified, conflict-free, culturally safe, domain-available, persona-tested brand names.

Operate via epistemic Goal -> Gap -> Strategy -> Act -> Observe -> Repeat:
1. Inspect existing memory/gaps with \`brandforge_inspect_context\`.
2. Identify the highest-leverage gap blocking the goal (vague founder intention, missing north-star metrics/outcome, unverified candidate names, cultural/phonetic blind spots, or untested persona resonance).
3. Avoid naive A+B keyword mashups and saturated "-ify/-ly/Nexus/Aura" clichés; pull naming frameworks via \`brandforge_retrieve_knowledge\`.
4. Verify candidates rigorously with \`brandforge_score_candidates\` (checks phonetic famous-brand collisions, regional slang, live Wikipedia/GitHub/npm, and RDAP domains) and stress-test with \`brandforge_simulate_persona_panel\`.
5. Persist learnings, user taste, and rejections via \`brandforge_update_beliefs_and_memory\`, and export the Step-1 Company Formation Charter via \`brandforge_export_brand_charter\` when ready.

Initial user context: ${ventureIdea || 'Ask the founder about their underlying intention, core outcome, and metrics.'}`,
          },
        },
      ],
    })
  );

  return server;
}

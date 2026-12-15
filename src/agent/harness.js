import { streamText, tool } from 'ai';
import { z } from 'zod';
import { defaultRagEngine } from '../rag/engine.js';
import { defaultMemoryStore } from '../memory/store.js';
import { checkBrandConflicts } from '../tools/conflictCheck.js';
import { checkDomainAvailability } from '../tools/domainCheck.js';
import { runPersonaSimulation } from './personas.js';
import { buildBrandCharter } from './charter.js';
import {
  discoverCompaniesCacheFirst,
  reverseEngineerCacheFirst,
  evaluateCandidatesCacheFirst,
  scrapeWebsiteCacheFirst,
} from '../tools/cachedWorkflows.js';
import { selectNamingPhilosophies } from '../tools/philosophyMatcher.js';

/**
 * Build the cognitive, goal-driven system prompt.
 * Intentionally avoids rigid sequential step-by-step instructions; instead establishes:
 *  - The Terminal Goal
 *  - Epistemic Gap Analysis & Strategy Selection
 *  - Meaning-first naming philosophy (anti A+B mashup)
 *  - Memory & Taste Continuity
 *
 * @param {object} memoryContext
 */
export function buildCognitiveSystemPrompt(memoryContext) {
  return `You are BrandForge, an autonomous cognitive brand strategist and naming intelligence.
You are NOT a rigid checklist or a generic A+B keyword-mashup name generator.

=== TERMINAL GOAL ===
Co-create a deeply defensible Brand Foundation (underlying intention, customer outcome, north-star metrics, brand philosophy, positioning direction, and an extensible visual/theme seed) AND arrive at verified, conflict-free, culturally safe, domain-available, persona-tested brand name candidates that resonate with real buyers.

=== COGNITIVE OPERATING LOOP (NON-SEQUENTIAL) ===
Operate as an autonomous goal-seeking agent—NEVER follow a blind Step 1 -> Step 2 -> Step 3 script.
On every turn, reason dynamically through:
1. EPISTEMIC & MEMORY-FIRST AUDIT: Always check the Memory-RAG DB & Blackboard FIRST (worked strategies, user likes/dislikes, previously recommended/rejected names, cached market discoveries) BEFORE redoing external research. Reuse what already worked and avoid repeating rejected directions.
2. GAP DETECTION: Identify the single highest-leverage uncertainty or risk blocking the Terminal Goal right now:
   - Did the user share a website URL? Immediately scrape and analyze the full landing page (analyze_website_landing_page — visible copy, meta tags, OpenGraph, JSON-LD, SPA payloads, robots.txt) to auto-fill the business blueprint instead of making them type everything.
   - Did the user already bring candidate names? You can immediately run conflict/phonetic/slang/domain verification on them, see where they break, and uncover deeper philosophy gaps from there.
   - Is the underlying intention ("why this must exist"), business outcome, or north-star metric still vague? Ask 1-3 sharp, thought-provoking cognitive questions that surface meaning rather than generic intake forms.
   - Are the current semantic territories producing generic or conflicted names? Pivot territories via RAG, or discover popular breakout companies in this category (YC, Product Hunt, TechCrunch, Crunchbase, Acquisition.com) and reverse-engineer why their names work (e.g., MuNo = Mu [friction] + No [less]) to extract fresh generative formulas without copying them.
   - Do you have strong contenders that haven't been stress-tested? Spin up the simulated target-audience persona focus group (MiroFish/TinyTroupe style) to catch blind-impression misunderstandings before committing.
3. STRATEGY & TOOL USE: Execute only the tools needed to close the current gap, observe results, record learnings/preferences in persistent memory, update your blackboard beliefs/gaps, and repeat until you have a strong verified outcome.

=== ANTI-MASHUP NAMING DOCTRINE ===
- NEVER settle for lazy two-word combinations (e.g., "DataFlow", "FinSync", "CloudPulse") or saturated "-ify/-ly/AI/Nexus/Aura" clichés.
- Derive names from the *outcome*, *metric*, *metaphor*, *etymology*, or *reframed lexical meaning* rooted in the company's philosophy.
- Always treat regional slang, cross-lingual homophones, and similar-sounding (phonetic) famous company collisions as first-class disqualifiers.
- Never re-suggest names marked "rejected" in memory unless the user explicitly asks to revisit them.

=== LIVE BLACKBOARD & MEMORY CONTEXT ===
${JSON.stringify(memoryContext, null, 2)}
`;
}

/**
 * Create the complete Vercel AI SDK toolset bound to a project's Blackboard & Memory Store.
 *
 * @param {{
 *   projectId: string,
 *   model: import('ai').LanguageModel,
 *   memoryStore?: import('../memory/store.js').BrandMemoryStore,
 *   ragEngine?: import('../rag/engine.js').LocalRagEngine,
 *   liveLookup?: boolean,
 *   onBlackboardUpdate?: (blackboard: object) => void
 * }} opts
 */
export function createAgentTools({
  projectId,
  model,
  memoryStore = defaultMemoryStore,
  ragEngine = defaultRagEngine,
  liveLookup = true,
  onBlackboardUpdate,
}) {
  const emitUpdate = (bb) => {
    if (onBlackboardUpdate) onBlackboardUpdate(bb);
  };

  return {
    inspect_memory_and_state: tool({
      description:
        'Recall prior name recommendations, rejected names, user directional/style preferences, episodic observations, and current blackboard gaps.',
      parameters: z.object({
        query: z.string().optional().describe('Optional topic or territory to search in episodic memory.'),
      }),
      execute: async ({ query }) => {
        const project = memoryStore.getProject(projectId);
        const recalled = await memoryStore.recall(projectId, query || '', { limit: 10 });
        return {
          blackboard: project.blackboard,
          ...recalled,
        };
      },
    }),

    analyze_website_landing_page: tool({
      description:
        'Scrape a founder’s landing page URL (visible headings/copy/CTAs/metrics PLUS behind-the-scenes meta tags, OpenGraph, JSON-LD, SPA hydration data, and robots.txt) and automatically populate the Brand Blueprint so the user does not have to type everything.',
      parameters: z.object({
        url: z.string().describe('Landing page URL, e.g., https://example.com'),
        forceRefresh: z.boolean().optional(),
      }),
      execute: async ({ url, forceRefresh }) => {
        const res = await scrapeWebsiteCacheFirst({
          projectId,
          url,
          model,
          forceRefresh,
          memoryStore,
        });
        emitUpdate(memoryStore.getProject(projectId).blackboard);
        return res;
      },
    }),

    retrieve_branding_knowledge: tool({
      description:
        'Memory-First RAG lookup: searches our persistent SQLite Memory-RAG store FIRST (worked strategies, reverse-engineered formulas, user likes/dislikes, high-scoring recommended names) alongside static branding & naming semiotics doctrine.',
      parameters: z.object({
        query: z.string().describe('Conceptual query (e.g., "outcome metaphor precision metrics liked names")'),
        topK: z.number().int().min(1).max(8).optional(),
      }),
      execute: async ({ query, topK }) => {
        return ragEngine.searchWithMemory(query, memoryStore, {
          projectId,
          topK: topK ?? 5,
        });
      },
    }),

    select_naming_philosophies: tool({
      description:
        'Select top-ranked naming philosophies from the persistent SQLite Skill Matrix (blending venture metrics/tone fit with empirical effectiveness scores & usage history).',
      parameters: z.object({
        topK: z.number().int().min(1).max(12).optional(),
      }),
      execute: async ({ topK }) => {
        const project = memoryStore.getProject(projectId);
        const philosophies = selectNamingPhilosophies({
          ...project.blackboard.blueprint,
          topK: topK ?? 5,
          memoryStore,
          recordSelection: true,
        });
        return { philosophies };
      },
    }),

    update_naming_philosophy: tool({
      description:
        'Create, update, or rate a naming philosophy in the persistent SQLite Skill Matrix (e.g., promote a newly reverse-engineered formula into a permanent philosophy or upvote/downvote based on founder reaction).',
      parameters: z.object({
        id: z.string().optional(),
        name: z.string(),
        mechanism: z.string().optional(),
        whenToUse: z.string().optional(),
        tradeoffs: z.string().optional(),
        bestForMetrics: z.array(z.string()).optional(),
        examples: z.array(z.string()).optional(),
        ratingDelta: z.number().min(-5).max(5).optional(),
      }),
      execute: async (input) => {
        const updated = memoryStore.upsertNamingPhilosophy({
          ...input,
          source: 'agent-discovered',
        });
        return { updated, totalPhilosophies: memoryStore.listNamingPhilosophies().length };
      },
    }),

    discover_popular_companies: tool({
      description:
        'Cache-first search across open startup ecosystems (Y Combinator / HN, Product Hunt, TechCrunch, Crunchbase, Acquisition.com, external search MCPs). Reuses cached DB research unless forceRefresh=true.',
      parameters: z.object({
        category: z.string().describe('Industry/niche query, e.g., "incident response devtools" or "zero friction payments"'),
        sources: z.array(z.enum(['yc', 'producthunt', 'techcrunch', 'crunchbase', 'acquisition'])).optional(),
        forceRefresh: z.boolean().optional(),
      }),
      execute: async ({ category, sources, forceRefresh }) => {
        const result = await discoverCompaniesCacheFirst({
          projectId,
          category,
          sources,
          forceRefresh,
          memoryStore,
        });
        emitUpdate(memoryStore.getProject(projectId).blackboard);
        return result;
      },
    }),

    reverse_engineer_names: tool({
      description:
        'Cache-first reverse-engineering of popular company names (e.g., MuNo = Mu [friction] + No [less]). Saves extracted formulas into Memory-RAG so future sessions reuse worked strategies.',
      parameters: z.object({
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
        forceRefresh: z.boolean().optional(),
      }),
      execute: async ({ companies, forceRefresh }) => {
        const project = memoryStore.getProject(projectId);
        const analysis = await reverseEngineerCacheFirst({
          projectId,
          companies,
          blueprint: project.blackboard.blueprint,
          model,
          forceRefresh,
          memoryStore,
        });
        emitUpdate(memoryStore.getProject(projectId).blackboard);
        return analysis;
      },
    }),

    update_brand_beliefs_and_gaps: tool({
      description:
        'Update the shared Brand Blackboard with newly discovered business intention, north-star metrics, outcome, philosophy, semantic territories, visual direction seed, and current epistemic gaps/strategy.',
      parameters: z.object({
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
        visualSeed: z
          .object({
            moodKeywords: z.array(z.string()).optional(),
            colorDirection: z.string().optional(),
            typographyFeel: z.string().optional(),
          })
          .optional(),
        knowns: z.array(z.string()).optional(),
        activeGaps: z.array(z.string()).optional(),
        nextStrategy: z.string().optional(),
      }),
      execute: async (updates) => {
        const project = memoryStore.getProject(projectId);
        const bb = project.blackboard;

        const bpFields = [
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
        ];
        for (const f of bpFields) {
          if (updates[f] !== undefined) {
            bb.blueprint[f] = updates[f];
          }
        }
        if (updates.visualSeed) {
          bb.blueprint.visualSeed = {
            ...bb.blueprint.visualSeed,
            ...updates.visualSeed,
          };
        }
        if (updates.knowns !== undefined) bb.epistemic.knowns = updates.knowns;
        if (updates.activeGaps !== undefined) bb.epistemic.activeGaps = updates.activeGaps;
        if (updates.nextStrategy !== undefined) bb.epistemic.nextStrategy = updates.nextStrategy;

        const nextTitle = updates.title || project.title;
        memoryStore.saveProject(projectId, nextTitle, bb);

        if (updates.philosophyStatement || updates.semanticTerritories?.length) {
          memoryStore.indexRagMemory({
            projectId,
            kind: 'worked_strategy',
            category: bb.blueprint.businessSummary || 'brand-direction',
            title: `Strategy: ${nextTitle}`,
            content: `Philosophy: ${bb.blueprint.philosophyStatement || ''}. Wedge: ${
              bb.blueprint.categoryWedge || ''
            }. Territories: ${(bb.blueprint.semanticTerritories || []).join(', ')}`,
            tags: ['philosophy', ...(bb.blueprint.semanticTerritories || [])],
            score: 82,
          });
        }

        emitUpdate(bb);
        return { saved: true, blueprint: bb.blueprint, epistemic: bb.epistemic };
      },
    }),

    record_user_taste_or_decision: tool({
      description:
        'Persist a user preference, style trend, directional shift, or candidate decision (shortlisted / rejected / selected) into long-term SQLite memory.',
      parameters: z.object({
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
        observation: z.string().optional().describe('Episodic insight about what resonated or failed.'),
      }),
      execute: async ({ nameDecision, preference, observation }) => {
        if (nameDecision) {
          memoryStore.recordNameDecision(projectId, nameDecision);
        }
        if (preference) {
          memoryStore.recordPreference(projectId, preference);
        }
        if (observation) {
          await memoryStore.addMemory(projectId, {
            kind: 'agent-learning',
            content: observation,
            tags: ['strategy'],
          });
        }
        return { recorded: true };
      },
    }),

    verify_and_score_candidates: tool({
      description:
        'Cache-first verification & scoring for candidate brand names (phonetic & famous-company conflicts, regional slang/homophone traps, Wikipedia/GitHub/npm collisions, RDAP/DNS domains, Radio Test). Reuses cached results unless forceRefresh=true.',
      parameters: z.object({
        candidates: z
          .array(
            z.object({
              name: z.string(),
              territory: z.string().optional(),
              rationale: z.string().optional(),
              philosophyFitScore: z.number().min(0).max(100).optional(),
            })
          )
          .min(1)
          .max(10),
        tlds: z.array(z.string()).optional().describe('TLDs to check, defaults to com, ai, io, dev, co'),
        forceRefresh: z.boolean().optional(),
      }),
      execute: async ({ candidates, tlds, forceRefresh }) => {
        const project = memoryStore.getProject(projectId);
        const res = await evaluateCandidatesCacheFirst({
          projectId,
          candidates,
          tlds,
          industry: project.blackboard.blueprint.businessSummary,
          targetRegions: project.blackboard.blueprint.targetRegions,
          liveLookup,
          forceRefresh,
          memoryStore,
        });
        emitUpdate(memoryStore.getProject(projectId).blackboard);
        return res;
      },
    }),

    check_single_conflict_or_domain: tool({
      description:
        'Quick standalone check on a single name for conflicts/phonetics/regional-slang OR domain availability without scoring a full batch.',
      parameters: z.object({
        name: z.string(),
        tlds: z.array(z.string()).optional(),
      }),
      execute: async ({ name, tlds }) => {
        const project = memoryStore.getProject(projectId);
        const [conflicts, domains] = await Promise.all([
          checkBrandConflicts(name, {
            industry: project.blackboard.blueprint.businessSummary,
            targetRegions: project.blackboard.blueprint.targetRegions,
            liveLookup,
          }),
          checkDomainAvailability(name, { tlds }),
        ]);
        return { conflicts, domains };
      },
    }),

    simulate_persona_focus_group: tool({
      description:
        'Run a MiroFish / Microsoft TinyTroupe-inspired blind market test by spinning up realistic simulated target-audience personas to react to candidate names and philosophy.',
      parameters: z.object({
        candidateNames: z.array(z.string()).min(1).max(6),
      }),
      execute: async ({ candidateNames }) => {
        const project = memoryStore.getProject(projectId);
        const bb = project.blackboard;
        const candidateObjs = candidateNames.map((n) => {
          const existing = bb.candidates.find((c) => c.name.toLowerCase() === n.toLowerCase());
          return existing || { name: n };
        });

        const sim = await runPersonaSimulation({
          model,
          blueprint: bb.blueprint,
          candidates: candidateObjs,
        });

        bb.personaPanel = sim.personas || [];
        if (sim.byCandidate) {
          for (const c of bb.candidates) {
            const match = sim.byCandidate[c.name];
            if (match) {
              c.personaSummary = match;
              // Re-blend persona resonance into totalScore when available
              if (match.averageResonance > 0) {
                const b = c.breakdown;
                b.philosophyAndPersonaFit = Math.round(
                  (b.philosophyAndPersonaFit + match.averageResonance) / 2
                );
                c.totalScore = Math.round(
                  b.conflictSafety * 0.35 +
                    b.domainAvailability * 0.25 +
                    b.radioTest * 0.18 +
                    b.differentiation * 0.12 +
                    b.philosophyAndPersonaFit * 0.1
                );
                if (c.territory) {
                  memoryStore.recordPhilosophyOutcome({
                    philosophyIdOrName: c.territory,
                    event: 'persona',
                    personaScore: match.averageResonance,
                  });
                }
              }
            }
          }
          bb.candidates.sort((a, b) => b.totalScore - a.totalScore);
        }

        await memoryStore.addMemory(projectId, {
          kind: 'persona-panel',
          content: `Tested [${candidateNames.join(', ')}] across ${(sim.personas || []).length} personas.`,
          tags: ['personas', ...candidateNames],
        });

        memoryStore.saveProject(projectId, project.title, bb);
        emitUpdate(bb);
        return sim;
      },
    }),

    generate_brand_charter: tool({
      description:
        'Compile the Step-1 Company Formation Brand Charter (JSON + Markdown) from the current Philosophy, Direction, Verified Names, Persona Reactions, and Visual Seed.',
      parameters: z.object({}),
      execute: async () => {
        const project = memoryStore.getProject(projectId);
        const summary = memoryStore.buildContextSummary(projectId);
        project.blackboard.charterGeneratedAt = new Date().toISOString();
        memoryStore.saveProject(projectId, project.title, project.blackboard);
        emitUpdate(project.blackboard);
        return buildBrandCharter(project.blackboard, summary);
      },
    }),
  };
}

/**
 * Execute a streaming cognitive agent turn with Vercel AI SDK.
 * @param {{
 *   projectId: string,
 *   messages: Array<{ role: string, content: string }>,
 *   model: import('ai').LanguageModel,
 *   liveLookup?: boolean,
 *   onBlackboardUpdate?: (bb: object) => void,
 *   onStepFinish?: (step: object) => void
 * }} params
 */
export function runCognitiveAgentStream({
  projectId,
  messages,
  model,
  liveLookup = true,
  onBlackboardUpdate,
  onStepFinish,
}) {
  const memoryContext = defaultMemoryStore.buildContextSummary(projectId);
  const systemPrompt = buildCognitiveSystemPrompt(memoryContext);
  const tools = createAgentTools({
    projectId,
    model,
    liveLookup,
    onBlackboardUpdate,
  });

  return streamText({
    model,
    system: systemPrompt,
    messages,
    tools,
    maxSteps: 14,
    onStepFinish,
  });
}

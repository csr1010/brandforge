import { generateObject } from 'ai';
import { z } from 'zod';

const PersonaPanelSchema = z.object({
  personas: z
    .array(
      z.object({
        id: z.string(),
        name: z.string(),
        role: z.string(),
        region: z.string(),
        skepticismLevel: z.enum(['low', 'medium', 'high']),
        priorities: z.array(z.string()),
        mentalModel: z.string(),
      })
    )
    .min(3)
    .max(5),
});

const PersonaReactionSchema = z.object({
  reactions: z.array(
    z.object({
      candidateName: z.string(),
      firstImpression: z.string(),
      guessedBusinessMeaning: z.string(),
      trustAssessment: z.string(),
      radioSpellConfidence: z.enum(['effortless', 'moderate', 'confusing']),
      resonanceScore: z.number().min(0).max(100),
      keyObjectionOrPraise: z.string(),
    })
  ),
  overallWinner: z.string(),
  collectiveDebateTakeaway: z.string(),
});

/**
 * Build deterministic fallback persona specs tailored to the business context
 * (inspired by Microsoft TinyTroupe & MiroFish persona-grounding patterns).
 * Used both as a fallback when no LLM is attached (e.g. MCP host-agent mode)
 * and as scaffolding for autonomous persona simulation.
 *
 * @param {{
 *   businessSummary?: string,
 *   targetAudience?: string,
 *   underlyingIntention?: string,
 *   northStarMetrics?: string[],
 *   targetRegions?: string[]
 * }} blueprint
 */
export function buildDefaultPersonaSpecs(blueprint = {}) {
  const audience = blueprint.targetAudience || 'modern decision-makers and practitioners';
  const regions = blueprint.targetRegions?.length ? blueprint.targetRegions : ['US', 'UK', 'EU'];
  const metrics = blueprint.northStarMetrics?.length
    ? blueprint.northStarMetrics.join(', ')
    : 'speed, reliability, and clarity';

  return [
    {
      id: 'skeptical-buyer',
      name: 'Maya Chen',
      role: `Skeptical Buyer / Budget Owner (${audience})`,
      region: regions[0] || 'US',
      skepticismLevel: 'high',
      priorities: ['Credibility', 'Zero hype', `Proof of ${metrics}`],
      mentalModel:
        'Has seen dozens of overhyped startups fail. Instantly dismisses generic "-ify / -ly / AI" names as disposable.',
    },
    {
      id: 'ideal-early-adopter',
      name: 'Liam O’Connor',
      role: `Hands-on Early Adopter (${audience})`,
      region: regions[1] || regions[0] || 'UK',
      skepticismLevel: 'medium',
      priorities: ['Craft', 'Distinctive identity', 'Word-of-mouth pride'],
      mentalModel:
        'Adopts tools early if they feel sharp, intentional, and culturally fresh rather than corporate.',
    },
    {
      id: 'podcast-listener',
      name: 'Arjun Patel',
      role: 'Cross-Regional Peer Hearing the Brand Spoken Aloud',
      region: regions[2] || 'Global',
      skepticismLevel: 'medium',
      priorities: ['Radio-test spellability', 'Cultural neutrality', 'Instant recall'],
      mentalModel:
        'Hears the name once in conversation or on a podcast and tries to type the URL without asking for spelling.',
    },
    {
      id: 'category-analyst',
      name: 'Elena Rostova',
      role: 'Industry Analyst & Competitive Pattern-Matcher',
      region: 'EU',
      skepticismLevel: 'high',
      priorities: ['Category differentiation', 'No confusion with incumbents', 'Long-term extensibility'],
      mentalModel:
        'Compares every newcomer against incumbent brands; flags anything sounding derivative or too narrow.',
    },
  ];
}

/**
 * Optional bridge to an external self-hosted MiroFish / Microsoft TinyTroupe HTTP service.
 * Set PERSONA_SIMULATOR_URL in .env to delegate simulation to an external simulator.
 * @param {object} payload
 */
async function tryExternalSimulator(payload) {
  const url = process.env.PERSONA_SIMULATOR_URL;
  if (!url) return null;
  try {
    const res = await fetch(`${url.replace(/\/$/, '')}/simulate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(15000),
    });
    if (!res.ok) return null;
    return await res.json();
  } catch {
    return null;
  }
}

/**
 * Run a MiroFish / TinyTroupe-inspired multi-persona blind brand test.
 * If an LLM LanguageModel is provided, simulates grounded persona reactions in parallel
 * and synthesizes cross-persona consensus + objections.
 * If no LLM is provided (e.g., called from an external MCP host like ChatGPT/Claude),
 * returns a cognitive simulation brief so the host LLM can execute the panel directly.
 *
 * @param {{
 *   model?: import('ai').LanguageModel | null,
 *   blueprint: object,
 *   candidates: Array<{ name: string, territory?: string, rationale?: string }>,
 *   customPersonas?: Array<object>
 * }} params
 */
export async function runPersonaSimulation({ model, blueprint, candidates, customPersonas }) {
  const externalResult = await tryExternalSimulator({ blueprint, candidates, customPersonas });
  if (externalResult) {
    return { mode: 'external-simulator', ...externalResult };
  }

  if (!candidates || candidates.length === 0) {
    return { mode: 'empty', personas: [], reactionsByCandidate: {}, synthesis: 'No candidates provided.' };
  }

  // If no model attached (MCP standalone tool call without server LLM key), return cognitive spec
  if (!model) {
    const personas = customPersonas?.length ? customPersonas : buildDefaultPersonaSpecs(blueprint);
    return {
      mode: 'host-agent-cognitive-pack',
      personas,
      instructionsForHostAgent:
        'Simulate each persona independently reacting blind to the candidate names (first without seeing the rationale, then alongside the brand philosophy). Score resonance 0-100, check podcast spelling, and surface misunderstandings or skepticism.',
      candidates: candidates.map((c) => c.name),
    };
  }

  // 1. Dynamically synthesize hyper-relevant target personas if not supplied
  let personas = customPersonas;
  if (!personas || personas.length === 0) {
    try {
      const { object } = await generateObject({
        model,
        schema: PersonaPanelSchema,
        prompt: `You are designing a TinyTroupe/MiroFish-style synthetic market panel to blind-test brand names and philosophy.
Business Summary: ${blueprint.businessSummary || 'Not specified'}
Underlying Intention: ${blueprint.underlyingIntention || 'Not specified'}
Customer Outcome: ${blueprint.customerOutcome || 'Not specified'}
North-Star Metrics: ${(blueprint.northStarMetrics || []).join(', ') || 'Not specified'}
Target Audience: ${blueprint.targetAudience || 'General'}
Target Regions: ${(blueprint.targetRegions || ['Global']).join(', ')}

Create 4 realistic, distinct personas (including at least one high-skepticism buyer, one target end-user, and one cross-regional peer who hears the name aloud). Give them concrete mental models and priorities.`,
      });
      personas = object.personas;
    } catch {
      personas = buildDefaultPersonaSpecs(blueprint);
    }
  }

  const candidateListText = candidates
    .map((c, idx) => `${idx + 1}. "${c.name}"${c.territory ? ` (territory: ${c.territory})` : ''}`)
    .join('\n');

  // 2. Run parallel blind persona evaluations (each persona reacts independently)
  const personaOutputs = await Promise.all(
    personas.map(async (persona) => {
      try {
        const { object } = await generateObject({
          model,
          schema: PersonaReactionSchema,
          prompt: `Embody this exact persona completely. Stay in character—be honest, opinionated, and realistic (do NOT flatter generic names).

Persona: ${persona.name} — ${persona.role}
Region: ${persona.region}
Skepticism Level: ${persona.skepticismLevel}
Priorities: ${(persona.priorities || []).join(', ')}
Mental Model: ${persona.mentalModel}

Context about the company's philosophy & promised outcome:
- Outcome: ${blueprint.customerOutcome || blueprint.businessSummary || 'Unknown'}
- Philosophy: ${blueprint.philosophyStatement || blueprint.underlyingIntention || 'Unknown'}
- Metrics they care about: ${(blueprint.northStarMetrics || []).join(', ') || 'Unknown'}

Evaluate these candidate brand names:
${candidateListText}

For each name:
- What is your immediate gut impression?
- If you saw ONLY this name on a link, what would you guess the company does?
- Does it feel trustworthy, derivative, awkward, or memorable?
- If heard on a podcast, could you spell the URL?`,
        });
        return { persona, ...object };
      } catch (err) {
        return {
          persona,
          reactions: [],
          overallWinner: '',
          collectiveDebateTakeaway: `Simulation fallback (${err?.message || 'model error'})`,
        };
      }
    })
  );

  // 3. Aggregate per-candidate resonance & objections
  const byCandidate = {};
  for (const c of candidates) {
    byCandidate[c.name] = {
      name: c.name,
      averageResonance: 0,
      reactions: [],
    };
  }

  for (const pOut of personaOutputs) {
    for (const r of pOut.reactions || []) {
      const targetKey =
        Object.keys(byCandidate).find((k) => k.toLowerCase() === r.candidateName.toLowerCase()) ||
        r.candidateName;
      if (!byCandidate[targetKey]) {
        byCandidate[targetKey] = { name: targetKey, averageResonance: 0, reactions: [] };
      }
      byCandidate[targetKey].reactions.push({
        personaName: pOut.persona.name,
        personaRole: pOut.persona.role,
        region: pOut.persona.region,
        skepticismLevel: pOut.persona.skepticismLevel,
        ...r,
      });
    }
  }

  for (const entry of Object.values(byCandidate)) {
    if (entry.reactions.length > 0) {
      const sum = entry.reactions.reduce((acc, r) => acc + r.resonanceScore, 0);
      entry.averageResonance = Math.round(sum / entry.reactions.length);
    }
  }

  return {
    mode: 'autonomous-llm-panel',
    personas,
    personaOutputs,
    byCandidate,
  };
}

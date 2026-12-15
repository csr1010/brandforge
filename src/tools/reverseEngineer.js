import { generateObject } from 'ai';
import { z } from 'zod';
import { splitBrandTokens, analyzePronounceability } from './phonetics.js';
import { classifyNamePhilosophy } from './philosophyMatcher.js';

const KNOWN_MORPHEMES = {
  mu: 'Physics coefficient of friction (μ) / Japanese "void/without"',
  no: 'Negation / zero / absence',
  un: 'Reversal / removal of friction',
  ver: 'Truth (veritas) / peak (vertex) / versatile',
  cel: 'Speed / accelerate / excel',
  ray: 'Directed beam / instant calculation',
  cast: 'Broadcast / projection / raycasting',
  lin: 'Line / straight path / continuity',
  supa: 'Super / elevated foundation',
  base: 'Foundation / infrastructure',
  fig: 'Form / figure / figment of imagination',
  anthro: 'Human / humanity (anthropos)',
  co: 'Together / coherence / unified',
  vect: 'Vector / direction + magnitude',
  kest: 'Kestrel / swift precision',
  chrono: 'Time / latency',
  luc: 'Light / clarity (lux/lucid)',
  sig: 'Signal / mark',
  nex: 'Link / connection',
  vel: 'Velocity / sail',
  sol: 'Sun / single / solution',
  zero: 'Elimination / baseline',
};

const ReverseEngineeringSchema = z.object({
  deconstructions: z.array(
    z.object({
      companyName: z.string(),
      morphemicBreakdown: z.string().describe('Root-by-root breakdown, e.g., Mu (friction) + No (less)'),
      hiddenMeaning: z.string().describe('Why the name works psychologically for its category'),
      namingMechanism: z
        .string()
        .describe('Transferable formula/pattern without copying the name (e.g. [Physics Symbol for Friction] + [Negation])'),
      whyItBeatsMashups: z.string(),
    })
  ),
  transferableFormulas: z
    .array(
      z.object({
        formulaName: z.string(),
        blueprint: z.string(),
        howToApplyToUserVenture: z.string(),
      })
    )
    .min(2)
    .max(6),
});

/**
 * Deterministic structural & morphemic decomposition (works offline / without LLM).
 * @param {Array<string | { name: string, description?: string }>} companies
 */
export function structuralDeconstruct(companies) {
  return companies.map((entry) => {
    const name = typeof entry === 'string' ? entry : entry.name;
    const description = typeof entry === 'string' ? '' : entry.description || '';
    const tokens = splitBrandTokens(name);
    const lower = name.toLowerCase().replace(/[^a-z]/g, '');
    const radio = analyzePronounceability(name);

    const matchedMorphemes = [];
    for (const [morph, meaning] of Object.entries(KNOWN_MORPHEMES)) {
      if (tokens.includes(morph) || lower.startsWith(morph) || lower.endsWith(morph)) {
        matchedMorphemes.push({ morpheme: morph, meaning });
      }
    }

    let archetype = 'Invented / Phonetic Coinage';
    if (tokens.length >= 2 || /^[A-Z][a-z]+[A-Z][a-z]+$/.test(name)) {
      archetype = 'Compressed Compound / Portmanteau';
    } else if (matchedMorphemes.length >= 2) {
      archetype = 'Dual-Root Morphemic Compression';
    } else if (radio.syllables <= 2 && lower.length <= 7) {
      archetype = 'Crisp Short Metaphor / Lexical Anchor';
    }

    const philosophyClassification = classifyNamePhilosophy(name);

    return {
      companyName: name,
      description,
      archetype,
      syllables: radio.syllables,
      length: radio.length,
      phoneticCode: radio.phoneticCode,
      matchedMorphemes,
      detectedSignals: philosophyClassification.detectedSignals,
      inferredPhilosophies: philosophyClassification.candidatePhilosophies,
    };
  });
}

/**
 * Reverse-engineer popular/breakout company names (discovered from YC, Product Hunt,
 * TechCrunch, Crunchbase, Acquisition.com, etc.) to extract their hidden etymology,
 * psychological hooks, and transferable naming formulas for the founder's venture.
 *
 * @param {{
 *   companies: Array<string | { name: string, description?: string, source?: string }>,
 *   blueprint?: object,
 *   model?: import('ai').LanguageModel | null
 * }} params
 */
export async function reverseEngineerCompanyNames({ companies, blueprint = {}, model = null }) {
  const cleanCompanies = (companies || [])
    .map((c) => (typeof c === 'string' ? { name: c } : c))
    .filter((c) => c.name && c.name.trim().length > 0)
    .slice(0, 12);

  if (cleanCompanies.length === 0) {
    return { mode: 'empty', structural: [], deconstructions: [], transferableFormulas: [] };
  }

  const structural = structuralDeconstruct(cleanCompanies);

  if (!model) {
    return {
      mode: 'structural-only',
      structural,
      guidanceForAgent:
        'Decode each company’s morphemes, metaphor, and psychological mechanism (e.g., MuNo = Mu [friction] + No [less]), then synthesize original transferable formulas tailored to the founder’s metrics and outcome—never copying the benchmark name.',
    };
  }

  try {
    const listText = cleanCompanies
      .map(
        (c, i) =>
          `${i + 1}. ${c.name}${c.source ? ` [${c.source}]` : ''}${
            c.description ? ` — ${c.description}` : ''
          }`
      )
      .join('\n');

    const { object } = await generateObject({
      model,
      schema: ReverseEngineeringSchema,
      prompt: `You are a master brand semiotician & naming linguist.
Reverse-engineer these real/popular company names to understand *why* they succeeded linguistically and psychologically (for example: "MuNo" = "Mu" [physics symbol for friction / Japanese void] + "No" [less/zero] -> "frictionless").

Benchmark companies:
${listText}

Founder's Venture Context (to tailor the transferable formulas):
- Business: ${blueprint.businessSummary || 'Not specified'}
- Underlying Intention: ${blueprint.underlyingIntention || 'Not specified'}
- Customer Outcome: ${blueprint.customerOutcome || 'Not specified'}
- North-Star Metrics: ${(blueprint.northStarMetrics || []).join(', ') || 'Not specified'}

Deconstruct each benchmark name (morphemes, hidden meaning, naming mechanism) and extract 3-5 transferable generative formulas we can apply to invent completely original, conflict-free names.`,
    });

    return {
      mode: 'deep-cognitive',
      structural,
      ...object,
    };
  } catch (err) {
    return {
      mode: 'structural-fallback',
      structural,
      error: err?.message || 'LLM reverse-engineering unavailable',
    };
  }
}

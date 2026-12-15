import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { tokenize } from '../rag/engine.js';
import { splitBrandTokens, analyzePronounceability } from './phonetics.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_MATRIX_PATH = path.resolve(__dirname, '../../knowledge/naming-philosophies.json');
const CUSTOM_DIR = path.resolve(__dirname, '../../knowledge/custom');

/**
 * Dynamically load the declarative Naming Philosophy Skill Matrix.
 * Prefers the persistent SQLite store (which holds learned effectiveness scores & custom edits),
 * falling back to JSON files on disk when no store is passed.
 * @param {import('../memory/store.js').BrandMemoryStore | null} [memoryStore]
 */
export function loadNamingPhilosophies(memoryStore = null) {
  if (memoryStore && typeof memoryStore.listNamingPhilosophies === 'function') {
    const dbItems = memoryStore.listNamingPhilosophies();
    if (dbItems.length > 0) return dbItems;
  }

  const entries = [];
  if (fs.existsSync(DEFAULT_MATRIX_PATH)) {
    entries.push(...JSON.parse(fs.readFileSync(DEFAULT_MATRIX_PATH, 'utf8')));
  }
  if (fs.existsSync(CUSTOM_DIR)) {
    for (const file of fs.readdirSync(CUSTOM_DIR)) {
      if (file.endsWith('.json')) {
        try {
          const parsed = JSON.parse(fs.readFileSync(path.join(CUSTOM_DIR, file), 'utf8'));
          if (Array.isArray(parsed)) entries.push(...parsed);
        } catch {
          // Ignore malformed custom JSON
        }
      }
    }
  }
  return entries;
}

/**
 * Dynamically detect linguistic & structural signals in any candidate/benchmark name
 * and map them onto matching entries in the Naming Philosophy Matrix (no hardcoded brand lists).
 * @param {string} name
 * @param {import('../memory/store.js').BrandMemoryStore | null} [memoryStore]
 */
export function classifyNamePhilosophy(name, memoryStore = null) {
  const clean = String(name || '').trim();
  const lower = clean.toLowerCase().replace(/[^a-z]/g, '');
  const tokens = splitBrandTokens(clean);
  const radio = analyzePronounceability(clean);
  const philosophies = loadNamingPhilosophies(memoryStore);

  const signals = {
    phoneticTwist:
      /(^|[^aeiou])y([^aeiou]|$)/i.test(lower) ||
      /(.)\1$/i.test(lower) ||
      /^k[aeiou]/i.test(lower) ||
      /ph/i.test(lower),
    droppedVowelEnding: /[bcdfghjklmnpqrstvwxz]{2,}[rl]$/i.test(lower) && !/(ll|ss|ff|ck|st|nt|nd|rt|rk|rm|rn)$/i.test(lower),
    contrastPair: tokens.length >= 2 || /^[A-Z][a-z]+[A-Z][a-z]+$/.test(clean),
    negationOrZeroRoot: /(^(no|un|zero|non|anti)|no$|less$)/i.test(lower),
    classicalRootCompression: /(ver|cel|anthro|luc|chrono|vect|aeth|pal|cohere)/i.test(lower),
    singleShortLexical: tokens.length === 1 && radio.syllables <= 2 && lower.length <= 7,
    shortActionCadence: radio.syllables === 1 && lower.length <= 6,
    neologismProfile: lower.length >= 4 && lower.length <= 8 && radio.syllables >= 2 && radio.syllables <= 3,
  };

  const matched = philosophies.filter((p) => {
    const hs = p.heuristicSignals || {};
    return Object.entries(hs).some(([key, expected]) => expected && signals[key]);
  });

  return {
    name: clean,
    detectedSignals: Object.entries(signals)
      .filter(([, v]) => v)
      .map(([k]) => k),
    candidatePhilosophies: matched.map((p) => ({
      id: p.id,
      name: p.name,
      mechanism: p.mechanism,
    })),
  };
}

/**
 * Select the highest-fit Naming Philosophies from the persistent skill matrix
 * blending venture context fit (metrics, outcome, tone, audience) with empirical
 * usage-based effectiveness scores.
 *
 * @param {{
 *   businessSummary?: string,
 *   underlyingIntention?: string,
 *   customerOutcome?: string,
 *   northStarMetrics?: string[],
 *   targetAudience?: string,
 *   toneAndVoice?: string[],
 *   topK?: number,
 *   memoryStore?: import('../memory/store.js').BrandMemoryStore | null,
 *   recordSelection?: boolean
 * }} context
 */
export function selectNamingPhilosophies(context = {}) {
  const memoryStore = context.memoryStore || null;
  const philosophies = loadNamingPhilosophies(memoryStore);
  const topK = context.topK ?? 5;

  const queryText = [
    context.businessSummary || '',
    context.underlyingIntention || '',
    context.customerOutcome || '',
    ...(context.northStarMetrics || []),
    context.targetAudience || '',
    ...(context.toneAndVoice || []),
  ].join(' ');

  const queryTokens = new Set(tokenize(queryText));

  const ranked = philosophies.map((p) => {
    const corpusTokens = tokenize(
      `${p.name} ${p.mechanism} ${p.whenToUse} ${(p.bestForMetrics || []).join(' ')}`
    );
    let overlap = 0;
    for (const t of corpusTokens) {
      if (queryTokens.has(t)) overlap += 1;
    }

    let metricBonus = 0;
    for (const m of p.bestForMetrics || []) {
      const mTokens = tokenize(m);
      if (mTokens.some((t) => queryTokens.has(t))) {
        metricBonus += 1.5;
      }
    }

    let riskAdjustment = 0;
    if (
      p.id === 'intentional-misspelling' &&
      (queryTokens.has('enterprise') || queryTokens.has('compliance') || queryTokens.has('security'))
    ) {
      riskAdjustment -= 1.5;
    }

    const fitScore = Number((overlap + metricBonus + riskAdjustment).toFixed(2));
    const effectiveness = p.effectivenessScore ?? 60;
    const blendedRankScore = Number((fitScore * 10 + effectiveness * 0.6).toFixed(2));

    return {
      ...p,
      fitScore,
      effectivenessScore: effectiveness,
      blendedRankScore,
    };
  });

  const selected = ranked
    .sort((a, b) => b.blendedRankScore - a.blendedRankScore)
    .slice(0, topK)
    .map((item, idx) => ({ ...item, rank: idx + 1 }));

  if (context.recordSelection && memoryStore && typeof memoryStore.recordPhilosophyOutcome === 'function') {
    for (const item of selected) {
      memoryStore.recordPhilosophyOutcome({ philosophyIdOrName: item.id, event: 'selected' });
    }
  }

  return selected;
}

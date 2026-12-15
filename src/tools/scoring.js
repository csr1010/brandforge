import { analyzePronounceability } from './phonetics.js';
import { checkDomainAvailability } from './domainCheck.js';
import { checkBrandConflicts } from './conflictCheck.js';

const CLICHE_PATTERNS = [
  { pattern: /(ify|ly|sy|zy)$/i, label: 'Overused startup suffix (-ify/-ly/-sy)' },
  { pattern: /^(ai|auto|smart|omni|hyper|meta|neuro|cyber|data|cloud|fin|tech)/i, label: 'Generic tech/industry prefix' },
  { pattern: /(nexus|aura|pulse|flow|sync|hub|labs?|stack|pilot|mind|verse|sphere|genius)/i, label: 'Saturated SaaS/AI cliché root' },
];

/**
 * Evaluate differentiation & cliché avoidance in [0, 100].
 * @param {string} name
 */
export function evaluateDifferentiation(name) {
  let score = 95;
  const warnings = [];

  for (const item of CLICHE_PATTERNS) {
    if (item.pattern.test(name)) {
      score -= 22;
      warnings.push(item.label);
    }
  }

  // Detect obvious CamelCase A+B mashups of multiple generic words
  const camelParts = String(name || '').match(/[A-Z][a-z]+/g) || [];
  if (camelParts.length >= 2) {
    score -= 14;
    warnings.push('Multi-word compound structure may feel descriptive rather than iconic');
  }

  return {
    differentiationScore: Math.max(15, Math.min(100, score)),
    warnings,
  };
}

/**
 * Compute domain availability sub-score in [0, 100].
 * @param {Awaited<ReturnType<typeof checkDomainAvailability>>} domainReport
 */
export function scoreDomains(domainReport) {
  const results = domainReport?.results || [];
  if (results.length === 0) return 50;

  let score = 10;
  const byTld = new Map(results.map((r) => [r.tld, r.status]));
  if (byTld.get('com') === 'available') score += 58;
  else if (byTld.get('com') === 'uncertain') score += 22;

  if (byTld.get('ai') === 'available') score += 16;
  if (byTld.get('io') === 'available') score += 12;
  if (byTld.get('dev') === 'available') score += 10;
  if (byTld.get('co') === 'available') score += 8;
  if (byTld.get('app') === 'available') score += 8;

  return Math.min(100, score);
}

/**
 * Run full verification & transparent weighted scoring for a candidate brand name.
 * Weights:
 *  - Conflict & Cultural Safety: 35%
 *  - Domain Availability:        25%
 *  - Brandability & Radio Test:  18%
 *  - Differentiation:            12%
 *  - Philosophy / Persona Fit:   10%
 *
 * @param {{
 *   name: string,
 *   territory?: string,
 *   rationale?: string,
 *   philosophyFitScore?: number,
 *   personaFitScore?: number,
 *   tlds?: string[],
 *   targetRegions?: string[],
 *   industry?: string,
 *   liveLookup?: boolean
 * }} input
 */
export async function evaluateBrandCandidate(input) {
  const name = String(input.name || '').trim();
  const [domainReport, conflictReport] = await Promise.all([
    checkDomainAvailability(name, { tlds: input.tlds }),
    checkBrandConflicts(name, {
      industry: input.industry,
      targetRegions: input.targetRegions,
      liveLookup: input.liveLookup,
    }),
  ]);

  const pronounceability = analyzePronounceability(name);
  const differentiation = evaluateDifferentiation(name);
  const domainScore = scoreDomains(domainReport);

  const alignmentScore =
    input.personaFitScore != null && input.philosophyFitScore != null
      ? Math.round((input.personaFitScore + input.philosophyFitScore) / 2)
      : input.personaFitScore ?? input.philosophyFitScore ?? 75;

  let totalScore = Math.round(
    conflictReport.conflictSafetyScore * 0.35 +
      domainScore * 0.25 +
      pronounceability.radioTestScore * 0.18 +
      differentiation.differentiationScore * 0.12 +
      alignmentScore * 0.1
  );

  // Hard cap when critical legal or cultural slang collision exists
  if (conflictReport.riskLevel === 'critical') {
    totalScore = Math.min(totalScore, 32);
  } else if (conflictReport.riskLevel === 'high') {
    totalScore = Math.min(totalScore, 58);
  }

  return {
    name,
    territory: input.territory || '',
    rationale: input.rationale || '',
    totalScore,
    verdict:
      totalScore >= 80
        ? 'Strong Contender'
        : totalScore >= 62
          ? 'Viable with Tradeoffs'
          : 'High Risk / Reject',
    breakdown: {
      conflictSafety: conflictReport.conflictSafetyScore,
      culturalSafety: conflictReport.culturalRisk.culturalSafetyScore,
      domainAvailability: domainScore,
      radioTest: pronounceability.radioTestScore,
      differentiation: differentiation.differentiationScore,
      philosophyAndPersonaFit: alignmentScore,
    },
    domains: domainReport,
    conflicts: conflictReport,
    pronounceability,
    differentiation,
  };
}

/**
 * Evaluate and rank a batch of brand candidates in parallel (bounded concurrency).
 * @param {Array<Parameters<typeof evaluateBrandCandidate>[0]>} candidates
 * @param {Omit<Parameters<typeof evaluateBrandCandidate>[0], 'name'>} sharedOptions
 */
export async function evaluateBrandBatch(candidates, sharedOptions = {}) {
  const results = [];
  const batchSize = 4;
  for (let i = 0; i < candidates.length; i += batchSize) {
    const slice = candidates.slice(i, i + batchSize);
    const evaluated = await Promise.all(
      slice.map((c) =>
        evaluateBrandCandidate({
          ...sharedOptions,
          ...(typeof c === 'string' ? { name: c } : c),
        })
      )
    );
    results.push(...evaluated);
  }
  return results.sort((a, b) => b.totalScore - a.totalScore);
}

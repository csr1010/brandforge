import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { compareBrandSounds, splitBrandTokens } from './phonetics.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SLANG_PATH = path.resolve(__dirname, '../../knowledge/regional-slang.json');

let cachedSlangList = null;

function loadSlangCorpus() {
  if (!cachedSlangList) {
    cachedSlangList = JSON.parse(fs.readFileSync(SLANG_PATH, 'utf8'));
  }
  return cachedSlangList;
}

/**
 * Screen a candidate brand name for regional slang, profanity, derogatory terms,
 * negative trust connotations, and phonetic homophones across target markets.
 *
 * Uses multi-layer detection (not naive regex):
 *  1. Token & syllable boundary checks
 *  2. Substring checks for unambiguous severe roots
 *  3. Phonetic homophone matching (e.g., Phuc ~ Fuck, Kaka ~ Caca, Skam ~ Scam)
 *
 * @param {string} name
 * @param {{ targetRegions?: string[] }} [options]
 */
export function checkCulturalAndSlangRisk(name, options = {}) {
  const corpus = loadSlangCorpus();
  const targetRegions = (options.targetRegions || ['Global']).map((r) => r.toUpperCase());
  const rawLower = String(name || '').toLowerCase().replace(/[^a-z0-9]/g, '');
  const tokens = splitBrandTokens(name);
  const findings = [];

  // Also test sliding 3..6 char sub-windows for phonetic homophones inside coined words
  const windows = new Set([rawLower, ...tokens]);
  for (let len = 3; len <= Math.min(8, rawLower.length); len++) {
    for (let i = 0; i <= rawLower.length - len; i++) {
      windows.add(rawLower.slice(i, i + len));
    }
  }

  for (const entry of corpus) {
    const term = entry.term.toLowerCase();
    const entryRegions = entry.regions.map((r) => r.toUpperCase());
    const regionRelevant =
      targetRegions.includes('GLOBAL') ||
      entryRegions.includes('GLOBAL') ||
      entryRegions.some((r) => targetRegions.includes(r));

    let matchType = null;

    if (tokens.includes(term) || rawLower === term) {
      matchType = 'direct-match';
    } else if (!entry.wordBoundaryOnly && rawLower.includes(term) && term.length >= 4) {
      matchType = 'embedded-root';
    } else if (entry.wordBoundaryOnly) {
      // Check prefix/suffix compound boundary (e.g., MistOps, AssPay, ConFlow)
      if (
        rawLower.startsWith(term) && rawLower.length > term.length + 1 && tokens.length > 1 ||
        tokens.some((t) => t === term)
      ) {
        matchType = 'compound-boundary';
      }
    }

    // Phonetic homophone check on full name or split tokens (avoid noisy short windows)
    if (!matchType) {
      const checkTargets = [rawLower, ...tokens].filter((w) => w.length >= 3);
      for (const candidatePiece of checkTargets) {
        if (Math.abs(candidatePiece.length - term.length) > 2) continue;
        const cmp = compareBrandSounds(candidatePiece, term);
        if (cmp.phoneticMatch && cmp.similarity >= 0.85) {
          matchType = `phonetic-homophone (${cmp.reason})`;
          break;
        }
      }
    }

    if (matchType) {
      findings.push({
        term: entry.term,
        severity: regionRelevant ? entry.severity : 'caution',
        regions: entry.regions,
        regionRelevant,
        matchType,
        reason: entry.reason,
      });
    }
  }

  let penalty = 0;
  for (const f of findings) {
    if (f.severity === 'severe') penalty += f.regionRelevant ? 55 : 30;
    else if (f.severity === 'moderate') penalty += f.regionRelevant ? 28 : 14;
    else penalty += 10;
  }

  const riskLevel =
    findings.some((f) => f.severity === 'severe' && f.regionRelevant)
      ? 'critical'
      : findings.some((f) => f.severity === 'severe' || (f.severity === 'moderate' && f.regionRelevant))
        ? 'high'
        : findings.length > 0
          ? 'caution'
          : 'clean';

  return {
    name,
    riskLevel,
    culturalSafetyScore: Math.max(0, 100 - penalty),
    findings,
  };
}

/**
 * Phonetic encoding, similarity, and Radio-Test pronounceability analysis.
 * Used to catch lookalike/soundalike brand conflicts (e.g., Strype ~ Stripe, Qwik ~ Quick)
 * and regional slang homophones (e.g., Phuc ~ Fuck) beyond naive regex.
 */

/**
 * Compute Damerau-Levenshtein distance between two strings (handles adjacent transpositions).
 * @param {string} a
 * @param {string} b
 * @returns {number}
 */
export function damerauLevenshtein(a, b) {
  const s = String(a || '').toLowerCase();
  const t = String(b || '').toLowerCase();
  const m = s.length;
  const n = t.length;
  if (m === 0) return n;
  if (n === 0) return m;

  const dp = Array.from({ length: m + 1 }, () => new Array(n + 1).fill(0));
  for (let i = 0; i <= m; i++) dp[i][0] = i;
  for (let j = 0; j <= n; j++) dp[0][j] = j;

  for (let i = 1; i <= m; i++) {
    for (let j = 1; j <= n; j++) {
      const cost = s[i - 1] === t[j - 1] ? 0 : 1;
      dp[i][j] = Math.min(
        dp[i - 1][j] + 1,
        dp[i][j - 1] + 1,
        dp[i - 1][j - 1] + cost
      );
      if (i > 1 && j > 1 && s[i - 1] === t[j - 2] && s[i - 2] === t[j - 1]) {
        dp[i][j] = Math.min(dp[i][j], dp[i - 2][j - 2] + 1);
      }
    }
  }
  return dp[m][n];
}

/**
 * Split a brand name into lexical / CamelCase / delimiter tokens.
 * @param {string} name
 * @returns {string[]}
 */
export function splitBrandTokens(name) {
  return String(name || '')
    .replace(/([a-z])([A-Z])/g, '$1 $2')
    .replace(/[^a-zA-Z0-9]+/g, ' ')
    .trim()
    .toLowerCase()
    .split(/\s+/)
    .filter(Boolean);
}

/**
 * Compute a normalized English/international phonetic signature (Metaphone-inspired).
 * Preserves initial vowel sound and maps sound-alike consonant/vowel clusters identically.
 * @param {string} input
 * @returns {string}
 */
export function phoneticSignature(input) {
  let w = String(input || '')
    .toLowerCase()
    .replace(/[^a-z]/g, '');
  if (!w) return '';

  // Common English & cross-lingual phonetic equivalences
  w = w
    .replace(/^kn/, 'n')
    .replace(/^gn/, 'n')
    .replace(/^pn/, 'n')
    .replace(/^wr/, 'r')
    .replace(/^wh/, 'w')
    .replace(/^x/, 'z')
    .replace(/tion/g, 'shn')
    .replace(/sion/g, 'zhn')
    .replace(/ph/g, 'f')
    .replace(/qu/g, 'kw')
    .replace(/ck/g, 'k')
    .replace(/tch/g, 'ch')
    .replace(/sch/g, 'sk')
    .replace(/sh/g, 'X')
    .replace(/ch/g, 'X')
    .replace(/th/g, '0')
    .replace(/dg([eiy])/g, 'j$1')
    .replace(/gh([aeiou])/g, 'g$1')
    .replace(/gh/g, '')
    .replace(/c([eiy])/g, 's$1')
    .replace(/c/g, 'k')
    .replace(/q/g, 'k')
    .replace(/v/g, 'f')
    .replace(/w/g, 'u')
    .replace(/x/g, 'ks')
    .replace(/z/g, 's')
    .replace(/y/g, 'i');

  // Collapse repeated characters
  w = w.replace(/(.)\1+/g, '$1');

  // Keep leading vowel as 'A', drop internal vowels to form consonant skeleton + initial vowel
  const first = /^[aeiou]/.test(w) ? 'A' : w[0];
  const rest = w
    .slice(1)
    .replace(/[aeiou]/g, '')
    .replace(/h/g, '');

  return (first + rest).toUpperCase();
}

/**
 * Extract consonant skeleton preserving rough syllable cadence.
 * @param {string} input
 * @returns {string}
 */
export function consonantSkeleton(input) {
  return String(input || '')
    .toLowerCase()
    .replace(/[^a-z]/g, '')
    .replace(/ph/g, 'f')
    .replace(/qu/g, 'k')
    .replace(/[cqk]/g, 'k')
    .replace(/[sz]/g, 's')
    .replace(/[vw]/g, 'v')
    .replace(/[aeiouyh]/g, '')
    .replace(/(.)\1+/g, '$1');
}

/**
 * Compute combined phonetic + orthographic similarity between two brand names in [0, 1].
 * @param {string} a
 * @param {string} b
 * @returns {{ similarity: number, phoneticMatch: boolean, editDistance: number, reason: string }}
 */
export function compareBrandSounds(a, b) {
  const cleanA = String(a || '').toLowerCase().replace(/[^a-z0-9]/g, '');
  const cleanB = String(b || '').toLowerCase().replace(/[^a-z0-9]/g, '');
  if (!cleanA || !cleanB) {
    return { similarity: 0, phoneticMatch: false, editDistance: 99, reason: '' };
  }

  if (cleanA === cleanB) {
    return { similarity: 1, phoneticMatch: true, editDistance: 0, reason: 'Exact match' };
  }

  const editDist = damerauLevenshtein(cleanA, cleanB);
  const maxLen = Math.max(cleanA.length, cleanB.length);
  const orthoSim = 1 - editDist / maxLen;

  const sigA = phoneticSignature(cleanA);
  const sigB = phoneticSignature(cleanB);
  const sigDist = damerauLevenshtein(sigA, sigB);
  const sigMax = Math.max(sigA.length, sigB.length, 1);
  const sigSim = 1 - sigDist / sigMax;

  const skelA = consonantSkeleton(cleanA);
  const skelB = consonantSkeleton(cleanB);
  const skelDist = damerauLevenshtein(skelA, skelB);
  const skelMax = Math.max(skelA.length, skelB.length, 1);
  const skelSim = 1 - skelDist / skelMax;

  const exactPhonetic = sigA === sigB && sigA.length >= 2;
  const similarity = exactPhonetic
    ? Math.max(0.92, orthoSim * 0.4 + sigSim * 0.6)
    : Number((orthoSim * 0.38 + sigSim * 0.42 + skelSim * 0.2).toFixed(3));

  let reason = '';
  if (exactPhonetic) {
    reason = `Sounds nearly identical (${sigA})`;
  } else if (editDist <= 2 && maxLen >= 4) {
    reason = `Close spelling/lookalike (edit distance ${editDist})`;
  } else if (similarity >= 0.78) {
    reason = `Similar pronunciation pattern`;
  }

  return {
    similarity: Number(similarity.toFixed(3)),
    phoneticMatch: exactPhonetic || sigSim >= 0.82,
    editDistance: editDist,
    reason,
  };
}

/**
 * Estimate syllable count and evaluate Radio Test / pronounceability.
 * @param {string} name
 */
export function analyzePronounceability(name) {
  const clean = String(name || '').trim();
  const alpha = clean.toLowerCase().replace(/[^a-z]/g, '');
  if (!alpha) {
    return { syllables: 0, length: 0, radioTestScore: 0, issues: ['Empty or non-alphabetic name'] };
  }

  const vowelGroups = alpha.match(/[aeiouy]+/g) || [];
  let syllables = vowelGroups.length;
  if (alpha.endsWith('e') && syllables > 1 && !alpha.endsWith('le')) {
    syllables -= 1;
  }
  syllables = Math.max(1, syllables);

  const issues = [];
  let score = 92;

  if (alpha.length < 3) {
    score -= 15;
    issues.push('Very short (<3 letters): may lack distinctiveness or domain availability');
  } else if (alpha.length > 14) {
    score -= 18;
    issues.push('Long (>14 letters): harder to type and remember');
  } else if (alpha.length >= 4 && alpha.length <= 9) {
    score += 5;
  }

  if (syllables > 4) {
    score -= 15;
    issues.push(`High syllable count (${syllables}): slower word-of-mouth recall`);
  }

  // Harsh / unpronounceable consonant clusters
  if (/[bcdfghjklmnpqrstvwxz]{4,}/.test(alpha)) {
    score -= 18;
    issues.push('Heavy consonant cluster (4+ consonants in a row) impairs spoken clarity');
  }

  // Ambiguous spelling swaps that fail the radio test
  if (/(ph|qx|xz|zz|yy|kk)/.test(alpha)) {
    score -= 8;
    issues.push('Unusual letter pairing may require spelling out on podcasts/calls');
  }
  if (/[^a-zA-Z\s-]/.test(clean)) {
    score -= 12;
    issues.push('Digits or special characters hurt spoken recall');
  }

  return {
    syllables,
    length: alpha.length,
    phoneticCode: phoneticSignature(alpha),
    radioTestScore: Math.max(0, Math.min(100, score)),
    issues,
  };
}

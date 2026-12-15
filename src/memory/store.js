import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { tokenize } from '../rag/engine.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_DB_PATH = path.resolve(process.cwd(), '.brandforge/memory.db');
const SEED_PHILOSOPHIES_PATH = path.resolve(__dirname, '../../knowledge/naming-philosophies.json');

/**
 * Local SQLite-backed Brand Memory Layer (zero external services required).
 * Stores:
 *  - Brand projects & living Blackboard state (philosophy, intention, metrics, direction, visual seed)
 *  - Recommended / Shortlisted / Rejected name history (prevents repeating rejected names & tracks trends)
 *  - User preferences, taste patterns & directional shifts
 *  - Episodic insights & persona learning notes (searchable via BM25-like token overlap)
 *
 * Also supports an optional external memory adapter (e.g., Mem0 / Cognee webhook/HTTP bridge).
 */
export class BrandMemoryStore {
  /**
   * @param {{ dbPath?: string, externalAdapter?: { recall?: Function, record?: Function } | null }} [options]
   */
  constructor(options = {}) {
    this.dbPath = options.dbPath || DEFAULT_DB_PATH;
    this.externalAdapter = options.externalAdapter || null;

    if (this.dbPath !== ':memory:') {
      fs.mkdirSync(path.dirname(this.dbPath), { recursive: true });
    }
    this.db = new DatabaseSync(this.dbPath);
    this.#initSchema();
  }

  #initSchema() {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS projects (
        id TEXT PRIMARY KEY,
        title TEXT NOT NULL DEFAULT 'Untitled Brand',
        blackboard_json TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS name_history (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        project_id TEXT NOT NULL,
        name TEXT NOT NULL,
        normalized_name TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'proposed',
        territory TEXT DEFAULT '',
        score REAL DEFAULT NULL,
        rationale TEXT DEFAULT '',
        feedback TEXT DEFAULT '',
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        UNIQUE(project_id, normalized_name)
      );

      CREATE TABLE IF NOT EXISTS user_preferences (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        project_id TEXT NOT NULL,
        category TEXT NOT NULL,
        key TEXT NOT NULL,
        value TEXT NOT NULL,
        confidence REAL DEFAULT 0.8,
        source TEXT DEFAULT 'conversation',
        updated_at TEXT NOT NULL,
        UNIQUE(project_id, category, key)
      );

      CREATE TABLE IF NOT EXISTS episodic_memories (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        project_id TEXT NOT NULL,
        kind TEXT NOT NULL,
        content TEXT NOT NULL,
        tags TEXT DEFAULT '',
        created_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS rag_memories (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        project_id TEXT NOT NULL,
        kind TEXT NOT NULL,
        category TEXT DEFAULT '',
        title TEXT NOT NULL,
        content TEXT NOT NULL,
        tags TEXT DEFAULT '',
        score REAL DEFAULT 75,
        usage_count INTEGER DEFAULT 0,
        updated_at TEXT NOT NULL,
        UNIQUE(project_id, kind, title)
      );

      CREATE TABLE IF NOT EXISTS research_cache (
        cache_type TEXT NOT NULL,
        cache_key TEXT NOT NULL,
        payload_json TEXT NOT NULL,
        created_at TEXT NOT NULL,
        expires_at TEXT NOT NULL,
        PRIMARY KEY (cache_type, cache_key)
      );

      CREATE TABLE IF NOT EXISTS naming_philosophies (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        mechanism TEXT NOT NULL,
        when_to_use TEXT DEFAULT '',
        tradeoffs TEXT DEFAULT '',
        best_for_metrics_json TEXT DEFAULT '[]',
        examples_json TEXT DEFAULT '[]',
        heuristic_signals_json TEXT DEFAULT '{}',
        times_selected INTEGER DEFAULT 0,
        times_generated INTEGER DEFAULT 0,
        shortlisted_count INTEGER DEFAULT 0,
        rejected_count INTEGER DEFAULT 0,
        avg_candidate_score REAL DEFAULT 0,
        avg_persona_resonance REAL DEFAULT 0,
        user_rating REAL DEFAULT 0,
        effectiveness_score REAL DEFAULT 60,
        source TEXT DEFAULT 'seed',
        updated_at TEXT NOT NULL
      );
    `);

    this.#seedNamingPhilosophies();
  }

  #seedNamingPhilosophies() {
    if (!fs.existsSync(SEED_PHILOSOPHIES_PATH)) return;
    try {
      const seeds = JSON.parse(fs.readFileSync(SEED_PHILOSOPHIES_PATH, 'utf8'));
      if (!Array.isArray(seeds)) return;
      const now = new Date().toISOString();
      const stmt = this.db.prepare(
        `INSERT OR IGNORE INTO naming_philosophies
          (id, name, mechanism, when_to_use, tradeoffs, best_for_metrics_json, examples_json, heuristic_signals_json, effectiveness_score, source, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, 60, 'seed', ?)`
      );
      for (const s of seeds) {
        if (!s.id || !s.name) continue;
        stmt.run(
          s.id,
          s.name,
          s.mechanism || '',
          s.whenToUse || '',
          s.tradeoffs || '',
          JSON.stringify(s.bestForMetrics || []),
          JSON.stringify(s.examples || []),
          JSON.stringify(s.heuristicSignals || {}),
          now
        );
      }
    } catch {
      // Non-fatal seed skip
    }
  }

  /**
   * Create a fresh empty BrandBlackboard object.
   * @param {string} projectId
   */
  createEmptyBlackboard(projectId = 'default') {
    return {
      projectId,
      goal: 'Arrive at a deeply grounded brand philosophy, positioning direction, and verified, conflict-free, persona-tested brand names.',
      epistemic: {
        knowns: [],
        activeGaps: [
          'Underlying founder intention ("why this company must exist")',
          'Core customer outcome & transformation',
          'North-star metrics the business optimizes for',
          'Target audience & category wedge',
          'Target geographic markets / cultural regions',
        ],
        nextStrategy: 'Explore the business intention, metrics, and outcome through cognitive questions.',
      },
      blueprint: {
        businessSummary: '',
        underlyingIntention: '',
        customerOutcome: '',
        northStarMetrics: [],
        targetAudience: '',
        categoryWedge: '',
        philosophyStatement: '',
        brandArchetype: '',
        toneAndVoice: [],
        targetRegions: ['Global', 'US', 'UK', 'EU'],
        antiPatterns: [],
        semanticTerritories: [],
        discoveredBenchmarks: [],
        reverseEngineeredPatterns: [],
        visualSeed: {
          moodKeywords: [],
          colorDirection: '',
          typographyFeel: '',
        },
      },
      candidates: [],
      personaPanel: [],
      charterGeneratedAt: null,
    };
  }

  /**
   * Load or initialize a project's blackboard.
   * @param {string} projectId
   */
  getProject(projectId = 'default') {
    const row = this.db
      .prepare('SELECT id, title, blackboard_json, updated_at FROM projects WHERE id = ?')
      .get(projectId);

    if (!row) {
      const bb = this.createEmptyBlackboard(projectId);
      this.saveProject(projectId, 'Untitled Brand', bb);
      return { id: projectId, title: 'Untitled Brand', blackboard: bb, updatedAt: new Date().toISOString() };
    }
    return {
      id: row.id,
      title: row.title,
      blackboard: JSON.parse(row.blackboard_json),
      updatedAt: row.updated_at,
    };
  }

  /**
   * Persist the project's blackboard state.
   * @param {string} projectId
   * @param {string} title
   * @param {object} blackboard
   */
  saveProject(projectId, title, blackboard) {
    const now = new Date().toISOString();
    this.db
      .prepare(
        `INSERT INTO projects (id, title, blackboard_json, updated_at)
         VALUES (?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET
           title = excluded.title,
           blackboard_json = excluded.blackboard_json,
           updated_at = excluded.updated_at`
      )
      .run(projectId, title || 'Untitled Brand', JSON.stringify(blackboard), now);
    return blackboard;
  }

  /**
   * List all saved brand projects.
   */
  listProjects() {
    return this.db
      .prepare('SELECT id, title, updated_at FROM projects ORDER BY updated_at DESC')
      .all();
  }

  /**
   * Record or update a name recommendation / decision (proposed, shortlisted, rejected, selected).
   * @param {string} projectId
   * @param {{ name: string, status?: string, territory?: string, score?: number | null, rationale?: string, feedback?: string }} entry
   */
  recordNameDecision(projectId, entry) {
    const now = new Date().toISOString();
    const normalized = String(entry.name || '').trim().toLowerCase();
    if (!normalized) return null;

    this.db
      .prepare(
        `INSERT INTO name_history
          (project_id, name, normalized_name, status, territory, score, rationale, feedback, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(project_id, normalized_name) DO UPDATE SET
           status = COALESCE(NULLIF(excluded.status, ''), name_history.status),
           territory = COALESCE(NULLIF(excluded.territory, ''), name_history.territory),
           score = COALESCE(excluded.score, name_history.score),
           rationale = COALESCE(NULLIF(excluded.rationale, ''), name_history.rationale),
           feedback = COALESCE(NULLIF(excluded.feedback, ''), name_history.feedback),
           updated_at = excluded.updated_at`
      )
      .run(
        projectId,
        entry.name.trim(),
        normalized,
        entry.status || 'proposed',
        entry.territory || '',
        entry.score ?? null,
        entry.rationale || '',
        entry.feedback || '',
        now,
        now
      );

    if (entry.status === 'shortlisted' || entry.status === 'selected') {
      this.indexRagMemory({
        projectId,
        kind: 'user_like',
        category: entry.territory || 'naming',
        title: `Liked name: ${entry.name.trim()}`,
        content: `User ${entry.status} "${entry.name.trim()}". Territory: ${entry.territory || 'general'}. Rationale: ${
          entry.rationale || 'resonated with founder'
        }. ${entry.feedback ? `Feedback: ${entry.feedback}` : ''}`,
        tags: [entry.name.trim(), entry.territory || '', entry.status].filter(Boolean),
        score: entry.score ?? 90,
      });
    } else if (entry.status === 'rejected') {
      this.indexRagMemory({
        projectId,
        kind: 'user_dislike',
        category: entry.territory || 'naming',
        title: `Rejected name: ${entry.name.trim()}`,
        content: `User rejected "${entry.name.trim()}". Reason: ${entry.feedback || 'did not fit direction'}.`,
        tags: [entry.name.trim(), entry.territory || '', 'rejected'].filter(Boolean),
        score: 20,
      });
    } else if (entry.status === 'proposed' && (entry.score ?? 0) >= 75) {
      this.indexRagMemory({
        projectId,
        kind: 'recommended_name',
        category: entry.territory || 'naming',
        title: `High-scoring candidate: ${entry.name.trim()}`,
        content: `Previously verified "${entry.name.trim()}" (${entry.score}/100). Territory: ${
          entry.territory || 'general'
        }. Rationale: ${entry.rationale || ''}`,
        tags: [entry.name.trim(), entry.territory || '', 'verified'].filter(Boolean),
        score: entry.score,
      });
    }

    // Automatically propagate outcome into the naming_philosophies scoring & ranking engine
    const storedRow = this.db
      .prepare('SELECT territory, score FROM name_history WHERE project_id = ? AND normalized_name = ?')
      .get(projectId, normalized);
    const territoryRef = entry.territory || storedRow?.territory || '';
    if (territoryRef) {
      if (entry.status === 'shortlisted' || entry.status === 'selected') {
        this.recordPhilosophyOutcome({
          philosophyIdOrName: territoryRef,
          event: 'shortlisted',
          candidateScore: entry.score ?? storedRow?.score ?? null,
        });
      } else if (entry.status === 'rejected') {
        this.recordPhilosophyOutcome({
          philosophyIdOrName: territoryRef,
          event: 'rejected',
        });
      } else if (entry.status === 'proposed' && (entry.score ?? storedRow?.score) != null) {
        this.recordPhilosophyOutcome({
          philosophyIdOrName: territoryRef,
          event: 'generated',
          candidateScore: entry.score ?? storedRow?.score,
        });
      }
    }

    return this.getNameHistory(projectId);
  }

  /**
   * Get all previously recommended/rejected/shortlisted names for a project (or across all projects).
   * @param {string} [projectId]
   */
  getNameHistory(projectId = 'default') {
    return this.db
      .prepare(
        `SELECT name, status, territory, score, rationale, feedback, updated_at
         FROM name_history
         WHERE project_id = ?
         ORDER BY updated_at DESC`
      )
      .all(projectId);
  }

  /**
   * Record a user taste, style, or directional preference (e.g. likes/dislikes, tone shift, rejected suffix).
   * @param {string} projectId
   * @param {{ category: string, key: string, value: string, confidence?: number, source?: string }} pref
   */
  recordPreference(projectId, pref) {
    const now = new Date().toISOString();
    this.db
      .prepare(
        `INSERT INTO user_preferences (project_id, category, key, value, confidence, source, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(project_id, category, key) DO UPDATE SET
           value = excluded.value,
           confidence = excluded.confidence,
           source = excluded.source,
           updated_at = excluded.updated_at`
      )
      .run(
        projectId,
        pref.category || 'style',
        pref.key,
        pref.value,
        pref.confidence ?? 0.85,
        pref.source || 'conversation',
        now
      );

    this.indexRagMemory({
      projectId,
      kind: pref.category === 'anti-pattern' ? 'user_dislike' : 'user_like',
      category: pref.category || 'style',
      title: `Preference [${pref.category || 'style'}]: ${pref.key}`,
      content: `${pref.key}: ${pref.value}`,
      tags: [pref.category || 'style', pref.key],
      score: Math.round((pref.confidence ?? 0.85) * 100),
    });
  }

  /**
   * Get all user preferences & taste trends for a project + global cross-project habits.
   * @param {string} projectId
   */
  getPreferences(projectId = 'default') {
    return this.db
      .prepare(
        `SELECT project_id, category, key, value, confidence, source, updated_at
         FROM user_preferences
         WHERE project_id = ? OR project_id = '_global'
         ORDER BY updated_at DESC`
      )
      .all(projectId);
  }

  /**
   * Add an episodic observation (e.g., why a territory failed, persona trend, pivot note).
   * @param {string} projectId
   * @param {{ kind: string, content: string, tags?: string[] }} memory
   */
  async addMemory(projectId, memory) {
    const now = new Date().toISOString();
    const tags = Array.isArray(memory.tags) ? memory.tags.join(',') : (memory.tags || '');
    this.db
      .prepare(
        `INSERT INTO episodic_memories (project_id, kind, content, tags, created_at)
         VALUES (?, ?, ?, ?, ?)`
      )
      .run(projectId, memory.kind || 'observation', memory.content, tags, now);

    if (this.externalAdapter?.record) {
      try {
        await this.externalAdapter.record({ projectId, ...memory, createdAt: now });
      } catch {
        // Non-fatal external memory bridge failure
      }
    }
  }

  /**
   * Recall relevant episodic memories, name decisions, and user preferences for a query.
   * @param {string} projectId
   * @param {string} query
   * @param {{ limit?: number }} [options]
   */
  async recall(projectId, query = '', options = {}) {
    const limit = options.limit ?? 8;
    const preferences = this.getPreferences(projectId);
    const nameHistory = this.getNameHistory(projectId);
    const rows = this.db
      .prepare(
        `SELECT id, kind, content, tags, created_at
         FROM episodic_memories
         WHERE project_id = ? OR project_id = '_global'
         ORDER BY id DESC
         LIMIT 120`
      )
      .all(projectId);

    const qTokens = new Set(tokenize(query));
    const rankedMemories = rows
      .map((r) => {
        if (qTokens.size === 0) return { ...r, relevance: 1 };
        const docTokens = tokenize(`${r.kind} ${r.tags} ${r.content}`);
        let hits = 0;
        for (const t of docTokens) {
          if (qTokens.has(t)) hits += 1;
        }
        return { ...r, relevance: hits };
      })
      .sort((a, b) => b.relevance - a.relevance || b.id - a.id)
      .slice(0, limit);

    let external = [];
    if (this.externalAdapter?.recall) {
      try {
        external = await this.externalAdapter.recall({ projectId, query, limit });
      } catch {
        external = [];
      }
    }

    return {
      preferences,
      nameHistory,
      memories: rankedMemories,
      external,
    };
  }

  /**
   * Produce a compact summary block for injection into cognitive agent context.
   * @param {string} projectId
   */
  buildContextSummary(projectId = 'default') {
    const { blackboard } = this.getProject(projectId);
    const prefs = this.getPreferences(projectId);
    const names = this.getNameHistory(projectId);
    const recentMemories = this.db
      .prepare(
        `SELECT kind, content FROM episodic_memories
         WHERE project_id = ? ORDER BY id DESC LIMIT 6`
      )
      .all(projectId);

    const rejected = names.filter((n) => n.status === 'rejected').map((n) => `${n.name}${n.feedback ? ` (${n.feedback})` : ''}`);
    const shortlisted = names.filter((n) => n.status === 'shortlisted' || n.status === 'selected').map((n) => n.name);
    const proposed = names.filter((n) => n.status === 'proposed').map((n) => n.name);

    return {
      blueprint: blackboard.blueprint,
      epistemic: blackboard.epistemic,
      preferences: prefs.map((p) => `[${p.category}] ${p.key}: ${p.value}`),
      shortlistedNames: shortlisted,
      rejectedNames: rejected,
      previouslyProposedNames: proposed,
      recentObservations: recentMemories.map((m) => `[${m.kind}] ${m.content}`),
      ragMemoryStats: this.getMemoryRagStats(projectId),
    };
  }

  /**
   * Store or update a worked strategy, reverse-engineered formula, user like, or insight
   * directly inside the searchable Memory-RAG SQLite table.
   *
   * @param {{
   *   projectId?: string,
   *   kind: 'worked_strategy' | 'user_like' | 'user_dislike' | 'recommended_name' | 'reverse_formula' | 'persona_insight',
   *   category?: string,
   *   title: string,
   *   content: string,
   *   tags?: string[],
   *   score?: number
   * }} entry
   */
  indexRagMemory(entry) {
    const now = new Date().toISOString();
    const projectId = entry.projectId || 'default';
    const tags = Array.isArray(entry.tags) ? entry.tags.join(',') : (entry.tags || '');
    this.db
      .prepare(
        `INSERT INTO rag_memories (project_id, kind, category, title, content, tags, score, usage_count, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, 0, ?)
         ON CONFLICT(project_id, kind, title) DO UPDATE SET
           category = COALESCE(NULLIF(excluded.category, ''), rag_memories.category),
           content = excluded.content,
           tags = excluded.tags,
           score = excluded.score,
           updated_at = excluded.updated_at`
      )
      .run(
        projectId,
        entry.kind,
        entry.category || '',
        entry.title,
        entry.content,
        tags,
        entry.score ?? 75,
        now
      );
  }

  /**
   * Search Memory-RAG DB FIRST (worked strategies, user likes, recommended names, reverse formulas)
   * using BM25 + quality-score weighting across current project and global learnings.
   *
   * @param {string} query
   * @param {{ projectId?: string, kinds?: string[], topK?: number, includeGlobal?: boolean }} [options]
   */
  searchMemoryRag(query, options = {}) {
    const projectId = options.projectId || 'default';
    const topK = options.topK ?? 6;
    const includeGlobal = options.includeGlobal !== false;

    const rows = includeGlobal
      ? this.db
          .prepare(
            `SELECT id, project_id, kind, category, title, content, tags, score, usage_count, updated_at
             FROM rag_memories
             ORDER BY updated_at DESC
             LIMIT 300`
          )
          .all()
      : this.db
          .prepare(
            `SELECT id, project_id, kind, category, title, content, tags, score, usage_count, updated_at
             FROM rag_memories
             WHERE project_id = ?
             ORDER BY updated_at DESC
             LIMIT 200`
          )
          .all(projectId);

    const filtered = options.kinds?.length
      ? rows.filter((r) => options.kinds.includes(r.kind))
      : rows;

    if (filtered.length === 0) return [];

    const qTokens = tokenize(query);
    if (qTokens.length === 0) {
      return filtered
        .sort((a, b) => (b.project_id === projectId ? 1 : 0) - (a.project_id === projectId ? 1 : 0) || b.score - a.score)
        .slice(0, topK);
    }

    const docs = filtered.map((r) => ({
      row: r,
      tokens: tokenize(`${r.kind} ${r.category} ${r.title} ${r.tags} ${r.content}`),
    }));
    const N = docs.length;
    const avgLen = docs.reduce((s, d) => s + d.tokens.length, 0) / Math.max(1, N);
    const df = new Map();
    for (const d of docs) {
      for (const t of new Set(d.tokens)) df.set(t, (df.get(t) || 0) + 1);
    }

    const ranked = docs
      .map(({ row, tokens }) => {
        const tfMap = new Map();
        for (const t of tokens) tfMap.set(t, (tfMap.get(t) || 0) + 1);
        let bm25 = 0;
        for (const q of qTokens) {
          const tf = tfMap.get(q) || 0;
          if (!tf) continue;
          const d = df.get(q) || 0;
          const idf = Math.log(1 + (N - d + 0.5) / (d + 0.5));
          bm25 += idf * ((tf * 2.5) / (tf + 1.5 * (0.25 + 0.75 * (tokens.length / Math.max(1, avgLen)))));
        }
        const projectBoost = row.project_id === projectId ? 1.25 : 1.0;
        const qualityBoost = 0.7 + ((row.score ?? 75) / 100) * 0.6;
        const relevance = Number((bm25 * projectBoost * qualityBoost).toFixed(4));
        return { ...row, source: `memory:${row.kind}`, relevance };
      })
      .filter((r) => r.relevance > 0)
      .sort((a, b) => b.relevance - a.relevance)
      .slice(0, topK);

    // Bump usage_count for recalled items
    const bumpStmt = this.db.prepare('UPDATE rag_memories SET usage_count = usage_count + 1 WHERE id = ?');
    for (const item of ranked) {
      bumpStmt.run(item.id);
    }
    return ranked;
  }

  /**
   * Cache-first lookup for previously completed research (market discovery, reverse-engineering, verification).
   * @param {string} cacheType
   * @param {string} cacheKey
   */
  getCachedResearch(cacheType, cacheKey) {
    const row = this.db
      .prepare(
        `SELECT payload_json, created_at, expires_at
         FROM research_cache
         WHERE cache_type = ? AND cache_key = ?`
      )
      .get(cacheType, cacheKey.toLowerCase().trim());

    if (!row) return null;
    if (new Date(row.expires_at).getTime() <= Date.now()) {
      return null;
    }
    return {
      cacheHit: true,
      cachedAt: row.created_at,
      expiresAt: row.expires_at,
      payload: JSON.parse(row.payload_json),
    };
  }

  /**
   * Save completed research into the persistent cache DB.
   * @param {string} cacheType
   * @param {string} cacheKey
   * @param {object} payload
   * @param {number} [ttlHours]
   */
  setCachedResearch(cacheType, cacheKey, payload, ttlHours = 168) {
    const now = new Date();
    const expires = new Date(now.getTime() + ttlHours * 3600 * 1000);
    this.db
      .prepare(
        `INSERT INTO research_cache (cache_type, cache_key, payload_json, created_at, expires_at)
         VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(cache_type, cache_key) DO UPDATE SET
           payload_json = excluded.payload_json,
           created_at = excluded.created_at,
           expires_at = excluded.expires_at`
      )
      .run(
        cacheType,
        cacheKey.toLowerCase().trim(),
        JSON.stringify(payload),
        now.toISOString(),
        expires.toISOString()
      );
  }

  /**
   * Return counts of stored RAG memories and cached research entries.
   * @param {string} projectId
   */
  getMemoryRagStats(projectId = 'default') {
    const ragCount = this.db
      .prepare('SELECT COUNT(*) as cnt FROM rag_memories')
      .get().cnt;
    const projectRagCount = this.db
      .prepare('SELECT COUNT(*) as cnt FROM rag_memories WHERE project_id = ?')
      .get(projectId).cnt;
    const cacheCount = this.db
      .prepare('SELECT COUNT(*) as cnt FROM research_cache')
      .get().cnt;
    return { totalRagMemories: ragCount, projectRagMemories: projectRagCount, cachedResearchEntries: cacheCount };
  }

  /**
   * Compute Bayesian-smoothed empirical effectiveness score [0, 100] from real usage telemetry.
   * @param {object} row
   */
  #computeEffectiveness(row) {
    const pos = Number(row.shortlisted_count || 0);
    const neg = Number(row.rejected_count || 0);
    // Laplace-smoothed acceptance rate (prior 2/3.5 ~ 57%)
    const acceptanceRate = ((pos + 1.8) / (pos + neg + 3.2)) * 100;
    const candScore = row.times_generated > 0 ? Number(row.avg_candidate_score || 60) : 60;
    const personaScore = row.avg_persona_resonance > 0 ? Number(row.avg_persona_resonance) : candScore;
    const ratingAdj = Math.max(-20, Math.min(20, Number(row.user_rating || 0) * 5));
    const usageConfidenceBonus = Math.min(6, (row.times_selected + pos) * 0.8);

    const raw =
      acceptanceRate * 0.4 +
      candScore * 0.35 +
      personaScore * 0.25 +
      ratingAdj +
      usageConfidenceBonus;

    return Number(Math.max(5, Math.min(100, raw)).toFixed(1));
  }

  #hydratePhilosophyRow(row, rank = null) {
    return {
      rank,
      id: row.id,
      name: row.name,
      mechanism: row.mechanism,
      whenToUse: row.when_to_use,
      tradeoffs: row.tradeoffs,
      bestForMetrics: JSON.parse(row.best_for_metrics_json || '[]'),
      examples: JSON.parse(row.examples_json || '[]'),
      heuristicSignals: JSON.parse(row.heuristic_signals_json || '{}'),
      effectivenessScore: row.effectiveness_score,
      source: row.source,
      usageStats: {
        timesSelected: row.times_selected,
        timesGenerated: row.times_generated,
        shortlistedCount: row.shortlisted_count,
        rejectedCount: row.rejected_count,
        avgCandidateScore: Number((row.avg_candidate_score || 0).toFixed(1)),
        avgPersonaResonance: Number((row.avg_persona_resonance || 0).toFixed(1)),
        userRating: row.user_rating,
      },
      updatedAt: row.updated_at,
    };
  }

  /**
   * List all persistent naming philosophies ranked by empirical effectiveness score.
   */
  listNamingPhilosophies() {
    const rows = this.db
      .prepare('SELECT * FROM naming_philosophies ORDER BY effectiveness_score DESC, shortlisted_count DESC, name ASC')
      .all();
    return rows.map((r, idx) => this.#hydratePhilosophyRow(r, idx + 1));
  }

  /**
   * Create, update, or rate a naming philosophy in SQLite and sync it to Memory-RAG.
   * @param {{
   *   id?: string,
   *   name: string,
   *   mechanism?: string,
   *   whenToUse?: string,
   *   tradeoffs?: string,
   *   bestForMetrics?: string[],
   *   examples?: string[],
   *   heuristicSignals?: object,
   *   userRating?: number,
   *   ratingDelta?: number,
   *   source?: string
   * }} input
   */
  upsertNamingPhilosophy(input) {
    const now = new Date().toISOString();
    const id = (
      input.id ||
      String(input.name || '')
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-+|-+$/g, '')
    ).trim();

    if (!id) throw new Error('Philosophy id or name is required');

    const existing = this.db.prepare('SELECT * FROM naming_philosophies WHERE id = ?').get(id);
    const nextRow = {
      id,
      name: input.name ?? existing?.name ?? id,
      mechanism: input.mechanism ?? existing?.mechanism ?? '',
      when_to_use: input.whenToUse ?? existing?.when_to_use ?? '',
      tradeoffs: input.tradeoffs ?? existing?.tradeoffs ?? '',
      best_for_metrics_json:
        input.bestForMetrics !== undefined
          ? JSON.stringify(input.bestForMetrics)
          : existing?.best_for_metrics_json ?? '[]',
      examples_json:
        input.examples !== undefined
          ? JSON.stringify(input.examples)
          : existing?.examples_json ?? '[]',
      heuristic_signals_json:
        input.heuristicSignals !== undefined
          ? JSON.stringify(input.heuristicSignals)
          : existing?.heuristic_signals_json ?? '{}',
      times_selected: existing?.times_selected ?? 0,
      times_generated: existing?.times_generated ?? 0,
      shortlisted_count: existing?.shortlisted_count ?? 0,
      rejected_count: existing?.rejected_count ?? 0,
      avg_candidate_score: existing?.avg_candidate_score ?? 0,
      avg_persona_resonance: existing?.avg_persona_resonance ?? 0,
      user_rating:
        input.userRating !== undefined
          ? input.userRating
          : (existing?.user_rating ?? 0) + (input.ratingDelta ?? 0),
      source: input.source ?? existing?.source ?? 'custom',
    };

    const effectiveness = this.#computeEffectiveness(nextRow);

    this.db
      .prepare(
        `INSERT INTO naming_philosophies
          (id, name, mechanism, when_to_use, tradeoffs, best_for_metrics_json, examples_json, heuristic_signals_json,
           times_selected, times_generated, shortlisted_count, rejected_count, avg_candidate_score, avg_persona_resonance, user_rating, effectiveness_score, source, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET
           name = excluded.name,
           mechanism = excluded.mechanism,
           when_to_use = excluded.when_to_use,
           tradeoffs = excluded.tradeoffs,
           best_for_metrics_json = excluded.best_for_metrics_json,
           examples_json = excluded.examples_json,
           heuristic_signals_json = excluded.heuristic_signals_json,
           user_rating = excluded.user_rating,
           effectiveness_score = excluded.effectiveness_score,
           source = excluded.source,
           updated_at = excluded.updated_at`
      )
      .run(
        nextRow.id,
        nextRow.name,
        nextRow.mechanism,
        nextRow.when_to_use,
        nextRow.tradeoffs,
        nextRow.best_for_metrics_json,
        nextRow.examples_json,
        nextRow.heuristic_signals_json,
        nextRow.times_selected,
        nextRow.times_generated,
        nextRow.shortlisted_count,
        nextRow.rejected_count,
        nextRow.avg_candidate_score,
        nextRow.avg_persona_resonance,
        nextRow.user_rating,
        effectiveness,
        nextRow.source,
        now
      );

    this.indexRagMemory({
      projectId: '_global',
      kind: 'worked_strategy',
      category: 'naming-philosophy',
      title: `Philosophy: ${nextRow.name}`,
      content: `${nextRow.mechanism} When to use: ${nextRow.when_to_use}. Tradeoffs: ${nextRow.tradeoffs}`,
      tags: ['philosophy', nextRow.id, ...JSON.parse(nextRow.best_for_metrics_json)],
      score: effectiveness,
    });

    const saved = this.db.prepare('SELECT * FROM naming_philosophies WHERE id = ?').get(id);
    return this.#hydratePhilosophyRow(saved);
  }

  /**
   * Record empirical usage telemetry for a philosophy and update its effectiveness score & ranking.
   * Matches by exact id, case-insensitive name, or substring match (e.g. "Intentional Misspelling").
   *
   * @param {{
   *   philosophyIdOrName: string,
   *   event: 'selected' | 'generated' | 'shortlisted' | 'rejected' | 'persona' | 'upvote' | 'downvote',
   *   candidateScore?: number | null,
   *   personaScore?: number | null
   * }} params
   */
  recordPhilosophyOutcome({ philosophyIdOrName, event, candidateScore = null, personaScore = null }) {
    const needle = String(philosophyIdOrName || '').trim().toLowerCase();
    if (!needle) return null;

    const all = this.db.prepare('SELECT * FROM naming_philosophies').all();
    const row =
      all.find((r) => r.id.toLowerCase() === needle || r.name.toLowerCase() === needle) ||
      all.find((r) => needle.includes(r.id.toLowerCase()) || needle.includes(r.name.toLowerCase()) || r.name.toLowerCase().includes(needle));

    if (!row) return null;

    if (event === 'selected') row.times_selected += 1;
    if (event === 'shortlisted') row.shortlisted_count += 1;
    if (event === 'rejected') row.rejected_count += 1;
    if (event === 'upvote') row.user_rating += 1;
    if (event === 'downvote') row.user_rating -= 1;

    if ((event === 'generated' || event === 'shortlisted') && candidateScore != null) {
      const prevN = row.times_generated;
      if (event === 'generated') {
        row.avg_candidate_score = (row.avg_candidate_score * prevN + candidateScore) / (prevN + 1);
        row.times_generated += 1;
      } else if (prevN === 0) {
        row.avg_candidate_score = candidateScore;
        row.times_generated = 1;
      }
    }

    if (personaScore != null) {
      row.avg_persona_resonance =
        row.avg_persona_resonance > 0
          ? (row.avg_persona_resonance * 2 + personaScore) / 3
          : personaScore;
    }

    const effectiveness = this.#computeEffectiveness(row);
    const now = new Date().toISOString();

    this.db
      .prepare(
        `UPDATE naming_philosophies SET
           times_selected = ?,
           times_generated = ?,
           shortlisted_count = ?,
           rejected_count = ?,
           avg_candidate_score = ?,
           avg_persona_resonance = ?,
           user_rating = ?,
           effectiveness_score = ?,
           updated_at = ?
         WHERE id = ?`
      )
      .run(
        row.times_selected,
        row.times_generated,
        row.shortlisted_count,
        row.rejected_count,
        row.avg_candidate_score,
        row.avg_persona_resonance,
        row.user_rating,
        effectiveness,
        now,
        row.id
      );

    return this.#hydratePhilosophyRow(
      this.db.prepare('SELECT * FROM naming_philosophies WHERE id = ?').get(row.id)
    );
  }

  close() {
    this.db.close();
  }
}

export const defaultMemoryStore = new BrandMemoryStore();

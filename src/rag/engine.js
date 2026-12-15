import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_KNOWLEDGE_DIR = path.resolve(__dirname, '../../knowledge');

const STOPWORDS = new Set([
  'a', 'an', 'and', 'are', 'as', 'at', 'be', 'by', 'for', 'from', 'has', 'he',
  'in', 'is', 'it', 'its', 'of', 'on', 'or', 'that', 'the', 'to', 'was', 'were',
  'will', 'with', 'this', 'these', 'those', 'their', 'they', 'you', 'your',
  'can', 'not', 'but', 'if', 'into', 'than', 'then', 'what', 'when', 'where',
  'which', 'who', 'why', 'how', 'more', 'most', 'other', 'some', 'such',
]);

/**
 * Tokenize text into normalized lowercase terms, removing stopwords.
 * @param {string} text
 * @returns {string[]}
 */
export function tokenize(text) {
  return String(text || '')
    .toLowerCase()
    .replace(/[^a-z0-9\s-]/g, ' ')
    .split(/\s+/)
    .map((t) => t.trim())
    .filter((t) => t.length > 1 && !STOPWORDS.has(t));
}

/**
 * Split a markdown document into semantic section chunks.
 * @param {string} content
 * @param {string} source
 * @returns {Array<{id: string, source: string, heading: string, text: string, tokens: string[]}>}
 */
function chunkMarkdown(content, source) {
  const lines = content.split(/\r?\n/);
  const chunks = [];
  let currentHeading = path.basename(source, path.extname(source));
  let buffer = [];

  const flush = () => {
    const text = buffer.join('\n').trim();
    if (text.length > 25) {
      chunks.push({
        id: `${source}#${chunks.length}`,
        source,
        heading: currentHeading,
        text,
        tokens: tokenize(`${currentHeading} ${text}`),
      });
    }
    buffer = [];
  };

  for (const line of lines) {
    if (/^#{1,3}\s+/.test(line)) {
      flush();
      currentHeading = line.replace(/^#{1,3}\s+/, '').trim();
    } else {
      buffer.push(line);
    }
  }
  flush();
  return chunks;
}

/**
 * Compute cosine similarity between two numeric vectors.
 * @param {number[]} a
 * @param {number[]} b
 */
function cosineSimilarity(a, b) {
  if (!a || !b || a.length !== b.length || a.length === 0) return 0;
  let dot = 0;
  let normA = 0;
  let normB = 0;
  for (let i = 0; i < a.length; i++) {
    dot += a[i] * b[i];
    normA += a[i] * a[i];
    normB += b[i] * b[i];
  }
  const denom = Math.sqrt(normA) * Math.sqrt(normB);
  return denom === 0 ? 0 : dot / denom;
}

/**
 * Lightweight zero-DB local RAG engine using BM25 + optional embedding vectors.
 * Automatically indexes markdown files in knowledge/ (and optional custom dir).
 */
export class LocalRagEngine {
  /**
   * @param {{ knowledgeDir?: string, customDir?: string }} [options]
   */
  constructor(options = {}) {
    this.knowledgeDir = options.knowledgeDir || DEFAULT_KNOWLEDGE_DIR;
    this.customDir = options.customDir || path.join(this.knowledgeDir, 'custom');
    this.chunks = [];
    this.df = new Map();
    this.avgDocLength = 0;
    this.loaded = false;
    /** @type {((texts: string[]) => Promise<number[][]>) | null} */
    this.embedFn = null;
  }

  /**
   * Optionally attach an embedding function (e.g. via Vercel AI SDK embedMany) for hybrid retrieval.
   * @param {(texts: string[]) => Promise<number[][]>} fn
   */
  setEmbedder(fn) {
    this.embedFn = fn;
  }

  /**
   * Load and index all markdown knowledge documents.
   */
  load() {
    this.chunks = [];
    this.df.clear();

    const dirs = [this.knowledgeDir, this.customDir];
    for (const dir of dirs) {
      if (!fs.existsSync(dir)) continue;
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        if (!entry.isFile()) continue;
        const fullPath = path.join(dir, entry.name);
        const relSource = path.relative(this.knowledgeDir, fullPath);

        if (entry.name.endsWith('.md')) {
          const raw = fs.readFileSync(fullPath, 'utf8');
          this.chunks.push(...chunkMarkdown(raw, relSource));
        } else if (entry.name === 'naming-philosophies.json' || (dir === this.customDir && entry.name.endsWith('.json'))) {
          try {
            const items = JSON.parse(fs.readFileSync(fullPath, 'utf8'));
            if (Array.isArray(items)) {
              for (const item of items) {
                const heading = item.name || item.title || item.id || 'Philosophy Entry';
                const text = [
                  item.mechanism || item.description || '',
                  item.whenToUse ? `When to use: ${item.whenToUse}` : '',
                  item.tradeoffs ? `Tradeoffs: ${item.tradeoffs}` : '',
                  item.bestForMetrics ? `Best for metrics: ${item.bestForMetrics.join(', ')}` : '',
                  item.examples ? `Examples: ${item.examples.join(', ')}` : '',
                ]
                  .filter(Boolean)
                  .join('\n');
                if (text) {
                  this.chunks.push({
                    id: `${relSource}#${item.id || this.chunks.length}`,
                    source: relSource,
                    heading,
                    text,
                    tokens: tokenize(`${heading} ${text}`),
                  });
                }
              }
            }
          } catch {
            // Skip malformed JSON
          }
        }
      }
    }

    let totalLen = 0;
    for (const chunk of this.chunks) {
      totalLen += chunk.tokens.length;
      const seen = new Set(chunk.tokens);
      for (const term of seen) {
        this.df.set(term, (this.df.get(term) || 0) + 1);
      }
    }
    this.avgDocLength = this.chunks.length > 0 ? totalLen / this.chunks.length : 1;
    this.loaded = true;
    return this.chunks.length;
  }

  /**
   * Add a runtime document chunk (e.g., founder notes or custom industry positioning guide).
   * @param {string} source
   * @param {string} heading
   * @param {string} text
   */
  addDocument(source, heading, text) {
    if (!this.loaded) this.load();
    const tokens = tokenize(`${heading} ${text}`);
    const chunk = {
      id: `${source}#runtime-${this.chunks.length}`,
      source,
      heading,
      text,
      tokens,
    };
    this.chunks.push(chunk);
    const seen = new Set(tokens);
    for (const term of seen) {
      this.df.set(term, (this.df.get(term) || 0) + 1);
    }
    const totalLen = this.chunks.reduce((sum, c) => sum + c.tokens.length, 0);
    this.avgDocLength = totalLen / this.chunks.length;
    return chunk;
  }

  /**
   * Retrieve top-K relevant knowledge chunks using BM25 (+ cosine vector similarity if embedder is set).
   * @param {string} query
   * @param {{ topK?: number }} [options]
   */
  async search(query, options = {}) {
    if (!this.loaded) this.load();
    const topK = options.topK ?? 4;
    const queryTokens = tokenize(query);
    if (queryTokens.length === 0 || this.chunks.length === 0) {
      return [];
    }

    const N = this.chunks.length;
    const k1 = 1.5;
    const b = 0.75;

    let queryEmbedding = null;
    if (this.embedFn) {
      try {
        const missing = this.chunks.filter((c) => !c.embedding);
        if (missing.length > 0) {
          const vectors = await this.embedFn(missing.map((c) => `${c.heading}\n${c.text}`));
          missing.forEach((c, idx) => {
            c.embedding = vectors[idx];
          });
        }
        const [qVec] = await this.embedFn([query]);
        queryEmbedding = qVec;
      } catch {
        queryEmbedding = null;
      }
    }

    const scored = this.chunks.map((chunk) => {
      const tfMap = new Map();
      for (const tok of chunk.tokens) {
        tfMap.set(tok, (tfMap.get(tok) || 0) + 1);
      }

      let bm25 = 0;
      for (const q of queryTokens) {
        const tf = tfMap.get(q) || 0;
        if (tf === 0) continue;
        const df = this.df.get(q) || 0;
        const idf = Math.log(1 + (N - df + 0.5) / (df + 0.5));
        const norm = tf + k1 * (1 - b + b * (chunk.tokens.length / this.avgDocLength));
        bm25 += idf * ((tf * (k1 + 1)) / norm);
      }

      const semanticScore =
        queryEmbedding && chunk.embedding ? Math.max(0, cosineSimilarity(queryEmbedding, chunk.embedding)) : 0;

      const score = queryEmbedding ? bm25 * 0.65 + semanticScore * 8.0 : bm25;
      return {
        id: chunk.id,
        source: chunk.source,
        heading: chunk.heading,
        text: chunk.text,
        score: Number(score.toFixed(4)),
      };
    });

    return scored
      .filter((item) => item.score > 0)
      .sort((a, b) => b.score - a.score)
      .slice(0, topK);
  }

  /**
   * Memory-First unified RAG retrieval:
   * Searches the persistent SQLite Memory-RAG store FIRST (worked strategies, user likes,
   * recommended names, reverse-engineered formulas), then retrieves complementary static doctrine.
   *
   * @param {string} query
   * @param {import('../memory/store.js').BrandMemoryStore} memoryStore
   * @param {{ projectId?: string, topK?: number, includeGlobal?: boolean }} [options]
   */
  async searchWithMemory(query, memoryStore, options = {}) {
    const topK = options.topK ?? 5;
    const memoryHits = memoryStore
      ? memoryStore.searchMemoryRag(query, {
          projectId: options.projectId || 'default',
          topK,
          includeGlobal: options.includeGlobal !== false,
        })
      : [];

    const doctrineHits = await this.search(query, { topK: Math.max(2, topK - Math.min(2, memoryHits.length)) });
    return {
      query,
      memoryFirstHits: memoryHits,
      doctrineHits,
    };
  }

  /**
   * List all available markdown knowledge files.
   */
  listSources() {
    if (!this.loaded) this.load();
    return [...new Set(this.chunks.map((c) => c.source))];
  }

  /**
   * Read an entire raw file from knowledge/.
   * @param {string} filename
   */
  readSourceFile(filename) {
    const safePath = path.resolve(this.knowledgeDir, filename);
    if (!safePath.startsWith(this.knowledgeDir) || !fs.existsSync(safePath)) {
      return null;
    }
    return fs.readFileSync(safePath, 'utf8');
  }
}

export const defaultRagEngine = new LocalRagEngine();

import 'dotenv/config';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import cors from 'cors';
import { pipeDataStreamToResponse } from 'ai';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { defaultRagEngine } from './rag/engine.js';
import { defaultMemoryStore } from './memory/store.js';
import { resolveLanguageModel, getProviderEnvironmentSummary } from './agent/providers.js';
import { runCognitiveAgentStream } from './agent/harness.js';
import { buildBrandCharter } from './agent/charter.js';
import { evaluateCandidatesCacheFirst, scrapeWebsiteCacheFirst } from './tools/cachedWorkflows.js';
import { createBrandForgeMcpServer } from './mcp/server.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DIST_DIR = path.resolve(__dirname, '../dist');
const PUBLIC_DIR = path.resolve(__dirname, '../public');

/**
 * Create and configure the BrandForge Express application
 * (Web Studio static UI + Vercel AI SDK UI Stream + Direct Tools API + Streamable HTTP MCP).
 */
export function createApp() {
  defaultRagEngine.load();
  const app = express();

  app.use(cors());
  app.use(express.json({ limit: '2mb' }));
  app.use(express.static(fs.existsSync(path.join(DIST_DIR, 'index.html')) ? DIST_DIR : PUBLIC_DIR));

  // Health & provider capability check (never leaks keys)
  app.get('/api/health', (_req, res) => {
    res.json({
      ok: true,
      name: 'BrandForge',
      version: '0.1.0',
      ragChunks: defaultRagEngine.chunks.length,
      ragSources: defaultRagEngine.listSources(),
      providers: getProviderEnvironmentSummary(),
    });
  });

  // List projects
  app.get('/api/projects', (_req, res) => {
    res.json({ projects: defaultMemoryStore.listProjects() });
  });

  // Get project blackboard, memory summary, and charter
  app.get('/api/projects/:id', (req, res) => {
    const projectId = req.params.id || 'default';
    const project = defaultMemoryStore.getProject(projectId);
    const memorySummary = defaultMemoryStore.buildContextSummary(projectId);
    const charter = buildBrandCharter(project.blackboard, memorySummary);
    res.json({ project, memorySummary, charter });
  });

  // Reset / create project
  app.post('/api/projects/:id/reset', (req, res) => {
    const projectId = req.params.id || 'default';
    const title = req.body?.title || 'Untitled Brand';
    const fresh = defaultMemoryStore.createEmptyBlackboard(projectId);
    defaultMemoryStore.saveProject(projectId, title, fresh);
    res.json({ ok: true, blackboard: fresh });
  });

  // Record direct user shortlist / reject / select action from UI cards into SQLite memory
  app.post('/api/projects/:id/decision', async (req, res) => {
    const projectId = req.params.id || 'default';
    const { name, status, feedback } = req.body || {};
    if (!name || !status) {
      return res.status(400).json({ error: 'name and status are required' });
    }
    defaultMemoryStore.recordNameDecision(projectId, { name, status, feedback });
    if (feedback) {
      await defaultMemoryStore.addMemory(projectId, {
        kind: 'user-feedback',
        content: `User marked "${name}" as ${status}: ${feedback}`,
        tags: [status, name],
      });
    }
    const memorySummary = defaultMemoryStore.buildContextSummary(projectId);
    res.json({ ok: true, memorySummary });
  });

  // Full-page landing scraper endpoint (works with or without an LLM)
  app.post('/api/tools/scrape', async (req, res) => {
    try {
      const { url, projectId = 'default', forceRefresh = false, modelConfig } = req.body || {};
      if (!url) return res.status(400).json({ error: 'url is required' });

      let model = null;
      if (modelConfig && (modelConfig.apiKey || modelConfig.provider === 'ollama')) {
        try {
          model = resolveLanguageModel(modelConfig).model;
        } catch {
          model = null;
        }
      }

      const result = await scrapeWebsiteCacheFirst({
        projectId,
        url,
        model,
        forceRefresh,
        memoryStore: defaultMemoryStore,
      });
      res.json(result);
    } catch (err) {
      res.status(400).json({ error: err?.message || 'Website analysis failed' });
    }
  });

  // Standalone cache-first verification/scoring endpoint (works without any LLM key)
  app.post('/api/tools/verify', async (req, res) => {
    try {
      const { names = [], tlds, targetRegions, industry, liveLookup = true, forceRefresh = false, projectId } =
        req.body || {};
      if (!Array.isArray(names) || names.length === 0) {
        return res.status(400).json({ error: 'Provide a non-empty array of candidate names.' });
      }
      const evaluated = await evaluateCandidatesCacheFirst({
        projectId: projectId || 'default',
        candidates: names.slice(0, 10).map((n) => (typeof n === 'string' ? { name: n } : n)),
        tlds,
        targetRegions,
        industry,
        liveLookup,
        forceRefresh,
        memoryStore: projectId ? defaultMemoryStore : null,
      });

      res.json(evaluated);
    } catch (err) {
      res.status(500).json({ error: err?.message || 'Verification failed' });
    }
  });

  // Memory-First RAG search endpoint
  app.post('/api/tools/rag', async (req, res) => {
    const { query, projectId = 'default', topK = 5 } = req.body || {};
    if (!query) return res.status(400).json({ error: 'query is required' });
    const result = await defaultRagEngine.searchWithMemory(query, defaultMemoryStore, { projectId, topK });
    res.json(result);
  });

  // Ranked Naming Philosophy Skill Matrix endpoints
  app.get('/api/philosophies', (_req, res) => {
    res.json({ philosophies: defaultMemoryStore.listNamingPhilosophies() });
  });

  app.post('/api/philosophies', (req, res) => {
    try {
      const body = req.body || {};
      if (!body.name && !body.id) {
        return res.status(400).json({ error: 'name or id is required' });
      }
      const updated = defaultMemoryStore.upsertNamingPhilosophy({
        ...body,
        source: body.source || 'user',
      });
      res.json({ updated, philosophies: defaultMemoryStore.listNamingPhilosophies() });
    } catch (err) {
      res.status(400).json({ error: err?.message || 'Failed to save philosophy' });
    }
  });

  app.post('/api/philosophies/:id/vote', (req, res) => {
    const { event = 'upvote' } = req.body || {};
    const updated = defaultMemoryStore.recordPhilosophyOutcome({
      philosophyIdOrName: req.params.id,
      event: event === 'downvote' ? 'downvote' : 'upvote',
    });
    if (!updated) return res.status(404).json({ error: 'Philosophy not found' });
    res.json({ updated, philosophies: defaultMemoryStore.listNamingPhilosophies() });
  });

  // Vercel AI SDK Data Stream endpoint for @ai-sdk/react useChat()
  app.post('/api/chat', async (req, res) => {
    const {
      projectId = 'default',
      messages = [],
      modelConfig = {},
      liveLookup = true,
    } = req.body || {};

    let resolved;
    try {
      resolved = resolveLanguageModel(modelConfig);
    } catch (err) {
      return res.status(400).json({ error: err.message });
    }

    pipeDataStreamToResponse(res, {
      execute: async (dataStream) => {
        const result = runCognitiveAgentStream({
          projectId,
          messages,
          model: resolved.model,
          liveLookup,
          onBlackboardUpdate: (bb) => {
            dataStream.writeData({ type: 'blackboard', blackboard: bb });
          },
        });
        result.mergeIntoDataStream(dataStream);
      },
      onError: (err) => err?.message || 'Agent stream failed',
    });
  });

  // Streamable HTTP MCP endpoint (/mcp) for ChatGPT & remote MCP connectors
  app.all('/mcp', async (req, res) => {
    try {
      const server = createBrandForgeMcpServer();
      const transport = new StreamableHTTPServerTransport({
        sessionIdGenerator: undefined,
      });
      res.on('close', () => {
        transport.close().catch(() => {});
        server.close().catch(() => {});
      });
      await server.connect(transport);
      await transport.handleRequest(req, res, req.body);
    } catch (err) {
      if (!res.headersSent) {
        res.status(500).json({
          jsonrpc: '2.0',
          error: { code: -32603, message: err?.message || 'Internal MCP server error' },
          id: null,
        });
      }
    }
  });

  return app;
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const port = Number(process.env.PORT || 3456);
  const app = createApp();
  app.listen(port, () => {
    console.log(`BrandForge Web Studio running at http://localhost:${port}`);
    console.log(`Streamable HTTP MCP endpoint at http://localhost:${port}/mcp`);
  });
}

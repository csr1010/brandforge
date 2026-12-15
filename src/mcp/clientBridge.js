import fs from 'node:fs';
import path from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';

/**
 * Optional outbound MCP client bridge so BrandForge can invoke external open-source
 * search / scraping MCP servers (e.g., SearXNG MCP, DuckDuckGo MCP, Fetch MCP).
 *
 * Configure via:
 *  - `BRANDFORGE_SEARCH_MCP_URL` (Streamable HTTP MCP endpoint)
 *  - OR `brandforge.mcp.json` in the working directory:
 *    { "searchServers": [{ "name": "duckduckgo", "command": "npx", "args": ["-y", "duckduckgo-mcp-server"] }] }
 */
export function loadExternalMcpConfig(cwd = process.cwd()) {
  const servers = [];

  if (process.env.BRANDFORGE_SEARCH_MCP_URL) {
    servers.push({
      name: 'env-http-search',
      url: process.env.BRANDFORGE_SEARCH_MCP_URL,
    });
  }

  const configPath = path.join(cwd, 'brandforge.mcp.json');
  if (fs.existsSync(configPath)) {
    try {
      const parsed = JSON.parse(fs.readFileSync(configPath, 'utf8'));
      if (Array.isArray(parsed.searchServers)) {
        servers.push(...parsed.searchServers);
      }
    } catch {
      // Ignore malformed optional config
    }
  }

  return servers;
}

/**
 * Query a configured external open-source MCP server for web/company search results.
 * Automatically discovers search-like tools (`search`, `web_search`, `query`, etc.).
 *
 * @param {string} query
 * @param {{ cwd?: string, timeoutMs?: number }} [options]
 */
export async function queryExternalSearchMcps(query, options = {}) {
  const configs = loadExternalMcpConfig(options.cwd);
  if (configs.length === 0) {
    return { usedExternalMcp: false, results: [] };
  }

  const results = [];
  for (const cfg of configs) {
    const client = new Client({ name: 'brandforge-search-client', version: '0.1.0' });
    let transport = null;

    try {
      if (cfg.url) {
        transport = new StreamableHTTPClientTransport(new URL(cfg.url));
      } else if (cfg.command) {
        transport = new StdioClientTransport({
          command: cfg.command,
          args: cfg.args || [],
          env: { ...process.env, ...(cfg.env || {}) },
        });
      } else {
        continue;
      }

      await client.connect(transport);
      const { tools } = await client.listTools();
      const searchTool =
        tools.find((t) => /^(web_?search|search|searxng_web_search|ddg_search)$/i.test(t.name)) ||
        tools.find((t) => /search/i.test(t.name));

      if (!searchTool) continue;

      const props = searchTool.inputSchema?.properties || {};
      const queryKey = ['query', 'q', 'search_query', 'term'].find((k) => k in props) || 'query';

      const callRes = await client.callTool({
        name: searchTool.name,
        arguments: { [queryKey]: query },
      });

      const textParts = (callRes.content || [])
        .filter((c) => c.type === 'text')
        .map((c) => c.text)
        .join('\n');

      results.push({
        server: cfg.name || cfg.url || cfg.command,
        tool: searchTool.name,
        rawText: textParts.slice(0, 6000),
      });
    } catch (err) {
      results.push({
        server: cfg.name || 'external-mcp',
        error: err?.message || 'Connection failed',
      });
    } finally {
      await client.close().catch(() => {});
    }
  }

  return { usedExternalMcp: true, results };
}

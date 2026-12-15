#!/usr/bin/env node
import 'dotenv/config';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { createBrandForgeMcpServer } from './server.js';

async function main() {
  const server = createBrandForgeMcpServer();
  const transport = new StdioServerTransport();
  await server.connect(transport);
  console.error('BrandForge MCP stdio server running');
}

main().catch((err) => {
  console.error('BrandForge MCP stdio error:', err);
  process.exit(1);
});

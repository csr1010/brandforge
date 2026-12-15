#!/usr/bin/env node
import 'dotenv/config';
import { createApp } from '../src/server.js';

const arg = process.argv[2];

if (arg === 'mcp') {
  await import('../src/mcp/stdio.js');
} else {
  const port = Number(process.env.PORT || 3456);
  const app = createApp();
  app.listen(port, () => {
    console.log(`BrandForge Web Studio: http://localhost:${port}`);
    console.log(`BrandForge MCP HTTP:   http://localhost:${port}/mcp`);
    console.log(`For stdio MCP mode:    brandforge mcp`);
  });
}

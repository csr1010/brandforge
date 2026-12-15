# BrandForge

**An open-source, cognitive, MCP-enabled agentic brand creation studio built in JavaScript.**

BrandForge is **Step 1 of Company Formation**: instead of generating lazy `A + B` keyword mashups (`FinFlow`, `DataSync`), an autonomous **Vercel AI SDK** agent harness interviews you around **underlying intention, north-star metrics, and customer outcome**, extracts a **Brand Philosophy & Direction**, explores meaning-driven names, screens for **phonetic lookalikes** and **regional slang traps**, verifies **live domain availability via RDAP**, and stress-tests contenders using a **MiroFish / Microsoft TinyTroupe-inspired simulated persona focus group**.

---

## Key Capabilities

- **Cognitive, Non-Sequential Agent Harness (`src/agent/harness.js`)**
  - Uses a **Goal → Epistemic Gap → Strategy → Act → Observe → Repeat** loop instead of rigid Step 1 → Step 2 pipelines.
  - Drop in with draft names, a half-formed idea, or just a target metric — the agent adapts dynamically.
- **Persistent SQLite Memory Layer (`src/memory/store.js`)**
  - Built on Node's native `node:sqlite` (zero external DB setup).
  - Remembers proposed, shortlisted, and rejected names (never repeats dead ideas), learns user style/directional trends, and stores episodic reflections.
- **Local Hybrid RAG Engine (`src/rag/engine.js`)**
  - Zero-DB BM25 + optional embedding retrieval over branding philosophy, naming semiotics, sound symbolism, reverse-engineered startup archetypes, and conflict doctrine (`knowledge/`).
- **Market Discovery & Name Reverse-Engineering (`src/tools/marketDiscovery.js`, `src/tools/reverseEngineer.js`)**
  - Searches open startup ecosystems (**Y Combinator / HN**, **Product Hunt**, **TechCrunch**, **Crunchbase**, **Acquisition.com**, **SearXNG**, and optional external search MCP servers via `brandforge.mcp.json` or `BRANDFORGE_SEARCH_MCP_URL`) to find breakout companies in your category.
  - Reverse-engineers winning names (e.g., `MuNo` = `Mu` [friction coefficient] + `No` [zero/less] -> *frictionless*) into transferable naming formulas without copying incumbents.
- **Phonetic + Regional Slang + Conflict Engine (`src/tools/`)**
  - **Phonetic & Orthographic Collision**: Damerau-Levenshtein + Metaphone-style signatures catch soundalikes (`Strype` ~ `Stripe`, `Lynear` ~ `Linear`, `Qwik` ~ `Quick`).
  - **Regional Slang & Cross-Lingual Homophone Screening**: Flags bothering regional slang and embarrassing cross-lingual traps across US, UK, AU, EU, India, LATAM, and JP without naive false positives.
  - **Live Ecosystem Signals**: Optional Wikipedia/Wikidata, GitHub, npm, and self-hosted **SearXNG** checks.
- **Zero-Key Live RDAP Domain Availability (`src/tools/domainCheck.js`)**
  - Queries official TLD RDAP registries (`.com`, `.ai`, `.io`, `.dev`, `.co`, `.app`, `.org`, `.net`) with `node:dns` fallback.
- **MiroFish / TinyTroupe-Style Persona Focus Group (`src/agent/personas.js`)**
  - Spins up grounded target-audience personas (skeptical buyer, early adopter, podcast listener, category analyst) to blind-test candidate names and philosophy.
  - Works natively with any plugged-in LLM (including free local **Ollama**), or returns a cognitive simulation pack when called by an external MCP host like ChatGPT or Claude.
- **Dual-Transport MCP Plugin (`src/mcp/`)**
  - **`stdio`** (`npm run mcp`) for Claude Desktop, Cursor, Antigravity, and local agents.
  - **Streamable HTTP** (`/mcp`) for ChatGPT MCP connectors and remote agents.
- **BYO-Model Web Studio (`public/`)**
  - Zero-build local web UI supporting **Ollama (free local)**, **OpenAI**, **Anthropic**, **Google Gemini**, **OpenRouter**, or any **OpenAI-compatible** endpoint.
  - Includes an exportable **Step-1 Brand Charter** (JSON + Markdown) with an extensible **Visual & Theme Seed** for downstream design/website agents.

---

## Quickstart

```bash
npm install
npm start
```

Open **http://localhost:3456**:
1. Pick your model provider in the left sidebar (**Ollama** runs 100% free & local; or paste an OpenAI / Anthropic / Gemini / OpenRouter key in the browser).
2. Chat with the Cognitive Strategist — or test any names immediately in the **Quick Verifier** tab (no LLM key required).
3. Click **Export Brand Charter** when ready to hand off to Step 2 (colors, logo, website, incorporation).

---

## Plug Into Any Ecosystem via MCP

### 1. Local `stdio` MCP (Claude Desktop, Cursor, Antigravity)
Add to your MCP client configuration:

```json
{
  "mcpServers": {
    "brandforge": {
      "command": "node",
      "args": ["/absolute/path/to/brandforge/src/mcp/stdio.js"]
    }
  }
}
```

### 2. Streamable HTTP MCP (ChatGPT / Remote Connectors)
Start the server (`npm start`) and connect to:
```
http://localhost:3456/mcp
```
*(Expose over HTTPS with ngrok/Cloudflare Tunnel when connecting from cloud ChatGPT.)*

### Exposed MCP Tools
- `brandforge_inspect_context` — Recall blackboard state, epistemic gaps, rejected names, and learned user preferences.
- `brandforge_update_beliefs_and_memory` — Save intention, metrics, philosophy, territories, rejections, and taste trends.
- `brandforge_retrieve_knowledge` — Search local branding & naming semiotics RAG.
- `brandforge_discover_popular_companies` — Search YC / HN, Product Hunt, TechCrunch, Crunchbase, Acquisition.com, and plugged-in external search MCPs.
- `brandforge_reverse_engineer_names` — Decode morphemic/semantic mechanics of breakout companies (`MuNo`, `Vercel`, etc.) into transferable naming formulas.
- `brandforge_check_domain_availability` — Live RDAP + DNS domain checks.
- `brandforge_check_brand_conflicts` — Famous brands, phonetic collisions, regional slang, Wikipedia/GitHub/npm.
- `brandforge_check_cultural_slang` — Dedicated regional slang & homophone audit.
- `brandforge_score_candidates` — Full 0–100 verification & ranking.
- `brandforge_simulate_persona_panel` — MiroFish/TinyTroupe-style blind persona evaluation.
- `brandforge_export_brand_charter` — Export the Step-1 Company Formation Brand Charter.

### Connecting External Open-Source Search MCP Servers (Optional)
Create `brandforge.mcp.json` in the project root (or set `BRANDFORGE_SEARCH_MCP_URL`) to plug in open-source search/scrape MCPs like `duckduckgo-mcp-server` or `mcp-searxng`:

```json
{
  "searchServers": [
    {
      "name": "duckduckgo",
      "command": "npx",
      "args": ["-y", "duckduckgo-mcp-server"]
    }
  ]
}
```

---

## Running Tests

```bash
npm test
```

## License
MIT

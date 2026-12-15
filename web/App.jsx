import React, { useEffect, useState, useRef } from 'react';
import { useChat } from '@ai-sdk/react';

const PROJECT_ID = 'default';
const STORAGE_KEY = 'brandforge.modelConfig.v2';

const PROVIDER_DEFAULTS = {
  ollama: { label: 'Ollama (Local)', model: 'llama3.1:8b', baseURL: 'http://localhost:11434/v1' },
  openai: { label: 'OpenAI', model: 'gpt-4o-mini', baseURL: '' },
  anthropic: { label: 'Claude', model: 'claude-3-7-sonnet-latest', baseURL: '' },
  google: { label: 'Gemini', model: 'gemini-2.5-flash', baseURL: '' },
  openrouter: { label: 'OpenRouter', model: 'google/gemini-2.5-flash', baseURL: 'https://openrouter.ai/api/v1' },
  custom: { label: 'Custom', model: 'gpt-4o-mini', baseURL: 'http://localhost:8000/v1' },
};

const TOOL_LABELS = {
  inspect_memory_and_state: 'Checking memory',
  analyze_website_landing_page: 'Scraping landing page',
  retrieve_branding_knowledge: 'Querying Memory-RAG',
  select_naming_philosophies: 'Selecting philosophies',
  update_naming_philosophy: 'Updating skill matrix',
  discover_popular_companies: 'Discovering benchmarks',
  reverse_engineer_names: 'Reverse-engineering names',
  update_brand_beliefs_and_gaps: 'Updating blueprint',
  record_user_taste_or_decision: 'Saving preference',
  verify_and_score_candidates: 'Checking domains & conflicts',
  check_single_conflict_or_domain: 'Checking name',
  simulate_persona_focus_group: 'Running persona panel',
  generate_brand_charter: 'Building Brand Charter',
};

function loadSavedModel() {
  try {
    const saved = JSON.parse(localStorage.getItem(STORAGE_KEY) || '{}');
    const provider = saved.provider || 'ollama';
    const def = PROVIDER_DEFAULTS[provider] || PROVIDER_DEFAULTS.ollama;
    return {
      provider,
      model: saved.model || def.model,
      apiKey: saved.apiKey || '',
      baseURL: saved.baseURL ?? def.baseURL,
      liveLookup: saved.liveLookup ?? true,
    };
  } catch {
    return {
      provider: 'ollama',
      model: PROVIDER_DEFAULTS.ollama.model,
      apiKey: '',
      baseURL: PROVIDER_DEFAULTS.ollama.baseURL,
      liveLookup: true,
    };
  }
}

function scoreTone(score) {
  if (score >= 78) return 'good';
  if (score >= 58) return 'warn';
  return 'bad';
}

export default function App() {
  const [ready, setReady] = useState(false);
  const [modelConfig, setModelConfig] = useState(loadSavedModel);
  const [blackboard, setBlackboard] = useState(null);
  const [memorySummary, setMemorySummary] = useState(null);
  const [philosophies, setPhilosophies] = useState([]);
  const [charter, setCharter] = useState(null);

  // Minimalist UI toggles (only 2 drawer tabs: 'brand' | 'tools')
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [drawerTab, setDrawerTab] = useState('brand');
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [charterOpen, setCharterOpen] = useState(false);
  const [urlBarOpen, setUrlBarOpen] = useState(false);
  const [siteUrl, setSiteUrl] = useState('');
  const [scraping, setScraping] = useState(false);

  // Quick Verifier state
  const [verifyNames, setVerifyNames] = useState('');
  const [verifyRegions, setVerifyRegions] = useState('Global, US, UK, EU');
  const [verifying, setVerifying] = useState(false);

  // Add philosophy state
  const [newPhilName, setNewPhilName] = useState('');
  const [newPhilMech, setNewPhilMech] = useState('');

  const bottomRef = useRef(null);

  const refreshState = async () => {
    const [projRes, philRes] = await Promise.all([
      fetch(`/api/projects/${PROJECT_ID}`),
      fetch('/api/philosophies'),
    ]);
    const projData = await projRes.json();
    const philData = await philRes.json();
    setBlackboard(projData.project?.blackboard || null);
    setMemorySummary(projData.memorySummary || null);
    setCharter(projData.charter || null);
    setPhilosophies(philData.philosophies || []);
  };

  // Wait for BOTH web fonts AND initial API state before fading in -> zero flickering
  useEffect(() => {
    let active = true;
    Promise.all([
      document.fonts?.ready || Promise.resolve(),
      refreshState().catch(() => {}),
    ]).then(() => {
      if (active) setReady(true);
    });
    if (window.innerWidth >= 1024) setDrawerOpen(true);
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(modelConfig));
  }, [modelConfig]);

  const { messages, input, setInput, handleInputChange, handleSubmit, isLoading, error, data, setMessages } =
    useChat({
      api: '/api/chat',
      body: {
        projectId: PROJECT_ID,
        modelConfig,
        liveLookup: modelConfig.liveLookup,
      },
      onFinish: () => {
        refreshState().catch(() => {});
      },
    });

  // Live blackboard updates streamed via Vercel AI SDK dataStream.writeData
  useEffect(() => {
    if (!Array.isArray(data) || data.length === 0) return;
    const latest = [...data].reverse().find((d) => d && d.type === 'blackboard');
    if (latest?.blackboard) setBlackboard(latest.blackboard);
  }, [data]);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages.length, isLoading]);

  const handleScrapeUrl = async (e) => {
    e.preventDefault();
    if (!siteUrl.trim() || scraping) return;
    setScraping(true);
    try {
      const res = await fetch('/api/tools/scrape', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ url: siteUrl.trim(), projectId: PROJECT_ID, modelConfig }),
      });
      const out = await res.json();
      if (!res.ok) throw new Error(out.error || 'Scrape failed');
      await refreshState();
      setUrlBarOpen(false);
      setDrawerOpen(true);
      setDrawerTab('brand');
      setInput(
        `I imported ${out.url} (${out.renderMode}). Review the extracted Brand Blueprint and suggest next high-leverage gaps or naming philosophies.`
      );
    } catch (err) {
      alert(err.message);
    } finally {
      setScraping(false);
    }
  };

  const handleQuickVerify = async (e) => {
    e.preventDefault();
    const names = verifyNames
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    if (!names.length || verifying) return;
    setVerifying(true);
    try {
      await fetch('/api/tools/verify', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          projectId: PROJECT_ID,
          names,
          targetRegions: verifyRegions.split(',').map((s) => s.trim()).filter(Boolean),
          liveLookup: modelConfig.liveLookup,
        }),
      });
      await refreshState();
      setDrawerTab('brand');
    } finally {
      setVerifying(false);
    }
  };

  const handleDecision = async (name, status) => {
    await fetch(`/api/projects/${PROJECT_ID}/decision`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name, status }),
    });
    await refreshState();
  };

  const handleVotePhilosophy = async (id, event) => {
    const res = await fetch(`/api/philosophies/${encodeURIComponent(id)}/vote`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ event }),
    });
    const out = await res.json();
    if (out.philosophies) setPhilosophies(out.philosophies);
  };

  const handleAddPhilosophy = async (e) => {
    e.preventDefault();
    if (!newPhilName.trim() || !newPhilMech.trim()) return;
    const res = await fetch('/api/philosophies', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: newPhilName.trim(), mechanism: newPhilMech.trim() }),
    });
    const out = await res.json();
    if (out.philosophies) {
      setPhilosophies(out.philosophies);
      setNewPhilName('');
      setNewPhilMech('');
    }
  };

  const handleReset = async () => {
    await fetch(`/api/projects/${PROJECT_ID}/reset`, { method: 'POST' });
    setMessages([]);
    await refreshState();
  };

  const candidates = blackboard?.candidates || [];
  const bp = blackboard?.blueprint || {};
  const hasBlueprint = Boolean(
    bp.businessSummary || bp.underlyingIntention || bp.customerOutcome || bp.philosophyStatement
  );

  return (
    <div className={`app ${ready ? 'ready' : ''}`}>
      {/* Minimal Header */}
      <header className="topbar">
        <div className="brand-title">
          <span className="brand-dot" />
          <span>BrandForge</span>
        </div>

        <div className="topbar-controls">
          <button className="pill-btn" onClick={() => setSettingsOpen(true)}>
            {PROVIDER_DEFAULTS[modelConfig.provider]?.label || modelConfig.provider} · {modelConfig.model}
          </button>
          <button
            className={`pill-btn ${drawerOpen ? 'active' : ''}`}
            onClick={() => setDrawerOpen((v) => !v)}
          >
            Canvas {candidates.length ? `(${candidates.length})` : ''}
          </button>
        </div>
      </header>

      {/* Main Mobile-First Workspace */}
      <div className="main-stage">
        <section className="chat-pane">
          <div className="messages-scroll">
            <div className="messages-inner">
              {messages.length === 0 && (
                <div className="hero-intro">
                  <h1>Name from intention, not mashups.</h1>
                  <p>
                    Share what you are building, paste your landing page URL, or test draft names for
                    phonetic collisions, regional slang, RDAP domains, and persona reactions.
                  </p>
                  <div className="starter-row">
                    <button
                      className="starter-chip"
                      onClick={() =>
                        setInput(
                          'We are building an autonomous SRE incident investigator that turns 3am alert storms into a single root-cause fix in 60 seconds.'
                        )
                      }
                    >
                      Start from an idea
                    </button>
                    <button className="starter-chip" onClick={() => setUrlBarOpen(true)}>
                      Import landing page URL
                    </button>
                    <button
                      className="starter-chip"
                      onClick={() =>
                        setInput('Test these draft names for conflicts, regional slang, and domains: StrypeOps, MistFlow, Kestrel')
                      }
                    >
                      Audit draft names
                    </button>
                  </div>
                </div>
              )}

              {messages.map((m) => (
                <div key={m.id} className={`msg-row ${m.role}`}>
                  {m.toolInvocations?.length > 0 && (
                    <div className="tool-pills">
                      {m.toolInvocations.map((t) => (
                        <span key={t.toolCallId} className="tool-pill">
                          {TOOL_LABELS[t.toolName] || t.toolName}
                          {t.state === 'result' ? ' ✓' : '…'}
                        </span>
                      ))}
                    </div>
                  )}
                  {m.content && <div className="msg-bubble">{m.content}</div>}
                </div>
              ))}

              {isLoading && messages[messages.length - 1]?.role === 'user' && (
                <div className="msg-row assistant">
                  <span className="tool-pill">Thinking…</span>
                </div>
              )}

              {error && (
                <div className="card">
                  <span className="badge bad">Model Error</span>
                  <div className="meta-line">{error.message}</div>
                </div>
              )}

              <div ref={bottomRef} />
            </div>
          </div>

          {/* Minimal Bottom Composer */}
          <div className="composer-wrap">
            <div className="composer-box">
              {urlBarOpen && (
                <form className="url-bar" onSubmit={handleScrapeUrl}>
                  <input
                    type="text"
                    placeholder="https://your-landing-page.com (Playwright + meta + robots.txt)"
                    value={siteUrl}
                    onChange={(e) => setSiteUrl(e.target.value)}
                  />
                  <button className="pill-btn" type="submit" disabled={scraping}>
                    {scraping ? 'Scanning…' : 'Import'}
                  </button>
                </form>
              )}

              <form className="composer-row" onSubmit={handleSubmit}>
                <button
                  type="button"
                  className="icon-btn"
                  title="Import website URL"
                  onClick={() => setUrlBarOpen((v) => !v)}
                >
                  ↗
                </button>
                <textarea
                  rows={1}
                  placeholder="Describe your company’s intention, metrics, or draft names..."
                  value={input}
                  onChange={handleInputChange}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' && !e.shiftKey) {
                      e.preventDefault();
                      handleSubmit(e);
                    }
                  }}
                />
                <button
                  type="submit"
                  className="icon-btn primary"
                  disabled={isLoading || !input.trim()}
                  title="Send"
                >
                  ↑
                </button>
              </form>
            </div>
          </div>
        </section>

        {/* Collapsible 2-Tab Brand Canvas */}
        {drawerOpen && (
          <aside className="canvas-drawer">
            <div className="drawer-tabs">
              <button
                className={`pill-btn ${drawerTab === 'brand' ? 'active' : ''}`}
                onClick={() => setDrawerTab('brand')}
              >
                Brand
              </button>
              <button
                className={`pill-btn ${drawerTab === 'tools' ? 'active' : ''}`}
                onClick={() => setDrawerTab('tools')}
              >
                Tools
              </button>
              <div style={{ flex: 1 }} />
              <button className="pill-btn" onClick={() => setCharterOpen(true)}>
                Charter
              </button>
              <button className="icon-btn" onClick={() => setDrawerOpen(false)} title="Close">
                ×
              </button>
            </div>

            <div className="drawer-scroll">
              {drawerTab === 'brand' ? (
                <>
                  {hasBlueprint && (
                    <div className="card">
                      <div className="card-title">Brand Blueprint</div>
                      {bp.philosophyStatement && <div className="meta-line">{bp.philosophyStatement}</div>}
                      {bp.underlyingIntention && (
                        <div className="meta-line">
                          <strong>Why:</strong> {bp.underlyingIntention}
                        </div>
                      )}
                      {bp.customerOutcome && (
                        <div className="meta-line">
                          <strong>Outcome:</strong> {bp.customerOutcome}
                        </div>
                      )}
                      {bp.northStarMetrics?.length > 0 && (
                        <div className="pill-list">
                          {bp.northStarMetrics.map((m) => (
                            <span key={m} className="badge neutral">
                              {m}
                            </span>
                          ))}
                        </div>
                      )}
                    </div>
                  )}

                  {candidates.length === 0 ? (
                    <div className="card">
                      <div className="meta-line">
                        Verified candidates, domains, conflict risk, and persona reactions will appear here.
                      </div>
                    </div>
                  ) : (
                    candidates.map((c) => {
                      const avail = c.domains?.summary?.availableTlds || [];
                      return (
                        <div key={c.name} className="card">
                          <div className="card-head">
                            <span className="card-title">{c.name}</span>
                            <span className={`badge ${scoreTone(c.totalScore)}`}>{c.totalScore}/100</span>
                          </div>
                          {c.territory && <div className="meta-line">{c.territory}</div>}
                          <div className="pill-list">
                            <span className={`badge ${c.conflicts?.riskLevel === 'low' ? 'good' : 'warn'}`}>
                              Conflict: {c.conflicts?.riskLevel}
                            </span>
                            <span
                              className={`badge ${
                                c.conflicts?.culturalRisk?.riskLevel === 'clean' ? 'good' : 'bad'
                              }`}
                            >
                              Slang: {c.conflicts?.culturalRisk?.riskLevel}
                            </span>
                            {avail.slice(0, 3).map((tld) => (
                              <span key={tld} className="badge good">
                                .{tld}
                              </span>
                            ))}
                            {c.personaSummary?.averageResonance != null && (
                              <span className="badge neutral">
                                Personas {c.personaSummary.averageResonance}/100
                              </span>
                            )}
                          </div>
                          <div className="pill-list" style={{ marginTop: 10 }}>
                            <button
                              className="pill-btn"
                              onClick={() => handleDecision(c.name, 'shortlisted')}
                            >
                              Shortlist
                            </button>
                            <button className="pill-btn" onClick={() => handleDecision(c.name, 'rejected')}>
                              Reject
                            </button>
                          </div>
                        </div>
                      );
                    })
                  )}

                  {memorySummary && (
                    <div className="card">
                      <div className="card-title">Memory</div>
                      <div className="meta-line">
                        {memorySummary.ragMemoryStats?.totalRagMemories || 0} RAG items ·{' '}
                        {memorySummary.ragMemoryStats?.cachedResearchEntries || 0} cached lookups
                      </div>
                      {memorySummary.shortlistedNames?.length > 0 && (
                        <div className="pill-list">
                          {memorySummary.shortlistedNames.map((n) => (
                            <span key={n} className="badge good">
                              {n}
                            </span>
                          ))}
                        </div>
                      )}
                    </div>
                  )}
                </>
              ) : (
                <>
                  <div className="card">
                    <div className="card-title">Quick Name &amp; Domain Verifier</div>
                    <form className="form-stack" style={{ marginTop: 10 }} onSubmit={handleQuickVerify}>
                      <input
                        className="field-input"
                        placeholder="Kestrel, Strype, MistFlow"
                        value={verifyNames}
                        onChange={(e) => setVerifyNames(e.target.value)}
                      />
                      <input
                        className="field-input"
                        placeholder="Regions: Global, US, UK, EU"
                        value={verifyRegions}
                        onChange={(e) => setVerifyRegions(e.target.value)}
                      />
                      <button className="pill-btn active" type="submit" disabled={verifying}>
                        {verifying ? 'Checking…' : 'Verify & Score'}
                      </button>
                    </form>
                  </div>

                  <div className="card">
                    <div className="card-title">Naming Philosophy Skill Matrix</div>
                    <form className="form-stack" style={{ marginTop: 10 }} onSubmit={handleAddPhilosophy}>
                      <input
                        className="field-input"
                        placeholder="New philosophy name"
                        value={newPhilName}
                        onChange={(e) => setNewPhilName(e.target.value)}
                      />
                      <input
                        className="field-input"
                        placeholder="Mechanism (how it derives names)"
                        value={newPhilMech}
                        onChange={(e) => setNewPhilMech(e.target.value)}
                      />
                      <button className="pill-btn" type="submit">
                        Add Philosophy
                      </button>
                    </form>
                  </div>

                  {philosophies.map((p) => (
                    <div key={p.id} className="card">
                      <div className="card-head">
                        <span className="card-title">
                          #{p.rank} {p.name}
                        </span>
                        <span className={`badge ${scoreTone(p.effectivenessScore)}`}>
                          {p.effectivenessScore}
                        </span>
                      </div>
                      <div className="meta-line">{p.mechanism}</div>
                      <div className="pill-list" style={{ marginTop: 8 }}>
                        <button className="pill-btn" onClick={() => handleVotePhilosophy(p.id, 'upvote')}>
                          +1
                        </button>
                        <button className="pill-btn" onClick={() => handleVotePhilosophy(p.id, 'downvote')}>
                          -1
                        </button>
                        <span className="meta-line" style={{ marginLeft: 4 }}>
                          {p.usageStats?.shortlistedCount || 0} liked · {p.usageStats?.rejectedCount || 0} rejected
                        </span>
                      </div>
                    </div>
                  ))}
                </>
              )}
            </div>
          </aside>
        )}
      </div>

      {/* Model Settings Sheet */}
      {settingsOpen && (
        <div className="sheet-backdrop" onClick={() => setSettingsOpen(false)}>
          <div className="sheet-panel" onClick={(e) => e.stopPropagation()}>
            <div className="card-head" style={{ marginBottom: 14 }}>
              <span className="card-title">Model &amp; Workspace</span>
              <button className="pill-btn" onClick={() => setSettingsOpen(false)}>
                Done
              </button>
            </div>
            <div className="form-stack">
              <label className="form-label">
                Provider
                <select
                  className="field-select"
                  value={modelConfig.provider}
                  onChange={(e) => {
                    const p = e.target.value;
                    const def = PROVIDER_DEFAULTS[p] || PROVIDER_DEFAULTS.ollama;
                    setModelConfig((prev) => ({
                      ...prev,
                      provider: p,
                      model: def.model,
                      baseURL: def.baseURL,
                    }));
                  }}
                >
                  {Object.entries(PROVIDER_DEFAULTS).map(([k, v]) => (
                    <option key={k} value={k}>
                      {v.label}
                    </option>
                  ))}
                </select>
              </label>
              <label className="form-label">
                Model ID
                <input
                  className="field-input"
                  value={modelConfig.model}
                  onChange={(e) => setModelConfig((prev) => ({ ...prev, model: e.target.value }))}
                />
              </label>
              <label className="form-label">
                API Key (browser-only, blank for Ollama)
                <input
                  className="field-input"
                  type="password"
                  value={modelConfig.apiKey}
                  onChange={(e) => setModelConfig((prev) => ({ ...prev, apiKey: e.target.value }))}
                />
              </label>
              <label className="form-label">
                Base URL (optional)
                <input
                  className="field-input"
                  value={modelConfig.baseURL}
                  onChange={(e) => setModelConfig((prev) => ({ ...prev, baseURL: e.target.value }))}
                />
              </label>
              <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 13 }}>
                <input
                  type="checkbox"
                  checked={modelConfig.liveLookup}
                  onChange={(e) =>
                    setModelConfig((prev) => ({ ...prev, liveLookup: e.target.checked }))
                  }
                />
                Live RDAP, YC/HN &amp; ecosystem lookups
              </label>
              <button className="pill-btn" onClick={handleReset}>
                Start New Project
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Brand Charter Export Sheet */}
      {charterOpen && (
        <div className="sheet-backdrop" onClick={() => setCharterOpen(false)}>
          <div className="sheet-panel" onClick={(e) => e.stopPropagation()}>
            <div className="card-head" style={{ marginBottom: 12 }}>
              <span className="card-title">Step-1 Brand Charter</span>
              <button className="pill-btn" onClick={() => setCharterOpen(false)}>
                Close
              </button>
            </div>
            <pre className="pre-box">{charter?.markdown || 'No charter data yet.'}</pre>
            <div className="pill-list" style={{ marginTop: 12 }}>
              <button
                className="pill-btn active"
                onClick={() => navigator.clipboard.writeText(charter?.markdown || '')}
              >
                Copy Markdown
              </button>
              <button
                className="pill-btn"
                onClick={() =>
                  navigator.clipboard.writeText(JSON.stringify(charter?.charter || {}, null, 2))
                }
              >
                Copy JSON
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

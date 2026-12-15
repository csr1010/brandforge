const PROJECT_ID = 'default';
const STORAGE_KEY = 'brandforge.modelConfig.v1';

const PROVIDER_DEFAULTS = {
  ollama: { model: 'llama3.1:8b', baseURL: 'http://localhost:11434/v1', needsKey: false },
  openai: { model: 'gpt-4o-mini', baseURL: '', needsKey: true },
  anthropic: { model: 'claude-3-7-sonnet-latest', baseURL: '', needsKey: true },
  google: { model: 'gemini-2.5-flash', baseURL: '', needsKey: true },
  openrouter: { model: 'google/gemini-2.5-flash', baseURL: 'https://openrouter.ai/api/v1', needsKey: true },
  custom: { model: 'gpt-4o-mini', baseURL: 'http://localhost:8000/v1', needsKey: false },
};

const state = {
  messages: [],
  blackboard: null,
  memorySummary: null,
  charter: null,
};

const els = {
  providerSelect: document.getElementById('providerSelect'),
  modelInput: document.getElementById('modelInput'),
  apiKeyInput: document.getElementById('apiKeyInput'),
  baseUrlInput: document.getElementById('baseUrlInput'),
  liveLookupCheck: document.getElementById('liveLookupCheck'),
  nextStrategyText: document.getElementById('nextStrategyText'),
  gapsList: document.getElementById('gapsList'),
  memShortlisted: document.getElementById('memShortlisted'),
  memRejected: document.getElementById('memRejected'),
  memPrefs: document.getElementById('memPrefs'),
  chatMessages: document.getElementById('chatMessages'),
  chatForm: document.getElementById('chatForm'),
  chatInput: document.getElementById('chatInput'),
  sendBtn: document.getElementById('sendBtn'),
  candidatesContainer: document.getElementById('candidatesContainer'),
  philosophyContainer: document.getElementById('philosophyContainer'),
  skillsContainer: document.getElementById('skillsContainer'),
  addPhilosophyForm: document.getElementById('addPhilosophyForm'),
  philNameInput: document.getElementById('philNameInput'),
  philMechInput: document.getElementById('philMechInput'),
  philMetricsInput: document.getElementById('philMetricsInput'),
  philExamplesInput: document.getElementById('philExamplesInput'),
  personasContainer: document.getElementById('personasContainer'),
  quickVerifyForm: document.getElementById('quickVerifyForm'),
  quickNamesInput: document.getElementById('quickNamesInput'),
  quickRegionsInput: document.getElementById('quickRegionsInput'),
  quickTldsInput: document.getElementById('quickTldsInput'),
  quickVerifyBtn: document.getElementById('quickVerifyBtn'),
  exportCharterBtn: document.getElementById('exportCharterBtn'),
  resetProjectBtn: document.getElementById('resetProjectBtn'),
  charterModal: document.getElementById('charterModal'),
  charterContent: document.getElementById('charterContent'),
  closeCharterBtn: document.getElementById('closeCharterBtn'),
  copyCharterBtn: document.getElementById('copyCharterBtn'),
  copyCharterJsonBtn: document.getElementById('copyCharterJsonBtn'),
};

function loadModelConfig() {
  try {
    const saved = JSON.parse(localStorage.getItem(STORAGE_KEY) || '{}');
    if (saved.provider) els.providerSelect.value = saved.provider;
    const def = PROVIDER_DEFAULTS[els.providerSelect.value] || PROVIDER_DEFAULTS.ollama;
    els.modelInput.value = saved.model || def.model;
    els.apiKeyInput.value = saved.apiKey || '';
    els.baseUrlInput.value = saved.baseURL ?? def.baseURL;
  } catch {
    els.modelInput.value = PROVIDER_DEFAULTS.ollama.model;
    els.baseUrlInput.value = PROVIDER_DEFAULTS.ollama.baseURL;
  }
}

function saveModelConfig() {
  const cfg = getModelConfig();
  localStorage.setItem(STORAGE_KEY, JSON.stringify(cfg));
}

function getModelConfig() {
  return {
    provider: els.providerSelect.value,
    model: els.modelInput.value.trim(),
    apiKey: els.apiKeyInput.value.trim(),
    baseURL: els.baseUrlInput.value.trim(),
  };
}

els.providerSelect.addEventListener('change', () => {
  const def = PROVIDER_DEFAULTS[els.providerSelect.value] || PROVIDER_DEFAULTS.ollama;
  els.modelInput.value = def.model;
  els.baseUrlInput.value = def.baseURL;
  saveModelConfig();
});
[els.modelInput, els.apiKeyInput, els.baseUrlInput].forEach((el) =>
  el.addEventListener('input', saveModelConfig)
);

// Tabs
document.querySelectorAll('.tab').forEach((btn) => {
  btn.addEventListener('click', () => {
    document.querySelectorAll('.tab').forEach((b) => b.classList.remove('active'));
    document.querySelectorAll('.tab-pane').forEach((p) => p.classList.remove('active'));
    btn.classList.add('active');
    document.getElementById(`tab-${btn.dataset.tab}`).classList.add('active');
  });
});

// Quick starter chips
document.querySelectorAll('.chip[data-prompt]').forEach((chip) => {
  chip.addEventListener('click', () => {
    els.chatInput.value = chip.dataset.prompt;
    els.chatInput.focus();
  });
});

function esc(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function scoreTone(score) {
  if (score >= 78) return 'pill-good';
  if (score >= 58) return 'pill-warn';
  return 'pill-bad';
}

function renderBlackboard(bb) {
  if (!bb) return;
  state.blackboard = bb;

  // Epistemic Gaps
  els.nextStrategyText.textContent = bb.epistemic?.nextStrategy || 'Analyzing gaps...';
  const gaps = bb.epistemic?.activeGaps || [];
  els.gapsList.innerHTML = gaps.length
    ? gaps.map((g) => `<li>${esc(g)}</li>`).join('')
    : '<li class="muted">No blocking epistemic gaps remaining.</li>';

  // Candidates
  const candidates = bb.candidates || [];
  if (candidates.length === 0) {
    els.candidatesContainer.innerHTML =
      '<div class="empty-state">No verified candidates yet. Chat with BrandForge or use Quick Verifier.</div>';
  } else {
    els.candidatesContainer.innerHTML = candidates
      .map((c) => {
        const domainPills = (c.domains?.results || [])
          .map((d) => {
            const cls =
              d.status === 'available' ? 'pill-good' : d.status === 'registered' ? 'pill-bad' : 'pill-warn';
            return `<span class="pill ${cls}">.${esc(d.tld)} (${esc(d.status)})</span>`;
          })
          .join('');

        const conflicts = c.conflicts?.famousBrandCollisions || [];
        const slang = c.conflicts?.culturalRisk?.findings || [];
        const alerts = [
          ...conflicts.map((m) => `${m.existingBrand} (${m.reason})`),
          ...slang.map((s) => `Slang [${s.regions.join(',')}]: "${s.term}" — ${s.reason}`),
        ];

        const b = c.breakdown || {};
        return `
          <div class="candidate-card">
            <div class="candidate-top">
              <div>
                <div class="candidate-name">${esc(c.name)}</div>
                <div class="muted">${esc(c.territory || c.verdict || '')}</div>
              </div>
              <span class="score-badge ${scoreTone(c.totalScore)}">${c.totalScore}/100</span>
            </div>
            ${c.rationale ? `<p style="margin:8px 0 0;font-size:12px;">${esc(c.rationale)}</p>` : ''}
            <div class="domain-row">${domainPills}</div>
            ${
              alerts.length
                ? `<ul class="compact-list" style="color:var(--warn)">${alerts
                    .map((a) => `<li>${esc(a)}</li>`)
                    .join('')}</ul>`
                : `<div class="muted" style="font-size:12px;margin-top:6px;">No famous-brand phonetic or regional slang alerts.</div>`
            }
            <div class="metrics-bars">
              ${metricBar('Conflict Safety', b.conflictSafety)}
              ${metricBar('Domain Score', b.domainAvailability)}
              ${metricBar('Radio Test', b.radioTest)}
              ${metricBar('Differentiation', b.differentiation)}
            </div>
            <div class="card-actions">
              <button class="btn btn-secondary" data-decision="shortlisted" data-name="${esc(c.name)}">Shortlist</button>
              <button class="btn btn-ghost" data-decision="rejected" data-name="${esc(c.name)}">Reject</button>
            </div>
          </div>
        `;
      })
      .join('');

    els.candidatesContainer.querySelectorAll('button[data-decision]').forEach((btn) => {
      btn.addEventListener('click', () => recordDecision(btn.dataset.name, btn.dataset.decision));
    });
  }

  // Philosophy & Visual Seed
  const bp = bb.blueprint || {};
  const fields = [
    ['Business Summary', bp.businessSummary],
    ['Underlying Intention ("Why")', bp.underlyingIntention],
    ['Customer Outcome', bp.customerOutcome],
    ['North-Star Metrics', (bp.northStarMetrics || []).join(', ')],
    ['Target Audience', bp.targetAudience],
    ['Category Wedge', bp.categoryWedge],
    ['Philosophy Statement', bp.philosophyStatement],
    ['Brand Archetype & Tone', [bp.brandArchetype, ...(bp.toneAndVoice || [])].filter(Boolean).join(' • ')],
    ['Semantic Territories', (bp.semanticTerritories || []).join(' | ')],
    [
      'Reverse-Engineered Formulas',
      (bp.reverseEngineeredPatterns || [])
        .map((p) => `${p.formulaName}: ${p.blueprint}`)
        .join(' | '),
    ],
    [
      'Category Benchmarks Discovered',
      (bp.discoveredBenchmarks || []).map((b) => `${b.name} (${b.source})`).join(', '),
    ],
    ['Target Regions', (bp.targetRegions || []).join(', ')],
    [
      'Extensible Visual Seed (Stage 2)',
      [
        bp.visualSeed?.colorDirection,
        bp.visualSeed?.typographyFeel,
        (bp.visualSeed?.moodKeywords || []).join(', '),
      ]
        .filter(Boolean)
        .join(' — '),
    ],
  ];

  els.philosophyContainer.innerHTML = fields
    .map(
      ([label, val]) => `
      <div class="bp-field">
        <div class="bp-field-label">${esc(label)}</div>
        <div>${val ? esc(val) : '<span class="muted">Not captured yet</span>'}</div>
      </div>
    `
    )
    .join('');

  // Personas
  const personas = bb.personaPanel || [];
  if (personas.length === 0 && !candidates.some((c) => c.personaSummary)) {
    els.personasContainer.innerHTML =
      '<div class="empty-state">No persona focus group run yet. Ask the strategist to blind-test your top names!</div>';
  } else {
    const personaCards = personas
      .map(
        (p) => `
      <div class="candidate-card">
        <div class="candidate-top">
          <strong>${esc(p.name)}</strong>
          <span class="pill pill-subtle">${esc(p.region)} • Skepticism: ${esc(p.skepticismLevel)}</span>
        </div>
        <div class="muted" style="font-size:12px;">${esc(p.role)}</div>
        <p style="margin:6px 0 0;font-size:12px;">${esc(p.mentalModel)}</p>
      </div>
    `
      )
      .join('');

    const reactionCards = candidates
      .filter((c) => c.personaSummary?.reactions?.length)
      .map(
        (c) => `
        <div class="candidate-card">
          <div class="candidate-top">
            <strong>${esc(c.name)} — Persona Reactions</strong>
            <span class="pill ${scoreTone(c.personaSummary.averageResonance)}">Avg ${
          c.personaSummary.averageResonance
        }/100</span>
          </div>
          <ul class="compact-list">
            ${c.personaSummary.reactions
              .map(
                (r) =>
                  `<li><strong>${esc(r.personaName)} (${r.resonanceScore}/100):</strong> ${esc(
                    r.firstImpression
                  )} — <em>Guessed:</em> "${esc(r.guessedBusinessMeaning)}" (${esc(
                    r.keyObjectionOrPraise
                  )})</li>`
              )
              .join('')}
          </ul>
        </div>
      `
      )
      .join('');

    els.personasContainer.innerHTML = personaCards + reactionCards;
  }
}

function metricBar(label, val = 0) {
  return `
    <div>
      <div style="display:flex;justify-content:space-between;">
        <span class="muted">${esc(label)}</span>
        <span>${val ?? 0}</span>
      </div>
      <div class="bar-wrap"><div class="bar-fill" style="width:${Math.max(0, Math.min(100, val ?? 0))}%"></div></div>
    </div>
  `;
}

function renderMemory(summary) {
  if (!summary) return;
  state.memorySummary = summary;
  els.memShortlisted.innerHTML = summary.shortlistedNames?.length
    ? summary.shortlistedNames.map((n) => `<span class="pill pill-good">${esc(n)}</span>`).join('')
    : '<span class="muted">None yet</span>';
  els.memRejected.innerHTML = summary.rejectedNames?.length
    ? summary.rejectedNames.map((n) => `<span class="pill pill-bad">${esc(n)}</span>`).join('')
    : '<span class="muted">None yet</span>';
  els.memPrefs.innerHTML = summary.preferences?.length
    ? summary.preferences.map((p) => `<li>${esc(p)}</li>`).join('')
    : '<li class="muted">Learns your taste automatically as you react.</li>';
  const ragStatsEl = document.getElementById('ragStatsBadge');
  if (ragStatsEl && summary.ragMemoryStats) {
    ragStatsEl.textContent = `${summary.ragMemoryStats.totalRagMemories} RAG • ${summary.ragMemoryStats.cachedResearchEntries} cached`;
  }
}

async function refreshProject() {
  const [projRes, philRes] = await Promise.all([
    fetch(`/api/projects/${PROJECT_ID}`),
    fetch('/api/philosophies'),
  ]);
  const data = await projRes.json();
  const philData = await philRes.json();
  renderBlackboard(data.project?.blackboard);
  renderMemory(data.memorySummary);
  renderPhilosophies(philData.philosophies || []);
  state.charter = data.charter;
}

function renderPhilosophies(philosophies) {
  if (!els.skillsContainer) return;
  els.skillsContainer.innerHTML = philosophies
    .map((p) => {
      const stats = p.usageStats || {};
      return `
        <div class="candidate-card">
          <div class="candidate-top">
            <div>
              <div class="candidate-name">#${p.rank} ${esc(p.name)}</div>
              <div class="muted" style="font-size:11px;">${esc(p.source)} • Selected ${stats.timesSelected || 0}x • Shortlisted ${stats.shortlistedCount || 0} • Rejected ${stats.rejectedCount || 0}</div>
            </div>
            <span class="score-badge ${scoreTone(p.effectivenessScore)}">${p.effectivenessScore}</span>
          </div>
          <p style="margin:6px 0 0;font-size:12px;">${esc(p.mechanism)}</p>
          ${
            p.examples?.length
              ? `<div class="muted" style="font-size:11px;margin-top:4px;">Examples: ${esc(p.examples.join(', '))}</div>`
              : ''
          }
          <div class="card-actions">
            <button class="btn btn-secondary" data-phil-vote="upvote" data-phil-id="${esc(p.id)}">+1 Boost</button>
            <button class="btn btn-ghost" data-phil-vote="downvote" data-phil-id="${esc(p.id)}">-1 Penalize</button>
          </div>
        </div>
      `;
    })
    .join('');

  els.skillsContainer.querySelectorAll('button[data-phil-vote]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const res = await fetch(`/api/philosophies/${encodeURIComponent(btn.dataset.philId)}/vote`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ event: btn.dataset.philVote }),
      });
      const data = await res.json();
      if (data.philosophies) renderPhilosophies(data.philosophies);
    });
  });
}

els.addPhilosophyForm?.addEventListener('submit', async (e) => {
  e.preventDefault();
  const name = els.philNameInput.value.trim();
  const mechanism = els.philMechInput.value.trim();
  if (!name || !mechanism) return;
  const bestForMetrics = els.philMetricsInput.value.split(',').map((s) => s.trim()).filter(Boolean);
  const examples = els.philExamplesInput.value.split(',').map((s) => s.trim()).filter(Boolean);
  const res = await fetch('/api/philosophies', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name, mechanism, bestForMetrics, examples }),
  });
  const data = await res.json();
  if (data.philosophies) {
    renderPhilosophies(data.philosophies);
    els.addPhilosophyForm.reset();
  }
});

async function recordDecision(name, status) {
  const feedback =
    status === 'rejected'
      ? window.prompt(`Optional: Why reject "${name}"? (Helps BrandForge learn your taste)`, '') || ''
      : '';
  const res = await fetch(`/api/projects/${PROJECT_ID}/decision`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name, status, feedback }),
  });
  const data = await res.json();
  if (data.memorySummary) renderMemory(data.memorySummary);
  const philRes = await fetch('/api/philosophies');
  const philData = await philRes.json();
  if (philData.philosophies) renderPhilosophies(philData.philosophies);
}

function appendMessageElement(role, initialText = '') {
  const wrap = document.createElement('div');
  wrap.className = `msg ${role === 'user' ? 'msg-user' : 'msg-assistant'}`;

  const meta = document.createElement('div');
  meta.className = 'msg-meta';
  meta.textContent = role === 'user' ? 'Founder' : 'BrandForge Cognitive Strategist';
  wrap.appendChild(meta);

  const trace = document.createElement('div');
  trace.className = 'tool-trace';
  wrap.appendChild(trace);

  const body = document.createElement('div');
  body.className = 'msg-body';
  body.textContent = initialText;
  wrap.appendChild(body);

  els.chatMessages.appendChild(wrap);
  els.chatMessages.scrollTop = els.chatMessages.scrollHeight;
  return { wrap, trace, body };
}

els.chatForm.addEventListener('submit', async (e) => {
  e.preventDefault();
  const prompt = els.chatInput.value.trim();
  if (!prompt) return;

  els.chatInput.value = '';
  els.sendBtn.disabled = true;

  appendMessageElement('user', prompt);
  state.messages.push({ role: 'user', content: prompt });

  const assistantUi = appendMessageElement('assistant', '');
  let fullText = '';

  try {
    const res = await fetch('/api/chat', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        projectId: PROJECT_ID,
        messages: state.messages,
        modelConfig: getModelConfig(),
        liveLookup: els.liveLookupCheck.checked,
      }),
    });

    if (!res.ok) {
      const errData = await res.json().catch(() => ({}));
      assistantUi.body.textContent = `Configuration / Provider Error: ${errData.error || res.statusText}`;
      els.sendBtn.disabled = false;
      return;
    }

    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';

    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const blocks = buffer.split('\n\n');
      buffer = blocks.pop() || '';

      for (const block of blocks) {
        const lines = block.split('\n');
        const eventLine = lines.find((l) => l.startsWith('event: '));
        const dataLine = lines.find((l) => l.startsWith('data: '));
        if (!eventLine || !dataLine) continue;

        const event = eventLine.slice(7).trim();
        const data = JSON.parse(dataLine.slice(6));

        if (event === 'text-delta') {
          fullText += data.textDelta;
          assistantUi.body.textContent = fullText;
          els.chatMessages.scrollTop = els.chatMessages.scrollHeight;
        } else if (event === 'tool-call') {
          const chip = document.createElement('span');
          chip.className = 'tool-chip';
          chip.textContent = `⚙ ${data.toolName}`;
          assistantUi.trace.appendChild(chip);
        } else if (event === 'blackboard') {
          renderBlackboard(data);
        } else if (event === 'memory') {
          renderMemory(data);
        } else if (event === 'error') {
          assistantUi.body.textContent += `\n[Error: ${data.message}]`;
        }
      }
    }

    if (fullText) {
      state.messages.push({ role: 'assistant', content: fullText });
    }
  } catch (err) {
    assistantUi.body.textContent = `Request failed: ${err.message}`;
  } finally {
    els.sendBtn.disabled = false;
  }
});

// Quick Verifier form (no LLM needed)
els.quickVerifyForm.addEventListener('submit', async (e) => {
  e.preventDefault();
  const names = els.quickNamesInput.value
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  const targetRegions = els.quickRegionsInput.value
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  const tlds = els.quickTldsInput.value
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);

  if (!names.length) return;
  els.quickVerifyBtn.disabled = true;
  els.quickVerifyBtn.textContent = 'Checking RDAP & Conflicts...';

  try {
    await fetch('/api/tools/verify', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        projectId: PROJECT_ID,
        names,
        targetRegions,
        tlds,
        liveLookup: els.liveLookupCheck.checked,
      }),
    });
    await refreshProject();
    document.querySelector('.tab[data-tab="candidates"]').click();
  } finally {
    els.quickVerifyBtn.disabled = false;
    els.quickVerifyBtn.textContent = 'Verify & Score';
  }
});

// Charter export modal
els.exportCharterBtn.addEventListener('click', async () => {
  await refreshProject();
  els.charterContent.textContent = state.charter?.markdown || 'No charter data yet.';
  els.charterModal.showModal();
});

els.closeCharterBtn.addEventListener('click', () => els.charterModal.close());
els.copyCharterBtn.addEventListener('click', () => {
  navigator.clipboard.writeText(state.charter?.markdown || '');
});
els.copyCharterJsonBtn.addEventListener('click', () => {
  navigator.clipboard.writeText(JSON.stringify(state.charter?.charter || {}, null, 2));
});

els.resetProjectBtn.addEventListener('click', async () => {
  await fetch(`/api/projects/${PROJECT_ID}/reset`, { method: 'POST' });
  state.messages = [];
  await refreshProject();
});

loadModelConfig();
refreshProject();

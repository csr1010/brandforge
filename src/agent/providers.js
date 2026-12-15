import { createOpenAI } from '@ai-sdk/openai';
import { createAnthropic } from '@ai-sdk/anthropic';
import { createGoogleGenerativeAI } from '@ai-sdk/google';
import { createOpenAICompatible } from '@ai-sdk/openai-compatible';

export const PROVIDER_CATALOG = {
  openai: {
    label: 'OpenAI',
    defaultModel: 'gpt-4o-mini',
    suggestedModels: ['gpt-4o-mini', 'gpt-4o', 'o3-mini'],
    requiresKey: true,
    envKey: 'OPENAI_API_KEY',
  },
  anthropic: {
    label: 'Anthropic Claude',
    defaultModel: 'claude-3-7-sonnet-latest',
    suggestedModels: ['claude-3-7-sonnet-latest', 'claude-3-5-haiku-latest'],
    requiresKey: true,
    envKey: 'ANTHROPIC_API_KEY',
  },
  google: {
    label: 'Google Gemini',
    defaultModel: 'gemini-2.5-flash',
    suggestedModels: ['gemini-2.5-flash', 'gemini-2.5-pro'],
    requiresKey: true,
    envKey: 'GOOGLE_GENERATIVE_AI_API_KEY',
  },
  ollama: {
    label: 'Ollama (Free Local Models)',
    defaultModel: 'llama3.1:8b',
    suggestedModels: ['llama3.1:8b', 'qwen2.5:14b', 'mistral:7b', 'gemma3:12b'],
    defaultBaseURL: 'http://localhost:11434/v1',
    requiresKey: false,
    envKey: 'OLLAMA_BASE_URL',
  },
  openrouter: {
    label: 'OpenRouter',
    defaultModel: 'google/gemini-2.5-flash',
    suggestedModels: ['google/gemini-2.5-flash', 'anthropic/claude-3.7-sonnet', 'meta-llama/llama-3.3-70b-instruct:free'],
    defaultBaseURL: 'https://openrouter.ai/api/v1',
    requiresKey: true,
    envKey: 'OPENROUTER_API_KEY',
  },
  custom: {
    label: 'Custom OpenAI-Compatible',
    defaultModel: 'gpt-4o-mini',
    suggestedModels: [],
    requiresKey: false,
    envKey: 'CUSTOM_OPENAI_API_KEY',
  },
};

/**
 * Resolve a Vercel AI SDK LanguageModel instance from explicit config or environment variables.
 * Never persists user-supplied API keys to disk.
 *
 * @param {{
 *   provider?: string,
 *   model?: string,
 *   apiKey?: string,
 *   baseURL?: string
 * }} [config]
 */
export function resolveLanguageModel(config = {}) {
  const providerName = (
    config.provider ||
    process.env.BRANDFORGE_PROVIDER ||
    inferProviderFromEnv() ||
    'ollama'
  ).toLowerCase();

  const meta = PROVIDER_CATALOG[providerName];
  if (!meta) {
    throw new Error(
      `Unsupported provider "${providerName}". Supported: ${Object.keys(PROVIDER_CATALOG).join(', ')}`
    );
  }

  const modelId = config.model || process.env.BRANDFORGE_MODEL || meta.defaultModel;
  const apiKey = config.apiKey || process.env[meta.envKey] || '';
  const baseURL = config.baseURL || process.env.BRANDFORGE_BASE_URL || meta.defaultBaseURL || '';

  if (meta.requiresKey && !apiKey) {
    throw new Error(
      `Missing API key for provider "${meta.label}". Provide an API key in the Web Studio settings or set ${meta.envKey} in .env (or switch to free local Ollama).`
    );
  }

  switch (providerName) {
    case 'openai': {
      const openai = createOpenAI({ apiKey, ...(baseURL ? { baseURL } : {}) });
      return { model: openai(modelId), provider: providerName, modelId };
    }
    case 'anthropic': {
      const anthropic = createAnthropic({ apiKey, ...(baseURL ? { baseURL } : {}) });
      return { model: anthropic(modelId), provider: providerName, modelId };
    }
    case 'google': {
      const google = createGoogleGenerativeAI({ apiKey, ...(baseURL ? { baseURL } : {}) });
      return { model: google(modelId), provider: providerName, modelId };
    }
    case 'ollama':
    case 'openrouter':
    case 'custom': {
      const url = baseURL || (providerName === 'ollama' ? 'http://localhost:11434/v1' : '');
      if (!url) {
        throw new Error(`Provider "${providerName}" requires a baseURL (e.g., http://localhost:11434/v1).`);
      }
      const compat = createOpenAICompatible({
        name: providerName,
        baseURL: url,
        apiKey: apiKey || 'ollama',
      });
      return { model: compat(modelId), provider: providerName, modelId };
    }
    default:
      throw new Error(`Unhandled provider: ${providerName}`);
  }
}

function inferProviderFromEnv() {
  if (process.env.OPENAI_API_KEY) return 'openai';
  if (process.env.ANTHROPIC_API_KEY) return 'anthropic';
  if (process.env.GOOGLE_GENERATIVE_AI_API_KEY) return 'google';
  if (process.env.OPENROUTER_API_KEY) return 'openrouter';
  if (process.env.OLLAMA_BASE_URL) return 'ollama';
  return null;
}

/**
 * Inspect which providers have server-side env defaults configured (without exposing secrets).
 */
export function getProviderEnvironmentSummary() {
  return Object.entries(PROVIDER_CATALOG).map(([id, meta]) => ({
    id,
    label: meta.label,
    defaultModel: meta.defaultModel,
    suggestedModels: meta.suggestedModels,
    requiresKey: meta.requiresKey,
    defaultBaseURL: meta.defaultBaseURL || '',
    envConfigured: Boolean(process.env[meta.envKey]),
  }));
}

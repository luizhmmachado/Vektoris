import type { ProviderCapabilities, ProviderKind } from '../types.js';

export type PresetTier = 1 | 2 | 3;
export type PresetTransport = 'openai-compatible' | 'cli' | 'custom';

export interface ProviderFreeTierInfo {
  available: boolean;
  notes: string;
  requiresCard: boolean;
}

export interface ProviderCliInfo {
  command: string;
  loginArgs: readonly string[];
  runArgs: readonly string[];
}

export interface ProviderPreset {
  id: string;
  displayName: string;
  kind: ProviderKind;
  tier: PresetTier;
  transport: PresetTransport;
  baseUrl?: string;
  defaultModel: string;
  envVars: readonly string[];
  requiresApiKey: boolean;
  requiresAccountId?: boolean;
  capabilities: ProviderCapabilities;
  freeTier: ProviderFreeTierInfo;
  docsUrl: string;
  extraHeaders?: Record<string, string>;
  authHeader?: string;
  authPrefix?: string;
  models?: readonly string[];
  cli?: ProviderCliInfo;
  customType?: 'openai-compatible' | 'anthropic' | 'ollama';
}

const OPENAI_COMPATIBLE_FREE_CAPS: ProviderCapabilities = {
  streaming: true,
  tools: true,
  structuredOutputs: true,
  jsonMode: true,
};

const CLI_CAPS: ProviderCapabilities = {
  streaming: true,
  tools: true,
  structuredOutputs: false,
  jsonMode: true,
};

/**
 * Tier 1 — meta-routers and aggregators. These give the widest model coverage with a
 * single credential, so they lead the default fallback chain.
 */
export const TIER_1_PRESETS: readonly ProviderPreset[] = [
  {
    id: 'openrouter',
    displayName: 'OpenRouter Free Router',
    kind: 'cloud',
    tier: 1,
    transport: 'openai-compatible',
    baseUrl: 'https://openrouter.ai/api/v1',
    defaultModel: 'openrouter/free',
    envVars: ['OPENROUTER_API_KEY'],
    requiresApiKey: true,
    capabilities: OPENAI_COMPATIBLE_FREE_CAPS,
    freeTier: {
      available: true,
      notes:
        'Zero-cost models plus auto-router. Free models are discovered from /models where pricing.prompt is "0".',
      requiresCard: false,
    },
    models: ['openrouter/free'],
    docsUrl: 'https://openrouter.ai/docs',
    extraHeaders: {
      'HTTP-Referer': 'https://vektoris.local',
      'X-Title': 'Vektoris',
    },
  },
  {
    id: 'freeai',
    displayName: 'FreeAI Router',
    kind: 'cloud',
    tier: 1,
    transport: 'openai-compatible',
    baseUrl: 'https://www.freeai.com/api/v1',
    defaultModel: 'auto/coding:free',
    envVars: ['FREEAI_API_KEY'],
    requiresApiKey: true,
    capabilities: OPENAI_COMPATIBLE_FREE_CAPS,
    freeTier: {
      available: true,
      notes:
        'Rotas automáticas gratuitas para código, chat e raciocínio, sem cartão. Use o token criado em Settings → API ou conecte pelo navegador em Credenciais.',
      requiresCard: false,
    },
    models: ['auto/coding:free', 'auto/chat:free', 'auto/reasoning:free'],
    docsUrl: 'https://www.freeai.com/docs',
  },
  {
    id: 'github-models',
    displayName: 'GitHub Models',
    kind: 'cloud',
    tier: 1,
    transport: 'openai-compatible',
    baseUrl: 'https://models.inference.ai.azure.com',
    defaultModel: 'gpt-4o-mini',
    envVars: ['GITHUB_MODELS_TOKEN', 'GITHUB_TOKEN'],
    requiresApiKey: true,
    capabilities: OPENAI_COMPATIBLE_FREE_CAPS,
    freeTier: {
      available: true,
      notes: 'Free prototyping tier authenticated with a GitHub PAT that has models:read.',
      requiresCard: false,
    },
    models: ['gpt-4o-mini', 'gpt-4o', 'o4-mini', 'Llama-3.3-70B-Instruct', 'DeepSeek-V3-0324'],
    docsUrl: 'https://docs.github.com/en/github-models',
  },
  {
    id: 'huggingface',
    displayName: 'Hugging Face Serverless Inference',
    kind: 'cloud',
    tier: 1,
    transport: 'openai-compatible',
    baseUrl: 'https://router.huggingface.co/v1',
    defaultModel: 'Qwen/Qwen2.5-Coder-32B-Instruct',
    envVars: ['HF_TOKEN', 'HUGGINGFACE_API_KEY'],
    requiresApiKey: true,
    capabilities: OPENAI_COMPATIBLE_FREE_CAPS,
    freeTier: {
      available: true,
      notes: 'Free monthly serverless inference credits across open coding models.',
      requiresCard: false,
    },
    models: [
      'Qwen/Qwen2.5-Coder-32B-Instruct',
      'Qwen/Qwen3-32B',
      'meta-llama/Llama-3.3-70B-Instruct',
      'deepseek-ai/DeepSeek-V3',
    ],
    docsUrl: 'https://huggingface.co/docs/inference-providers',
  },
];

/**
 * Tier 2 — high-speed / high-quota free inference APIs.
 */
export const TIER_2_PRESETS: readonly ProviderPreset[] = [
  {
    id: 'deepai',
    displayName: 'DeepAI Code',
    kind: 'cloud',
    tier: 2,
    transport: 'openai-compatible',
    baseUrl: 'https://api.deepai.org/deepai_code',
    defaultModel: 'glm-5.3-flash',
    envVars: ['DEEPAI_API_KEY', 'DEEPAI_CODE_API_KEY'],
    requiresApiKey: true,
    capabilities: OPENAI_COMPATIBLE_FREE_CAPS,
    freeTier: {
      available: true,
      notes:
        'Conta DeepAI Code com modelos gratuitos (Claude Haiku, DeepSeek, GLM, Qwen e outros) e modelos pagos na mesma chave.',
      requiresCard: false,
    },
    docsUrl: 'https://deepai.org/docs',
    authHeader: 'Api-Key',
    authPrefix: '',
    models: [
      'glm-5.3-flash',
      'claude-haiku-5-5',
      'deepai-cyber',
      'deepseek-v4.1-flash',
      'glyph-cluster',
      'gpt-6-luna',
      'mimo-2.6-pro',
      'minimax-m3.1-flash',
      'muse-ember',
      'qwen-3.8-flash',
      'claude-opus-5-5',
    ],
  },
  {
    id: 'google-ai-studio',
    displayName: 'Google AI Studio (Gemini)',
    kind: 'cloud',
    tier: 2,
    transport: 'openai-compatible',
    baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai',
    defaultModel: 'gemini-3.5-flash',
    envVars: ['GEMINI_API_KEY', 'GOOGLE_AI_STUDIO_API_KEY', 'GOOGLE_API_KEY'],
    requiresApiKey: true,
    capabilities: OPENAI_COMPATIBLE_FREE_CAPS,
    freeTier: {
      available: true,
      notes: 'Generous free tier (up to 1,500 requests/day, large context) without a credit card.',
      requiresCard: false,
    },
    models: ['gemini-3.5-flash', 'gemini-2.5-flash-lite', 'gemini-2.5-pro'],
    docsUrl: 'https://ai.google.dev/gemini-api/docs/openai',
  },
  {
    id: 'cerebras',
    displayName: 'Cerebras Inference',
    kind: 'cloud',
    tier: 2,
    transport: 'openai-compatible',
    baseUrl: 'https://api.cerebras.ai/v1',
    defaultModel: 'gpt-oss-120b',
    envVars: ['CEREBRAS_API_KEY'],
    requiresApiKey: true,
    capabilities: OPENAI_COMPATIBLE_FREE_CAPS,
    freeTier: {
      available: true,
      notes: 'Ultra-fast LPU inference with a free daily token allowance.',
      requiresCard: false,
    },
    models: ['gpt-oss-120b', 'qwen-3-32b', 'llama-3.3-70b'],
    docsUrl: 'https://inference-docs.cerebras.ai',
  },
  {
    id: 'groq',
    displayName: 'Groq Cloud',
    kind: 'cloud',
    tier: 2,
    transport: 'openai-compatible',
    baseUrl: 'https://api.groq.com/openai/v1',
    defaultModel: 'llama-3.3-70b-versatile',
    envVars: ['GROQ_API_KEY'],
    requiresApiKey: true,
    capabilities: OPENAI_COMPATIBLE_FREE_CAPS,
    freeTier: {
      available: true,
      notes: 'Free LPU tier with per-minute and per-day request limits.',
      requiresCard: false,
    },
    models: [
      'llama-3.3-70b-versatile',
      'llama-3.1-8b-instant',
      'openai/gpt-oss-120b',
      'qwen/qwen3-32b',
      'moonshotai/kimi-k2-instruct',
    ],
    docsUrl: 'https://console.groq.com/docs',
  },
  {
    id: 'nvidia-nim',
    displayName: 'NVIDIA NIM',
    kind: 'cloud',
    tier: 2,
    transport: 'openai-compatible',
    baseUrl: 'https://integrate.api.nvidia.com/v1',
    defaultModel: 'qwen/qwen2.5-coder-32b-instruct',
    envVars: ['NVIDIA_API_KEY', 'NVIDIA_NIM_API_KEY'],
    requiresApiKey: true,
    capabilities: OPENAI_COMPATIBLE_FREE_CAPS,
    freeTier: {
      available: true,
      notes: 'Free NVIDIA Developer Program hosted endpoints for Nemotron, Qwen and Llama.',
      requiresCard: false,
    },
    models: [
      'qwen/qwen2.5-coder-32b-instruct',
      'nvidia/llama-3.1-nemotron-ultra-253b-v1',
      'deepseek-ai/deepseek-r1',
    ],
    docsUrl: 'https://docs.nvidia.com/nim',
  },
  {
    id: 'mistral',
    displayName: 'Mistral AI — Experiment Tier',
    kind: 'cloud',
    tier: 2,
    transport: 'openai-compatible',
    baseUrl: 'https://api.mistral.ai/v1',
    defaultModel: 'codestral-latest',
    envVars: ['MISTRAL_API_KEY'],
    requiresApiKey: true,
    capabilities: OPENAI_COMPATIBLE_FREE_CAPS,
    freeTier: {
      available: true,
      notes: 'Free experiment tier for Codestral, Devstral and Mistral small models.',
      requiresCard: false,
    },
    models: ['codestral-latest', 'devstral-small-latest', 'mistral-small-latest'],
    docsUrl: 'https://docs.mistral.ai',
  },
  {
    id: 'cloudflare-workers-ai',
    displayName: 'Cloudflare Workers AI',
    kind: 'cloud',
    tier: 2,
    transport: 'openai-compatible',
    baseUrl: 'https://api.cloudflare.com/client/v4/accounts/{accountId}/ai/v1',
    defaultModel: '@cf/qwen/qwen2.5-coder-32b-instruct',
    envVars: ['CLOUDFLARE_API_TOKEN', 'CLOUDFLARE_ACCOUNT_ID'],
    requiresApiKey: true,
    requiresAccountId: true,
    capabilities: OPENAI_COMPATIBLE_FREE_CAPS,
    freeTier: {
      available: true,
      notes: 'Free daily allowance of 10,000 Neurons on edge-hosted open models.',
      requiresCard: false,
    },
    models: [
      '@cf/qwen/qwen2.5-coder-32b-instruct',
      '@cf/meta/llama-3.3-70b-instruct-fp8-fast',
      '@cf/mistralai/mistral-small-3.1-24b-instruct',
      '@cf/openai/gpt-oss-120b',
    ],
    docsUrl: 'https://developers.cloudflare.com/workers-ai',
  },
  {
    id: 'cohere',
    displayName: 'Cohere Trial API',
    kind: 'cloud',
    tier: 2,
    transport: 'openai-compatible',
    baseUrl: 'https://api.cohere.com/compatibility/v1',
    defaultModel: 'command-a-03-2025',
    envVars: ['COHERE_API_KEY', 'CO_API_KEY'],
    requiresApiKey: true,
    capabilities: OPENAI_COMPATIBLE_FREE_CAPS,
    freeTier: {
      available: true,
      notes: 'Free trial tier (rate-limited, monthly call cap) via the compatibility API.',
      requiresCard: false,
    },
    models: ['command-a-03-2025', 'command-r-plus-08-2024', 'command-r7b-12-2024'],
    docsUrl: 'https://docs.cohere.com/docs/compatibility-api',
  },
  {
    id: 'deepseek',
    displayName: 'DeepSeek Direct API',
    kind: 'cloud',
    tier: 2,
    transport: 'openai-compatible',
    baseUrl: 'https://api.deepseek.com/v1',
    defaultModel: 'deepseek-chat',
    envVars: ['DEEPSEEK_API_KEY'],
    requiresApiKey: true,
    capabilities: OPENAI_COMPATIBLE_FREE_CAPS,
    freeTier: {
      available: false,
      notes: 'Low-cost API with periodic free-credit promotions; not always zero-cost.',
      requiresCard: false,
    },
    models: ['deepseek-chat', 'deepseek-reasoner'],
    docsUrl: 'https://api-docs.deepseek.com',
  },
];

/**
 * Signup-credit pools mentioned alongside DeepSeek. They are optional extras and are
 * not counted among the curated free-tier presets.
 */
export const FREE_CREDIT_PRESETS: readonly ProviderPreset[] = [
  {
    id: 'sambanova',
    displayName: 'SambaNova Cloud (free credits)',
    kind: 'cloud',
    tier: 2,
    transport: 'openai-compatible',
    baseUrl: 'https://api.sambanova.ai/v1',
    defaultModel: 'Meta-Llama-3.3-70B-Instruct',
    envVars: ['SAMBANOVA_API_KEY'],
    requiresApiKey: true,
    capabilities: OPENAI_COMPATIBLE_FREE_CAPS,
    freeTier: {
      available: true,
      notes: 'Signup free-credit pool; availability varies by account.',
      requiresCard: false,
    },
    models: ['Meta-Llama-3.3-70B-Instruct', 'DeepSeek-R1', 'Qwen2.5-72B-Instruct'],
    docsUrl: 'https://docs.sambanova.ai',
  },
  {
    id: 'together',
    displayName: 'Together AI (free credits)',
    kind: 'cloud',
    tier: 2,
    transport: 'openai-compatible',
    baseUrl: 'https://api.together.xyz/v1',
    defaultModel: 'Qwen/Qwen2.5-Coder-32B-Instruct-Turbo',
    envVars: ['TOGETHER_API_KEY'],
    requiresApiKey: true,
    capabilities: OPENAI_COMPATIBLE_FREE_CAPS,
    freeTier: {
      available: true,
      notes: 'Signup free-credit pool; paid afterwards.',
      requiresCard: false,
    },
    models: [
      'Qwen/Qwen2.5-Coder-32B-Instruct-Turbo',
      'meta-llama/Llama-3.3-70B-Instruct-Turbo',
      'deepseek-ai/DeepSeek-V3',
    ],
    docsUrl: 'https://docs.together.ai',
  },
];

export const CLI_PRESETS: readonly ProviderPreset[] = [
  {
    id: 'opencode-cli',
    displayName: 'OpenCode CLI (Zen free tier)',
    kind: 'cli',
    tier: 3,
    transport: 'cli',
    defaultModel: 'auto',
    envVars: [],
    requiresApiKey: false,
    capabilities: CLI_CAPS,
    freeTier: {
      available: true,
      notes:
        'No account or API key required in OpenCode Zen free mode; also uses providers already configured in OpenCode.',
      requiresCard: false,
    },
    docsUrl: 'https://opencode.ai/docs',
    cli: {
      command: 'opencode',
      loginArgs: ['auth', 'login'],
      runArgs: ['run', '--format', 'json'],
    },
  },
  {
    id: 'codex-cli',
    displayName: 'Codex CLI (ChatGPT free OAuth)',
    kind: 'cli',
    tier: 3,
    transport: 'cli',
    defaultModel: 'auto',
    envVars: [],
    requiresApiKey: false,
    capabilities: CLI_CAPS,
    freeTier: {
      available: true,
      notes:
        'Authenticates a free ChatGPT account through codex login --device-auth; no OPENAI_API_KEY needed.',
      requiresCard: false,
    },
    docsUrl: 'https://github.com/openai/codex',
    cli: {
      command: 'codex',
      loginArgs: ['login', '--device-auth'],
      runArgs: ['exec', '--json'],
    },
  },
  {
    id: 'copilot-cli',
    displayName: 'GitHub Copilot CLI (Copilot seat)',
    kind: 'cli',
    tier: 3,
    transport: 'cli',
    defaultModel: 'auto',
    // Only GitHub Models tokens are forwarded as a fallback; a plain repo-scoped token
    // would otherwise shadow the Copilot login and break every run.
    envVars: ['GITHUB_MODELS_TOKEN'],
    requiresApiKey: false,
    capabilities: CLI_CAPS,
    freeTier: {
      available: true,
      notes:
        'Uses the Copilot seat you already have (Student, Pro, Business or Enterprise) through copilot login or a Copilot-enabled token in COPILOT_GITHUB_TOKEN/GH_TOKEN/GITHUB_TOKEN.',
      requiresCard: false,
    },
    docsUrl: 'https://docs.github.com/en/copilot/how-tos/copilot-cli',
    cli: {
      command: 'copilot',
      loginArgs: ['login', '--device-code'],
      runArgs: ['-p', '--output-format', 'json', '--silent'],
    },
  },
];

export const LOCAL_PRESETS: readonly ProviderPreset[] = [
  {
    id: 'ollama',
    displayName: 'Ollama (local)',
    kind: 'local',
    tier: 3,
    transport: 'openai-compatible',
    baseUrl: 'http://localhost:11434/v1',
    defaultModel: 'qwen2.5-coder:7b',
    envVars: [],
    requiresApiKey: false,
    capabilities: {
      streaming: false,
      tools: true,
      structuredOutputs: false,
      jsonMode: true,
    },
    freeTier: {
      available: true,
      notes: 'Runs locally with no account or network quota.',
      requiresCard: false,
    },
    docsUrl: 'https://ollama.com',
  },
];

export const PAID_PRESETS: readonly ProviderPreset[] = [
  {
    id: 'openai',
    displayName: 'OpenAI (paid API key)',
    kind: 'cloud',
    tier: 3,
    transport: 'openai-compatible',
    baseUrl: 'https://api.openai.com/v1',
    defaultModel: 'gpt-4o-mini',
    envVars: ['OPENAI_API_KEY'],
    requiresApiKey: true,
    capabilities: {
      streaming: false,
      tools: true,
      structuredOutputs: true,
      jsonMode: true,
    },
    freeTier: {
      available: false,
      notes: 'Paid API. Used as an explicit fallback when free tiers are exhausted.',
      requiresCard: true,
    },
    models: ['gpt-4o-mini', 'gpt-4o', 'o4-mini', 'gpt-4.1'],
    docsUrl: 'https://platform.openai.com/docs',
  },
  {
    id: 'custom',
    displayName: 'Custom OpenAI-compatible endpoint',
    kind: 'custom',
    tier: 3,
    transport: 'custom',
    defaultModel: 'custom-model',
    envVars: ['CUSTOM_API_KEY'],
    requiresApiKey: true,
    capabilities: OPENAI_COMPATIBLE_FREE_CAPS,
    freeTier: {
      available: false,
      notes: 'User-provided endpoint; quota and pricing are defined by the user.',
      requiresCard: false,
    },
    docsUrl: 'https://platform.openai.com/docs/api-reference/chat',
  },
];

/**
 * Curated cloud free-tier routes, including DeepAI Code, FreeAI and the original eleven.
 */
export const FREE_CLOUD_PRESETS: readonly ProviderPreset[] = [...TIER_1_PRESETS, ...TIER_2_PRESETS];

export const ALL_PRESETS: readonly ProviderPreset[] = [
  ...FREE_CLOUD_PRESETS,
  ...FREE_CREDIT_PRESETS,
  ...CLI_PRESETS,
  ...LOCAL_PRESETS,
  ...PAID_PRESETS,
];

export const PRESETS_BY_ID: ReadonlyMap<string, ProviderPreset> = new Map(
  ALL_PRESETS.map((preset) => [preset.id, preset]),
);

export function getPreset(providerId: string): ProviderPreset | undefined {
  return PRESETS_BY_ID.get(providerId);
}

import type { ProviderPreset } from './types';

export interface ProviderGuide {
  keyUrl?: string;
  docsUrl?: string;
  steps: string[];
  note?: string;
}

export interface CustomProviderExample {
  id: string;
  title: string;
  description: string;
  displayName: string;
  providerType: 'openai-compatible' | 'anthropic' | 'ollama';
  baseUrl: string;
  modelId: string;
  keyUrl: string;
  docsUrl: string;
  steps: string[];
  note?: string;
}

const PROVIDER_GUIDES: Record<string, ProviderGuide> = {
  openrouter: {
    keyUrl: 'https://openrouter.ai/settings/keys',
    docsUrl: 'https://openrouter.ai/docs/quickstart',
    steps: [
      'Crie a conta em openrouter.ai.',
      'Abra Settings → Keys e clique em Create Key.',
      'Dê um nome (por exemplo, Vektoris) e copie a chave; ela aparece uma única vez.',
    ],
    note: 'Modelos gratuitos têm o sufixo :free e um limite diário. O roteador openrouter/free escolhe um deles automaticamente.',
  },
  'github-models': {
    keyUrl: 'https://github.com/settings/tokens',
    docsUrl: 'https://docs.github.com/en/github-models',
    steps: [
      'Abra Settings → Developer settings → Personal access tokens → Fine-grained tokens.',
      'Crie um token e, em Permissions → Account → Models, marque Read-only.',
      'Copie o token e cole em Credenciais.',
    ],
  },
  huggingface: {
    keyUrl: 'https://huggingface.co/settings/tokens',
    docsUrl: 'https://huggingface.co/docs/inference-providers',
    steps: [
      'Abra Settings → Access Tokens.',
      'Clique em New token, escolha o tipo Read e copie o valor.',
      'Cole o token em Credenciais.',
    ],
  },
  'google-ai-studio': {
    keyUrl: 'https://aistudio.google.com/app/apikey',
    docsUrl: 'https://ai.google.dev/gemini-api/docs/openai',
    steps: [
      'Abra o Google AI Studio e entre com sua conta Google.',
      'Clique em Create API key e escolha (ou crie) um projeto.',
      'Copie a chave e cole em Credenciais.',
    ],
    note: 'O Gemini tem uma cota gratuita por minuto/dia; quando ela acaba o Vektoris passa para o próximo provedor.',
  },
  cerebras: {
    keyUrl: 'https://cloud.cerebras.ai/platform/api-keys',
    docsUrl: 'https://inference-docs.cerebras.ai',
    steps: [
      'Crie a conta no Cerebras Cloud.',
      'Abra API Keys → Create API Key.',
      'Copie a chave e cole em Credenciais.',
    ],
  },
  groq: {
    keyUrl: 'https://console.groq.com/keys',
    docsUrl: 'https://console.groq.com/docs',
    steps: [
      'Entre no Groq Console.',
      'Abra API Keys → Create API Key.',
      'Copie a chave e cole em Credenciais.',
    ],
  },
  'nvidia-nim': {
    keyUrl: 'https://build.nvidia.com/settings/api-keys',
    docsUrl: 'https://docs.nvidia.com/nim',
    steps: [
      'Entre em build.nvidia.com com sua conta NVIDIA.',
      'Abra API Keys e gere uma chave.',
      'Copie a chave e cole em Credenciais.',
    ],
  },
  mistral: {
    keyUrl: 'https://console.mistral.ai/api-keys',
    docsUrl: 'https://docs.mistral.ai',
    steps: [
      'Entre no Mistral Console.',
      'Abra API Keys → Create new key.',
      'Copie a chave e cole em Credenciais.',
    ],
    note: 'O plano Experiment é gratuito e exige verificação de telefone.',
  },
  'cloudflare-workers-ai': {
    keyUrl: 'https://dash.cloudflare.com/profile/api-tokens',
    docsUrl: 'https://developers.cloudflare.com/workers-ai/get-started/rest-api/',
    steps: [
      'No dashboard da Cloudflare, copie o Account ID (fica na página inicial ou em Workers & Pages).',
      'Abra My Profile → API Tokens → Create Token → Custom token.',
      'Dê permissão Workers AI: Read e crie o token.',
      'Em Credenciais, preencha o Account ID e o token nos dois campos.',
    ],
    note: 'A conta precisa ter o Workers AI habilitado. O Vektoris guarda Account ID e token juntos no keyring.',
  },
  cohere: {
    keyUrl: 'https://dashboard.cohere.com/api-keys',
    docsUrl: 'https://docs.cohere.com/docs/compatibility-api',
    steps: [
      'Crie a conta no Cohere Dashboard.',
      'Abra API Keys e gere uma Trial key.',
      'Copie a chave e cole em Credenciais.',
    ],
  },
  deepseek: {
    keyUrl: 'https://platform.deepseek.com/api_keys',
    docsUrl: 'https://api-docs.deepseek.com',
    steps: [
      'Entre na plataforma da DeepSeek.',
      'Abra API Keys → Create new API key.',
      'Copie a chave e cole em Credenciais.',
    ],
  },
  deepai: {
    keyUrl: 'https://deepai.org/dashboard/profile',
    docsUrl: 'https://deepai.org/docs',
    steps: [
      'Crie a conta em deepai.org e confirme o e-mail.',
      'Abra o dashboard, seção Profile, e copie sua API key.',
      'Cole a chave em Credenciais. O Vektoris envia no header Api-Key, como a API da DeepAI espera.',
    ],
    note: 'Os modelos gratuitos e pagos usam a mesma chave. Comece por glm-5.3-flash ou deepseek-v4.1-flash; para escolher outro, edite o campo de modelo na Cadeia de IAs.',
  },
  freeai: {
    keyUrl: 'https://www.freeai.com/settings/api',
    docsUrl: 'https://www.freeai.com/docs',
    steps: [
      'Em Credenciais, clique em Conectar pelo navegador e confira o código exibido antes de aprovar na página da FreeAI.',
      'Ou abra Settings → API, crie um token (fai_...) e cole no campo de API token do FreeAI.',
      'O Vektoris testa a conexão, salva o token no cofre local e usa a rota auto/coding:free por padrão.',
    ],
    note: 'As rotas automáticas auto/coding:free, auto/chat:free e auto/reasoning:free são gratuitas e escolhem um modelo disponível a cada requisição.',
  },
  sambanova: {
    keyUrl: 'https://cloud.sambanova.ai/apis',
    docsUrl: 'https://docs.sambanova.ai',
    steps: [
      'Entre no SambaNova Cloud.',
      'Abra API Keys e gere uma chave.',
      'Copie a chave e cole em Credenciais.',
    ],
  },
  together: {
    keyUrl: 'https://api.together.ai/settings/api-keys',
    docsUrl: 'https://docs.together.ai',
    steps: [
      'Entre no Together AI.',
      'Abra Settings → API Keys.',
      'Crie a chave e cole em Credenciais.',
    ],
  },
  openai: {
    keyUrl: 'https://platform.openai.com/api-keys',
    docsUrl: 'https://platform.openai.com/docs',
    steps: [
      'Entre em platform.openai.com e adicione crédito à conta.',
      'Abra API keys → Create new secret key.',
      'Copie a chave e cole em Credenciais.',
    ],
    note: 'Provedor pago. Deixe-o no fim da cadeia para ser usado só quando as opções gratuitas acabarem.',
  },
  'opencode-cli': {
    docsUrl: 'https://opencode.ai/docs/',
    steps: [
      'Instale o OpenCode e rode `opencode auth login` no terminal.',
      'Ou abra Runtime → Start OAuth flow para fazer o login aqui dentro.',
      'Ative OpenCode na cadeia. Ele usa os modelos Zen gratuitos já configurados.',
    ],
    note: 'O CLI roda no shadow worktree; alterações só chegam ao projeto depois da revisão.',
  },
  'codex-cli': {
    docsUrl: 'https://developers.openai.com/codex/cli/',
    steps: [
      'Instale o Codex CLI e rode `codex login --device-auth`.',
      'Ou abra Runtime → Start OAuth flow para fazer o login aqui dentro.',
      'Ative Codex na cadeia. Uma conta ChatGPT gratuita já serve.',
    ],
    note: 'O login fica no diretório do Codex, não no banco do Vektoris.',
  },
  'copilot-cli': {
    keyUrl: 'https://github.com/settings/personal-access-tokens/new',
    docsUrl: 'https://docs.github.com/en/copilot/how-tos/copilot-cli',
    steps: [
      'Garanta uma assinatura Copilot: Student, Pro, Business ou Enterprise.',
      'Com Node 22+, rode `npm install -g @github/copilot`.',
      'Rode `copilot login --device-code` no terminal ou use Runtime → Start OAuth flow aqui dentro.',
      'Sem login: gere um token fine-grained com a permissão “Copilot Requests” e exporte em COPILOT_GITHUB_TOKEN (ou GH_TOKEN/GITHUB_TOKEN) antes de abrir o Vektoris.',
    ],
    note: 'A assinatura é a mesma do Copilot no VS Code e no GitHub; o Vektoris nunca pede uma API key da OpenAI. Se a organização bloqueou o Copilot CLI, `copilot` falha mesmo com login feito.',
  },
  ollama: {
    keyUrl: 'https://ollama.com/download',
    docsUrl: 'https://github.com/ollama/ollama/blob/main/docs/openai.md',
    steps: [
      'Instale o Ollama e baixe um modelo, por exemplo `ollama pull qwen2.5-coder`.',
      'Rode `ollama serve` (o app do Ollama já faz isso ao abrir).',
      'Ative Ollama na cadeia. Não precisa de chave.',
    ],
  },
};

const CUSTOM_STEPS = [
  'Descubra a Base URL e o ID exato do modelo na documentação do provedor.',
  'Em Provider chain, preencha nome, tipo, Base URL e Model ID e clique em Add provider.',
  'Volte em Credenciais, salve a chave e ative o novo provedor na cadeia.',
];

export function guideFor(provider: ProviderPreset): ProviderGuide {
  const guide = PROVIDER_GUIDES[provider.id];
  if (guide) return guide;
  return {
    ...(provider.docsUrl ? { docsUrl: provider.docsUrl } : {}),
    steps: CUSTOM_STEPS,
  };
}

export const CUSTOM_PROVIDER_EXAMPLES: CustomProviderExample[] = [
  {
    id: 'claude',
    title: 'Anthropic Claude',
    description:
      'Claude via API oficial da Anthropic. É pago, mas costuma ser um bom fallback de qualidade.',
    displayName: 'Anthropic Claude',
    providerType: 'anthropic',
    baseUrl: 'https://api.anthropic.com/v1',
    modelId: 'claude-sonnet-4-5',
    keyUrl: 'https://console.anthropic.com/settings/keys',
    docsUrl: 'https://docs.anthropic.com/en/api/getting-started',
    steps: [
      'Crie a conta em console.anthropic.com e adicione crédito.',
      'Abra Settings → API Keys → Create Key e copie a chave (sk-ant-...).',
      'Clique em Usar exemplo Claude abaixo; os campos serão preenchidos.',
      'Adicione o provedor e salve a chave em Credenciais.',
    ],
    note: 'Se o ID do modelo mudar, use o campo de modelo da cadeia para apontar para o modelo atual.',
  },
  {
    id: 'openai',
    title: 'OpenAI (API oficial)',
    description: 'Use quando quiser GPT como fallback pago, separado do login do Codex CLI.',
    displayName: 'OpenAI API',
    providerType: 'openai-compatible',
    baseUrl: 'https://api.openai.com/v1',
    modelId: 'gpt-4.1-mini',
    keyUrl: 'https://platform.openai.com/api-keys',
    docsUrl: 'https://platform.openai.com/docs',
    steps: [
      'Entre em platform.openai.com e adicione crédito.',
      'Abra API keys → Create new secret key e copie a chave (sk-...).',
      'Clique em Usar exemplo OpenAI abaixo; os campos serão preenchidos.',
      'Adicione o provedor e salve a chave em Credenciais.',
    ],
    note: 'A API oficial é cobrada por token. O Codex CLI usa o login da sua conta ChatGPT e é uma opção separada.',
  },
];

export const CUSTOM_PROVIDER_TIPS = [
  'A Base URL precisa incluir o caminho da API. Na maioria dos provedores OpenAI-compatible ele termina em /v1.',
  'O Model ID é o identificador exato do modelo (por exemplo, claude-sonnet-4-5), não o nome comercial.',
  'Se o provedor usar autenticação diferente de Bearer/x-api-key, ele ainda não é compatível com o modo customizado.',
];

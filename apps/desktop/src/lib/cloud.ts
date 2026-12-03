import {
  FallbackChain,
  Orchestrator,
  createAdapterFromPreset,
  type CompletionTool,
  type ProviderPreset as OrchestratorPreset,
} from '@vektoris/core-orchestrator';
import type { ChatMessage, PendingPatch } from '@vektoris/shared-protocol';
import { api } from './api';
import type { BootstrapPayload, ProviderPreset } from './types';

const tools: CompletionTool[] = [
  {
    name: 'list_workspace_files',
    description: 'List files in the selected workspace. Use before reading files.',
    parameters: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: 'read_workspace_file',
    description: 'Read a UTF-8 text file from the selected workspace.',
    parameters: {
      type: 'object',
      properties: { path: { type: 'string', description: 'Workspace-relative file path' } },
      required: ['path'],
      additionalProperties: false,
    },
  },
  {
    name: 'propose_file_edit',
    description: 'Propose file edits as a unified diff. Never assume the edit is applied.',
    parameters: {
      type: 'object',
      properties: { diff: { type: 'string', description: 'Complete git unified diff' } },
      required: ['diff'],
      additionalProperties: false,
    },
  },
];

function asJson(value: string): Record<string, unknown> {
  const parsed: unknown = JSON.parse(value);
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('tool arguments must be a JSON object');
  }
  return parsed as Record<string, unknown>;
}

function preset(provider: ProviderPreset): OrchestratorPreset {
  return provider as unknown as OrchestratorPreset;
}

export async function runCloudTask(payload: BootstrapPayload, prompt: string): Promise<void> {
  const configured = new Map<string, string>();
  for (const credential of payload.credentials.filter((item) => item.configured)) {
    const secret = await api.getCredential(credential.providerId);
    if (secret) configured.set(credential.providerId, secret);
  }

  const cloudProviders = payload.providers.filter((provider) => provider.transport !== 'cli');
  const byId = new Map(cloudProviders.map((provider) => [provider.id, provider]));
  const entries = payload.chain.entries.filter((entry) => entry.enabled && byId.has(entry.providerId));
  if (entries.length === 0) {
    throw new Error('No configured cloud provider is enabled in the fallback chain.');
  }

  const adapters = entries.flatMap((entry) => {
    const provider = byId.get(entry.providerId);
    if (!provider) return [];
    const apiKey = configured.get(provider.id);
    if (provider.requiresApiKey && !apiKey) return [];
    return [createAdapterFromPreset(preset(provider), {
      apiKey,
      ...(entry.model ? {} : {}),
    })];
  });
  if (adapters.length === 0) {
    throw new Error('No enabled cloud provider has a credential in the OS keyring.');
  }

  const files = await api.listWorkspaceFiles();
  const chain = new FallbackChain(adapters.map((adapter) => adapter.id));
  const modelByProvider = Object.fromEntries(
    entries.filter((entry) => entry.model).map((entry) => [entry.providerId, entry.model as string]),
  );
  const messages: ChatMessage[] = [
    {
      role: 'system',
      content: [
        'You are the Vektoris coding agent.',
        'Inspect the real workspace with tools. Never claim an edit was applied.',
        'For changes, read the relevant files first and call propose_file_edit with a complete unified diff.',
        `Workspace files:\n${files.join('\n')}`,
      ].join('\n\n'),
    },
    { role: 'user', content: prompt },
  ];
  let stagedPatches: PendingPatch[] = [];

  const orchestrator = new Orchestrator({
    adapters,
    chain,
    defaultModelByProvider: Object.fromEntries(
      cloudProviders.map((provider) => [provider.id, provider.defaultModel]),
    ),
    onHandoff: (event) => {
      void api.recordTimeline(
        'handoff',
        `Context handoff ${event.fromProviderId ?? 'unknown'} → ${event.toProviderId ?? 'none'} (${event.reason})`,
        event.toProviderId ?? undefined,
        event,
      );
    },
  });

  let iterations = 0;
  while (iterations < 8) {
    iterations += 1;
    const result = await orchestrator.run({
      taskId: payload.workspace.task.id,
      goal: prompt,
      messages,
      repository: {
        workspaceName: payload.workspace.name,
        rootPath: payload.workspace.root,
        branch: payload.workspace.branch,
        fileTree: files,
        totalFiles: files.length,
      },
      stagedPatches,
      modelByProvider,
      request: { tools, maxTokens: 8_192 },
    }, {
      onDelta: (delta) => {
        if (delta.content) {
          void api.recordTimeline('assistant', delta.content, undefined, { streaming: true });
        }
      },
    });

    if (result.completion.toolCalls.length === 0) {
      await api.recordTimeline('system', result.completion.content || 'Provider completed without text.', result.providerId, {
        model: result.completion.model,
      });
      return;
    }

    messages.push({
      role: 'assistant',
      content: result.completion.content || null,
      toolCalls: result.completion.toolCalls.map((call) => ({
        id: call.id,
        type: 'function' as const,
        function: { name: call.name, arguments: call.arguments },
      })),
    });

    for (const call of result.completion.toolCalls) {
      let output: string;
      try {
        const args = asJson(call.arguments);
        if (call.name === 'list_workspace_files') {
          output = JSON.stringify(await api.listWorkspaceFiles());
        } else if (call.name === 'read_workspace_file') {
          const path = typeof args.path === 'string' ? args.path : '';
          output = await api.readWorkspaceFile(path);
        } else if (call.name === 'propose_file_edit') {
          const diff = typeof args.diff === 'string' ? args.diff : '';
          const staged = await api.stageUnifiedDiff(diff, result.providerId, result.completion.model, payload.workspace.task.id);
          stagedPatches = [...stagedPatches, ...staged];
          output = JSON.stringify({ stagedPatchIds: staged.map((patch) => patch.id), status: 'pending_review' });
        } else {
          output = `Unknown tool: ${call.name}`;
        }
      } catch (error) {
        output = JSON.stringify({ error: error instanceof Error ? error.message : String(error) });
      }
      messages.push({ role: 'tool', toolCallId: call.id, content: output });
    }
  }
  throw new Error('Cloud agent exceeded the tool-call iteration limit.');
}

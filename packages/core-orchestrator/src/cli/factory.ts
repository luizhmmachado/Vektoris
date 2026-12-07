import type { ProviderPreset } from '../registry/presets.js';
import { CodexCliAdapter } from './codex.js';
import { CopilotCliAdapter } from './copilot.js';
import { OpenCodeCliAdapter } from './opencode.js';
import type { CliAgentAdapter, CliAgentAdapterOptions } from './types.js';

export function createCliAdapter(
  providerId: string,
  options: CliAgentAdapterOptions,
): CliAgentAdapter {
  switch (providerId) {
    case 'opencode-cli':
      return new OpenCodeCliAdapter(options);
    case 'codex-cli':
      return new CodexCliAdapter(options);
    case 'copilot-cli':
      return new CopilotCliAdapter(options);
    default:
      throw new Error(`Unknown CLI provider "${providerId}"`);
  }
}

export function createCliAdapterFromPreset(
  preset: ProviderPreset,
  options: CliAgentAdapterOptions,
): CliAgentAdapter {
  if (preset.transport !== 'cli') {
    throw new Error(`Preset "${preset.id}" is not a CLI provider`);
  }
  return createCliAdapter(preset.id, options);
}

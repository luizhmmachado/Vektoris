import type { ModelInfo } from '../types.js';

export interface RemoteModelPricing {
  prompt?: number | string | null;
  completion?: number | string | null;
}

export interface RemoteModelEntry {
  id?: string;
  name?: string;
  context_length?: number;
  pricing?: RemoteModelPricing;
  supported_parameters?: string[];
  architecture?: Record<string, unknown>;
}

export interface RemoteModelPayload {
  data?: RemoteModelEntry[];
}

export function isZeroPrice(value: number | string | null | undefined): boolean {
  if (value === null || value === undefined) return false;
  if (typeof value === 'number') return value === 0;
  const trimmed = value.trim();
  if (trimmed.length === 0) return false;
  const parsed = Number(trimmed);
  return Number.isFinite(parsed) && parsed === 0;
}

export function modelSupportsTools(entry: RemoteModelEntry): boolean {
  return entry.supported_parameters?.includes('tools') ?? false;
}

export function modelSupportsStructuredOutputs(entry: RemoteModelEntry): boolean {
  const params = entry.supported_parameters ?? [];
  return params.includes('structured_outputs') || params.includes('response_format');
}

/**
 * OpenRouter exposes zero-cost models through `pricing.prompt === "0"` and the
 * `:free` id suffix. Both markers are accepted here.
 */
export function isFreeModel(entry: RemoteModelEntry): boolean {
  const id = entry.id ?? '';
  if (id.endsWith(':free')) return true;
  return isZeroPrice(entry.pricing?.prompt);
}

export function mapRemoteModels(
  entries: readonly RemoteModelEntry[],
  providerId: string,
  options: { onlyFree?: boolean; assumeFree?: boolean } = {},
): ModelInfo[] {
  const models: ModelInfo[] = [];
  for (const entry of entries) {
    if (!entry.id) continue;
    const free = options.assumeFree === true ? true : isFreeModel(entry);
    if (options.onlyFree === true && !free) continue;
    models.push({
      id: entry.id,
      name: entry.name ?? entry.id,
      providerId,
      free,
      supportsTools: modelSupportsTools(entry),
      supportsStructuredOutputs: modelSupportsStructuredOutputs(entry),
      ...(entry.context_length === undefined ? {} : { contextWindow: entry.context_length }),
    });
  }
  return models.sort((a, b) => a.id.localeCompare(b.id));
}

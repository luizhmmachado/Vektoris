import type { TokenUsage } from '@vektoris/shared-protocol';

export type UnknownRecord = Record<string, unknown>;

export function asRecord(value: unknown): UnknownRecord | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as UnknownRecord)
    : null;
}

export function readRecord(record: UnknownRecord | null, key: string): UnknownRecord | null {
  return record === null ? null : asRecord(record[key]);
}

export function readString(
  record: UnknownRecord | null,
  keys: readonly string[],
): string | undefined {
  if (record === null) return undefined;
  for (const key of keys) {
    const value = record[key];
    if (typeof value === 'string' && value.length > 0) return value;
  }
  return undefined;
}

export function readNumber(
  record: UnknownRecord | null,
  keys: readonly string[],
): number | undefined {
  if (record === null) return undefined;
  for (const key of keys) {
    const value = record[key];
    if (typeof value === 'number' && Number.isFinite(value)) return value;
  }
  return undefined;
}

export function readTextContent(value: unknown): string {
  if (typeof value === 'string') return value;
  if (Array.isArray(value)) {
    return value
      .map((part) => {
        if (typeof part === 'string') return part;
        const record = asRecord(part);
        return record === null ? '' : (readString(record, ['text', 'content']) ?? '');
      })
      .join('');
  }
  const record = asRecord(value);
  if (record === null) return '';
  const direct = readString(record, ['text', 'content', 'message']);
  if (direct !== undefined) return direct;
  const parts = readTextContent(record.parts);
  if (parts.length > 0) return parts;
  return readTextContent(record.part);
}

export function readUsage(value: unknown): TokenUsage | undefined {
  const record = asRecord(value);
  if (record === null) return undefined;
  const tokens = asRecord(record.tokens) ?? record;
  const promptTokens =
    readNumber(tokens, ['prompt_tokens', 'input_tokens', 'input', 'prompt']) ?? 0;
  const completionTokens =
    readNumber(tokens, ['completion_tokens', 'output_tokens', 'output', 'completion']) ?? 0;
  const totalTokens =
    readNumber(tokens, ['total_tokens', 'total']) ?? promptTokens + completionTokens;
  if (promptTokens === 0 && completionTokens === 0 && totalTokens === 0) return undefined;
  return { promptTokens, completionTokens, totalTokens };
}

export function readJsonRecord(line: string): UnknownRecord | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(line);
  } catch {
    return null;
  }
  return asRecord(parsed);
}

export function stringifyArguments(value: unknown): string {
  if (typeof value === 'string') return value;
  if (value === undefined) return '{}';
  try {
    return JSON.stringify(value);
  } catch {
    return String(value);
  }
}

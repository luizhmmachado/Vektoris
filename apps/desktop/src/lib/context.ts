import type { ProjectContext } from './types';

const CONTEXT_BLOCK_LIMIT = 6_000;
const MEMORY_BLOCK_LIMIT = 30;

function clip(text: string, limit: number): string {
  const trimmed = text.trim();
  return trimmed.length <= limit ? trimmed : `${trimmed.slice(0, limit).trimEnd()}\n…`;
}

/**
 * The block prepended to every system prompt. Empty files produce an empty
 * string, so a project without `.vektoris/` sends exactly what it sent before.
 */
export function projectContextBlock(context: ProjectContext | null): string {
  if (!context) return '';
  const briefing = clip(context.context, CONTEXT_BLOCK_LIMIT);
  const memory = context.memoryEntries.slice(0, MEMORY_BLOCK_LIMIT);
  const parts: string[] = [];
  if (briefing) {
    parts.push(
      'Project context written by the user. Follow it; it wins over generic defaults:',
      briefing,
    );
  }
  if (memory.length > 0) {
    parts.push(
      'Preferences the user stated earlier (still in force):',
      memory.map((entry) => `- ${entry}`).join('\n'),
    );
  }
  return parts.join('\n\n');
}

const PREFERENCE_PATTERN =
  /\b(n[ãa]o\s+(?:use|usem|mexa|mexer|altere|alterar|toque|tocar|delete|apague|remova|commit|fa[çc]a)|nunca|sempre|prefir[ao]|s[óo]\s+(?:use|usar|fa[çc]a)|do not|don't|never|always|prefer)\b/i;

/**
 * The last message the user wrote when it reads like a standing rule
 * ("não mexa no workflow", "sempre use pnpm"). The cheap filter keeps the
 * follow-up model call, which costs a request, out of ordinary questions.
 */
export function preferenceCandidate(prompt: string): string | null {
  const text = prompt.trim();
  if (text.length < 8 || text.length > 400) return null;
  return PREFERENCE_PATTERN.test(text) ? text : null;
}

const MARKER = /^\s*LEMBRE\s*:\s*(.+)$/gim;

/** Rules the model restated with a `LEMBRE:` line, stripped from the reply. */
export function extractRemembered(content: string): { text: string; entries: string[] } {
  const entries: string[] = [];
  const text = content
    .replace(MARKER, (_match, entry: string) => {
      const clean = entry.trim().replace(/^[-*]\s*/, '');
      if (clean) entries.push(clean.slice(0, 240));
      return '';
    })
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  return { text, entries: entries.slice(0, 5) };
}

export const LEARN_INSTRUCTIONS = [
  'Extract durable preferences for this project from the user message below.',
  'Only rules that should hold in every future session, such as "não mexa no workflow de release" or "sempre use pnpm".',
  'Do not restate one-off requests, questions or facts about the previous answer.',
  'Reply with JSON only: {"remember": ["..."]}. Use an empty list when there is nothing durable.',
  "Write each entry in the user's language, as a short imperative sentence.",
].join('\n');

/** Tolerant on purpose: small models wrap JSON in prose or code fences. */
export function parseLearnedPreferences(content: string): string[] {
  const start = content.indexOf('{');
  const end = content.lastIndexOf('}');
  if (start === -1 || end <= start) return [];
  try {
    const parsed = JSON.parse(content.slice(start, end + 1)) as { remember?: unknown };
    if (!Array.isArray(parsed.remember)) return [];
    return parsed.remember
      .filter((entry): entry is string => typeof entry === 'string')
      .map((entry) => entry.trim())
      .filter((entry) => entry.length > 0 && entry.length <= 240)
      .slice(0, 5);
  } catch {
    return [];
  }
}

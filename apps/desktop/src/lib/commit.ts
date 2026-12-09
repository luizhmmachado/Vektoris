import type { CommitCoAuthor } from './types';

const TRAILER_DOMAIN = 'noreply.vektoris.dev';

/** `Groq · llama-3.3-70b` becomes a trailer git and GitHub both accept. */
export function coAuthorFor(label: string): CommitCoAuthor {
  const slug = label
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-zA-Z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .toLowerCase();
  return { name: label.trim(), email: `${slug || 'vektoris'}@${TRAILER_DOMAIN}` };
}

export function branchFromSubject(subject: string): string {
  const slug = subject
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-zA-Z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .toLowerCase()
    .slice(0, 40)
    .replace(/-+$/, '');
  return `vektoris/${slug || 'alteracoes'}`;
}

export function defaultCommitMessage(files: string[]): string {
  const names = files.map((file) => file.split('/').pop() ?? file);
  const shown = names.slice(0, 3).join(', ');
  const extra = names.length > 3 ? ` e mais ${names.length - 3}` : '';
  return `feat: aplica alterações do Vektoris em ${shown}${extra}`;
}

export type HighlightTokenKind = 'plain' | 'keyword' | 'string' | 'number' | 'comment' | 'punctuation';
export interface HighlightToken { text: string; kind: HighlightTokenKind }

const tokenPattern = /(\/\/.*|#.*|\/\*.*?\*\/|'(?:\\.|[^'])*'|"(?:\\.|[^"])*"|`(?:\\.|[^`])*`|\b\d+(?:\.\d+)?\b|\b(?:const|let|var|function|return|if|else|for|while|class|interface|type|export|import|from|async|await|fn|pub|struct|impl|match|true|false|null|undefined)\b|[{}()[\];,.])/g;

export function highlightCodeLine(line: string): HighlightToken[] {
  const tokens: HighlightToken[] = [];
  let last = 0;
  for (const match of line.matchAll(tokenPattern)) {
    const index = match.index ?? 0;
    if (index > last) tokens.push({ text: line.slice(last, index), kind: 'plain' });
    const text = match[0];
    const kind: HighlightTokenKind = text.startsWith('//') || text.startsWith('#') || text.startsWith('/*')
      ? 'comment'
      : /^['"`]/.test(text) ? 'string'
        : /^\d/.test(text) ? 'number'
          : /^[{}()[\];,.]$/.test(text) ? 'punctuation' : 'keyword';
    tokens.push({ text, kind });
    last = index + text.length;
  }
  if (last < line.length) tokens.push({ text: line.slice(last), kind: 'plain' });
  return tokens;
}

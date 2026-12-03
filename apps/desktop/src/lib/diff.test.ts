import { describe, expect, it } from 'vitest';
import { parseUnifiedDiff, stageDiff } from './diff';

const SAMPLE = [
  'diff --git a/src/auth/session.ts b/src/auth/session.ts',
  'index 1111111..2222222 100644',
  '--- a/src/auth/session.ts',
  '+++ b/src/auth/session.ts',
  '@@ -1,4 +1,5 @@',
  " import { fetchSession } from './client';",
  ' ',
  ' export async function refreshSession(',
  '-  return await fetchSession(id);',
  '+  return withRetry(() => fetchSession(id), {',
  '+    attempts: 3,',
  ' }',
  'diff --git a/src/lib/new.ts b/src/lib/new.ts',
  'new file mode 100644',
  '--- /dev/null',
  '+++ b/src/lib/new.ts',
  '@@ -0,0 +1,2 @@',
  '+export const x = 1;',
  '+export const y = 2;',
  '',
].join('\n');

describe('parseUnifiedDiff', () => {
  it('parses multiple files with hunks and line numbers', () => {
    const files = parseUnifiedDiff(SAMPLE);
    expect(files).toHaveLength(2);

    const session = files[0];
    expect(session?.path).toBe('src/auth/session.ts');
    expect(session?.changeType).toBe('modified');
    expect(session?.hunks).toHaveLength(1);
    expect(session?.additions).toBe(2);
    expect(session?.deletions).toBe(1);

    const hunk = session?.hunks[0];
    expect(hunk?.oldStart).toBe(1);
    expect(hunk?.newStart).toBe(1);
    expect(hunk?.lines[0]?.type).toBe('context');
    expect(hunk?.lines[0]?.content).toBe("import { fetchSession } from './client';");
    expect(hunk?.lines[3]?.type).toBe('deletion');
    expect(hunk?.lines[3]?.oldLineNumber).toBe(4);
    expect(hunk?.lines[3]?.newLineNumber).toBeNull();
    expect(hunk?.lines[4]?.type).toBe('addition');
    expect(hunk?.lines[4]?.newLineNumber).toBe(4);
  });

  it('marks new files as added', () => {
    const files = parseUnifiedDiff(SAMPLE);
    const created = files[1];
    expect(created?.changeType).toBe('added');
    expect(created?.path).toBe('src/lib/new.ts');
    expect(created?.additions).toBe(2);
    expect(created?.deletions).toBe(0);
  });

  it('handles a final newline without inventing a context line', () => {
    const diff = '--- a/file.txt\n+++ b/file.txt\n@@ -1,2 +1,2 @@\n one\n-two\n+TWO\n';
    const files = parseUnifiedDiff(diff);
    expect(files[0]?.hunks[0]?.lines).toHaveLength(3);
    expect(files[0]?.hunks[0]?.newLines).toBe(2);
  });

  it('skips binary patches', () => {
    const diff =
      'diff --git a/logo.png b/logo.png\nindex 1..2 100644\nGIT binary patch\nliteral 0\n';
    expect(parseUnifiedDiff(diff)).toHaveLength(0);
  });
});

describe('stageDiff', () => {
  it('assigns stable patch and hunk ids with pending decisions', () => {
    const patches = stageDiff(SAMPLE, {
      generatedByModel: 'Qwen3 Coder',
      providerId: 'openrouter',
      taskId: '0042',
    });

    expect(patches).toHaveLength(2);
    expect(patches[0]?.id).toBe('patch_1');
    expect(patches[0]?.hunks[0]?.id).toBe('patch_1_hunk_0');
    expect(patches[0]?.hunkDecisions).toEqual([
      { hunkId: 'patch_1_hunk_0', decision: 'pending' },
    ]);
    expect(patches[0]?.providerId).toBe('openrouter');
    expect(patches[0]?.taskId).toBe('0042');
    expect(patches[1]?.id).toBe('patch_2');
  });
});

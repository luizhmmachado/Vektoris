import type {
  ChangeType,
  DiffHunk,
  DiffLine,
  DiffLineType,
  PatchRecord,
} from './types';

export interface ParsedFile {
  oldPath: string;
  newPath: string;
  path: string;
  changeType: ChangeType;
  hunks: DiffHunk[];
  additions: number;
  deletions: number;
  unifiedDiff: string;
}

const HUNK_HEADER = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@(.*)$/;

function stripPrefix(value: string): string {
  if (value.startsWith('a/') || value.startsWith('b/')) {
    return value.slice(2);
  }
  return value;
}

function parseGitPaths(line: string): { oldPath: string; newPath: string } | null {
  const match = /^diff --git a\/(.+?) b\/(.+)$/.exec(line);
  if (!match || !match[1] || !match[2]) {
    return null;
  }
  return { oldPath: match[1], newPath: match[2] };
}

function resolveChangeType(oldPath: string, newPath: string): ChangeType {
  if (oldPath === '/dev/null') {
    return 'added';
  }
  if (newPath === '/dev/null') {
    return 'deleted';
  }
  if (oldPath !== newPath) {
    return 'renamed';
  }
  return 'modified';
}

interface HunkBuilder {
  header: string;
  oldStart: number;
  oldLines: number;
  newStart: number;
  newLines: number;
  oldCursor: number;
  newCursor: number;
  lines: DiffLine[];
  oldNoNewline: boolean;
  newNoNewline: boolean;
}

function finishHunk(hunk: HunkBuilder, index: number): DiffHunk {
  return {
    id: `hunk_${index}`,
    header: hunk.header,
    oldStart: hunk.oldStart,
    oldLines: hunk.oldLines,
    newStart: hunk.newStart,
    newLines: hunk.newLines,
    lines: hunk.lines,
    ...(hunk.oldNoNewline ? { oldNoNewline: true } : {}),
    ...(hunk.newNoNewline ? { newNoNewline: true } : {}),
  };
}

interface FileBuilder {
  oldPath: string;
  newPath: string;
  hunks: DiffHunk[];
  rawStart: number;
  currentHunk: HunkBuilder | null;
  binary: boolean;
}

function finishFile(file: FileBuilder, raw: string[], rawEnd: number): ParsedFile {
  const hunks = file.hunks.map((hunk) => hunk);
  const additions = hunks.reduce(
    (total, hunk) => total + hunk.lines.filter((line) => line.type === 'addition').length,
    0,
  );
  const deletions = hunks.reduce(
    (total, hunk) => total + hunk.lines.filter((line) => line.type === 'deletion').length,
    0,
  );
  const oldPath = stripPrefix(file.oldPath);
  const newPath = stripPrefix(file.newPath);
  return {
    oldPath,
    newPath,
    path: newPath !== '/dev/null' ? newPath : oldPath,
    changeType: resolveChangeType(oldPath, newPath),
    hunks,
    additions,
    deletions,
    unifiedDiff: raw.slice(file.rawStart, rawEnd).join('\n'),
  };
}

/**
 * Parses a multi-file `git diff` output. Binary patches are skipped, matching the
 * Rust `parse_unified_diff` used by the Tauri shell.
 */
export function parseUnifiedDiff(text: string): ParsedFile[] {
  const raw = text.split('\n');
  while (raw.length > 0 && raw[raw.length - 1] === '') {
    raw.pop();
  }

  const files: ParsedFile[] = [];
  let file: FileBuilder | null = null;

  const sealFile = (end: number) => {
    if (!file) {
      return;
    }
    if (file.currentHunk) {
      const index = file.hunks.length;
      file.hunks.push(finishHunk(file.currentHunk, index));
      file.currentHunk = null;
    }
    if (file.binary || !file.oldPath || !file.newPath) {
      file = null;
      return;
    }
    files.push(finishFile(file, raw, end));
    file = null;
  };

  const sealHunk = () => {
    if (file?.currentHunk) {
      const index = file.hunks.length;
      file.hunks.push(finishHunk(file.currentHunk, index));
      file.currentHunk = null;
    }
  };

  for (let index = 0; index < raw.length; index += 1) {
    const line = raw[index] ?? '';

    if (line.startsWith('diff --git ')) {
      sealFile(index);
      const paths = parseGitPaths(line);
      file = {
        oldPath: paths?.oldPath ?? '',
        newPath: paths?.newPath ?? '',
        hunks: [],
        rawStart: index,
        currentHunk: null,
        binary: false,
      };
      continue;
    }

    if (!file) {
      if (line.startsWith('--- ')) {
        const next = raw[index + 1] ?? '';
        if (next.startsWith('+++ ')) {
          file = {
            oldPath: line.slice(4).trim(),
            newPath: next.slice(4).trim(),
            hunks: [],
            rawStart: index,
            currentHunk: null,
            binary: false,
          };
          index += 1;
        }
      }
      continue;
    }

    if (line.startsWith('GIT binary patch')) {
      file.binary = true;
      sealFile(index);
      continue;
    }

    if (line.startsWith('--- ')) {
      const next = raw[index + 1] ?? '';
      if (next.startsWith('+++ ')) {
        file.oldPath = line.slice(4).trim();
        file.newPath = next.slice(4).trim();
        index += 1;
        continue;
      }
    }

    const header = HUNK_HEADER.exec(line);
    if (header) {
      sealHunk();
      const oldStart = Number(header[1] ?? 0);
      const oldLines = header[2] === undefined ? 1 : Number(header[2]);
      const newStart = Number(header[3] ?? 0);
      const newLines = header[4] === undefined ? 1 : Number(header[4]);
      file.currentHunk = {
        header: line,
        oldStart,
        oldLines,
        newStart,
        newLines,
        oldCursor: oldStart,
        newCursor: newStart,
        lines: [],
        oldNoNewline: false,
        newNoNewline: false,
      };
      continue;
    }

    const hunk = file.currentHunk;
    if (!hunk) {
      continue;
    }

    if (line.startsWith('\\')) {
      const last = hunk.lines[hunk.lines.length - 1];
      if (!last) {
        continue;
      }
      if (last.type === 'addition') {
        hunk.newNoNewline = true;
      } else if (last.type === 'deletion') {
        hunk.oldNoNewline = true;
      } else {
        hunk.oldNoNewline = true;
        hunk.newNoNewline = true;
      }
      continue;
    }

    let type: DiffLineType;
    let content: string;
    if (line.startsWith('+')) {
      type = 'addition';
      content = line.slice(1);
    } else if (line.startsWith('-')) {
      type = 'deletion';
      content = line.slice(1);
    } else if (line.startsWith(' ') || line === '') {
      type = 'context';
      content = line.slice(1);
    } else {
      continue;
    }

    const diffLine: DiffLine = {
      type,
      content,
      oldLineNumber: type === 'addition' ? null : hunk.oldCursor,
      newLineNumber: type === 'deletion' ? null : hunk.newCursor,
    };
    if (type !== 'addition') {
      hunk.oldCursor += 1;
    }
    if (type !== 'deletion') {
      hunk.newCursor += 1;
    }
    hunk.lines.push(diffLine);
  }

  sealFile(raw.length);
  return files;
}

export interface StageMetadata {
  generatedByModel: string;
  providerId?: string;
  taskId?: string;
}

/**
 * Turns a raw diff into reviewable patch records. This mirrors the Rust
 * `PatchStore::stage_unified_diff` so browser demo mode behaves exactly like the
 * desktop shell.
 */
export function stageDiff(
  text: string,
  metadata: StageMetadata,
  startIndex = 1,
): PatchRecord[] {
  const files = parseUnifiedDiff(text);
  const timestamp = new Date().toISOString();
  return files.map((file, fileIndex) => {
    const id = `patch_${startIndex + fileIndex}`;
    const hunks = file.hunks.map((hunk, hunkIndex) => ({
      ...hunk,
      id: `${id}_hunk_${hunkIndex}`,
    }));
    return {
      id,
      ...(metadata.taskId === undefined ? {} : { taskId: metadata.taskId }),
      filePath: file.path,
      ...(file.oldPath !== file.newPath && file.oldPath !== '/dev/null'
        ? { oldPath: file.oldPath }
        : {}),
      changeType: file.changeType,
      status: 'pending',
      additions: file.additions,
      deletions: file.deletions,
      hunks,
      unifiedDiff: file.unifiedDiff,
      generatedByModel: metadata.generatedByModel,
      ...(metadata.providerId === undefined ? {} : { providerId: metadata.providerId }),
      timestamp,
      hunkDecisions: hunks.map((hunk) => ({
        hunkId: hunk.id,
        decision: 'pending' as const,
      })),
    };
  });
}

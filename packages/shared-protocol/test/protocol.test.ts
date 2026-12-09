import { describe, expect, it } from 'vitest';
import {
  bridgeCommandSchema,
  bridgeEventSchema,
  bridgeWebSocketUrls,
  handoffSnapshotSchema,
  pairingPayloadSchema,
  patchDecisionSchema,
  pendingPatchSchema,
  permissionRequestSchema,
  providerStatusSchema,
  summarizePatch,
  type PendingPatch,
} from '../src/index.js';

const now = '2026-01-15T10:00:00.000Z';

function makePatch(overrides: Partial<PendingPatch> = {}): PendingPatch {
  return {
    id: 'patch_1',
    taskId: 'task_1',
    filePath: 'src/index.ts',
    changeType: 'modified',
    status: 'pending',
    additions: 1,
    deletions: 1,
    hunks: [
      {
        id: 'hunk_1',
        header: '@@ -1,2 +1,2 @@',
        oldStart: 1,
        oldLines: 2,
        newStart: 1,
        newLines: 2,
        lines: [
          { type: 'context', content: 'const a = 1;', oldLineNumber: 1, newLineNumber: 1 },
          { type: 'addition', content: 'const b = 2;', oldLineNumber: null, newLineNumber: 2 },
        ],
      },
    ],
    unifiedDiff: '@@ -1,2 +1,2 @@\n const a = 1;\n+const b = 2;',
    generatedByModel: 'qwen3-coder:free',
    timestamp: now,
    ...overrides,
  };
}

describe('pending patch protocol', () => {
  it('parses a well-formed patch and summarizes it', () => {
    const patch = pendingPatchSchema.parse(makePatch());
    expect(patch.status).toBe('pending');
    expect(summarizePatch(patch)).toMatchObject({
      id: 'patch_1',
      filePath: 'src/index.ts',
      additions: 1,
      deletions: 1,
    });
  });

  it('rejects invalid statuses and negative counters', () => {
    expect(() => pendingPatchSchema.parse(makePatch({ status: 'applied' as never }))).toThrow();
    expect(() => pendingPatchSchema.parse(makePatch({ additions: -1 }))).toThrow();
  });

  it('accepts the hunk decisions and no-newline markers emitted by the patch store', () => {
    const patch = pendingPatchSchema.parse(
      makePatch({
        hunks: [
          {
            id: 'hunk_1',
            header: '@@ -1 +1 @@',
            oldStart: 1,
            oldLines: 1,
            newStart: 1,
            newLines: 1,
            lines: [],
            oldNoNewline: true,
            newNoNewline: true,
          },
        ],
        hunkDecisions: [{ hunkId: 'hunk_1', decision: 'approved' }],
      }),
    );

    expect(patch.hunkDecisions).toEqual([{ hunkId: 'hunk_1', decision: 'approved' }]);
    expect(patch.hunks[0]?.oldNoNewline).toBe(true);
  });

  it('defaults hunk decisions when the payload predates them', () => {
    expect(pendingPatchSchema.parse(makePatch()).hunkDecisions).toEqual([]);
  });

  it('parses approve/deny decisions with optional reason', () => {
    expect(
      patchDecisionSchema.parse({ patchId: 'patch_1', decision: 'denied', reason: 'unsafe' }),
    ).toEqual({
      patchId: 'patch_1',
      decision: 'denied',
      reason: 'unsafe',
    });
  });
});

describe('handoff protocol', () => {
  it('accepts a complete snapshot', () => {
    const snapshot = handoffSnapshotSchema.parse({
      version: 1,
      taskId: 'task_1',
      goal: 'Fix the login redirect loop',
      constraints: ['Do not change public APIs'],
      repository: {
        workspaceName: 'vektoris',
        rootPath: '/workspace/vektoris',
        branch: 'fix/login-loop',
        fileTree: ['src/index.ts', 'src/auth.ts'],
        totalFiles: 2,
        truncated: false,
      },
      modifiedFiles: [
        { filePath: 'src/auth.ts', changeType: 'modified', additions: 4, deletions: 1 },
      ],
      stagedPatches: [
        makePatch({
          hunkDecisions: [
            { hunkId: 'hunk_1', decision: 'approved' },
            { hunkId: 'hunk_2', decision: 'pending' },
          ],
        }),
      ],
      history: [{ role: 'user', content: 'Please fix the redirect' }],
      pendingInstructions: ['Run the auth tests'],
      lastProviderId: 'openrouter',
      reason: 'rate_limited',
      lastError: 'HTTP 429',
      attempt: 1,
      createdAt: now,
    });

    expect(snapshot.stagedPatches).toHaveLength(1);
    expect(snapshot.stagedPatches[0]?.hunkDecisions).toEqual([
      { hunkId: 'hunk_1', decision: 'approved' },
      { hunkId: 'hunk_2', decision: 'pending' },
    ]);
    expect(snapshot.reason).toBe('rate_limited');
  });

  it('rejects a snapshot without a goal or with an unknown reason', () => {
    expect(() =>
      handoffSnapshotSchema.parse({
        version: 1,
        taskId: 'task_1',
        goal: '',
        constraints: [],
        repository: {
          workspaceName: 'w',
          rootPath: '/w',
          fileTree: [],
          totalFiles: 0,
        },
        modifiedFiles: [],
        stagedPatches: [],
        history: [],
        pendingInstructions: [],
        lastProviderId: null,
        reason: 'rate_limited',
        attempt: 0,
        createdAt: now,
      }),
    ).toThrow();

    expect(() =>
      handoffSnapshotSchema.parse({
        version: 1,
        taskId: 'task_1',
        goal: 'goal',
        constraints: [],
        repository: {
          workspaceName: 'w',
          rootPath: '/w',
          fileTree: [],
          totalFiles: 0,
        },
        modifiedFiles: [],
        stagedPatches: [],
        history: [],
        pendingInstructions: [],
        lastProviderId: null,
        reason: 'meteor_strike',
        attempt: 0,
        createdAt: now,
      }),
    ).toThrow();
  });
});

describe('bridge protocol', () => {
  it('parses prompts, approvals, denials and interrupts', () => {
    expect(bridgeCommandSchema.parse({ type: 'prompt', prompt: 'Add tests' })).toMatchObject({
      type: 'prompt',
      prompt: 'Add tests',
    });
    expect(bridgeCommandSchema.parse({ type: 'approve_patch', patchId: 'patch_1' }).type).toBe(
      'approve_patch',
    );
    expect(
      bridgeCommandSchema.parse({ type: 'deny_patch', patchId: 'patch_1', reason: 'no' }).type,
    ).toBe('deny_patch');
    expect(bridgeCommandSchema.parse({ type: 'interrupt', taskId: 'task_1' }).type).toBe(
      'interrupt',
    );
  });

  it('rejects unknown commands and empty prompts', () => {
    expect(() => bridgeCommandSchema.parse({ type: 'write_file', path: 'x' })).toThrow();
    expect(() => bridgeCommandSchema.parse({ type: 'prompt', prompt: '  ' })).toThrow();
  });

  it('parses server events and provider status', () => {
    const status = providerStatusSchema.parse({
      providerId: 'groq',
      kind: 'cloud',
      state: 'healthy',
      consecutiveFailures: 0,
      updatedAt: now,
    });
    expect(status.state).toBe('healthy');

    const event = bridgeEventSchema.parse({
      type: 'agent_status',
      taskId: 'task_1',
      status: 'running',
      providerId: 'groq',
      updatedAt: now,
    });
    expect(event.type).toBe('agent_status');
  });

  it('parses permission requests for patch approval', () => {
    const request = permissionRequestSchema.parse({
      id: 'permission_1',
      taskId: 'task_1',
      kind: 'patch_approval',
      patchId: 'patch_1',
      filePath: 'src/index.ts',
      requestedByModel: 'qwen3-coder:free',
      createdAt: now,
    });
    const event = bridgeEventSchema.parse({ type: 'permission_request', request });
    expect(event.type).toBe('permission_request');
    if (event.type === 'permission_request') {
      expect(event.request.patchId).toBe('patch_1');
    }
  });

  it('validates QR pairing payload bounds', () => {
    expect(
      pairingPayloadSchema.parse({
        version: 1,
        ip: '192.168.1.10',
        port: 4310,
        sessionToken: 'token',
        workspaceName: 'vektoris',
        expiresAt: now,
      }).port,
    ).toBe(4310);

    expect(() =>
      pairingPayloadSchema.parse({
        version: 1,
        ip: '192.168.1.10',
        port: 70000,
        sessionToken: 'token',
        workspaceName: 'vektoris',
        expiresAt: now,
      }),
    ).toThrow();
  });

  it('tries the LAN address first and falls back to tailnet hosts', () => {
    const payload = pairingPayloadSchema.parse({
      version: 1,
      ip: '192.168.1.10',
      port: 47921,
      sessionToken: 'a token/with',
      workspaceName: 'vektoris',
      expiresAt: now,
      hosts: ['100.88.4.2', 'desktop.tailnet.ts.net:8443', 'wss://relay.example.com'],
    });
    expect(bridgeWebSocketUrls(payload)).toEqual([
      'ws://192.168.1.10:47921/ws?sessionToken=a%20token%2Fwith',
      'ws://100.88.4.2:47921/ws?sessionToken=a%20token%2Fwith',
      'ws://desktop.tailnet.ts.net:8443/ws?sessionToken=a%20token%2Fwith',
      'wss://relay.example.com/ws?sessionToken=a%20token%2Fwith',
    ]);
  });

  it('reads QRs from desktops that serialize an empty fingerprint', () => {
    const payload = pairingPayloadSchema.parse({
      version: 1,
      ip: '192.168.1.10',
      port: 47921,
      sessionToken: 'token',
      workspaceName: 'vektoris',
      expiresAt: now,
      fingerprint: null,
    });
    expect(payload.fingerprint).toBeUndefined();
    expect(bridgeWebSocketUrls(payload)).toEqual(['ws://192.168.1.10:47921/ws?sessionToken=token']);
  });

  it('keeps payloads without alternate hosts backward compatible', () => {
    const payload = pairingPayloadSchema.parse({
      version: 1,
      ip: '192.168.1.10',
      port: 47921,
      sessionToken: 'token',
      workspaceName: 'vektoris',
      expiresAt: now,
    });
    expect(bridgeWebSocketUrls(payload)).toEqual(['ws://192.168.1.10:47921/ws?sessionToken=token']);
    expect(() =>
      pairingPayloadSchema.parse({
        ...payload,
        hosts: [
          'a',
          'b',
          'c',
          'd',
          'e',
          'f',
          'g',
          'h',
          'i',
          'j',
          'k',
          'l',
          'm',
          'n',
          'o',
          'p',
          'q',
        ],
      }),
    ).toThrow();
  });
});
describe('conversation bridge protocol', () => {
  const session = {
    id: 'session_1',
    title: 'Nova conversa',
    workspaceRoot: '/repo',
    providerId: null,
    model: null,
    createdAt: now,
    updatedAt: now,
    messageCount: 1,
  };
  const message = {
    id: 'message_1',
    sessionId: 'session_1',
    seq: 0,
    role: 'user',
    content: 'oi',
    toolCalls: null,
    toolCallId: null,
    providerId: null,
    model: null,
    createdAt: now,
  };

  it('parses a chat history event with persisted messages', () => {
    const event = bridgeEventSchema.parse({
      type: 'chat_history',
      sessions: [session],
      session: { ...session, messages: [message] },
    });
    expect(event.type).toBe('chat_history');
    if (event.type !== 'chat_history') throw new Error('unexpected event');
    expect(event.session?.messages[0]?.content).toBe('oi');
  });

  it('accepts session ids on prompts and creates chats', () => {
    expect(
      bridgeCommandSchema.parse({ type: 'prompt', prompt: 'refatore', sessionId: 'session_1' }),
    ).toMatchObject({ sessionId: 'session_1' });
    expect(bridgeCommandSchema.parse({ type: 'new_chat_session' })).toEqual({
      type: 'new_chat_session',
    });
    expect(bridgeCommandSchema.parse({ type: 'request_chat', sessionId: 'session_1' })).toEqual({
      type: 'request_chat',
      sessionId: 'session_1',
    });
  });

  it('accepts renaming and deleting chats from the phone', () => {
    expect(
      bridgeCommandSchema.parse({
        type: 'rename_chat_session',
        sessionId: 'session_1',
        title: 'Corrigir o login',
      }),
    ).toEqual({ type: 'rename_chat_session', sessionId: 'session_1', title: 'Corrigir o login' });
    expect(
      bridgeCommandSchema.parse({ type: 'delete_chat_session', sessionId: 'session_1' }),
    ).toEqual({ type: 'delete_chat_session', sessionId: 'session_1' });
    expect(() =>
      bridgeCommandSchema.parse({ type: 'rename_chat_session', sessionId: 'session_1', title: '' }),
    ).toThrow();
    expect(() =>
      bridgeCommandSchema.parse({
        type: 'rename_chat_session',
        sessionId: 'session_1',
        title: 'x'.repeat(121),
      }),
    ).toThrow();
  });

  it('broadcasts the chat list on its own so every client stays in sync', () => {
    const event = bridgeEventSchema.parse({ type: 'chat_sessions', sessions: [session] });
    if (event.type !== 'chat_sessions') throw new Error('unexpected event');
    expect(event.sessions[0]?.id).toBe('session_1');
  });

  it('describes the active project and which folders the phone may open', () => {
    expect(bridgeCommandSchema.parse({ type: 'request_projects' })).toEqual({
      type: 'request_projects',
    });
    expect(bridgeCommandSchema.parse({ type: 'open_project', path: '/repo/other' })).toEqual({
      type: 'open_project',
      path: '/repo/other',
    });
    const event = bridgeEventSchema.parse({
      type: 'projects',
      current: { name: 'repo', path: '/repo' },
      recents: [{ name: 'other', path: '/repo/other' }],
    });
    if (event.type !== 'projects') throw new Error('unexpected event');
    // Omitted by an older desktop: the phone must stay in the safe, limited mode.
    expect(event.allowAnyPath).toBe(false);
    expect(event.recents.map((item) => item.name)).toEqual(['other']);
  });

  it('keeps server_hello backward compatible when sessions are absent', () => {
    const event = bridgeEventSchema.parse({
      type: 'server_hello',
      protocolVersion: 1,
      workspaceName: 'workspace',
      serverTime: now,
      providers: [],
      pendingPatches: [],
    });
    if (event.type !== 'server_hello') throw new Error('unexpected event');
    expect(event.sessions).toEqual([]);
    // A bridge that predates the version banner must still be accepted.
    expect(event.desktopVersion).toBeUndefined();
  });

  it('announces the desktop version so the phone can flag a mismatch', () => {
    const event = bridgeEventSchema.parse({
      type: 'server_hello',
      protocolVersion: 1,
      workspaceName: 'workspace',
      serverTime: now,
      providers: [],
      pendingPatches: [],
      sessions: [],
      desktopVersion: '1.2.0',
    });
    if (event.type !== 'server_hello') throw new Error('unexpected event');
    expect(event.desktopVersion).toBe('1.2.0');
  });

  it('carries a command request to the phone, with the exact command line', () => {
    const event = bridgeEventSchema.parse({
      type: 'command_requested',
      request: {
        id: 'cmd_1',
        tool: 'pnpm_test',
        description: 'pnpm test no projeto aberto\n(pnpm test)',
        sessionId: 'session_1',
        requestedAt: now,
      },
    });
    if (event.type !== 'command_requested') throw new Error('unexpected event');
    // The command line travels inside the description: the phone shows what runs.
    expect(event.request.description).toContain('pnpm test');
    expect(event.request.requestedAt).toBe(now);
  });

  it('answers a command by id only, so a phone cannot swap what runs', () => {
    expect(
      bridgeCommandSchema.safeParse({
        type: 'answer_command',
        id: 'cmd_1',
        approved: true,
        tool: 'pnpm_test',
      }).success,
    ).toBe(false);
    expect(
      bridgeCommandSchema.parse({ type: 'answer_command', id: 'cmd_1', approved: false }),
    ).toEqual({ type: 'answer_command', id: 'cmd_1', approved: false });
  });

  it('keeps server_hello backward compatible when commands are absent', () => {
    const event = bridgeEventSchema.parse({
      type: 'server_hello',
      protocolVersion: 1,
      workspaceName: 'workspace',
      serverTime: now,
      providers: [],
      pendingPatches: [],
    });
    if (event.type !== 'server_hello') throw new Error('unexpected event');
    expect(event.pendingCommands).toEqual([]);
    expect(event.commands).toEqual([]);
  });
});

import { describe, expect, it, vi } from 'vitest';
import type { ChatMessage } from './types';

vi.mock('@tauri-apps/plugin-notification', () => ({
  isPermissionGranted: vi.fn(async () => true),
  requestPermission: vi.fn(async () => 'granted'),
  sendNotification: vi.fn(),
}));

import { isFinalAssistantMessage, notificationPreview } from './notifications';

function message(overrides: Partial<ChatMessage> = {}): ChatMessage {
  return {
    id: 'message-1',
    sessionId: 'session-1',
    seq: 1,
    role: 'assistant',
    content: 'Pronto.',
    createdAt: '2026-04-12T12:00:00.000Z',
    ...overrides,
  };
}

describe('desktop notifications', () => {
  it('notifies only for the final assistant answer', () => {
    expect(isFinalAssistantMessage(message())).toBe(true);
    expect(isFinalAssistantMessage(message({ toolCalls: [{ id: 'call-1' }] }))).toBe(false);
    expect(isFinalAssistantMessage(message({ role: 'user' }))).toBe(false);
    expect(isFinalAssistantMessage(message({ content: '   ' }))).toBe(false);
  });

  it('strips code fences and markdown from the notification preview', () => {
    const preview = notificationPreview(
      '## Resumo\n\nUse `pnpm test`.\n\n```ts\nconst x = 1;\n```',
    );
    expect(preview).toBe('Resumo Use pnpm test. [código]');
  });

  it('truncates long previews', () => {
    const preview = notificationPreview('a'.repeat(300), 40);
    expect(preview).toHaveLength(40);
    expect(preview.endsWith('…')).toBe(true);
  });
});

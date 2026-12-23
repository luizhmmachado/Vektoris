import { describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { ChatPanel } from './ChatPanel';
import type { ChatSessionDetail } from '../lib/types';

const session: ChatSessionDetail = {
  id: 's1',
  title: 'Corrigir login',
  workspaceRoot: '/tmp/ws',
  providerId: 'groq',
  model: 'llama',
  createdAt: '2026-04-12T10:00:00.000Z',
  updatedAt: '2026-04-12T10:01:00.000Z',
  messageCount: 3,
  messages: [
    {
      id: 'm1',
      sessionId: 's1',
      seq: 1,
      role: 'user',
      content: 'Corrija o redirect',
      createdAt: '2026-04-12T10:00:00.000Z',
    },
    {
      id: 'm2',
      sessionId: 's1',
      seq: 2,
      role: 'tool',
      content: '["src/auth.ts"]',
      toolCallId: 'call_1',
      createdAt: '2026-04-12T10:00:10.000Z',
    },
    {
      id: 'm3',
      sessionId: 's1',
      seq: 3,
      role: 'assistant',
      content: 'Apliquei a correção no arquivo de autenticação.',
      providerId: 'groq',
      model: 'llama',
      createdAt: '2026-04-12T10:01:00.000Z',
    },
  ],
};

describe('ChatPanel', () => {
  it('renders the persisted transcript and the provider badge', () => {
    const markup = renderToStaticMarkup(
      <ChatPanel
        sessions={[session]}
        activeSessionId="s1"
        session={session}
        providers={[]}
        streaming={null}
        busy={false}
        hasWorkspace
        onSelectSession={vi.fn()}
        onNewSession={vi.fn()}
        onDeleteSession={vi.fn()}
        onOpenSettings={vi.fn()}
        onSuggestion={vi.fn()}
        onSendMessage={vi.fn()}
        onAbort={vi.fn()}
      />,
    );
    expect(markup).toContain('Corrija o redirect');
    expect(markup).toContain('Apliquei a correção');
    expect(markup).toContain('groq');
    expect(markup).toContain('src/auth.ts');
    expect(markup).toContain('Corrigir login');
  });

  it('renders the empty state when there is no workspace', () => {
    const markup = renderToStaticMarkup(
      <ChatPanel
        sessions={[]}
        activeSessionId={null}
        session={null}
        providers={[]}
        streaming={null}
        busy={false}
        hasWorkspace={false}
        onSelectSession={vi.fn()}
        onNewSession={vi.fn()}
        onDeleteSession={vi.fn()}
        onOpenSettings={vi.fn()}
        onSuggestion={vi.fn()}
        onSendMessage={vi.fn()}
        onAbort={vi.fn()}
      />,
    );
    expect(markup).toContain('Abra um workspace');
  });

  it('offers a cancel button while a provider is streaming', () => {
    const markup = renderToStaticMarkup(
      <ChatPanel
        sessions={[session]}
        activeSessionId="s1"
        session={session}
        providers={[]}
        streaming={{ text: 'parcial', providerId: 'groq' }}
        busy
        hasWorkspace
        onSelectSession={vi.fn()}
        onNewSession={vi.fn()}
        onDeleteSession={vi.fn()}
        onOpenSettings={vi.fn()}
        onSuggestion={vi.fn()}
        onSendMessage={vi.fn()}
        onAbort={vi.fn()}
      />,
    );
    expect(markup).toContain('Cancelar');
    expect(markup).toContain('parcial');
  });

  it('shows the request outcome after the provider stops streaming', () => {
    const failed = renderToStaticMarkup(
      <ChatPanel
        sessions={[session]}
        activeSessionId="s1"
        session={session}
        providers={[]}
        streaming={null}
        busy={false}
        status={{ kind: 'error', message: 'Falha na requisição: limite de uso atingido' }}
        hasWorkspace
        onSelectSession={vi.fn()}
        onNewSession={vi.fn()}
        onDeleteSession={vi.fn()}
        onOpenSettings={vi.fn()}
        onSuggestion={vi.fn()}
        onSendMessage={vi.fn()}
        onAbort={vi.fn()}
      />,
    );
    expect(failed).toContain('Falha na requisição: limite de uso atingido');
    expect(failed).toContain('is-error');

    const succeeded = renderToStaticMarkup(
      <ChatPanel
        sessions={[session]}
        activeSessionId="s1"
        session={session}
        providers={[]}
        streaming={null}
        busy={false}
        status={{ kind: 'success', message: 'Requisição concluída · Respondido por groq' }}
        hasWorkspace
        onSelectSession={vi.fn()}
        onNewSession={vi.fn()}
        onDeleteSession={vi.fn()}
        onOpenSettings={vi.fn()}
        onSuggestion={vi.fn()}
        onSendMessage={vi.fn()}
        onAbort={vi.fn()}
      />,
    );
    expect(succeeded).toContain('Requisição concluída');
    expect(succeeded).toContain('is-success');
  });

  // The conversation window must be sendable from inside: without a composer
  // the only way to reply was to close it and resend from the review screen.
  it('renders a composer for the next message', () => {
    const markup = renderToStaticMarkup(
      <ChatPanel
        sessions={[session]}
        activeSessionId="s1"
        session={session}
        providers={[]}
        streaming={null}
        busy={false}
        hasWorkspace
        onSelectSession={vi.fn()}
        onNewSession={vi.fn()}
        onDeleteSession={vi.fn()}
        onOpenSettings={vi.fn()}
        onSuggestion={vi.fn()}
        onSendMessage={vi.fn()}
        onAbort={vi.fn()}
      />,
    );
    expect(markup).toContain('Mensagem para a IA');
    expect(markup).toContain('Escreva a próxima mensagem');
    expect(markup).toContain('Enviar');
  });
});

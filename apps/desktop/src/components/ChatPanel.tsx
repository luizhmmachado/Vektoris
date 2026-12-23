import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type {
  ChatMessage,
  ChatSessionDetail,
  ChatSessionSummary,
  ProviderPreset,
} from '../lib/types';
import { Markdown } from './Markdown';

export interface ChatRunStatus {
  kind: 'success' | 'error' | 'info';
  message: string;
}

interface ChatPanelProps {
  sessions: ChatSessionSummary[];
  activeSessionId: string | null;
  session: ChatSessionDetail | null;
  providers: ProviderPreset[];
  streaming: { text: string; providerId: string } | null;
  busy: boolean;
  status?: ChatRunStatus | null;
  hasWorkspace: boolean;
  onSelectSession: (sessionId: string) => void;
  onNewSession: () => void;
  onDeleteSession: (sessionId: string) => void;
  onOpenSettings: () => void;
  onSuggestion: (prompt: string) => void;
  onSendMessage: (prompt: string) => void;
  onAbort: () => void;
}

const SUGGESTIONS = [
  'Explique a arquitetura deste workspace e os principais pontos de entrada.',
  'Revise as mudanças pendentes e aponte riscos antes de aplicar.',
  'Implemente a próxima tarefa pendente e proponha o diff para revisão.',
];

function providerLabel(providers: ProviderPreset[], providerId?: string | null): string {
  if (!providerId) return 'auto';
  return providers.find((provider) => provider.id === providerId)?.displayName ?? providerId;
}

function timeLabel(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  return date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
}

function MessageBubble({
  message,
  providers,
}: {
  message: ChatMessage;
  providers: ProviderPreset[];
}) {
  if (message.role === 'tool') {
    const output = message.content ?? '';
    return (
      <details className="chat-tool">
        <summary className="mono">tool result · {message.toolCallId ?? 'call'}</summary>
        <pre>{output.length > 6000 ? output.slice(0, 6000) + '\n…' : output}</pre>
      </details>
    );
  }
  if (message.role === 'system') {
    return <div className="chat-system mono">{message.content}</div>;
  }
  const assistant = message.role === 'assistant';
  return (
    <article className={'chat-message ' + (assistant ? 'is-assistant' : 'is-user')}>
      <header className="chat-message-head mono">
        <span>{assistant ? providerLabel(providers, message.providerId) : 'você'}</span>
        <span>{timeLabel(message.createdAt)}</span>
      </header>
      <div className="chat-message-body">
        {message.content && message.content.length > 0 ? <Markdown text={message.content} /> : '…'}
      </div>
    </article>
  );
}

export function ChatPanel({
  sessions,
  activeSessionId,
  session,
  providers,
  streaming,
  busy,
  status,
  hasWorkspace,
  onSelectSession,
  onNewSession,
  onDeleteSession,
  onOpenSettings,
  onSuggestion,
  onSendMessage,
  onAbort,
}: ChatPanelProps) {
  const endRef = useRef<HTMLDivElement | null>(null);
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const inputRef = useRef<HTMLTextAreaElement | null>(null);
  const [draft, setDraft] = useState('');
  // New output only follows the end while the reader is already there; otherwise
  // scrolling up to reread an earlier answer would be yanked back on every token.
  const stuckRef = useRef(true);
  const [stuck, setStuck] = useState(true);
  const messages = session?.messages ?? [];
  const isEmpty = messages.length === 0;
  const activeProvider = useMemo(
    () => providerLabel(providers, streaming?.providerId ?? session?.providerId),
    [providers, session?.providerId, streaming?.providerId],
  );

  useEffect(() => {
    if (!stuckRef.current) return;
    endRef.current?.scrollIntoView?.({ block: 'end' });
  }, [messages.length, streaming?.text]);

  // A new conversation starts at its end even if the previous one was scrolled up.
  useEffect(() => {
    stuckRef.current = true;
    setStuck(true);
  }, [activeSessionId]);

  const onScroll = useCallback(() => {
    const element = scrollRef.current;
    if (!element) return;
    const near = element.scrollHeight - element.scrollTop - element.clientHeight < 48;
    stuckRef.current = near;
    setStuck(near);
  }, []);

  const jumpToEnd = useCallback(() => {
    stuckRef.current = true;
    setStuck(true);
    endRef.current?.scrollIntoView?.({ block: 'end' });
  }, []);

  const submitDraft = useCallback(() => {
    const prompt = draft.trim();
    if (!prompt || busy || !hasWorkspace) {
      return;
    }
    setDraft('');
    onSendMessage(prompt);
  }, [busy, draft, hasWorkspace, onSendMessage]);

  // The panel is a conversation, not a transcript: the composer is ready to
  // type into as soon as it opens and again as soon as a reply finishes.
  useEffect(() => {
    if (!busy) {
      inputRef.current?.focus({ preventScroll: true });
    }
  }, [busy]);

  return (
    <section className="panel chat-panel">
      <header className="chat-header">
        <div className="chat-heading">
          <span className="mono eyebrow">CONVERSA</span>
          <h2>{session?.title ?? 'Nova conversa'}</h2>
          <span className="mono chat-meta">
            {messages.length} mensagens · {activeProvider}
          </span>
        </div>
        <div className="chat-actions">
          <select
            className="chat-session-select mono"
            aria-label="Conversa"
            value={activeSessionId ?? ''}
            onChange={(event) => onSelectSession(event.target.value)}
            disabled={sessions.length === 0}
          >
            {sessions.length === 0 ? <option value="">nenhuma conversa</option> : null}
            {sessions.map((item) => (
              <option key={item.id} value={item.id}>
                {item.title} · {new Date(item.updatedAt).toLocaleDateString()}
              </option>
            ))}
          </select>
          <button type="button" className="mini-button" onClick={onNewSession}>
            + Nova
          </button>
          {activeSessionId ? (
            <button
              type="button"
              className="mini-button chat-delete"
              aria-label="Excluir conversa"
              onClick={() => onDeleteSession(activeSessionId)}
            >
              Excluir
            </button>
          ) : null}
        </div>
      </header>

      <div className="chat-scroll" ref={scrollRef} onScroll={onScroll}>
        {isEmpty ? (
          <div className="chat-empty">
            <h3>Converse com a sua cadeia de IAs</h3>
            <p>
              O histórico fica salvo neste computador. Quando uma IA atinge o limite gratuito, o
              contexto é resumido e a próxima da cadeia assume automaticamente.
            </p>
            {!hasWorkspace ? (
              <p className="chat-warning">
                Abra um workspace para permitir que os agentes leiam arquivos e proponham diffs.
              </p>
            ) : null}
            <div className="chat-suggestions">
              {SUGGESTIONS.map((suggestion) => (
                <button key={suggestion} type="button" onClick={() => onSuggestion(suggestion)}>
                  {suggestion}
                </button>
              ))}
            </div>
            <button type="button" className="chat-settings-link mono" onClick={onOpenSettings}>
              como conectar uma IA ou ajustar a cadeia →
            </button>
          </div>
        ) : null}

        {messages.map((message) =>
          message.role === 'assistant' && !message.content && message.toolCalls ? null : (
            <MessageBubble key={message.id} message={message} providers={providers} />
          ),
        )}

        {streaming ? (
          <article className="chat-message is-assistant is-streaming">
            <header className="chat-message-head mono">
              <span>{providerLabel(providers, streaming.providerId)}</span>
              <span className="chat-stream-meta">
                escrevendo…
                <button type="button" className="mini-button chat-abort" onClick={onAbort}>
                  Cancelar
                </button>
              </span>
            </header>
            <div className="chat-message-body">
              {streaming.text ? <Markdown text={streaming.text} /> : '…'}
              <span className="chat-caret" aria-hidden="true" />
            </div>
          </article>
        ) : busy ? (
          <div className="chat-typing mono">
            <span className="chat-caret" aria-hidden="true" />
            <span>roteando para o próximo provedor disponível</span>
          </div>
        ) : null}
        {status ? (
          <div
            className={`chat-run-status is-${status.kind} mono`}
            role="status"
            aria-live="polite"
          >
            {status.message}
          </div>
        ) : null}
        <div ref={endRef} />
      </div>
      {!stuck && !isEmpty ? (
        <button type="button" className="chat-jump mono" onClick={jumpToEnd}>
          ↓ ir para o fim
        </button>
      ) : null}
      <form
        className="chat-composer"
        onSubmit={(event) => {
          event.preventDefault();
          submitDraft();
        }}
      >
        <textarea
          ref={inputRef}
          aria-label="Mensagem para a IA"
          placeholder={
            hasWorkspace ? 'Escreva a próxima mensagem…' : 'Abra um workspace para conversar'
          }
          value={draft}
          rows={2}
          disabled={!hasWorkspace}
          onChange={(event) => setDraft(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'Enter' && !event.shiftKey) {
              event.preventDefault();
              submitDraft();
            }
          }}
        />
        <button
          type="submit"
          className="send-button"
          disabled={busy || !hasWorkspace || !draft.trim()}
        >
          {busy ? 'Aguardando…' : 'Enviar'}
        </button>
      </form>
    </section>
  );
}

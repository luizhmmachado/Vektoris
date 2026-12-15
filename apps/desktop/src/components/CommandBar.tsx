import type { ChangeEvent } from 'react';

interface CommandBarProps {
  value: string;
  mode: 'auto' | 'pinned';
  running: boolean;
  busy: boolean;
  sessionId: string;
  onChange: (value: string) => void;
  onModeChange: (mode: 'auto' | 'pinned') => void;
  onSend: () => void;
  onCancel: () => void;
  /** Replaces the default prompt hint, e.g. while a command waits for an answer. */
  placeholder?: string;
  /** A permission request waiting for this window: answered right here. */
  request?: { description: string } | null;
  onDecide?: (approved: boolean) => void;
}

function sessionLabel(sessionId: string): string {
  const digits = sessionId.replace(/\D/g, '');
  if (digits.length >= 4) return digits.slice(-4);
  return sessionId.slice(-4).padStart(4, '0');
}

export function CommandBar({
  value,
  mode,
  running,
  busy,
  sessionId,
  onChange,
  onModeChange,
  onSend,
  onCancel,
  placeholder,
  request,
  onDecide,
}: CommandBarProps) {
  const handleChange = (event: ChangeEvent<HTMLInputElement>) => onChange(event.target.value);

  return (
    <form
      className="prompt-panel"
      onSubmit={(event) => {
        event.preventDefault();
        onSend();
      }}
    >
      <div className="prompt-heading">
        <h2>{request ? 'A IA pediu permissão' : 'Enviar outro prompt'}</h2>
        <span className="prompt-session">Sessão {sessionLabel(sessionId)}</span>
      </div>

      {request ? (
        <div className="prompt-request" role="alert">
          <span className="mono eyebrow">O AGENTE QUER USAR ESTA FERRAMENTA</span>
          <pre className="mono prompt-request-detail">{request.description}</pre>
          <span className="prompt-request-actions">
            <button
              type="button"
              className="mini-button is-danger"
              onClick={() => onDecide?.(false)}
            >
              Recusar
            </button>
            <button type="button" className="mini-button" onClick={() => onDecide?.(true)}>
              Autorizar
            </button>
          </span>
        </div>
      ) : null}

      <div className="prompt-field">
        <span className="prompt-glyph" aria-hidden="true">
          <svg viewBox="0 0 15 15" width="15" height="15">
            <path
              d="M2.5 3.5 7 7.5 2.5 11.5M8 11.5h4.5"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.6"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          </svg>
        </span>
        <input
          type="text"
          value={value}
          placeholder={placeholder ?? 'Descreva o próximo ajuste…'}
          onChange={handleChange}
          aria-label="Prompt para a IA"
        />

        <div className="mode-switch" role="group" aria-label="Modo de roteamento">
          <button
            type="button"
            className={mode === 'auto' ? 'mode-option is-active' : 'mode-option'}
            aria-pressed={mode === 'auto'}
            onClick={() => onModeChange('auto')}
          >
            Automático
          </button>
          <button
            type="button"
            className={mode === 'pinned' ? 'mode-option is-active' : 'mode-option'}
            aria-pressed={mode === 'pinned'}
            onClick={() => onModeChange('pinned')}
          >
            Modelo fixo
          </button>
        </div>

        {running || busy ? (
          <button type="button" className="send-button send-stop" onClick={onCancel}>
            Parar
          </button>
        ) : (
          <button type="submit" className="send-button" disabled={busy || !value.trim()}>
            Enviar prompt
            <svg viewBox="0 0 12 12" width="12" height="12" aria-hidden="true">
              <path
                d="M2.5 6h7M6.5 3l3 3-3 3"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.6"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
            </svg>
          </button>
        )}
      </div>
    </form>
  );
}

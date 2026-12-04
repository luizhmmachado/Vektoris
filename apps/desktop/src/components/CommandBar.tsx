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
}: CommandBarProps) {
  const handleChange = (event: ChangeEvent<HTMLInputElement>) => onChange(event.target.value);

  return (
    <form
      className="command-bar"
      onSubmit={(event) => {
        event.preventDefault();
        onSend();
      }}
    >
      <div className="command-label">
        <span className="mono eyebrow">ENVIAR OUTRO PROMPT</span>
        <span className="mono command-session">SESSÃO {sessionId.slice(-8)}</span>
      </div>

      <div className="command-input">
        <input
          type="text"
          value={value}
          placeholder="Descreva a mudança que você quer fazer…"
          onChange={handleChange}
          aria-label="Prompt para a IA"
        />
      </div>

      <div className="command-tools">
        <label className="mode-select mono">
          <span className="sr-only">Modo de roteamento</span>
          <select
            value={mode}
            onChange={(event) => onModeChange(event.target.value === 'pinned' ? 'pinned' : 'auto')}
          >
            <option value="auto">Automático</option>
            <option value="pinned">Modelo fixo</option>
          </select>
        </label>

        {running || busy ? (
          <button type="button" className="action-button action-neutral command-stop" onClick={onCancel}>
            Parar
          </button>
        ) : (
          <button type="submit" className="action-button action-send" disabled={busy || !value.trim()}>
            Enviar prompt <kbd>⌘↵</kbd>
          </button>
        )}
      </div>
    </form>
  );
}

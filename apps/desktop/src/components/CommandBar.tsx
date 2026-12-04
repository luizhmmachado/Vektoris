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
        <span className="mono eyebrow">COMMAND INPUT</span>
        <span className="mono command-session">FOLLOW-UP / SESSION {sessionId}</span>
      </div>

      <div className="command-input">
        <input
          type="text"
          value={value}
          placeholder="Instruct active agent or queue follow-up..."
          onChange={handleChange}
          aria-label="Agent instruction"
        />
      </div>

      <div className="command-tools">
        <label className="mode-select mono">
          <span className="sr-only">Routing mode</span>
          <select
            value={mode}
            onChange={(event) => onModeChange(event.target.value === 'pinned' ? 'pinned' : 'auto')}
          >
            <option value="auto">Auto Free Pool</option>
            <option value="pinned">Pinned Model</option>
          </select>
        </label>

        {running || busy ? (
          <button type="button" className="action-button action-neutral" onClick={onCancel}>
            Stop
          </button>
        ) : (
          <button type="submit" className="action-button action-send" disabled={busy || !value.trim()}>
            Send <kbd>⌘↵</kbd>
          </button>
        )}
      </div>
    </form>
  );
}

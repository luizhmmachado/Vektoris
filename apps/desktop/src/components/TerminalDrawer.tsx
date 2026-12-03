import { useEffect, useRef, useState } from 'react';

interface TerminalDrawerProps {
  open: boolean;
  output: string;
  processId: string | null;
  running: boolean;
  onClose: () => void;
  onSend: (data: string) => void;
  onCancel: () => void;
}

export function TerminalDrawer({
  open,
  output,
  processId,
  running,
  onClose,
  onSend,
  onCancel,
}: TerminalDrawerProps) {
  const [input, setInput] = useState('');
  const outputRef = useRef<HTMLPreElement>(null);

  useEffect(() => {
    if (outputRef.current) {
      outputRef.current.scrollTop = outputRef.current.scrollHeight;
    }
  }, [output, open]);

  if (!open) {
    return null;
  }

  return (
    <div className="terminal-drawer">
      <header className="terminal-head">
        <div className="terminal-title">
          <span className="mono eyebrow">AGENT PTY</span>
          <span className="mono">{processId ?? 'no process'}</span>
        </div>
        <div className="terminal-actions">
          {running ? (
            <button type="button" className="mini-button mini-deny" onClick={onCancel}>
              Kill
            </button>
          ) : null}
          <button type="button" className="icon-button" onClick={onClose} aria-label="Close terminal">
            ✕
          </button>
        </div>
      </header>

      <pre className="terminal-output mono" ref={outputRef}>
        {output || 'Waiting for agent output...'}
      </pre>

      <form
        className="terminal-input"
        onSubmit={(event) => {
          event.preventDefault();
          if (!input.trim()) {
            return;
          }
          onSend(input.endsWith('\n') ? input : `${input}\n`);
          setInput('');
        }}
      >
        <span className="mono prompt">❯</span>
        <input
          type="text"
          className="mono"
          value={input}
          placeholder="Send input to the PTY (OAuth codes, confirmations…)"
          onChange={(event) => setInput(event.target.value)}
        />
        <button type="submit" className="mini-button" disabled={!input.trim()}>
          Send
        </button>
      </form>
    </div>
  );
}

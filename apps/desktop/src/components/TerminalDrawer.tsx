import { forwardRef, useEffect, useImperativeHandle, useRef, type Ref } from 'react';
import { FitAddon } from '@xterm/addon-fit';
import { Terminal } from '@xterm/xterm';
import '@xterm/xterm/css/xterm.css';

export interface TerminalHandle {
  write: (data: Uint8Array | string) => void;
  clear: () => void;
  focus: () => void;
}

interface TerminalDrawerProps {
  open: boolean;
  textOutput: string;
  processId: string | null;
  running: boolean;
  onClose: () => void;
  onInput: (data: string) => void;
  onResize: (cols: number, rows: number) => void;
  onCancel: () => void;
}

function stripAnsi(value: string): string {
  return value
    .replace(/\u001b\][^\u0007\u001b]*(?:\u0007|\u001b\\)/g, '')
    .replace(/\u001b\[[0-9;?]*[ -/]*[@-~]/g, '')
    .replace(/\u001b[@-Z\\-_]/g, '');
}

export const TerminalDrawer = forwardRef(function TerminalDrawer(
  {
    open,
    textOutput,
    processId,
    running,
    onClose,
    onInput,
    onResize,
    onCancel,
  }: TerminalDrawerProps,
  ref: Ref<TerminalHandle>,
) {
  const hostRef = useRef<HTMLDivElement>(null);
  const terminalRef = useRef<Terminal | null>(null);
  const fitRef = useRef<FitAddon | null>(null);
  const pendingRef = useRef<Array<Uint8Array | string>>([]);
  const onInputRef = useRef(onInput);
  const onResizeRef = useRef(onResize);
  onInputRef.current = onInput;
  onResizeRef.current = onResize;

  useImperativeHandle(
    ref,
    () => ({
      write: (data) => {
        if (terminalRef.current) {
          terminalRef.current.write(data);
        } else {
          pendingRef.current.push(data);
        }
      },
      clear: () => {
        pendingRef.current = [];
        terminalRef.current?.clear();
      },
      focus: () => terminalRef.current?.focus(),
    }),
    [],
  );

  const createdRef = useRef(false);
  const subscriptionsRef = useRef<(() => void) | null>(null);

  useEffect(() => {
    if (!open || createdRef.current || !hostRef.current) {
      return;
    }
    createdRef.current = true;

    const terminal = new Terminal({
      convertEol: false,
      cursorBlink: true,
      scrollback: 8000,
      fontSize: 11,
      lineHeight: 1.2,
      fontFamily: '"JetBrains Mono", ui-monospace, SFMono-Regular, Menlo, Consolas, monospace',
      theme: {
        background: '#0a0b0c',
        foreground: '#c8d0da',
        cursor: '#81d496',
        selectionBackground: '#2a3138',
      },
    });
    const fit = new FitAddon();
    terminal.loadAddon(fit);
    terminal.open(hostRef.current);
    terminalRef.current = terminal;
    fitRef.current = fit;

    for (const chunk of pendingRef.current) {
      terminal.write(chunk);
    }
    pendingRef.current = [];

    const syncSize = () => {
      const host = hostRef.current;
      if (!host || host.clientWidth === 0 || host.clientHeight === 0) {
        return;
      }
      try {
        fit.fit();
      } catch {
        return;
      }
      onResizeRef.current(terminal.cols, terminal.rows);
    };

    const dataSubscription = terminal.onData((data) => onInputRef.current(data));
    const observer = new ResizeObserver(() => syncSize());
    observer.observe(hostRef.current);
    syncSize();

    subscriptionsRef.current = () => {
      observer.disconnect();
      dataSubscription.dispose();
      terminal.dispose();
      terminalRef.current = null;
      fitRef.current = null;
    };
  }, [open]);

  useEffect(
    () => () => {
      subscriptionsRef.current?.();
    },
    [],
  );

  useEffect(() => {
    if (!open) {
      return undefined;
    }
    const frame = window.requestAnimationFrame(() => {
      const terminal = terminalRef.current;
      const fit = fitRef.current;
      const host = hostRef.current;
      if (!terminal || !fit || !host || host.clientWidth === 0) {
        return;
      }
      try {
        fit.fit();
      } catch {
        return;
      }
      onResizeRef.current(terminal.cols, terminal.rows);
      terminal.focus();
    });
    return () => window.cancelAnimationFrame(frame);
  }, [open]);

  const plainOutput = stripAnsi(textOutput);
  const verificationUrl = plainOutput.match(/https?:\/\/[^\s)]+/i)?.[0];
  const deviceCode = plainOutput.match(/(?:code|device code)\s*[:=]\s*([A-Z0-9-]{4,})/i)?.[1];

  return (
    <div className={`terminal-drawer${open ? '' : ' terminal-hidden'}`}>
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
          <button
            type="button"
            className="icon-button"
            onClick={onClose}
            aria-label="Fechar terminal"
          >
            ✕
          </button>
        </div>
      </header>

      <div className="terminal-host" ref={hostRef} onClick={() => terminalRef.current?.focus()} />

      {verificationUrl || deviceCode ? (
        <section className="oauth-card">
          <span className="mono eyebrow">DEVICE AUTH</span>
          {deviceCode ? (
            <div className="oauth-code-row">
              <code>{deviceCode}</code>
              <button
                type="button"
                className="mini-button"
                onClick={() => void navigator.clipboard?.writeText(deviceCode)}
              >
                Copiar código
              </button>
            </div>
          ) : null}
          {verificationUrl ? (
            <div className="oauth-code-row">
              <a
                className="mono oauth-link"
                href={verificationUrl}
                target="_blank"
                rel="noreferrer"
              >
                {verificationUrl}
              </a>
              <button
                type="button"
                className="mini-button"
                onClick={() => void navigator.clipboard?.writeText(verificationUrl)}
              >
                Copiar link
              </button>
            </div>
          ) : (
            <span className="mono muted">Digite o código acima no fluxo de verificação.</span>
          )}
          <span className="mono muted">
            Este terminal é interativo: use as setas e Enter diretamente nele.
          </span>
        </section>
      ) : null}
    </div>
  );
});

import { Component, type ErrorInfo, type ReactNode } from 'react';

interface ErrorBoundaryProps {
  children: ReactNode;
}

interface ErrorBoundaryState {
  error: Error | null;
}

/**
 * A render error used to unmount the whole tree and leave a black window, with no
 * hint about what broke. Keeping the failure on screen turns that into something
 * the user can report (and retry) instead of a frozen image.
 */
export class ErrorBoundary extends Component<ErrorBoundaryProps, ErrorBoundaryState> {
  override state: ErrorBoundaryState = { error: null };

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    return { error };
  }

  override componentDidCatch(error: Error, info: ErrorInfo) {
    console.error('Vektoris render error:', error, info.componentStack);
  }

  override render() {
    const { error } = this.state;
    if (!error) {
      return this.props.children;
    }
    return (
      <div className="fatal-screen">
        <span className="section-eyebrow">Erro de interface</span>
        <h1>Esta tela não terminou de carregar</h1>
        <p>
          Nada do seu trabalho foi perdido: projetos, conversas, chaves e a configuração da cadeia
          continuam salvos.
        </p>
        <pre className="mono">{error.message || String(error)}</pre>
        <div className="fatal-actions">
          <button
            type="button"
            className="action-button action-approve"
            onClick={() => this.setState({ error: null })}
          >
            Tentar de novo
          </button>
          <button type="button" className="action-button" onClick={() => window.location.reload()}>
            Recarregar
          </button>
        </div>
      </div>
    );
  }
}

import { useState } from 'react';

interface PromptScreenProps {
  value: string;
  running: boolean;
  busy: boolean;
  ready: boolean;
  onChange: (value: string) => void;
  onSend: () => void;
  onNeedProject: () => void;
}

/**
 * Figma "Desktop · Prompt": one big card for the question, the model row inside
 * it, and the send button on the right of the caption.
 */
export function PromptScreen({
  value,
  running,
  busy,
  ready,
  onChange,
  onSend,
  onNeedProject,
}: PromptScreenProps) {
  const [automatic, setAutomatic] = useState(true);
  const canSend = ready && value.trim().length > 0 && !busy;

  return (
    <div className="page-column">
      <span className="step-line">2 de 3 · Prompt</span>
      <h1 className="page-title">O que você quer mudar?</h1>
      <p className="page-subtitle">Nada será gravado no projeto antes da sua aprovação.</p>

      <div className="prompt-card">
        <label className="prompt-card-body">
          <span className="field-label">Seu prompt</span>
          <textarea
            className="prompt-input"
            value={value}
            placeholder="Descreva a mudança. As IAs da cadeia propõem, você revisa antes de aplicar."
            aria-label="Seu prompt"
            onChange={(event) => onChange(event.target.value)}
          />
        </label>
        <div className="prompt-card-rule" />
        <label className="prompt-model">
          <span>
            <span className="prompt-model-label">Modelo</span>
            <strong>{automatic ? 'Seleção automática' : 'Modelo fixado na cadeia'}</strong>
          </span>
          <select
            className="prompt-model-select"
            aria-label="Escolha do modelo"
            value={automatic ? 'auto' : 'pinned'}
            onChange={(event) => setAutomatic(event.target.value === 'auto')}
          >
            <option value="auto">Seleção automática</option>
            <option value="pinned">Manter o último modelo</option>
          </select>
        </label>
      </div>

      <div className="prompt-send-row">
        <span className="page-subtitle">Depois do envio: revisar mudanças</span>
        {ready ? (
          <button type="button" className="button-primary" disabled={!canSend} onClick={onSend}>
            {running ? 'Enviando…' : 'Enviar prompt'}
          </button>
        ) : (
          <button type="button" className="button-primary" onClick={onNeedProject}>
            Abrir um projeto
          </button>
        )}
      </div>
    </div>
  );
}

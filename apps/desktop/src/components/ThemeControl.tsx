import type { ResolvedTheme, ThemePreference } from '../lib/theme';

interface ThemeControlProps {
  theme: ResolvedTheme;
  preference: ThemePreference;
  onChoose: (preference: ThemePreference) => void;
}

const OPTIONS: { id: ThemePreference; label: string }[] = [
  { id: 'system', label: 'Sistema' },
  { id: 'light', label: 'Claro' },
  { id: 'dark', label: 'Escuro' },
];

/** One segmented control for both shells: follow the OS, or force a theme. */
export function ThemeControl({ theme, preference, onChoose }: ThemeControlProps) {
  const next: ResolvedTheme = theme === 'dark' ? 'light' : 'dark';
  return (
    <div className="theme-control" role="group" aria-label="Tema da interface">
      {OPTIONS.map((option) => (
        <button
          key={option.id}
          type="button"
          className={`theme-item${preference === option.id ? ' is-active' : ''}`}
          aria-pressed={preference === option.id}
          onClick={() => onChoose(option.id)}
        >
          {option.label}
        </button>
      ))}
      <button
        type="button"
        className="theme-toggle"
        aria-label={next === 'dark' ? 'Mudar para o tema escuro' : 'Mudar para o tema claro'}
        onClick={() => onChoose(next)}
      >
        {next === 'dark' ? '☾' : '☀'}
      </button>
    </div>
  );
}

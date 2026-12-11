import type { ThemePreference } from '../lib/theme';

interface ThemeControlProps {
  preference: ThemePreference;
  onChoose: (preference: ThemePreference) => void;
}

const OPTIONS: { id: ThemePreference; label: string }[] = [
  { id: 'system', label: 'Sistema' },
  { id: 'light', label: 'Claro' },
  { id: 'dark', label: 'Escuro' },
];

/**
 * One segmented control for both shells: follow the OS, or force a theme.
 * The Figma frame has the three segments and nothing else, so there is no
 * extra switch beside them — the theme it draws is the one it shows.
 */
export function ThemeControl({ preference, onChoose }: ThemeControlProps) {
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
    </div>
  );
}

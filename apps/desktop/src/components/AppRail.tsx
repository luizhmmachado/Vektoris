import type { AppView } from '../lib/views';
import type { ResolvedTheme, ThemePreference } from '../lib/theme';
import { ThemeControl } from './ThemeControl';

interface AppRailProps {
  view: AppView;
  onView: (view: AppView) => void;
  connected: boolean;
  /**
   * Where the phone reaches this desktop: null while the bridge is starting,
   * otherwise the LAN label the Figma frame prints at the bottom.
   */
  bridgeLabel: string | null;
  theme: ResolvedTheme;
  themePreference: ThemePreference;
  onTheme: (preference: ThemePreference) => void;
}

const STEPS: { id: AppView; label: string }[] = [
  { id: 'projects', label: 'Projetos' },
  { id: 'prompt', label: 'Prompt' },
  { id: 'review', label: 'Revisão' },
];

/**
 * The Figma sidebar: brand, the four screens and the phone line at the bottom.
 * It belongs to the shell, so a screen cannot lose its way back.
 */
export function AppRail({
  view,
  onView,
  connected,
  bridgeLabel,
  theme,
  themePreference,
  onTheme,
}: AppRailProps) {
  return (
    <aside className="app-rail">
      <div className="rail-brand">Vektoris</div>
      <nav className="rail-menu" aria-label="Telas do Vektoris">
        {STEPS.map((item) => (
          <button
            key={item.id}
            type="button"
            className={`rail-item${view === item.id ? ' is-active' : ''}`}
            onClick={() => onView(item.id)}
            aria-current={view === item.id ? 'page' : undefined}
          >
            {item.label}
          </button>
        ))}
        <button
          type="button"
          className={`rail-item${view === 'settings' ? ' is-active' : ''}`}
          onClick={() => onView('settings')}
          aria-current={view === 'settings' ? 'page' : undefined}
        >
          Configurações
        </button>
      </nav>
      <div className="rail-foot">
        <div className="rail-connection">
          <span className="rail-status">
            {bridgeLabel === null
              ? 'Preparando a conexão'
              : connected
                ? 'Celular conectado'
                : 'Desktop sozinho'}
          </span>
          <span className="rail-status-muted">{bridgeLabel ?? 'rede local'}</span>
        </div>
        <ThemeControl theme={theme} preference={themePreference} onChoose={onTheme} />
      </div>
    </aside>
  );
}

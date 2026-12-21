import styles from './ThemeToggle.module.css';
import type { Theme } from '../lib/useTheme';

interface ThemeToggleProps {
  theme: Theme;
  onToggle: () => void;
}

export function ThemeToggle({ theme, onToggle }: ThemeToggleProps) {
  const isDark = theme === 'dark';
  const label = isDark ? 'Switch to light theme' : 'Switch to dark theme';

  return (
    <button
      type="button"
      className={styles.toggle}
      onClick={onToggle}
      aria-label={label}
      title={label}
    >
      <span className={styles.icon} data-theme-icon={theme} aria-hidden="true">
        {isDark ? (
          <svg viewBox="0 0 24 24" fill="none" focusable="false">
            <circle cx="12" cy="12" r="4.4" fill="currentColor" />
            <g
              stroke="currentColor"
              strokeWidth="1.6"
              strokeLinecap="round"
            >
              <path d="M12 2.4v2.1M12 19.5v2.1M21.6 12h-2.1M4.5 12H2.4M18.8 5.2l-1.5 1.5M6.7 17.3l-1.5 1.5M18.8 18.8l-1.5-1.5M6.7 6.7L5.2 5.2" />
            </g>
          </svg>
        ) : (
          <svg viewBox="0 0 24 24" fill="none" focusable="false">
            <path
              d="M20 14.5A8.2 8.2 0 0 1 9.5 4a8.2 8.2 0 1 0 10.5 10.5Z"
              fill="currentColor"
            />
          </svg>
        )}
      </span>
    </button>
  );
}

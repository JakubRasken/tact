import styles from './App.module.css';
import { Brand } from './components/Brand';
import { ThemeToggle } from './components/ThemeToggle';
import { AccountChip } from './components/AccountChip';
import { Hero } from './components/Hero';
import { Toast } from './components/Toast';
import { useMe } from './lib/useMe';
import { useTheme } from './lib/useTheme';

export default function App() {
  const { theme, toggleTheme } = useTheme();
  const { state, retry } = useMe();

  const statusMessage =
    state.status === 'loading'
      ? 'Loading your account'
      : state.status === 'success'
        ? `Signed in as ${state.user.email}`
        : '';

  return (
    <div className={styles.app}>
      <header className={styles.header}>
        <div className={styles.topbar}>
          <Brand />
          <div className={styles.controls}>
            <ThemeToggle theme={theme} onToggle={toggleTheme} />
            <AccountChip state={state} />
          </div>
        </div>
      </header>

      <main className={styles.main}>
        <Hero />
      </main>

      <footer className={styles.footer}>
        <span className={styles.footerBrand}>Tact</span>
      </footer>

      {state.status === 'error' ? (
        <Toast message={state.error} onRetry={retry} />
      ) : null}

      <p className="sr-only" role="status" aria-live="polite">
        {statusMessage}
      </p>
    </div>
  );
}

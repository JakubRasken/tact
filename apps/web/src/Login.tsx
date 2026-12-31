import { useState } from 'react';
import { ArrowRight, Kanban, LogOut } from 'lucide-react';
import { client } from './lib/api';
import styles from './Login.module.css';

export function Logout() {
  const [failed, setFailed] = useState(false);
  async function logout() {
    try {
      const result = await fetch('/api/auth/logout', { method: 'POST' });
      if (result.status !== 204 && result.status !== 401) throw new Error();
      client.clear();
      window.location.replace('/');
    } catch {
      setFailed(true);
    }
  }
  return <button className={styles.logout} onClick={logout}>
    <LogOut size={16} aria-hidden />{failed ? 'Sign out failed. Retry' : 'Sign out'}
  </button>;
}

export function Login() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  return (
    <main className={styles.screen}>
      <form className={styles.panel} onSubmit={async event => {
        event.preventDefault();
        if (busy) return;
        const password = new FormData(event.currentTarget).get('password');
        setBusy(true);
        setError('');
        try {
          const result = await fetch('/api/auth/login', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ password }),
          });
          if (result.status === 204) return window.location.reload();
          setError(result.status === 429 ? 'Too many attempts. Try again in 15 minutes.'
            : result.status === 401 ? 'Incorrect password.' : 'Sign-in unavailable. Try again later.');
        } catch {
          setError('Couldn’t reach Tact. Check your connection.');
        }
        setBusy(false);
      }}>
        <div className={styles.brand}><Kanban aria-hidden /> Tact</div>
        <h1>Sign in</h1>
        <label htmlFor="password">Owner password</label>
        <input id="password" name="password" type="password" autoComplete="current-password"
          required maxLength={512} />
        {error && <span role="alert">{error}</span>}
        <button disabled={busy}>{busy ? 'Signing in…' : 'Sign in'} <ArrowRight size={18} aria-hidden /></button>
      </form>
    </main>
  );
}

import { useId, useState } from 'react';
import { Droplet, Moon } from 'lucide-react';
import s from './Preferences.module.css';

function readBool(key: string, expected: string) {
  try {
    return localStorage.getItem(key) === expected;
  } catch {
    return false;
  }
}

export function Preferences() {
  const headingId = useId();
  const [clearGlass, setClearGlass] = useState(
    () =>
      document.documentElement.dataset.glass === 'clear' ||
      readBool('tact.glass', 'clear'),
  );
  const [focusMode, setFocusMode] = useState(
    () =>
      document.documentElement.dataset.focus === 'true' ||
      readBool('tact.focus', 'true'),
  );

  function toggleClearGlass() {
    const next = !clearGlass;
    setClearGlass(next);
    const value = next ? 'clear' : 'frosted';
    document.documentElement.dataset.glass = value;
    try {
      localStorage.setItem('tact.glass', value);
    } catch {
      /* Storage may be unavailable. */
    }
  }

  function toggleFocusMode() {
    const next = !focusMode;
    setFocusMode(next);
    const value = next ? 'true' : 'false';
    document.documentElement.dataset.focus = value;
    try {
      localStorage.setItem('tact.focus', value);
    } catch {
      /* Storage may be unavailable. */
    }
  }

  return (
    <section className={s.section} aria-labelledby={headingId}>
      <div id={headingId} className={s.label}>
        Preferences
      </div>
      <div className={s.rows}>
        <button
          type="button"
          role="switch"
          aria-checked={clearGlass}
          className={s.row}
          onClick={toggleClearGlass}
        >
          <Droplet aria-hidden="true" />
          <span>Clear glass</span>
          <span className={s.track} data-on={clearGlass} aria-hidden="true">
            <span className={s.thumb} />
          </span>
        </button>

        <button
          type="button"
          role="switch"
          aria-checked={focusMode}
          className={s.row}
          onClick={toggleFocusMode}
        >
          <Moon aria-hidden="true" />
          <span>Focus mode</span>
          <span className={s.track} data-on={focusMode} aria-hidden="true">
            <span className={s.thumb} />
          </span>
        </button>
      </div>
    </section>
  );
}

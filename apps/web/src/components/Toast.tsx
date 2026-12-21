import styles from './Toast.module.css';

interface ToastProps {
  message: string;
  onRetry: () => void;
}

export function Toast({ message, onRetry }: ToastProps) {
  return (
    <div className={styles.wrap}>
      <div className={styles.toast} role="alert" aria-live="assertive">
        <span className={styles.icon} aria-hidden="true">
          <svg viewBox="0 0 24 24" fill="none" focusable="false">
            <circle cx="12" cy="12" r="9.2" stroke="currentColor" strokeWidth="1.6" />
            <path
              d="M12 7.4v5.2"
              stroke="currentColor"
              strokeWidth="1.8"
              strokeLinecap="round"
            />
            <circle cx="12" cy="16.4" r="1.05" fill="currentColor" />
          </svg>
        </span>
        <div className={styles.body}>
          <p className={styles.title}>We couldn&apos;t load your account</p>
          <p className={styles.desc}>{message}</p>
        </div>
        <button type="button" className={styles.retry} onClick={onRetry}>
          Try again
        </button>
      </div>
    </div>
  );
}

import styles from './Brand.module.css';

export function Brand() {
  return (
    <div className={styles.brand}>
      <svg
        className={styles.mark}
        viewBox="0 0 32 32"
        role="img"
        aria-label="Tact"
        focusable="false"
      >
        <rect
          x="0.75"
          y="0.75"
          width="30.5"
          height="30.5"
          rx="9"
          className={styles.plate}
        />
        <rect x="8" y="15" width="4" height="9.5" rx="2" className={styles.bar} />
        <rect x="14" y="8" width="4" height="16.5" rx="2" className={styles.barAccent} />
        <rect x="20" y="12" width="4" height="12.5" rx="2" className={styles.bar} />
      </svg>
      <span className={styles.word}>
        Tact<span className={styles.dot} aria-hidden="true">.</span>
      </span>
    </div>
  );
}

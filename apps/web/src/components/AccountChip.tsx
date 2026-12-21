import styles from './AccountChip.module.css';
import type { MeState } from '../lib/useMe';

interface AccountChipProps {
  state: MeState;
}

function initialFor(email: string): string {
  const first = email.trim().charAt(0);
  return first ? first.toUpperCase() : '?';
}

export function AccountChip({ state }: AccountChipProps) {
  if (state.status === 'loading') {
    return (
      <div
        className={`${styles.chip} ${styles.skeleton}`}
        aria-busy="true"
        aria-label="Loading your account"
      >
        <span className={styles.avatarSkeleton} aria-hidden="true" />
        <span className={styles.barSkeleton} aria-hidden="true" />
      </div>
    );
  }

  if (state.status === 'error') {
    return (
      <div className={styles.chip} title="Account unavailable">
        <span className={`${styles.avatar} ${styles.avatarMuted}`} aria-hidden="true">
          –
        </span>
        <span className={`${styles.text} ${styles.textMuted}`}>
          Account unavailable
        </span>
      </div>
    );
  }

  const { email } = state.user;
  return (
    <div className={styles.chip} title={`Signed in as ${email}`}>
      <span className={styles.avatar} aria-hidden="true">
        {initialFor(email)}
      </span>
      <span className={styles.text}>{email}</span>
    </div>
  );
}

import styles from '../App.module.css';
import { EmptyBoardsGraphic } from './EmptyBoardsGraphic';

export function Hero() {
  return (
    <section className={styles.hero} aria-labelledby="hero-title">
      <div className={styles.copy}>
        <h1 id="hero-title" className={styles.title}>
          Your boards
        </h1>
        <p className={styles.lede}>
          Boards you create or join will appear here.
        </p>
      </div>

      <div className={styles.graphic}>
        <div className={styles.graphicCard}>
          <EmptyBoardsGraphic />
          <div className={styles.statTag}>
            <span className={styles.statDot} aria-hidden="true" />
            0 boards
          </div>
        </div>
      </div>
    </section>
  );
}

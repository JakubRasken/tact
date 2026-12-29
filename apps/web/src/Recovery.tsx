import {
  Component, createContext, useContext, useEffect, useId, useLayoutEffect, useState,
  type ReactNode,
} from 'react';
import { createPortal } from 'react-dom';
import { Toast } from './components/Controls';

type Drafts = Map<string, { label: string; text: string }>;
const DraftContext = createContext<Drafts | null>(null);

// Keep only mounted editors' text in memory. Never persist it across sessions.
export function useRecoveryDraft(label: string, value: string | undefined) {
  const id = useId();
  const drafts = useContext(DraftContext);
  useLayoutEffect(() => {
    if (value) drafts?.set(id, { label, text: value });
    return () => { drafts?.delete(id); };
  }, [drafts, id, label, value]);
}

function Fallback({ drafts }: { drafts: Drafts }) {
  // Snapshot before React commits the failed tree's unmount and clears the map.
  const [saved] = useState(() => Array.from(drafts));
  return (
    <main role="alert" style={{ padding: 32, height: '100%', overflow: 'auto' }}>
      <h2>Tact couldn’t display this page.</h2>
      {saved.length > 0 && <p>Copy your unsaved text before reloading.</p>}
      {saved.map(([id, { label, text }]) => (
        <p key={id}>
          <label>
            {label}<br />
            <textarea readOnly value={text} rows={4} />
          </label>
        </p>
      ))}
      <button type="button" className="primary" onClick={() => window.location.reload()}>Reload</button>
    </main>
  );
}

function RejectionNotice() {
  const [target, setTarget] = useState<Element | null>(null);
  useEffect(() => {
    // A native modal makes everything outside it inert.
    const show = () => setTarget(document.querySelector('dialog[open]') ?? document.body);
    window.addEventListener('unhandledrejection', show);
    return () => window.removeEventListener('unhandledrejection', show);
  }, []);
  return target && createPortal(
    <Toast message="Something went wrong. Check your changes and try again."
      close={() => setTarget(null)} />,
    target,
  );
}

export class Recovery extends Component<{ children: ReactNode }> {
  state = { failed: false };
  private drafts: Drafts = new Map();

  static getDerivedStateFromError() {
    return { failed: true };
  }

  render() {
    if (this.state.failed) return <Fallback drafts={this.drafts} />;
    return (
      <DraftContext.Provider value={this.drafts}>
        {this.props.children}
        <RejectionNotice />
      </DraftContext.Provider>
    );
  }
}

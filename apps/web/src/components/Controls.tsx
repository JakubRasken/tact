import { useEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { Archive, EllipsisVertical, Pencil, X } from 'lucide-react';

export function Actions({
  name,
  rename,
  archive,
}: {
  name: string;
  rename: () => void;
  archive: () => void;
}) {
  const trigger = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<{ top: number; left: number }>();
  useEffect(() => {
    if (!pos) return;
    menu.current?.querySelector('button')?.focus({ preventScroll: true });
    function close() {
      setPos(undefined);
    }
    function outside(e: Event) {
      if (
        e.target instanceof Node &&
        !menu.current?.contains(e.target) &&
        !trigger.current?.contains(e.target)
      )
        close();
    }
    function escape(e: KeyboardEvent) {
      if (e.key === 'Escape') {
        close();
        trigger.current?.focus();
      }
    }
    window.addEventListener('keydown', escape);
    window.addEventListener('resize', close);
    window.addEventListener('scroll', close, true);
    document.addEventListener('pointerdown', outside);
    document.addEventListener('focusin', outside);
    return () => {
      window.removeEventListener('keydown', escape);
      window.removeEventListener('resize', close);
      window.removeEventListener('scroll', close, true);
      document.removeEventListener('pointerdown', outside);
      document.removeEventListener('focusin', outside);
    };
  }, [pos]);
  return (
    <>
      <button
        className="icon"
        ref={trigger}
        aria-expanded={!!pos}
        aria-label={name + ' actions'}
        onClick={(e) => {
          const r = e.currentTarget.getBoundingClientRect();
          setPos(
            pos
              ? undefined
              : {
                  top: r.bottom + 105 > innerHeight ? r.top - 96 : r.bottom + 4,
                  left: Math.max(8, Math.min(innerWidth - 168, r.right - 160)),
                },
          );
        }}
      >
        <EllipsisVertical />
      </button>
      {pos &&
        createPortal(
          <div ref={menu} className="menu" style={pos}>
            <button
              onClick={() => {
                setPos(undefined);
                rename();
              }}
            >
              <Pencil />
              Rename
            </button>
            <button
              onClick={() => {
                setPos(undefined);
                archive();
              }}
            >
              <Archive />
              Archive
            </button>
          </div>,
          document.body,
        )}
    </>
  );
}
export function Modal({
  name,
  close,
  children,
}: {
  name: string;
  close: () => void;
  children: ReactNode;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const dialog = ref.current!;
    dialog.showModal();
    const input = dialog.querySelector('input');
    input?.focus();
    input?.select();
    return () => dialog.close();
  }, []);
  return (
    <dialog
      ref={ref}
      aria-label={name}
      onCancel={(e) => {
        e.preventDefault();
        close();
      }}
      onClick={(e) => {
        if (e.target === e.currentTarget) close();
      }}
    >
      <div className="modal">
        <button className="icon close" aria-label="Close" onClick={close}>
          <X />
        </button>
        {children}
      </div>
    </dialog>
  );
}
export function Toast({
  message,
  close,
}: {
  message: string;
  close: () => void;
}) {
  return (
    <div role="alert" className="toast">
      {message}
      <button className="icon" aria-label="Dismiss" onClick={close}>
        <X />
      </button>
    </div>
  );
}

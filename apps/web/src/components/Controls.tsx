import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Archive, EllipsisVertical, Pencil, X } from 'lucide-react';
import { SmokedMenu, SmokedMenuRow } from './SmokedMenu';

export interface ExtraAction {
  icon: ReactNode;
  label: string;
  onClick: () => void;
}

export function Actions({
  name,
  rename,
  archive,
  extras,
}: {
  name: string;
  rename?: () => void;
  archive?: () => void;
  extras?: ExtraAction[];
}) {
  const trigger = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);

  return (
    <>
      <button
        type="button"
        className="icon"
        ref={trigger}
        aria-expanded={open}
        aria-haspopup="dialog"
        aria-label={name + ' actions'}
        onClick={() => setOpen((prev) => !prev)}
      >
        <EllipsisVertical aria-hidden="true" />
      </button>
      {open && trigger.current && (
        <SmokedMenu
          anchor={trigger.current}
          label={name + ' actions'}
          align="right"
          width={220}
          onClose={() => setOpen(false)}
        >
          {({ onRowEnter }) => (
            <>
              {rename && (
                <SmokedMenuRow
                  icon={<Pencil />}
                  label="Rename"
                  onEnter={onRowEnter}
                  onClick={() => {
                    trigger.current?.focus({ preventScroll: true });
                    setOpen(false);
                    rename();
                  }}
                />
              )}
              {extras?.map((extra) => (
                <SmokedMenuRow
                  key={extra.label}
                  icon={extra.icon}
                  label={extra.label}
                  onEnter={onRowEnter}
                  onClick={() => {
                    trigger.current?.focus({ preventScroll: true });
                    setOpen(false);
                    extra.onClick();
                  }}
                />
              ))}
              {archive && (
                <SmokedMenuRow
                  icon={<Archive />}
                  label="Archive"
                  destructive
                  onEnter={onRowEnter}
                  onClick={() => {
                    trigger.current?.focus({ preventScroll: true });
                    setOpen(false);
                    archive();
                  }}
                />
              )}
            </>
          )}
        </SmokedMenu>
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
    const previous =
      document.activeElement instanceof HTMLElement
        ? document.activeElement
        : null;
    dialog.showModal();
    const input = dialog.querySelector('input');
    input?.focus();
    input?.select();
    return () => {
      dialog.close();
      if (previous?.isConnected) previous.focus();
      else document.getElementById('main-content')?.focus({ preventScroll: true });
    };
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
        <button
          type="button"
          className="icon close"
          aria-label="Close"
          onClick={close}
        >
          <X aria-hidden="true" />
        </button>
        {children}
      </div>
    </dialog>
  );
}

export function Toast({
  message,
  close,
  tone = 'error',
}: {
  message: string;
  close: () => void;
  tone?: 'error' | 'status';
}) {
  return (
    <div role={tone === 'status' ? 'status' : 'alert'} className="toast">
      {message}
      <button type="button" className="icon" aria-label="Dismiss" onClick={close}>
        <X aria-hidden="true" />
      </button>
    </div>
  );
}

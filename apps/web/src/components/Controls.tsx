import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Archive, EllipsisVertical, Pencil, X } from 'lucide-react';
import { SmokedMenu, SmokedMenuRow } from './SmokedMenu';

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
  const [open, setOpen] = useState(false);

  return (
    <>
      <button
        type="button"
        className="icon"
        ref={trigger}
        aria-expanded={open}
        aria-haspopup="menu"
        aria-label={name + ' actions'}
        onClick={() => setOpen((prev) => !prev)}
      >
        <EllipsisVertical />
      </button>
      {open && trigger.current && (
        <SmokedMenu
          anchor={trigger.current}
          label={name + ' actions'}
          align="right"
          width={216}
          onClose={() => setOpen(false)}
        >
          {({ onRowEnter }) => (
            <>
              <SmokedMenuRow
                icon={<Pencil />}
                label="Rename"
                value="Edit"
                onEnter={onRowEnter}
                onClick={() => {
                  setOpen(false);
                  rename();
                }}
              />
              <SmokedMenuRow
                icon={<Archive />}
                label="Archive"
                destructive
                onEnter={onRowEnter}
                onClick={() => {
                  setOpen(false);
                  archive();
                }}
              />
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

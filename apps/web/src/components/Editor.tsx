import { useId, useState } from 'react';
import type { Board, List } from '@tact/shared';
import { useChange } from '../lib/api';
import { Modal, Toast } from './Controls';

export type Edit =
  | { kind: 'board'; item?: Board; archive?: boolean }
  | { kind: 'list'; item: List; archive?: boolean };

type Props = {
  edit: Edit;
  boardId?: string;
  close: () => void;
  go: (url: string) => void;
};

export function Editor({ edit, boardId, close, go }: Props) {
  const { kind, item, archive } = edit;
  const titleId = useId();
  const descId = useId();
  const [title, setTitle] = useState(item?.title ?? '');
  const [description, setDescription] = useState(
    kind === 'board' ? (item?.description ?? '') : '',
  );
  const change = useChange(archive && kind === 'board' ? undefined : boardId);
  const label = archive
    ? 'Archive ' + kind + '?'
    : item
      ? kind === 'board'
        ? 'Edit board'
        : 'Rename list'
      : 'Create board';
  const cancel = () => {
    if (!change.isPending) close();
  };
  return (
    <Modal name={label} close={cancel}>
      <form
        onSubmit={(event) => {
          event.preventDefault();
          if (change.isPending || (!archive && !title.trim())) return;
          const body = archive
            ? { archived: true }
            : kind === 'board'
              ? { title, description }
              : { title };
          change.mutate(
            {
              path: item ? '/' + kind + 's/' + item.id : '/boards',
              method: item ? 'PATCH' : 'POST',
              body,
            },
            {
              onSuccess: (result) => {
                close();
                if (!item && result) go('/boards/' + result.id);
                else if (archive && kind === 'board' && boardId === item?.id)
                  go('/');
              },
            },
          );
        }}
      >
        <h2>{label}</h2>
        {archive ? (
          <p className="archive-title">{item?.title}</p>
        ) : (
          <>
            <label htmlFor={titleId} className="field-label">
              {item ? 'Title' : 'Board name'}
            </label>
            <input
              id={titleId}
              aria-label="Title"
              aria-invalid={!!change.error || undefined}
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              maxLength={200}
              required
              placeholder={item ? 'Title' : 'Board name'}
            />
            {kind === 'board' && (
              <>
                <label htmlFor={descId} className="field-label">
                  Description (optional)
                </label>
                <textarea
                  id={descId}
                  aria-label="Board description"
                  aria-invalid={!!change.error || undefined}
                  value={description}
                  onChange={(e) => setDescription(e.target.value)}
                  rows={3}
                  maxLength={20000}
                  placeholder="Description (optional)"
                />
              </>
            )}
          </>
        )}
        <div className="actions">
          <button type="button" className="subtle" onClick={cancel}>
            Cancel
          </button>
          <button
            className={archive ? 'danger' : 'primary'}
            disabled={change.isPending || (!archive && !title.trim())}
          >
            {archive ? 'Archive' : item ? 'Save' : 'Create'}
          </button>
        </div>
        {change.error && (
          <Toast message={change.error.message} close={change.reset} />
        )}
      </form>
    </Modal>
  );
}

import { lazy, Suspense, useState } from 'react';
import { Archive, Pencil, Eye } from 'lucide-react';
const Markdown = lazy(() => import('react-markdown'));
import type { Board, List, Card } from '@tact/shared';
import { useChange } from '../lib/api';
import { Modal, Toast } from './Controls';
export type Edit =
  | { kind: 'board'; item?: Board; archive?: boolean }
  | { kind: 'list'; item: List; archive?: boolean }
  | { kind: 'card'; item: Card };
type Props = {
  edit: Edit;
  boardId?: string;
  close: () => void;
  go: (url: string) => void;
};

export function Editor({ edit, boardId, close, go }: Props) {
  const { kind, item } = edit;
  const [archive, setArchive] = useState('archive' in edit && !!edit.archive);
  const [title, setTitle] = useState(item?.title ?? '');
  const [description, setDescription] = useState(
    edit.kind === 'card' ? edit.item.description : '',
  );
  const [preview, setPreview] = useState(!!description);
  const change = useChange(archive && kind === 'board' ? undefined : boardId);
  const label = archive
    ? 'Archive ' + kind + '?'
    : !item
      ? 'Create board'
      : kind === 'card'
        ? 'Edit card'
        : 'Rename ' + kind;
  function cancel() {
    if (change.isPending) return;
    if (archive && kind === 'card') setArchive(false);
    else close();
  }
  return (
    <Modal name={label} close={cancel}>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          if (change.isPending || (!archive && !title.trim())) return;
          change.mutate(
            {
              path: item ? '/' + kind + 's/' + item.id : '/boards',
              method: item ? 'PATCH' : 'POST',
              body: archive
                ? { archived: true }
                : kind === 'card'
                  ? { title, description }
                  : { title },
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
            <input
              aria-label="Title"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              maxLength={200}
              required
              placeholder={item ? 'Title' : 'Board name'}
            />
            {kind === 'card' && (
              <>
                <div className="field-head">
                  <label htmlFor="description">Description</label>
                  <button
                    type="button"
                    className="subtle"
                    onClick={() => setPreview(!preview)}
                  >
                    {preview ? (
                      <>
                        <Pencil />
                        Edit
                      </>
                    ) : (
                      <>
                        <Eye />
                        Preview
                      </>
                    )}
                  </button>
                </div>
                {preview ? (
                  <div className="markdown">
                    <Suspense fallback={description}>
                      <Markdown
                        skipHtml
                        disallowedElements={['img']}
                        components={{
                          a: (props) => (
                            <a
                              href={props.href}
                              target="_blank"
                              rel="noopener noreferrer"
                            >
                              {props.children}
                            </a>
                          ),
                        }}
                      >
                        {description}
                      </Markdown>
                    </Suspense>
                  </div>
                ) : (
                  <textarea
                    id="description"
                    rows={6}
                    value={description}
                    maxLength={20000}
                    onChange={(e) => setDescription(e.target.value)}
                  />
                )}
              </>
            )}
          </>
        )}
        <div className="actions">
          {kind === 'card' && !archive && (
            <button
              type="button"
              className="subtle archive"
              disabled={change.isPending}
              onClick={() => setArchive(true)}
            >
              <Archive />
              Archive
            </button>
          )}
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

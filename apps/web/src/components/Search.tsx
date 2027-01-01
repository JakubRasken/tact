import { useEffect, useRef, useState } from 'react';
import { useInfiniteQuery } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import { LoaderCircle } from 'lucide-react';
import type { SearchPage } from '@tact/shared';
import { api } from '../lib/api';
import { Modal, Toast } from './Controls';
import s from './WorkspaceDialogs.module.css';

export function Search({ close }: { close: () => void }) {
  const [text, setText] = useState('');
  const [query, setQuery] = useState('');
  const results = useRef<HTMLDivElement>(null);
  const value = text.trim();
  useEffect(() => {
    const timer = setTimeout(() => setQuery(value), 180);
    return () => clearTimeout(timer);
  }, [value]);
  const search = useInfiniteQuery({
    queryKey: ['search', query],
    enabled: !!query,
    initialPageParam: 0,
    queryFn: ({ pageParam }) =>
      api<SearchPage>(
        '/search?' +
          new URLSearchParams({ q: query, offset: String(pageParam) }),
      ),
    getNextPageParam: (page) => page.nextOffset,
    gcTime: 0,
  });
  const matches =
    query === value
      ? search.data?.pages.flatMap((page) => page.results)
      : undefined;
  return (
    <Modal name="Search cards" close={close}>
      <h2>Search cards</h2>
      <input
        type="search"
        aria-label="Search cards"
        placeholder="Search by title or description…"
        value={text}
        onChange={(e) => setText(e.target.value)}
        maxLength={200}
        autoComplete="off"
        onKeyDown={(e) => {
          if (
            (e.key === 'ArrowDown' || e.key === 'Enter') &&
            matches?.length &&
            !e.nativeEvent.isComposing
          ) {
            e.preventDefault();
            const first = results.current?.querySelector('a');
            if (e.key === 'Enter') first?.click();
            else first?.focus();
          }
        }}
      />
      <div ref={results} className={s.results}>
        {matches?.map((card) => (
          <Link
            key={card.id}
            to={'/boards/' + card.boardId + '/cards/' + card.id}
            onClick={close}
          >
            <strong>{card.title}</strong>
            <small>
              {card.boardTitle} / {card.listTitle}
            </small>
          </Link>
        ))}
        {matches?.length === 0 && (
          <p role="status" aria-live="polite">
            No cards found
          </p>
        )}
        {value && query === value && search.isFetching && (
          <LoaderCircle className="spinner" role="status" aria-label="Searching" />
        )}
        {matches && search.hasNextPage && !search.isFetching && (
          <button
            type="button"
            className="subtle"
            onClick={() => void search.fetchNextPage()}
          >
            Show more
          </button>
        )}
        {search.error && value === query && (
          <Toast message={search.error.message} close={() => setText('')} />
        )}
      </div>
    </Modal>
  );
}

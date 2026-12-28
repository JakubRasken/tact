import type { QueryClient } from '@tanstack/react-query';
import type { BoardDetail } from '@tact/shared';
import { AccessError, api } from '../lib/api';
import type { projectMove } from './drag';
import { boardQueryKey } from './keys';

type Move = NonNullable<ReturnType<typeof projectMove>>;

export function boardMove(cache: QueryClient, board: BoardDetail, report: (message: string) => void) {
  const queryKey = boardQueryKey(board.id);
  const mutationKey = [...queryKey, 'move'];
  return {
    // Mutation state changes synchronously, before React renders isPending.
    submit<T>(update: Move, mutate: (update: Move) => T) {
      if (!cache.isMutating({ mutationKey })) return mutate(update);
    },
    options: {
      mutationKey,
      mutationFn: ({ path, body }: Move) => api(path, 'PATCH', body),
      onMutate: async ({ next }: Move) => {
        await cache.cancelQueries({ queryKey });
        // The projection is only valid for the board it was built from.
        if (cache.getQueryData(queryKey) !== board) return { board };
        const optimistic = cache.setQueryData<BoardDetail>(queryKey, next);
        return { board, optimistic };
      },
      onError: (error: Error, _: Move, snapshot?: { board: BoardDetail; optimistic?: BoardDetail }) => {
        // Structural sharing can make the cached object different from next.
        if (snapshot?.optimistic && cache.getQueryData(queryKey) === snapshot.optimistic)
          cache.setQueryData(queryKey, snapshot.board);
        report(error.message);
      },
      onSettled: (_: unknown, error: Error | null) =>
        error instanceof TypeError || error instanceof AccessError
          ? undefined
          : cache.invalidateQueries({ queryKey }),
    },
  };
}

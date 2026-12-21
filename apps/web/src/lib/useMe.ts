import { useCallback, useEffect, useState } from 'react';
import { ApiErrorSchema, UserSchema } from '@tact/shared';
import type { User } from '@tact/shared';

export type MeState =
  | { status: 'loading' }
  | { status: 'success'; user: User }
  | { status: 'error'; error: string };

function describeError(status: number, body: unknown): string {
  const parsed = ApiErrorSchema.safeParse(body);
  if (parsed.success) {
    return parsed.data.error.message;
  }
  if (status === 401) {
    return 'Your session has expired. Please sign in again.';
  }
  return `We couldn't load your account (error ${status}).`;
}

function messageFrom(error: unknown): string {
  if (error instanceof Error) {
    const isZodError =
      error.name === 'ZodError' || error.constructor.name === 'ZodError';
    if (isZodError) {
      return 'The server sent an unexpected account response.';
    }
    if (error.name === 'AbortError') {
      return 'The request timed out. Please try again.';
    }
    return error.message;
  }
  return 'Something went wrong while loading your account.';
}

export function useMe(): { state: MeState; retry: () => void } {
  const [state, setState] = useState<MeState>({ status: 'loading' });
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    let active = true;

    setState({ status: 'loading' });

    const load = async (): Promise<void> => {
      try {
        const response = await fetch('/api/me', {
          method: 'GET',
          headers: { Accept: 'application/json' },
          credentials: 'same-origin',
          signal: controller.signal,
        });

        if (!response.ok) {
          let body: unknown = null;
          try {
            body = await response.json();
          } catch {
            body = null;
          }
          throw new Error(describeError(response.status, body));
        }

        const data: unknown = await response.json();
        const user = UserSchema.parse(data);
        if (active) {
          setState({ status: 'success', user });
        }
      } catch (error: unknown) {
        if (!active || controller.signal.aborted) {
          return;
        }
        setState({ status: 'error', error: messageFrom(error) });
      }
    };

    void load();

    return () => {
      active = false;
      controller.abort();
    };
  }, [attempt]);

  const retry = useCallback(() => {
    setAttempt((value) => value + 1);
  }, []);

  return { state, retry };
}

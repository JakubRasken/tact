import type { ApiError } from '@tact/shared';

export type ApiErrorCode = 'UNAUTHORIZED' | 'NOT_FOUND' | 'INTERNAL_ERROR';

export function apiError(code: ApiErrorCode, message: string): ApiError {
  return { error: { code, message } };
}

import type { ApiError } from '@tact/shared';

export type ApiErrorCode =
  | 'UNAUTHORIZED'
  | 'FORBIDDEN'
  | 'NOT_FOUND'
  | 'VALIDATION_ERROR'
  | 'CONFLICT'
  | 'RATE_LIMITED'
  | 'FILE_TOO_LARGE'
  | 'STORAGE_ERROR'
  | 'INTERNAL_ERROR';

export function apiError(
  code: ApiErrorCode,
  message: string,
  fields?: Record<string, string[]>,
): ApiError {
  if (fields) {
    return { error: { code, message, fields } };
  }
  return { error: { code, message } };
}

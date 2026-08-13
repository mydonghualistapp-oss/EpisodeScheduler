/**
 * Client-specific type definitions, distinct from shared types.
 * These handle React/UI-specific shapes.
 *
 * TODO: Add form state types.
 * TODO: Add UI-specific display types.
 */

/** Generic loading state type used by components. */
export type AsyncState<T> =
  | {status: 'idle'}
  | {status: 'loading'}
  | {status: 'success'; data: T}
  | {status: 'error'; error: string}

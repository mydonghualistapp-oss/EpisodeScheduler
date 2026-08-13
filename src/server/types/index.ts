/**
 * Server-specific type definitions and interfaces.
 * These types are not shared with the client.
 *
 * TODO: Add request/response types for internal server operations.
 * TODO: Add dependency injection container types.
 */

/** Generic async function type for route handlers. */
export type RouteHandler = (req: unknown, res: unknown) => Promise<void>

/** Middleware function signature. */
export type MiddlewareFn = (
  req: unknown,
  res: unknown,
  next: () => Promise<void>,
) => Promise<void>

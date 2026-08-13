/**
 * Logging infrastructure.
 * Provides structured logging with levels, context, and output formatting.
 *
 * The event bus's LogEventHandler pipes all domain events into the logging
 * system, creating a full audit trail for debugging.
 *
 * Example log entry:
 *   {"level":"info","timestamp":"2026-07-25T12:00:00Z","event":"post:published",
 *    "correlationId":"abc-123","subreddit":"r/myshow","postId":"t3_xyz"}
 *
 * TODO: Implement structured JSON logger.
 * TODO: Implement log level filtering (debug, info, warn, error).
 * TODO: Implement context propagation (subreddit, showId, correlationId).
 * TODO: Implement log rotation and retention.
 */
export class Logger {
  // TODO: Add log level configuration
  // TODO: Add output formatting (JSON, pretty-print)
  // TODO: Add method chaining for context: logger.withContext({subreddit}).info('msg')

  info(message: string, _context?: Record<string, unknown>): void {
    console.log(`[INFO] ${message}`)
  }

  warn(message: string, _context?: Record<string, unknown>): void {
    console.warn(`[WARN] ${message}`)
  }

  error(message: string, _context?: Record<string, unknown>): void {
    console.error(`[ERROR] ${message}`)
  }

  debug(message: string, _context?: Record<string, unknown>): void {
    console.debug(`[DEBUG] ${message}`)
  }
}

/** Singleton logger instance. */
export const logger = new Logger()

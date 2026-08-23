/**
 * Redis-based circular buffer for persistent logging.
 *
 * Keeps the most recent MAX_ENTRIES log entries in a Redis list.
 * Each entry is a JSON-serialized LogEntry with timestamp, level,
 * component, and message. The buffer auto-trims on insert so it
 * never grows beyond MAX_ENTRIES.
 *
 * Why Redis instead of console.log?
 *   - console.log output disappears after process restart in Devvit
 *   - Redis persists across restarts, so we can query past logs
 *   - Structured entries enable filtering by level/component
 */
import type {StorageService} from '../services/storage/StorageService.ts'

export type LogLevel = 'info' | 'warn' | 'error' | 'debug'

export interface LogEntry {
  id: string
  timestamp: string
  level: LogLevel
  component: string
  message: string
}

const STORAGE_KEY = 'logs:entries'
const MAX_ENTRIES = 500

export class LogRepository {
  private storage: StorageService

  constructor(storage: StorageService) {
    this.storage = storage
  }

  /** Append a log entry to the circular buffer. */
  async append(entry: Omit<LogEntry, 'id' | 'timestamp'>): Promise<void> {
    const full: LogEntry = {
      id: `log-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      timestamp: new Date().toISOString(),
      ...entry,
    }

    try {
      // Read current buffer
      const raw = await this.storage.get(STORAGE_KEY)
      const entries: LogEntry[] = raw ? JSON.parse(raw) : []

      // Append and trim to MAX_ENTRIES
      entries.push(full)
      if (entries.length > MAX_ENTRIES) {
        entries.splice(0, entries.length - MAX_ENTRIES)
      }

      await this.storage.set(STORAGE_KEY, JSON.stringify(entries))
    } catch {
      // Non-fatal — logging failure must not break the app
    }
  }

  /** Get recent log entries, optionally filtered by level or component. */
  async getRecent(opts?: {
    level?: LogLevel
    component?: string
    limit?: number
    since?: string // ISO timestamp
  }): Promise<LogEntry[]> {
    try {
      const raw = await this.storage.get(STORAGE_KEY)
      if (!raw) return []
      let entries: LogEntry[] = JSON.parse(raw)

      if (opts?.level) {
        entries = entries.filter(e => e.level === opts.level)
      }
      if (opts?.component) {
        entries = entries.filter(e =>
          e.component.toLowerCase().includes(opts.component!.toLowerCase()),
        )
      }
      if (opts?.since) {
        const sinceMs = new Date(opts.since).getTime()
        entries = entries.filter(e => new Date(e.timestamp).getTime() > sinceMs)
      }

      // Return most recent first
      entries.reverse()
      if (opts?.limit) {
        return entries.slice(0, opts.limit)
      }
      return entries
    } catch {
      return []
    }
  }

  /** Clear all log entries. */
  async clear(): Promise<void> {
    await this.storage.set(STORAGE_KEY, JSON.stringify([]))
  }
}

/**
 * Convenience singleton — initialized lazily on first use so it works
 * both in request handlers (where StorageService is available) and in
 * background jobs.
 */
let _instance: LogRepository | null = null

export function getLogRepository(storage?: StorageService): LogRepository {
  if (!_instance && storage) {
    _instance = new LogRepository(storage)
  }
  return _instance!
}

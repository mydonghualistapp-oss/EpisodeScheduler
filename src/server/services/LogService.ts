/**
 * Centralized logging service that persists important events to Redis.
 *
 * Usage:
 *   const log = new LogService(storage)
 *   await log.info('Scheduler', 'Tick completed: 2 shows refreshed')
 *   await log.error('ScheduleService', 'Reddit post failed', { postId: 'sp-xxx' })
 *
 * Also patches console.log/warn/error to persist key log lines automatically
 * (one-time call via patchConsole).
 */
import type {StorageService} from './storage/StorageService.ts'
import {LogRepository, type LogLevel} from '../repositories/LogRepository.ts'

export class LogService {
  private repo: LogRepository

  constructor(storage: StorageService) {
    this.repo = new LogRepository(storage)
  }

  async info(component: string, message: string): Promise<void> {
    await this.repo.append({level: 'info', component, message})
  }

  async warn(component: string, message: string): Promise<void> {
    await this.repo.append({level: 'warn', component, message})
  }

  async error(component: string, message: string): Promise<void> {
    await this.repo.append({level: 'error', component, message})
  }

  async debug(component: string, message: string): Promise<void> {
    await this.repo.append({level: 'debug', component, message})
  }

  /** Get recent logs with optional filters. */
  async getRecent(opts?: {
    level?: LogLevel
    component?: string
    limit?: number
    since?: string
  }) {
    return this.repo.getRecent(opts)
  }

  /** Clear all logs. */
  async clear(): Promise<void> {
    return this.repo.clear()
  }
}

/**
 * Patch console.log/warn/error to also persist high-value log lines
 * to Redis. Only captures lines that match known component prefixes
 * — avoids flooding the log store with noisy per-episode debug output.
 *
 * Call once at startup after StorageService is initialized.
 */
let _patched = false

const CAPTURED_PREFIXES = [
  '[Scheduler]',
  '[ScheduleService]',
  '[Schedule]',
  '[CleanupWorker]',
  '[EpisodeWorker]',
  '[SyncWorker]',
  '[WeeklySlot]',
  '[Countdown]',
  '[AniListLinks]',
  '[UpcomingEp]',
  '[Sync]',
  '[Dedup]',
  '[AutoClean]',
  '[AutoClean-Ep]',
  '[AutoClean-Hub]',
  '[Repost]',
  '[Shows]',
  '[Calendar]',
  '[SimklTv]',
  '[SIMKL]',
  '[SearchService]',
  '[SearchCache]',
]

export function patchConsole(storage: StorageService): void {
  if (_patched) return
  _patched = true

  const repo = new LogRepository(storage)

  const origLog = console.log.bind(console)
  const origWarn = console.warn.bind(console)
  const origError = console.error.bind(console)
  const origDebug = console.debug.bind(console)

  function shouldCapture(args: unknown[]): boolean {
    if (args.length === 0) return false
    const first = String(args[0])
    return CAPTURED_PREFIXES.some(p => first.startsWith(p))
  }

  function extractMessage(args: unknown[]): string {
    return args
      .map(a => (typeof a === 'string' ? a : JSON.stringify(a)))
      .join(' ')
  }

  function extractComponent(msg: string): string {
    const match = msg.match(/^\[([^\]]+)\]/)
    return match && match[1] ? match[1] : 'app'
  }

  console.log = (...args: unknown[]) => {
    origLog(...args)
    if (shouldCapture(args)) {
      const msg = extractMessage(args)
      void repo.append({
        level: 'info',
        component: extractComponent(msg),
        message: msg,
      })
    }
  }

  console.warn = (...args: unknown[]) => {
    origWarn(...args)
    if (shouldCapture(args)) {
      const msg = extractMessage(args)
      void repo.append({
        level: 'warn',
        component: extractComponent(msg),
        message: msg,
      })
    }
  }

  console.error = (...args: unknown[]) => {
    origError(...args)
    // Always persist errors
    const msg = extractMessage(args)
    void repo.append({
      level: 'error',
      component: extractComponent(msg),
      message: msg,
    })
  }

  console.debug = (...args: unknown[]) => {
    origDebug(...args)
    if (shouldCapture(args)) {
      const msg = extractMessage(args)
      void repo.append({
        level: 'debug',
        component: extractComponent(msg),
        message: msg,
      })
    }
  }
}

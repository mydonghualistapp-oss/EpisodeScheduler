/**
 * Server-side configuration loaded from environment and app settings.
 * Provides a central place for configuration values.
 *
 * TODO: Implement config loading from Devvit context.
 * TODO: Implement config validation on startup.
 */
export const serverConfig = {
  /** Port the server listens on. */
  port: Number(process.env.PORT ?? 8080),

  /** Whether to enable verbose logging. */
  debug: Boolean(process.env.DEBUG),

  /** Whether to enable SIMKL-specific debug logging. */
  simklDebug: Boolean(process.env.SIMKL_DEBUG),

  /** Default signed post offset for shows without an explicit setting
   *  (positive = before airing, negative = after airing). NOTE: unused legacy
   *  config — the app reads DEFAULT_POST_LEAD_TIME_MINUTES / settings. */
  defaultLeadTimeMinutes: 60,

  /** Maximum schedule processing batch size. */
  maxPostsPerTick: 5,

  /** How often the scheduler runs (minutes). */
  scheduleIntervalMinutes: 15,
} as const

export type ServerConfig = typeof serverConfig

/**
 * Development telemetry service that tracks internal app state.
 * Only active during playtesting. Provides real-time diagnostics without needing logs.
 */
export interface TelemetryEvent {
  type: string
  timestamp: string
  details?: string
}

export interface ApiCallRecord {
  endpoint: string
  method: string
  status: number
  duration: string
  timestamp: string
}

export interface SchedulerState {
  running: boolean
  lastTick: string | null
  nextJob: string | null
  showsProcessed: number
  postsCreated: number
}

class DevTelemetryService {
  private events: TelemetryEvent[] = []
  private maxEvents = 50
  private _lastApiCall: ApiCallRecord | null = null
  private _scheduler: SchedulerState = {
    running: false,
    lastTick: null,
    nextJob: null,
    showsProcessed: 0,
    postsCreated: 0,
  }
  private _redisConnected = true
  private _trackedShowsCount = 0
  private _scheduledPostsCount = 0
  private _postedCount = 0

  trackEvent(type: string, details?: string): void {
    this.events.unshift({
      type,
      timestamp: new Date().toISOString(),
      details,
    })
    if (this.events.length > this.maxEvents) {
      this.events = this.events.slice(0, this.maxEvents)
    }
  }

  trackApiCall(endpoint: string, method: string, status: number, durationMs: number): void {
    this._lastApiCall = {
      endpoint,
      method,
      status,
      duration: `${durationMs}ms`,
      timestamp: new Date().toISOString(),
    }
  }

  setSchedulerState(state: Partial<SchedulerState>): void {
    this._scheduler = {...this._scheduler, ...state}
  }

  setRedisConnected(connected: boolean): void {
    this._redisConnected = connected
  }

  setTrackedShowsCount(count: number): void {
    this._trackedShowsCount = count
  }

  setScheduledPostsCount(count: number): void {
    this._scheduledPostsCount = count
  }

  setPostedCount(count: number): void {
    this._postedCount = count
  }

  incrementPosted(): void {
    this._postedCount++
  }

  clearEvents(): void {
    this.events = []
  }
}

export const devTelemetry = new DevTelemetryService()
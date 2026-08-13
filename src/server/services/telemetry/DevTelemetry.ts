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
  private _scheduler: SchedulerState = {
    running: false,
    lastTick: null,
    nextJob: null,
    showsProcessed: 0,
    postsCreated: 0,
  }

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

  setSchedulerState(state: Partial<SchedulerState>): void {
    this._scheduler = {...this._scheduler, ...state}
  }

  clearEvents(): void {
    this.events = []
  }
}

export const devTelemetry = new DevTelemetryService()

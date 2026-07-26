/**
 * Developer Panel component for real-time diagnostics during playtesting.
 * Displays API calls, scheduler state, events, and counts without needing logs.
 * Polls the /api/v1/dev endpoint every 3 seconds.
 */
interface TelemetryEvent {
  type: string
  timestamp: string
  details?: string
}

interface DevPanelData {
  lastApiCall: {endpoint: string; method: string; status: number; duration: string; timestamp: string} | null
  scheduler: {running: boolean; lastTick: string | null; nextJob: string | null; showsProcessed: number; postsCreated: number}
  redisConnected: boolean
  events: TelemetryEvent[]
  trackedShowsCount: number
  scheduledPostsCount: number
  postedCount: number
}

export class DevPanel {
  private container: HTMLElement
  private refreshInterval: ReturnType<typeof setInterval> | null = null
  private apiEndpointEl: HTMLElement | null = null
  private apiStatusEl: HTMLElement | null = null
  private schedulerEl: HTMLElement | null = null
  private schedulerNextEl: HTMLElement | null = null
  private redisEl: HTMLElement | null = null
  private countsEl: HTMLElement | null = null
  private eventsEl: HTMLElement | null = null

  constructor(container: HTMLElement) {
    this.container = container
    this.render()
    this.startPolling()
  }

  destroy(): void {
    if (this.refreshInterval) clearInterval(this.refreshInterval)
  }

  private render(): void {
    this.container.innerHTML = `
      <div class="dev-panel">
        <div class="dev-header">
          <h3 class="section-title">🛠 Developer Panel</h3>
          <span class="dev-badge">PLAYTEST</span>
        </div>
        <div class="dev-grid">
          <div class="dev-card">
            <div class="dev-label">Last API Call</div>
            <div class="dev-value" id="dev-api-endpoint">—</div>
            <div class="dev-meta" id="dev-api-status">—</div>
          </div>
          <div class="dev-card">
            <div class="dev-label">Scheduler</div>
            <div class="dev-value" id="dev-scheduler">—</div>
            <div class="dev-meta" id="dev-scheduler-next">—</div>
          </div>
          <div class="dev-card">
            <div class="dev-label">Redis</div>
            <div class="dev-value" id="dev-redis">—</div>
          </div>
          <div class="dev-card">
            <div class="dev-label">Counts</div>
            <div class="dev-value" id="dev-counts">—</div>
          </div>
        </div>
        <div class="dev-section-title">Recent Events</div>
        <div class="dev-events" id="dev-events">
          <div class="dev-empty">Waiting for events...</div>
        </div>
      </div>
    `
    this.apiEndpointEl = this.container.querySelector('#dev-api-endpoint') as HTMLElement
    this.apiStatusEl = this.container.querySelector('#dev-api-status') as HTMLElement
    this.schedulerEl = this.container.querySelector('#dev-scheduler') as HTMLElement
    this.schedulerNextEl = this.container.querySelector('#dev-scheduler-next') as HTMLElement
    this.redisEl = this.container.querySelector('#dev-redis') as HTMLElement
    this.countsEl = this.container.querySelector('#dev-counts') as HTMLElement
    this.eventsEl = this.container.querySelector('#dev-events') as HTMLElement
  }

  private startPolling(): void {
    this.poll()
    this.refreshInterval = setInterval(() => this.poll(), 3000)
  }

  private async poll(): Promise<void> {
    try {
      const rsp = await fetch('/api/v1/dev')
      if (!rsp.ok) return
      const data: DevPanelData = await rsp.json()
      this.updatePanel(data)
    } catch {
      // Dev panel silently fails if not in playtest mode
    }
  }

  private updatePanel(data: DevPanelData): void {
    if (!this.apiEndpointEl || !this.apiStatusEl || !this.schedulerEl || !this.schedulerNextEl || !this.redisEl || !this.countsEl) return

    // API Call
    if (data.lastApiCall) {
      this.apiEndpointEl.textContent = `${data.lastApiCall.method} ${data.lastApiCall.endpoint}`
      this.apiStatusEl.textContent = `${data.lastApiCall.status} ${data.lastApiCall.duration}`
      this.apiStatusEl.className = 'dev-meta ' + (data.lastApiCall.status < 400 ? 'dev-ok' : 'dev-err')
    }

    // Scheduler
    this.schedulerEl.textContent = data.scheduler.running ? '🟢 Running' : '⏸ Stopped'
    this.schedulerNextEl.textContent = data.scheduler.nextJob
      ? `Next: ${new Date(data.scheduler.nextJob).toLocaleString()}`
      : 'No jobs scheduled'

    // Redis
    this.redisEl.textContent = data.redisConnected ? '🟢 Connected' : '🔴 Disconnected'

    // Counts
    this.countsEl.textContent = `📺 ${data.trackedShowsCount} tracked | 📅 ${data.scheduledPostsCount} pending | ✅ ${data.postedCount} posted`

    // Events
    if (this.eventsEl) {
      if (data.events.length === 0) {
        this.eventsEl.innerHTML = '<div class="dev-empty">No events yet</div>'
      } else {
        this.eventsEl.innerHTML = data.events
          .slice(0, 20)
          .map(
            (ev) => `
          <div class="dev-event">
            <span class="dev-event-type">${ev.type}</span>
            <span class="dev-event-time">${new Date(ev.timestamp).toLocaleTimeString()}</span>
            ${ev.details ? `<span class="dev-event-detail">${ev.details}</span>` : ''}
          </div>
        `,
          )
          .join('')
      }
    }
  }
}
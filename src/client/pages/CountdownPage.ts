import {useApiClient} from '../hooks/useApiClient.ts'
import {navigateToRedditPost, navigateToUrl} from '../utils/navigation.ts'
import {generateTimezoneOptions} from './ShowDetailPage.ts'

export class CountdownPage {
  private container: HTMLElement
  private tz: string
  private apiClient = useApiClient()

  constructor(container: HTMLElement) {
    this.container = container
    this.tz = Intl.DateTimeFormat().resolvedOptions().timeZone
    this.render()

    // Re-fetch countdowns whenever a show is tracked/untracked/edited.
    document.addEventListener('dashboard-refresh', () => {
      void this.load()
    })
  }

  private render(): void {
    this.container.innerHTML = `
      <div class="page-inner countdown-inner">
        <div class="page-header">
          <h2>Countdowns</h2>
          <p class="page-subtitle">Next episodes for all tracked shows</p>
        </div>
        <div class="timezone-bar">
          <span class="timezone-label">All times shown in</span>
          <div class="timezone-select-wrapper">
            <select class="timezone-select" id="countdown-tz-select">
              ${this.tzOptions()}
            </select>
          </div>
        </div>
        <div id="countdown-list"></div>
      </div>
    `

    const select = this.container.querySelector(
      '#countdown-tz-select',
    ) as HTMLSelectElement | null
    if (select) {
      select.value = this.tz

      select.addEventListener('change', () => {
        this.tz = select.value
        void this.load()
      })
    }

    void this.load()
    setInterval(() => this.tick(), 1000)
  }

  private tzOptions(): string {
    return generateTimezoneOptions(this.tz)
  }

  private async load(): Promise<void> {
    const listEl = this.container.querySelector(
      '#countdown-list',
    ) as HTMLElement
    if (!listEl) return

    try {
      // Public endpoint — works for mods and non-mods alike; payload is limited
      // to publicly-known schedule info.
      const data = await this.apiClient.getPublicCountdowns()
      if (data.length === 0) {
        listEl.innerHTML =
          '<div class="empty-state">No upcoming episodes found — track some shows first!</div>'
        return
      }

      const html = data
        .map((d: any) => {
          // Count down based on the ACTUAL post record, never a pure forecast:
          // only a 'posted' thread is labeled "Post is live". A scheduled post
          // counts down to its real scheduledAt; if that time already passed
          // but no thread exists yet (tick lag, stuck 'posting', failed), show
          // the air time with an honest label instead of claiming it's live.
          const now = Date.now()
          const airMs = new Date(d.airDateTimeUtc).getTime()
          const postStatus: string | null | undefined = d.postStatus
          const scheduledMs = d.postScheduledAt
            ? new Date(d.postScheduledAt).getTime()
            : null
          const isLive = postStatus === 'posted'
          const airDate = this.formatAirDate(d.airDateTimeUtc)

          // Compute the forecasted post go-live time from the server-provided
          // postAtUtc (= airTime - leadTime). This is always the authoritative
          // post time, regardless of whether a post record exists yet.
          const leadMinutes = d.postLeadMinutes ?? 0
          const postAtMs = d.postAtUtc
            ? new Date(d.postAtUtc).getTime()
            : null
          const hasLeadTime = leadMinutes !== 0 && postAtMs !== null && postAtMs !== airMs
          const leadStr = (() => {
            const abs = Math.abs(leadMinutes)
            const h = Math.floor(abs / 60)
            const m = abs % 60
            return h > 0 ? (m > 0 ? `${h}h ${m}m` : `${h}h`) : `${m}m`
          })()
          const leadDir = leadMinutes > 0 ? 'before air' : 'after air'

          let targetMs = airMs
          let airLabel = airDate
          if (isLive) {
            airLabel = `Post is live — Airs ${airDate}`
          } else if (postStatus === 'scheduled' && scheduledMs !== null) {
            if (hasLeadTime && postAtMs !== null) {
              // When lead time is configured, always show the computed post
              // time (air time − lead) since postScheduledAt in the DB may
              // not reflect the current offset.
              targetMs = postAtMs > now ? postAtMs : airMs
              airLabel = `Post goes live ${this.formatAirDate(d.postAtUtc)} · Airs ${airDate} (${leadStr} ${leadDir})`
            } else if (scheduledMs > now) {
              targetMs = scheduledMs
              airLabel = `Post goes live ${this.formatAirDate(d.postScheduledAt)} · Airs ${airDate}`
            } else {
              airLabel = `Post due — Airs ${airDate}`
            }
          } else if (postStatus === 'posting' || postStatus === 'retrying') {
            airLabel = `${
              postStatus === 'posting' ? 'Posting…' : 'Retrying…'
            } — Airs ${airDate}`
          } else if (postStatus === 'failed') {
            airLabel = `Post failed — Airs ${airDate}`
          } else if (postStatus === 'pending') {
            airLabel = `Pending — Airs ${airDate}`
          } else if (hasLeadTime) {
            // No post record yet — show the forecasted post go-live time
            targetMs = postAtMs! > now ? postAtMs! : airMs
            airLabel = `Post goes live ${this.formatAirDate(d.postAtUtc)} · Airs ${airDate} (${leadStr} ${leadDir})`
          }

          // Type/release badge text
          const releaseType = d.type
            ? d.type.charAt(0).toUpperCase() + d.type.slice(1)
            : 'TV'
          const network = d.network || ''
          const badge = network
            ? `EP ${d.episodeNumber} • ${releaseType} (${network})`
            : `EP ${d.episodeNumber} • ${releaseType}`

          return `
        <div class="countdown-block" data-target="${targetMs}">
          <div class="countdown-info">
            <span class="countdown-badge">${this.esc(badge)}</span>
            <div class="countdown-label">
              <span class="countdown-show-title">${this.esc(d.showTitle)} <span class="countdown-year">(${d.showYear || ''})</span></span>
              <span class="countdown-airdate">${this.esc(airLabel)}</span>
            </div>
          </div>
          <div class="countdown-digits">
            <div class="digit-group"><span class="digit-value" data-unit="days">0</span><span class="digit-label">DAYS</span></div>
            <div class="digit-group"><span class="digit-value" data-unit="hours">0</span><span class="digit-label">HOURS</span></div>
            <div class="digit-group"><span class="digit-value" data-unit="mins">0</span><span class="digit-label">MINS</span></div>
            <div class="digit-group"><span class="digit-value" data-unit="secs">0</span><span class="digit-label">SEC</span></div>
          </div>
        </div>`
        })
        .join('')

      listEl.innerHTML = html
      this.tick() // Update digits immediately
    } catch {
      listEl.innerHTML =
        '<div class="empty-state">Failed to load countdowns</div>'
    }
  }

  /** Live-update digit blocks without re-fetching. */
  private tick(): void {
    const blocks =
      this.container.querySelectorAll<HTMLElement>('.countdown-block')
    if (blocks.length === 0) return

    const now = Date.now()
    for (const block of blocks) {
      const targetMs = Number(block.getAttribute('data-target') || 0)
      const diff = targetMs - now

      const daysVal = block.querySelector('[data-unit="days"]')
      const hoursVal = block.querySelector('[data-unit="hours"]')
      const minsVal = block.querySelector('[data-unit="mins"]')
      const secsVal = block.querySelector('[data-unit="secs"]')

      if (diff <= 0) {
        if (daysVal) daysVal.textContent = '0'
        if (hoursVal) hoursVal.textContent = '0'
        if (minsVal) minsVal.textContent = '0'
        if (secsVal) secsVal.textContent = '0'
        continue
      }

      const d = Math.floor(diff / 86_400_000)
      const h = Math.floor((diff % 86_400_000) / 3_600_000)
      const m = Math.floor((diff % 3_600_000) / 60_000)
      const s = Math.floor((diff % 60_000) / 1000)

      if (daysVal) daysVal.textContent = String(d)
      if (hoursVal) hoursVal.textContent = String(h)
      if (minsVal) minsVal.textContent = String(m)
      if (secsVal) secsVal.textContent = String(s)
    }
  }

  private formatAirDate(utcIso: string): string {
    try {
      const d = new Date(utcIso)
      const weekday = d.toLocaleDateString('en-US', {
        timeZone: this.tz,
        weekday: 'long',
      })
      const datePart = d.toLocaleDateString('en-US', {
        timeZone: this.tz,
        month: 'long',
        day: 'numeric',
      })
      const timePart = d.toLocaleTimeString('en-US', {
        timeZone: this.tz,
        hour: 'numeric',
        minute: '2-digit',
      })
      return `${weekday}, ${datePart} at ${timePart}`
    } catch {
      return utcIso
    }
  }

  private esc(text: string): string {
    const div = document.createElement('div')
    div.textContent = text
    return div.innerHTML
  }

  /**
   * Generate timezone options HTML using the comprehensive IANA timezone list.
   */
}

/**
 * Component for searching and selecting shows to track.
 * Shows with multiple seasons appear as separate season entries
 * in search results (e.g. "Dark Matter - Season 1", "Dark Matter - Season 2").
 */
import type {
  SearchShowsResult,
  SeasonResult,
  UpcomingEpisodePreview,
} from '../../shared/api.ts'
import type {ApiClient, SearchResult} from '../services/apiClient.ts'
import type {AsyncState} from '../types/index.ts'
import {TrackConfigDialog} from './TrackConfigDialog.ts'

interface SearchLog {
  message: string
  type: 'info' | 'error' | 'success'
}

/** An expanded search entry — either a show or a show+season combo */
interface SeasonEntry {
  /** Unique ID for this entry (e.g. "tvmaze-123-s2" for season 2) */
  id: string
  /** Display title */
  title: string
  /** Base show data */
  show: SearchShowsResult
  /** Season number, or 1 if no season */
  season: number
  /** Episode count if known */
  episodeCount?: number
  /** Premiere date if known */
  premiereDate?: string
}

/** Wrap an external image URL through the Devvit image proxy so it passes CSP.
 *  Reddit CDN URLs (i.redd.it, preview.redd.it) are already allowed by the
 *  webview CSP — skip the proxy for those. The proxy is only needed for
 *  external domains (static.tvmaze.com, img.animeschedule.net) when
 *  ImageUploadService hasn't uploaded them yet. */
function proxyImageUrl(url: string | undefined): string {
  if (!url) return ''
  // Already proxied or a local/relative URL — return as-is
  if (url.startsWith('/') || url.startsWith('data:')) return url
  // Reddit CDN URLs are permitted by webview CSP directly — no proxy needed
  if (url.includes('redd.it') || url.includes('redditmedia.com')) return url
  return `/api/v1/image?url=${encodeURIComponent(url)}`
}

export class ShowSearch {
  private container: HTMLElement
  private apiClient: ApiClient
  private searchInput: HTMLInputElement | null = null
  private resultsEl: HTMLElement | null = null
  private searchState: AsyncState<SeasonEntry[]> = {status: 'idle'}
  private debounceTimer: ReturnType<typeof setTimeout> | null = null
  private onShowSelect: ((show: SearchShowsResult) => void) | null = null
  private trackedIds: Set<string> = new Set()
  private trackedTitles: Set<string> = new Set()
  private logs: SearchLog[] = []

  constructor(container: HTMLElement, apiClient: ApiClient) {
    this.container = container
    this.apiClient = apiClient
    this.render()
  }

  onSelect(callback: (show: SearchShowsResult) => void): void {
    this.onShowSelect = callback
  }

  setTrackedIds(ids: string[], titles?: string[]): void {
    this.trackedIds = new Set(ids)
    // Also store normalized titles for cross-provider matching
    this.trackedTitles = new Set(
      (titles ?? []).map(t => t.toLowerCase().trim()),
    )
    this.renderResults()
  }

  markTracked(id: string): void {
    this.trackedIds.add(id)
    this.renderResults()
  }

  private debug(type: SearchLog['type'], message: string): void {
    this.logs.push({type, message})
    console.log(`[Search] ${message}`)
  }

  private providerStatus: {
    total: number
    succeeded: number
    failed: number
  } | null = null

  /** Fetch seasons for each show and expand into per-season entries.
   *  Only TVMaze shows support seasons — AnimeSchedule shows are skipped. */
  private async expandSeasons(
    data: SearchShowsResult[],
  ): Promise<SeasonEntry[]> {
    const entries: SeasonEntry[] = []

    for (const show of data) {
      let seasons: SeasonResult[] = []
      // Only TVMaze has a seasons endpoint — skip for other providers
      if (show.id.startsWith('tvmaze-')) {
        try {
          seasons = await this.apiClient.getSeasons(show.id)
        } catch {
          /* no season data */
        }
      }

      if (seasons.length <= 1) {
        entries.push({
          id: show.id,
          title: show.title,
          show,
          season: 1,
        })
      } else {
        for (const s of seasons) {
          if (s.seasonNumber <= 0) continue
          entries.push({
            id: `${show.id}-s${s.seasonNumber}`,
            title: `${show.title} - Season ${s.seasonNumber}`,
            show,
            season: s.seasonNumber,
            episodeCount: s.episodeCount,
            premiereDate: s.premiereDate,
          })
        }
      }
    }
    return entries
  }

  private async handleSearch(query: string): Promise<void> {
    if (!query.trim()) {
      this.searchState = {status: 'idle'}
      this.renderResults()
      return
    }

    this.logs = []
    this.providerStatus = null
    this.debug('info', `Searching for: "${query}"`)

    this.searchState = {status: 'loading'}
    this.renderResults()

    try {
      this.debug('info', 'Calling server search proxy...')
      const result: SearchResult = await this.apiClient.searchShows(
        query.trim(),
      )
      this.providerStatus = result.providerStatus ?? null
      const data = result.data
      if (data.length > 0) {
        this.debug('success', `Found ${data.length} results`)
        // Expand into per-season entries
        const entries = await this.expandSeasons(data)
        this.searchState = {status: 'success', data: entries}
      } else {
        this.debug('info', 'Server returned 0 results')
        this.searchState = {status: 'success', data: []}
      }
    } catch (err) {
      this.debug(
        'error',
        `Server search failed: ${err instanceof Error ? err.message : String(err)}`,
      )
      this.searchState = {
        status: 'error',
        error: err instanceof Error ? err.message : 'Search failed',
      }
    }
    this.renderResults()
  }

  private onInput(): void {
    const query = this.searchInput?.value ?? ''
    // Clear immediately when the input becomes empty — no debounce needed
    if (!query.trim()) {
      if (this.debounceTimer) clearTimeout(this.debounceTimer)
      void this.handleSearch('')
      return
    }
    if (this.debounceTimer) clearTimeout(this.debounceTimer)
    this.debounceTimer = setTimeout(() => {
      void this.handleSearch(query)
    }, 300)
  }

  private async trackEntry(entry: SeasonEntry): Promise<void> {
    // Open the configuration dialog first — the show is only tracked once
    // the moderator confirms the subreddit, title template, lead time, and
    // post options.
    this.debug(
      'info',
      `Track clicked: "${entry.title}" (season ${entry.season}) — fetching details...`,
    )

    // Fetch the installed subreddit and upcoming episode in parallel.
    let subreddit: string | undefined
    let episode: UpcomingEpisodePreview | null = null
    try {
      const [sr, ep] = await Promise.all([
        this.apiClient.getCurrentSubreddit().catch(() => ''),
        this.apiClient
          .getUpcomingEpisode(entry.show.id, entry.season)
          .catch(() => null),
      ])
      subreddit = sr || undefined
      episode = ep
      if (subreddit) this.debug('info', `Installed subreddit: r/${subreddit}`)
      if (episode)
        this.debug(
          'info',
          `Upcoming: Ep ${episode.episodeNumber} — ${episode.airDate}${episode.airTime ? ` ${episode.airTime}` : ''}`,
        )
    } catch {
      // Non-fatal
    }

    try {
      const dialog = new TrackConfigDialog(
        entry.show,
        entry.season,
        async config => {
          this.debug(
            'info',
            `Track confirmed: r/${config.subreddit}, lead ${config.postLeadTimeMinutes}m`,
          )
          try {
            await this.apiClient.trackShow(
              entry.show,
              config.subreddit,
              entry.season,
              config,
            )
            this.trackedIds.add(entry.id) // expanded ID like tvmaze-61315-s2
            this.onShowSelect?.(entry.show)
            this.debug('success', `Successfully tracked "${entry.title}"`)
            // Tell the dashboard to refresh so the new show appears immediately
            document.dispatchEvent(new CustomEvent('dashboard-refresh'))
            // Re-refresh after 5s so the background episode discovery has time
            // to populate the dashboard with episodes and post statuses.
            setTimeout(() => {
              document.dispatchEvent(new CustomEvent('dashboard-refresh'))
            }, 5000)
            // Clear search input and results so the search section resets
            if (this.searchInput) this.searchInput.value = ''
            this.logs = []
            this.searchState = {status: 'idle'}
            this.renderResults()
          } catch (err) {
            this.debug(
              'error',
              `Track failed: ${err instanceof Error ? err.message : String(err)}`,
            )
          }
        },
        () => {
          this.debug('info', 'Track config dialog cancelled')
        },
        subreddit,
        episode ?? undefined,
      )
      dialog.open()
      this.debug('success', 'Config dialog opened — waiting for confirmation')
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      this.debug('error', `Failed to open track dialog: ${msg}`)
      console.error('[Search] Failed to open track dialog:', err)
    }
  }

  private render(): void {
    this.container.innerHTML = `
      <div class="show-search">
        <div class="search-bar">
          <input type="text" class="search-input" placeholder="Search for a TV show, anime, or donghua..." />
        </div>
        <div class="search-results"></div>
      </div>
    `

    this.searchInput = this.container.querySelector('.search-input')!
    this.resultsEl = this.container.querySelector('.search-results')!
    this.searchInput.addEventListener('input', () => this.onInput())
  }

  private escapeHtml(text: string): string {
    const div = document.createElement('div')
    div.textContent = text
    return div.innerHTML
  }

  private formatDate(dateStr: string): string {
    if (!dateStr) return ''
    try {
      return new Date(dateStr).toLocaleDateString('en-US', {
        month: 'short',
        day: 'numeric',
        year: 'numeric',
      })
    } catch {
      return dateStr
    }
  }

  private renderResults(): void {
    if (!this.resultsEl) return

    let providerStatusHtml = ''
    if (this.providerStatus && this.providerStatus.failed > 0) {
      providerStatusHtml = `<div style="margin-top:8px;padding:6px 10px;background:#fff8e1;border-radius:4px;font-size:12px;color:#8d6e00;"><span style="font-weight:600;">Some sources unavailable</span> (${this.providerStatus.succeeded}/${this.providerStatus.total} available). Results may be limited.</div>`
    }

    switch (this.searchState.status) {
      case 'idle':
        this.resultsEl.innerHTML = ``
        break
      case 'loading':
        this.resultsEl.innerHTML = `<div class="search-loading">Searching...</div>`
        break
      case 'error':
        this.resultsEl.innerHTML = `<div class="search-error">${this.escapeHtml(this.searchState.error)}</div>`
        break
      case 'success': {
        const data = this.searchState.data
        if (data.length === 0) {
          this.resultsEl.innerHTML = `<div class="search-empty">No shows found — try a different search term</div>${providerStatusHtml}`
          break
        }
        this.resultsEl.innerHTML =
          providerStatusHtml +
          data
            .map(entry => {
              const isTracked =
                this.trackedIds.has(entry.id) ||
                this.trackedTitles.has(entry.title.toLowerCase().trim())
              const show = entry.show
              return `
          <div class="search-result${isTracked ? ' tracked' : ''}" data-id="${entry.id}">
            ${show.imageUrl ? `<img src="${proxyImageUrl(show.imageUrl)}" alt="${entry.title}" class="result-image" loading="lazy" />` : `<div class="result-image-placeholder">TV</div>`}
            <div class="result-info">
              <div class="result-title">
                ${this.escapeHtml(entry.title)}
              </div>
              <div class="result-meta">
                ${show.year ? `<span>${show.year}</span>` : ''}
                ${show.network ? `<span>${this.escapeHtml(show.network)}</span>` : ''}
                ${show.status ? `<span class="status-badge">${this.escapeHtml(show.status)}</span>` : ''}
                ${entry.episodeCount ? `<span>${entry.episodeCount} ep.</span>` : ''}
                ${entry.premiereDate ? `<span>${this.formatDate(entry.premiereDate)}</span>` : ''}
              </div>
              ${show.summary ? `<div class="result-summary">${this.escapeHtml(show.summary.replace(/<[^>]*>/g, '').slice(0, 150))}${show.summary.length > 150 ? '...' : ''}</div>` : ''}
            </div>
            <button class="track-btn" data-id="${entry.id}" ${isTracked ? 'disabled' : ''}>${isTracked ? 'Tracked' : '+ Track'}</button>
          </div>
        `
            })
            .join('')

        this.resultsEl
          .querySelectorAll('.track-btn:not([disabled])')
          .forEach(btn => {
            btn.addEventListener('click', () => {
              const btnEl = btn as HTMLButtonElement
              if (btnEl.disabled) return // double-click guard
              btnEl.disabled = true
              btnEl.textContent = '...'
              const id = btnEl.dataset.id
              const entry = data.find(e => e.id === id)
              if (entry) void this.trackEntry(entry)
              // Re-enable if the dialog cancels or fails — handled by re-render
            })
          })
        break
      }
    }
  }
}

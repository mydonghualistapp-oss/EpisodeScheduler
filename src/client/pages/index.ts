/**
 * Page-level components for the application.
 * Each page composes multiple components into a full view.
 */
import type {SearchShowsResult} from '../../shared/api.ts'
import {ShowSearch} from '../components/ShowSearch.ts'
import {EpisodeDashboard} from '../components/EpisodeDashboard.ts'
import {useApiClient} from '../hooks/useApiClient.ts'
import type {ApiClient} from '../services/apiClient.ts'
import {Icons} from '../components/Icons.ts'
import {navigateToRedditPost} from '../utils/navigation.ts'
import {TrackConfigDialog} from '../components/TrackConfigDialog.ts'
import type {TrackConfig} from '../components/TrackConfigDialog.ts'
import {TimezoneSelectorUtils} from '../utils/TimezoneSelectorUtils.ts'

export class DashboardPage {
  private container: HTMLElement
  private episodeDashboard: EpisodeDashboard | null = null
  private showSearch: ShowSearch | null = null
  private apiClient = useApiClient()

  constructor(container: HTMLElement) {
    this.container = container
    this.render()

    document.addEventListener('dashboard-refresh', () => {
      this.episodeDashboard?.load()
      this.loadSummary()
    })
  }

  private render(): void {
    this.container.innerHTML = `
      <div class="page-inner dashboard-inner">
        <div class="page-header">
          <h2>Dashboard</h2>
          <p class="page-subtitle">Search and track shows, then manage their episode discussions</p>
        </div>
        <div class="dashboard-search-section" style="margin-bottom:16px;"></div>
        <div class="dashboard-summary" id="dashboard-summary">
          <div class="summary-row">
            <span class="summary-stat"><span class="summary-stat-value" id="val-upcoming">—</span><span class="summary-stat-label">Upcoming</span></span>
            <span class="summary-stat"><span class="summary-stat-value" id="val-published">—</span><span class="summary-stat-label">Published</span></span>
            <span class="summary-stat"><span class="summary-stat-value" id="val-failed">—</span><span class="summary-stat-label">Failed</span></span>
            <span class="summary-stat"><span class="summary-stat-value" id="val-shows">—</span><span class="summary-stat-label">Shows</span></span>
          </div>
        </div>
        <div class="page-header" style="margin-top:8px;">
          <h2>Tracked Shows</h2>
          <p class="page-subtitle">Click a show to view its episode schedule</p>
        </div>
        <div class="episode-dashboard-section"></div>
      </div>
    `

    const searchSection = this.container.querySelector('.dashboard-search-section') as HTMLElement
    this.showSearch = new ShowSearch(searchSection, this.apiClient)
    this.showSearch.onSelect(() => {
      document.dispatchEvent(new CustomEvent('dashboard-refresh'))
    })

    const dashSection = this.container.querySelector('.episode-dashboard-section') as HTMLElement
    this.episodeDashboard = new EpisodeDashboard(dashSection, this.apiClient, (trackedId, title) => {
      document.querySelectorAll('.sidebar-item').forEach((item) => item.classList.remove('active'))
      document.querySelectorAll('.page').forEach((p) => p.classList.remove('active'))
      const detailPage = document.getElementById('page-shows') as HTMLElement
      if (detailPage) {
        detailPage.classList.add('active')
        if (!detailPage.dataset.mounted) {
          detailPage.dataset.mounted = '1'
          new ShowDetailPage(detailPage, this.apiClient)
        }
        detailPage.dispatchEvent(new CustomEvent('show-detail', {detail: {trackedId, title}}))
      }
    })

    this.loadSummary()
  }

  private setVal(id: string, val: string): void {
    const el = this.container.querySelector(`#${id}`) as HTMLElement | null
    if (el) el.textContent = val
  }

  private async loadSummary(): Promise<void> {
    const data = await this.apiClient.getDashboardSummary()
    if (!data) return
    this.setVal('val-upcoming', String(data.upcomingCount ?? data.upcoming.length))
    this.setVal('val-published', String(data.publishedCount))
    this.setVal('val-failed', String(data.failedCount))
    this.setVal('val-shows', String(data.trackedShowsCount))
  }
}

export class ShowDetailPage {
  private container: HTMLElement
  private apiClient: ApiClient
  private gridEl: HTMLElement | null = null
  private titleEl: HTMLElement | null = null
  private subtitleEl: HTMLElement | null = null
  private actionsEl: HTMLElement | null = null
  private currentTrackedId: string | null = null

  constructor(container: HTMLElement, apiClient: ApiClient) {
    this.container = container
    this.apiClient = apiClient
    this.render()
    this.container.addEventListener('show-detail', ((e: CustomEvent) => {
      this.loadShow(e.detail.trackedId, e.detail.title)
    }) as EventListener)
  }

  private render(): void {
    this.container.innerHTML = `
      <div class="page-inner shows-inner shows-flex">
        <div class="page-header">
          <button class="btn btn-back" id="btn-back-shows">← Back</button>
          <div>
            <h2 id="show-detail-title">Show Details</h2>
            <p class="page-subtitle" id="show-detail-subtitle"></p>
          </div>
        </div>
        <div class="episode-grid-container shows-scroll"></div>
        <div class="show-actions" id="show-actions">
          <div class="show-actions-left">
            <button class="btn" id="btn-edit-settings">Edit Settings</button>
            <button class="btn" id="btn-sync-now">Sync Now</button>
          </div>
          <button class="btn" id="btn-untrack-show">Untrack</button>
        </div>
      </div>
    `
    this.titleEl = this.container.querySelector('#show-detail-title')
    this.subtitleEl = this.container.querySelector('#show-detail-subtitle')
    this.gridEl = this.container.querySelector('.episode-grid-container')
    this.actionsEl = this.container.querySelector('#show-actions')

    this.container.querySelector('#btn-back-shows')?.addEventListener('click', () => this.goBack())
    this.container.querySelector('#btn-untrack-show')?.addEventListener('click', () => this.showUntrackConfirm())
    this.container.querySelector('#btn-sync-now')?.addEventListener('click', () => this.syncNow())
    this.container.querySelector('#btn-edit-settings')?.addEventListener('click', async () => {
      if (!this.currentTrackedId) return
      const settings = await this.apiClient.getTrackedShowSettings(this.currentTrackedId)
      if (!settings) return
      const dialog = new TrackConfigDialog(
        settings.show as SearchShowsResult,
        settings.season,
        async (config: TrackConfig) => {
          const ok = await this.apiClient.updateTrackedShow(this.currentTrackedId!, {
            titleTemplate: config.titleTemplate,
            postLeadTimeMinutes: config.postLeadTimeMinutes,
            stickyPost: config.stickyPost,
            contestMode: config.contestMode,
            lockAfterDays: config.lockAfterDays,
          })
          if (ok) {
            document.dispatchEvent(new CustomEvent('dashboard-refresh'))
            this.loadShow(this.currentTrackedId!, this.titleEl?.textContent ?? '')
          }
        },
        () => {},
        undefined,
        undefined,
        {
          titleTemplate: settings.titleTemplate,
          postLeadTimeMinutes: settings.postLeadTimeMinutes,
          stickyPost: settings.stickyPost,
          contestMode: settings.contestMode,
          lockAfterDays: settings.lockAfterDays,
        },
      )
      dialog.open()
    })
  }

  private goBack(): void {
    document.querySelectorAll('.sidebar-item').forEach((item) => item.classList.remove('active'))
    const dashItem = document.querySelector('[data-page="dashboard"]')
    if (dashItem) dashItem.classList.add('active')
    document.querySelectorAll('.page').forEach((p) => p.classList.remove('active'))
    const dashPage = document.getElementById('page-dashboard')
    if (dashPage) dashPage.classList.add('active')
  }

  private showUntrackConfirm(): void {
    if (!this.currentTrackedId) return
    const title = this.titleEl?.textContent ?? 'this show'
    const overlay = document.createElement('div')
    overlay.className = 'track-dialog-overlay'
    Object.assign(overlay.style, {
      position: 'fixed', top: '0', right: '0', bottom: '0', left: '0',
      width: '100vw', height: '100vh',
      background: 'rgba(0, 0, 0, 0.55)',
      display: 'flex', alignItems: 'center', justifyContent: 'center',
      zIndex: '100000', padding: '20px',
    })
    overlay.innerHTML = `<div class="track-dialog" style="max-width:420px;"><div class="track-dialog-header"><h3>Untrack ${this.esc(title)}?</h3></div><div class="track-dialog-body"><p style="color:var(--text-secondary);font-size:14px;margin-bottom:16px;">This will stop scheduling future episode discussions and remove all episode data.</p><div class="track-dialog-footer" style="border-top:none;padding:0;gap:8px;"><button class="btn" id="confirm-cancel" style="flex:1;">Cancel</button><button class="btn btn-danger" id="confirm-untrack" style="flex:1;">Untrack</button></div></div></div>`
    document.documentElement.appendChild(overlay)
    const closeDialog = () => overlay.remove()
    overlay.querySelector('#confirm-cancel')?.addEventListener('click', closeDialog)
    overlay.addEventListener('mousedown', (e) => { if (e.target === overlay) closeDialog() })
    document.addEventListener('keydown', function onKey(e: KeyboardEvent) { if (e.key === 'Escape') { closeDialog(); document.removeEventListener('keydown', onKey) } })
    overlay.querySelector('#confirm-untrack')?.addEventListener('click', async () => {
      closeDialog()
      if (!this.currentTrackedId) return
      const subreddit = await this.apiClient.getCurrentSubreddit() || ''
      const ok = await this.apiClient.untrackShow(this.currentTrackedId, subreddit)
      if (ok) { document.dispatchEvent(new CustomEvent('dashboard-refresh')); this.goBack() }
    })
  }

  private syncNow(): void {
    if (!this.currentTrackedId) return
    const btn = this.container.querySelector('#btn-sync-now') as HTMLButtonElement | null
    if (btn) { btn.disabled = true; btn.textContent = 'Syncing...' }
    this.apiClient.syncShow(this.currentTrackedId)
      .then((found) => { if (this.currentTrackedId && this.titleEl) this.loadShow(this.currentTrackedId, this.titleEl.textContent ?? ''); document.dispatchEvent(new CustomEvent('dashboard-refresh')) })
      .catch(() => {})
      .finally(() => { if (btn) { btn.disabled = false; btn.textContent = 'Sync Now' } })
  }

  private async loadShow(trackedId: string, title: string): Promise<void> {
    this.currentTrackedId = trackedId
    if (this.titleEl) this.titleEl.textContent = title
    if (this.subtitleEl) this.subtitleEl.textContent = ''
    if (this.actionsEl) this.actionsEl.style.display = 'flex'
    if (!this.gridEl) return
    this.gridEl.innerHTML = '<div class="episode-grid-loading">Loading episodes...</div>'
    try { const episodes = await this.apiClient.getTrackedEpisodes(trackedId); this.renderGrid(episodes, title) }
    catch (err) { this.gridEl.innerHTML = `<div class="search-error">Failed to load: ${err instanceof Error ? err.message : ''}</div>` }
  }

  private formatDate(iso: string): string {
    if (!iso) return ''
    try { return new Date(iso).toLocaleDateString('en-US', {month: 'short', day: 'numeric', year: 'numeric'}) }
    catch { return iso }
  }

  private renderGrid(episodes: any[], title: string): void {
    if (episodes.length > 0 && this.subtitleEl) this.subtitleEl.textContent = `Season ${episodes[0].seasonNumber}`
    if (!this.gridEl) return
    const STATUS_ICONS: Record<string, string> = {
      pending: Icons.statusPending, scheduled: Icons.statusScheduled, posting: Icons.statusPending, posted: Icons.statusPosted,
      retrying: Icons.statusPending, failed: Icons.statusFailed, cancelled: Icons.statusCancelled, archived: Icons.statusArchived,
    }
    const STATUS_LABELS: Record<string, string> = {
      pending: 'Pending', scheduled: 'Scheduled', posting: 'Posting...', posted: 'Posted',
      retrying: 'Retrying', failed: 'Failed', cancelled: 'Cancelled', archived: 'Archived',
    }
    if (episodes.length === 0) { this.gridEl.innerHTML = '<div class="empty-state">No episodes found.</div>'; return }
    const rows = episodes.map((ep: any) => {
      const rawStatus = ep.postStatus || 'none'
      const displayStatus = (rawStatus === 'cancelled' && ep.isAired) || (rawStatus === 'none' && ep.isAired) ? 'aired' : rawStatus
      const icon = displayStatus === 'aired' ? Icons.statusPosted : (STATUS_ICONS[displayStatus] || '')
      const label = displayStatus === 'aired' ? 'Aired' : (STATUS_LABELS[displayStatus] || 'No post')
      const cleanId = ep.redditPostId?.startsWith('t3_') ? ep.redditPostId.slice(3) : ep.redditPostId
      const actionsBtn = ep.redditPostId ? `<button class="ep-grid-menu-btn" data-pid="${cleanId}" title="Actions">⋮</button>` : ''
      const error = ep.errorMessage ? `<div class="ep-grid-error">${this.esc(ep.errorMessage)}</div>` : ''
      return `<div class="episode-grid-item status-${displayStatus}"><span class="ep-grid-number">${ep.episodeNumber}</span><span class="ep-grid-title">${this.esc(ep.title)}</span><span class="ep-grid-date">${this.formatDate(ep.airDate)}${ep.airTime ? ' ' + ep.airTime : ''}</span><span class="ep-grid-status">${icon}<span class="ep-grid-status-label">${label}</span></span>${actionsBtn}${error}</div>`
    }).join('')
    this.gridEl.innerHTML = `<div class="episode-grid-items">${rows}</div>`

    // Wire ⋮ buttons — show action dialog
    this.gridEl.querySelectorAll<HTMLElement>('.ep-grid-menu-btn').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation()
        const pid = (btn as HTMLElement).dataset.pid
        if (!pid) return
        this.showPostActions(pid)
      })
    })
  }

  private showPostActions(postId: string): void {
    const overlay = document.createElement('div')
    Object.assign(overlay.style, {
      position: 'fixed', top: '0', right: '0', bottom: '0', left: '0',
      background: 'rgba(0,0,0,0.4)', zIndex: '100001',
      display: 'flex', alignItems: 'center', justifyContent: 'center',
    })
    overlay.innerHTML = `
      <div class="ep-actions-dialog" style="background:var(--card-bg);border:1px solid var(--border);border-radius:var(--radius);min-width:260px;box-shadow:0 4px 16px rgba(0,0,0,0.15);">
        <div class="ep-actions-body" style="padding:20px 20px 12px;">
          <button class="ep-actions-item" data-action="view">View Post</button>
          <button class="ep-actions-item" data-action="edit">Edit</button>
          <button class="ep-actions-item ep-actions-delete" data-action="delete">Delete</button>
          <button class="ep-actions-item" data-action="cancel" style="color:var(--text-secondary);">Cancel</button>
        </div>
      </div>
    `
    document.documentElement.appendChild(overlay)

    const close = () => overlay.remove()
    overlay.addEventListener('mousedown', (e) => { if (e.target === overlay) close() })
    document.addEventListener('keydown', function onEsc(e: KeyboardEvent) { if (e.key === 'Escape') { close(); document.removeEventListener('keydown', onEsc) } })

    overlay.addEventListener('click', (e) => {
      const btn = (e.target as HTMLElement).closest('[data-action]') as HTMLElement | null
      if (!btn) return
      const action = btn.dataset.action
      if (action === 'cancel') { close(); return }
      if (action === 'view') { navigateToRedditPost(postId); close(); return }
      if (action === 'edit') {
        this.showEditDialog(overlay, postId)
        return
      }
      if (action === 'delete') {
        this.showDeleteConfirm(overlay, postId)
        return
      }
    })
  }

  private showEditDialog(overlay: HTMLElement, postId: string): void {
    const dialog = overlay.querySelector('.ep-actions-dialog')!
    const body = dialog.querySelector('.ep-actions-body')!
    body.innerHTML = `
      <div style="font-size:14px;font-weight:600;margin-bottom:10px;">Edit Post Body</div>
      <textarea id="edit-body-input" style="width:100%;min-height:120px;padding:10px;border:1px solid var(--border);border-radius:6px;font-size:13px;resize:vertical;background:var(--bg);color:var(--text);" placeholder="Enter new Reddit markdown..."></textarea>
      <div style="display:flex;gap:8px;margin-top:12px;">
        <button class="ep-actions-item" id="edit-cancel" style="flex:1;">Cancel</button>
        <button class="ep-actions-item" id="edit-save" style="flex:1;color:var(--primary);font-weight:600;">Save</button>
      </div>
    `
    const textarea = body.querySelector('#edit-body-input') as HTMLTextAreaElement
    const close = () => overlay.remove()
    body.querySelector('#edit-cancel')?.addEventListener('click', close)
    body.querySelector('#edit-save')?.addEventListener('click', () => {
      const newBody = textarea.value.trim()
      if (!newBody) return
      const saveBtn = body.querySelector('#edit-save') as HTMLElement
      saveBtn.textContent = 'Saving...'
      ;(saveBtn as HTMLButtonElement).disabled = true
      this.apiClient.editPost(postId, newBody).then((ok) => {
        if (ok) { close(); this.loadShow(this.currentTrackedId!, this.titleEl?.textContent ?? '') }
        else { alert('Edit failed.'); saveBtn.textContent = 'Save'; (saveBtn as HTMLButtonElement).disabled = false }
      }).catch(() => { alert('Edit failed.'); saveBtn.textContent = 'Save'; (saveBtn as HTMLButtonElement).disabled = false })
    })
    textarea.focus()
  }

  private showDeleteConfirm(overlay: HTMLElement, postId: string): void {
    const dialog = overlay.querySelector('.ep-actions-dialog')!
    const body = dialog.querySelector('.ep-actions-body')!
    body.innerHTML = `
      <div style="font-size:14px;margin-bottom:10px;">Delete this Reddit discussion thread?</div>
      <div style="font-size:12px;color:var(--text-secondary);margin-bottom:16px;">This action cannot be undone.</div>
      <div style="display:flex;gap:8px;">
        <button class="ep-actions-item" id="del-cancel" style="flex:1;">Cancel</button>
        <button class="ep-actions-item ep-actions-delete" id="del-confirm" style="flex:1;">Delete</button>
      </div>
    `
    const close = () => overlay.remove()
    body.querySelector('#del-cancel')?.addEventListener('click', close)
    body.querySelector('#del-confirm')?.addEventListener('click', () => {
      const delBtn = body.querySelector('#del-confirm') as HTMLElement
      delBtn.textContent = 'Deleting...'
      ;(delBtn as HTMLButtonElement).disabled = true
      this.apiClient.deletePost(postId).then((ok) => {
        if (ok) { close(); this.loadShow(this.currentTrackedId!, this.titleEl?.textContent ?? '') }
        else { alert('Delete failed.'); delBtn.textContent = 'Delete'; (delBtn as HTMLButtonElement).disabled = false }
      }).catch(() => { alert('Delete failed.'); delBtn.textContent = 'Delete'; (delBtn as HTMLButtonElement).disabled = false })
    })
  }

  private esc(text: string): string { const div = document.createElement('div'); div.textContent = text; return div.innerHTML }
}

/**
 * Generate timezone options HTML using the comprehensive IANA timezone list.
 */
export function generateTimezoneOptions(selectedTz: string): string {
  const zones = TimezoneSelectorUtils.getAllTimezones()
  
  return zones.map(z => {
    const offset = TimezoneSelectorUtils.getUtcOffset(z)
    const label = TimezoneSelectorUtils.getFriendlyLabel(z)
    const displayText = `${label} (UTC${offset})`
    return `<option value="${z}"${z === selectedTz ? ' selected' : ''}>${displayText}</option>`
  }).join('')
}

export class CountdownPage {
  private container: HTMLElement
  private tz: string
  private tickTimer: ReturnType<typeof setInterval> | null = null

  constructor(container: HTMLElement) {
    this.container = container
    this.tz = Intl.DateTimeFormat().resolvedOptions().timeZone
    this.render()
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
            <input type="text" class="timezone-search" id="countdown-tz-search" placeholder="Search timezone..." autocomplete="off" />
            <select class="timezone-select" id="countdown-tz-select">
              ${this.tzOptions()}
            </select>
          </div>
        </div>
        <div id="countdown-list"></div>
      </div>
    `

    const select = this.container.querySelector('#countdown-tz-select') as HTMLSelectElement | null
    if (select) {
      select.value = this.tz
      
      select.addEventListener('change', () => {
        this.tz = select.value
        this.load()
      })
    }

    // Add search functionality
    const searchInput = this.container.querySelector('#countdown-tz-search') as HTMLInputElement | null
    if (searchInput && select) {
      searchInput.addEventListener('input', () => {
        const query = searchInput.value.toLowerCase()
        this.filterTimezoneOptions(select, query)
      })
    }

    this.load()
    this.tickTimer = setInterval(() => this.tick(), 1000)
  }

  private filterTimezoneOptions(select: HTMLSelectElement, query: string): void {
    const options = select.querySelectorAll('option')
    let hasVisible = false
    
    options.forEach(option => {
      const value = option.value.toLowerCase()
      const text = option.textContent?.toLowerCase() || ''
      const label = TimezoneSelectorUtils.getFriendlyLabel(option.value).toLowerCase()
      
      const matches = value.includes(query) || text.includes(query) || label.includes(query)
      option.style.display = matches ? '' : 'none'
      
      if (matches) hasVisible = true
    })

    // If only one option matches, auto-select it
    if (hasVisible && query.length > 0) {
      const visibleOptions = Array.from(options).filter(o => o.style.display !== 'none')
      if (visibleOptions.length === 1) {
        const selectedOption = visibleOptions[0]!
        select.value = selectedOption.value
        this.tz = select.value
        this.load()
      }
    }
  }

  private tzOptions(): string {
    return generateTimezoneOptions(this.tz)
  }

  private async load(): Promise<void> {
    const listEl = this.container.querySelector('#countdown-list') as HTMLElement
    if (!listEl) return

    try {
      const rsp = await fetch('/api/v1/countdowns')
      const json = await rsp.json()
      if (!json.success || !json.data || json.data.length === 0) {
        listEl.innerHTML = '<div class="empty-state">No upcoming episodes found — track some shows first!</div>'
        return
      }

      const html = json.data.map((d: any) => {
        const targetMs = new Date(d.airDateTimeUtc).getTime()
        // Type/release badge text
        const releaseType = d.type ? d.type.charAt(0).toUpperCase() + d.type.slice(1) : 'TV'
        const network = d.network || ''
        const badge = network
          ? `EP ${d.episodeNumber} • ${releaseType} (${network})`
          : `EP ${d.episodeNumber} • ${releaseType}`

        // Formatted air date in selected timezone
        const airDate = this.formatAirDate(d.airDateTimeUtc)

        return `
        <div class="countdown-block" data-target="${targetMs}">
          <div class="countdown-info">
            <span class="countdown-badge">${this.esc(badge)}</span>
            <div class="countdown-label">
              <span class="countdown-show-title">${this.esc(d.showTitle)} <span class="countdown-year">(${d.showYear || ''})</span></span>
              <span class="countdown-airdate">${this.esc(airDate)}</span>
            </div>
          </div>
          <div class="countdown-digits">
            <div class="digit-group"><span class="digit-value" data-unit="days">0</span><span class="digit-label">DAYS</span></div>
            <div class="digit-group"><span class="digit-value" data-unit="hours">0</span><span class="digit-label">HOURS</span></div>
            <div class="digit-group"><span class="digit-value" data-unit="mins">0</span><span class="digit-label">MINS</span></div>
            <div class="digit-group"><span class="digit-value" data-unit="secs">0</span><span class="digit-label">SEC</span></div>
          </div>
        </div>`
      }).join('')

      listEl.innerHTML = html
      this.tick() // Update digits immediately
    } catch {
      listEl.innerHTML = '<div class="empty-state">Failed to load countdowns</div>'
    }
  }

  /** Live-update digit blocks without re-fetching. */
  private tick(): void {
    const blocks = this.container.querySelectorAll<HTMLElement>('.countdown-block')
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
      const weekday = d.toLocaleDateString('en-US', { timeZone: this.tz, weekday: 'long' })
      const datePart = d.toLocaleDateString('en-US', { timeZone: this.tz, month: 'long', day: 'numeric' })
      const timePart = d.toLocaleTimeString('en-US', { timeZone: this.tz, hour: 'numeric', minute: '2-digit' })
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

export class SearchPage {
  private container: HTMLElement
  private showSearch: ShowSearch | null = null
  private trackedContainer: HTMLElement | null = null
  private trackedShows: SearchShowsResult[] = []
  private onTrackedChange: ((shows: SearchShowsResult[]) => void) | null = null

  constructor(container: HTMLElement) { this.container = container; this.render() }
  getTrackedShows(): SearchShowsResult[] { return this.trackedShows }
  onTrackedChangeCallback(callback: (shows: SearchShowsResult[]) => void): void { this.onTrackedChange = callback }

  private render(): void {
    this.container.innerHTML = `<div class="page-inner search-inner"><div class="page-header"><h2>Search & Track Shows</h2><p class="page-subtitle">Find shows and add them to your tracking list</p></div><div class="search-section"></div><div class="tracked-section"><h3 class="section-title">Tracked Shows <span class="tracked-count"></span></h3><div class="tracked-list"></div></div></div>`
    const searchSection = this.container.querySelector('.search-section') as HTMLElement
    this.trackedContainer = this.container.querySelector('.tracked-list') as HTMLElement
    this.showSearch = new ShowSearch(searchSection, useApiClient())
    this.showSearch.onSelect((show) => this.addShow(show))
    this.renderTracked()
  }

  private addShow(show: SearchShowsResult): void {
    if (!this.trackedShows.find((s) => s.id === show.id)) { this.trackedShows.push(show); this.showSearch?.markTracked(show.id); this.renderTracked(); this.onTrackedChange?.(this.trackedShows) }
  }

  removeShow(id: string): void { this.trackedShows = this.trackedShows.filter((s) => s.id !== id); this.renderTracked(); this.onTrackedChange?.(this.trackedShows) }

  private renderTracked(): void {
    if (!this.trackedContainer) return
    const countEl = this.container.querySelector('.tracked-count'); if (countEl) countEl.textContent = `(${this.trackedShows.length})`
    if (this.trackedShows.length === 0) { this.trackedContainer.innerHTML = `<div class="empty-state">${Icons.tv} No shows tracked yet. Search above and click <strong>+ Track</strong> to add some!</div>`; return }
    this.trackedContainer.innerHTML = this.trackedShows.map((show) => `<div class="tracked-item" data-id="${show.id}"><div class="tracked-info"><strong>${show.title}</strong>${show.year ? `<span style="color:var(--text-secondary)"> (${show.year})</span>` : ''}${show.network ? `<span style="color:var(--text-secondary);font-size:12px;display:block;">${Icons.network} ${show.network}</span>` : ''}</div><button class="btn-remove" data-id="${show.id}" title="Remove from tracking">${Icons.remove}</button></div>`).join('')
    this.trackedContainer.querySelectorAll('.btn-remove').forEach((btn) => { btn.addEventListener('click', () => { const id = (btn as HTMLElement).dataset.id!; this.removeShow(id) }) })
  }
}

export class PostSettingsPage {
  private container: HTMLElement
  constructor(container: HTMLElement) { this.container = container; this.render() }

  private async render(): Promise<void> {
    const detectedTz = Intl.DateTimeFormat().resolvedOptions().timeZone
    const tzOptions = generateTimezoneOptions(detectedTz)
    this.container.innerHTML = `<div class="page-inner postsettings-inner"><div class="page-header"><h2>Post Settings</h2><p class="page-subtitle">Configure how episode discussion posts are created</p></div><div class="form-group"><label for="lead-time">Post Lead Time (minutes before airing)</label><input type="number" id="lead-time" class="form-input" value="0" min="0" max="1440" /><span>How many minutes before the episode airs should the post go live?</span></div><div class="form-group"><label for="flairs">Default Post Flair</label><select id="flairs" class="form-input"><option value="">None</option></select><span>Choose from the community's available flairs</span></div><div class="form-group"><label for="timezone">Timezone</label><div class="timezone-select-wrapper"><input type="text" class="timezone-search" id="timezone-search" placeholder="Search timezone..." autocomplete="off" /><select id="timezone" class="form-input">${tzOptions}</select></div><span>Auto-detected from your browser</span></div><button class="btn btn-primary" id="save-post-settings" style="margin-top:20px;width:100%;">Save Post Settings</button></div>`
    const btn = this.container.querySelector('#save-post-settings')!
    btn.addEventListener('click', () => { const toast = document.getElementById('toast-container'); if (toast) { const el = document.createElement('div'); el.className = 'toast'; el.textContent = 'Post settings saved!'; toast.appendChild(el); setTimeout(() => el.remove(), 2500) } })
    this.loadFlairs()
    
    // Add search functionality for timezone selector
    const tzSearch = this.container.querySelector('#timezone-search') as HTMLInputElement | null
    const tzSelect = this.container.querySelector('#timezone') as HTMLSelectElement | null
    if (tzSearch && tzSelect) {
      tzSearch.addEventListener('input', () => {
        this.filterTimezoneOptions(tzSelect, tzSearch.value)
      })
    }
  }

  private async loadFlairs(): Promise<void> {
    const select = this.container.querySelector('#flairs') as HTMLSelectElement | null
    if (!select) return
    try { const rsp = await fetch('/api/v1/flairs'); if (!rsp.ok) return; const data = await rsp.json() as {success: boolean; flairs: {id: string; text: string}[]}; if (data.success && data.flairs.length > 0) for (const flair of data.flairs) { const opt = document.createElement('option'); opt.value = flair.id; opt.textContent = flair.text; select.appendChild(opt) } } catch {}
  }

  private filterTimezoneOptions(select: HTMLSelectElement, query: string): void {
    const options = select.querySelectorAll('option')
    const lowerQuery = query.toLowerCase()
    
    options.forEach(option => {
      const value = option.value.toLowerCase()
      const text = option.textContent?.toLowerCase() || ''
      const label = TimezoneSelectorUtils.getFriendlyLabel(option.value).toLowerCase()
      
      const matches = value.includes(lowerQuery) || text.includes(lowerQuery) || label.includes(lowerQuery)
      option.style.display = matches ? '' : 'none'
    })
  }
}

export class TemplatesPage {
  private container: HTMLElement
  private templateInput: HTMLTextAreaElement | null = null
  private titlePreviewEl: HTMLElement | null = null
  private bodyPreviewEl: HTMLElement | null = null

  constructor(container: HTMLElement) { this.container = container; this.render() }

  private updatePreview(): void {
    const template = this.templateInput?.value ?? '{title} | S{season}E{episode}{episodeTitle} | Episode Discussion'
    const vars: Record<string, string> = { title: 'Swallowed Star', season: '1', episode: '193', episodeTitle: ' "The Final Battle Begins"', year: '2020', network: 'Tencent Video' }
    const title = template.replace(/\{(\w+)\}/g, (_: string, key: string) => vars[key] ?? `{${key}}`)
    if (this.titlePreviewEl) this.titlePreviewEl.textContent = title
    if (this.bodyPreviewEl) this.bodyPreviewEl.textContent = ['# Season 1, Episode 193: The Final Battle Begins', '', '**Airdate:** Monday, August 5, 2024 at 10:00 UTC', '', '**Network:** Tencent Video', '', '## Synopsis', '', 'Luo Feng arrives at the Blood Luo Continent and faces new challenges...', '', '**Episode Discussion Hub:** [link]', '', '**Previous Episode:** [link]', '', '---', '', 'Hello everyone, this is the discussion thread for episode 193 of Swallowed Star. Please do not post any spoilers for future episodes.'].join('\n')
  }

  private render(): void {
    this.container.innerHTML = `<div class="page-inner templates-inner"><div class="page-header"><h2>Templates</h2><p class="page-subtitle">Customize how episode discussion post titles look</p></div><div class="form-group"><label for="title-template">Title Template</label><textarea id="title-template" class="form-input" rows="2" style="resize:vertical;font-family:monospace;font-size:13px;">{title} | S{season}E{episode}{episodeTitle} | Episode Discussion</textarea><span>Variables: <code>{title}</code> <code>{season}</code> <code>{episode}</code> <code>{episodeTitle}</code> <code>{year}</code> <code>{network}</code></span></div><div class="template-preview" style="margin-top:20px;"><h3 style="font-size:14px;font-weight:600;margin-bottom:8px;">Preview</h3><div style="background:var(--bg);border:1px solid var(--border);border-radius:6px;padding:10px;margin-bottom:10px;"><div style="font-size:10px;color:var(--text-secondary);text-transform:uppercase;margin-bottom:4px;">Generated Title</div><div id="preview-title" style="font-size:14px;font-weight:600;color:var(--primary);word-break:break-word;"></div></div><div style="background:var(--bg);border:1px solid var(--border);border-radius:6px;padding:10px;"><div style="font-size:10px;color:var(--text-secondary);text-transform:uppercase;margin-bottom:4px;">Generated Post Body</div><pre id="preview-body" style="margin:0;font-size:11px;font-family:monospace;white-space:pre-wrap;word-break:break-word;color:var(--text);line-height:1.5;max-height:300px;overflow-y:auto;"></pre></div></div><button class="btn btn-primary" id="save-template" style="margin-top:16px;width:100%;">Save Template</button><div style="margin-top:20px;padding:12px 14px;border:1px solid var(--border);border-radius:var(--radius);font-size:11px;color:var(--text-secondary);line-height:1.6;"><strong style="font-size:12px;display:block;margin-bottom:4px;">Data Sources</strong>Episode data provided by <a href="https://www.tvmaze.com/" target="_blank" rel="noopener" style="color:var(--primary);text-decoration:none;">TVMaze</a> (Western TV) and <a href="https://animeschedule.net/" target="_blank" rel="noopener" style="color:var(--primary);text-decoration:none;">AnimeSchedule.net</a> (anime & donghua).</div></div>`
    this.templateInput = this.container.querySelector('#title-template')!
    this.titlePreviewEl = this.container.querySelector('#preview-title')!
    this.bodyPreviewEl = this.container.querySelector('#preview-body')!
    this.templateInput.addEventListener('input', () => this.updatePreview())
    this.updatePreview()

    useApiClient().getSettings().then((settings) => { if (settings && typeof settings === 'object' && 'defaultTitleTemplate' in settings) { const saved = (settings as Record<string, unknown>).defaultTitleTemplate as string; if (saved && this.templateInput) { this.templateInput.value = saved; this.updatePreview() } } }).catch(() => {})

    const btn = this.container.querySelector('#save-template') as HTMLButtonElement
    btn.addEventListener('click', async () => {
      const template = this.templateInput?.value ?? ''; const apiClient = useApiClient(); btn.disabled = true; btn.textContent = 'Saving...'
      try { await apiClient.saveSettings({defaultTitleTemplate: template}); const toast = document.getElementById('toast-container'); if (toast) { const el = document.createElement('div'); el.className = 'toast'; el.textContent = 'Template saved!'; toast.appendChild(el); setTimeout(() => el.remove(), 2500) } }
      catch { const toast = document.getElementById('toast-container'); if (toast) { const el = document.createElement('div'); el.className = 'toast'; el.textContent = 'Save failed'; toast.appendChild(el); setTimeout(() => el.remove(), 2500) } }
      finally { btn.disabled = false; btn.textContent = 'Save Template' }
    })
  }
}

export class GeneralSettingsPage {
  private container: HTMLElement
  constructor(container: HTMLElement) { this.container = container; this.render() }

  private async render(): Promise<void> {
    const detectedTz = Intl.DateTimeFormat().resolvedOptions().timeZone
    const tzOptions = generateTimezoneOptions(detectedTz)
    this.container.innerHTML = `<div class="page-inner settings-inner"><div class="page-header"><h2>General Settings</h2><p class="page-subtitle">Manage app behavior and preferences</p></div><div class="settings-section"><div class="settings-section-title">Scheduling</div><label class="settings-row"><div class="settings-row-text"><span>Automatic Scheduling</span><span class="settings-label">Auto-create discussion posts on schedule</span></div><input type="checkbox" id="scheduling-toggle" checked /></label><label class="settings-row"><div class="settings-row-text"><span>Auto Sync Episode Data</span><span class="settings-label">Every</span></div><select class="form-input" id="sync-interval" style="width:auto;min-width:130px;"><option value="1">1 hour</option><option value="3">3 hours</option><option value="6" selected>6 hours</option><option value="12">12 hours</option><option value="24">24 hours</option></select></label></div><div class="settings-section"><div class="settings-section-title">Defaults</div><div class="form-group"><label for="default-tz">Default Time Zone</label><div class="timezone-select-wrapper"><input type="text" class="timezone-search" id="default-tz-search" placeholder="Search timezone..." autocomplete="off" /><select id="default-tz" class="form-input">${tzOptions}</select></div></div><div class="form-group"><label for="default-lead">Default Post Lead Time</label><select id="default-lead" class="form-input"><option value="0">At air time</option><option value="5">5 minutes before</option><option value="15">15 minutes before</option><option value="30" selected>30 minutes before</option><option value="60">1 hour before</option><option value="120">2 hours before</option></select></div><div class="form-group"><label for="default-flair">Default Post Flair</label><select id="default-flair" class="form-input"><option value="">None</option></select></div></div><div class="settings-section"><div class="settings-section-title">Notifications</div><label class="settings-row"><div class="settings-row-text"><span>Failed posts</span></div><input type="checkbox" id="notify-failed" checked /></label><label class="settings-row"><div class="settings-row-text"><span>Episode schedule changes</span></div><input type="checkbox" id="notify-schedule" checked /></label><label class="settings-row"><div class="settings-row-text"><span>Provider outages</span></div><input type="checkbox" id="notify-outage" /></label></div><div class="settings-section"><div class="settings-section-title">Maintenance</div><div style="display:flex;gap:10px;"><button class="btn" id="btn-sync-all" style="flex:1;">Sync All Shows</button><button class="btn" id="btn-refresh-cache" style="flex:1;">Refresh Cache</button></div></div><div class="settings-section danger"><div class="settings-section-title">Danger Zone</div><label class="settings-row"><div class="settings-row-text"><span>Pause Automatic Posting</span></div><input type="checkbox" id="pause-posting" /></label></div><button class="btn btn-primary" id="save-general" style="margin-top:20px;width:100%;">Save Settings</button></div>`
    const btn = this.container.querySelector('#save-general')!
    btn.addEventListener('click', () => { const toast = document.getElementById('toast-container'); if (toast) { const el = document.createElement('div'); el.className = 'toast'; el.textContent = 'Settings saved!'; toast.appendChild(el); setTimeout(() => el.remove(), 2500) } })
    this.container.querySelector('#btn-sync-all')?.addEventListener('click', async () => {
      const syncBtn = this.container.querySelector('#btn-sync-all') as HTMLButtonElement | null
      if (syncBtn) { syncBtn.disabled = true; syncBtn.textContent = 'Syncing...' }
      try { const apiClient = useApiClient(); const result = await apiClient.syncAll(); const toast = document.getElementById('toast-container'); if (toast) { const el = document.createElement('div'); el.className = 'toast'; el.textContent = `Sync complete — ${result.showsSynced} shows refreshed`; toast.appendChild(el); setTimeout(() => el.remove(), 2500) } }
      catch { const toast = document.getElementById('toast-container'); if (toast) { const el = document.createElement('div'); el.className = 'toast'; el.textContent = 'Sync failed'; toast.appendChild(el); setTimeout(() => el.remove(), 2500) } }
      finally { if (syncBtn) { syncBtn.disabled = false; syncBtn.textContent = 'Sync All Shows' } }
    })
    this.container.querySelector('#btn-refresh-cache')?.addEventListener('click', () => { const toast = document.getElementById('toast-container'); if (toast) { const el = document.createElement('div'); el.className = 'toast'; el.textContent = 'Cache refreshed!'; toast.appendChild(el); setTimeout(() => el.remove(), 2500) } })
    this.loadFlairs()
    
    // Add search functionality for timezone selector
    const tzSearch = this.container.querySelector('#default-tz-search') as HTMLInputElement | null
    const tzSelect = this.container.querySelector('#default-tz') as HTMLSelectElement | null
    if (tzSearch && tzSelect) {
      tzSearch.addEventListener('input', () => {
        this.filterTimezoneOptions(tzSelect, tzSearch.value)
      })
    }
  }

  private async loadFlairs(): Promise<void> { const select = this.container.querySelector('#default-flair') as HTMLSelectElement | null; if (!select) return; try { const rsp = await fetch('/api/v1/flairs'); if (!rsp.ok) return; const data = await rsp.json() as {success: boolean; flairs: {id: string; text: string}[]}; if (data.success && data.flairs.length > 0) for (const flair of data.flairs) { const opt = document.createElement('option'); opt.value = flair.id; opt.textContent = flair.text; select.appendChild(opt) } } catch {} }

  private filterTimezoneOptions(select: HTMLSelectElement, query: string): void {
    const options = select.querySelectorAll('option')
    const lowerQuery = query.toLowerCase()
    
    options.forEach(option => {
      const value = option.value.toLowerCase()
      const text = option.textContent?.toLowerCase() || ''
      const label = TimezoneSelectorUtils.getFriendlyLabel(option.value).toLowerCase()
      
      const matches = value.includes(lowerQuery) || text.includes(lowerQuery) || label.includes(lowerQuery)
      option.style.display = matches ? '' : 'none'
    })
  }
}
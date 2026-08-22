/**
 * Episode Dashboard — lists tracked shows.
 * Clicking a show navigates to ShowDetailPage for episode management.
 * Shows have a remove icon that triggers a confirmation popup.
 */
import type {TrackedShowItem} from '../../shared/api.ts'
import type {ApiClient} from '../services/apiClient.ts'
import {confirmDialog} from './ConfirmDialog.ts'

export class EpisodeDashboard {
  private container: HTMLElement
  private listEl: HTMLElement | null = null
  private apiClient: ApiClient
  private trackedShows: TrackedShowItem[] = []
  private onNavigate: (trackedId: string, title: string) => void

  constructor(
    container: HTMLElement,
    apiClient: ApiClient,
    onNavigate: (trackedId: string, title: string) => void,
  ) {
    this.container = container
    this.apiClient = apiClient
    this.onNavigate = onNavigate
    this.render()
    void this.load()
  }

  async load(): Promise<void> {
    this.trackedShows = await this.apiClient.listTrackedShows()
    this.renderList()

    // On mobile the webview can be presented (expanded mode) before the Devvit
    // server context is ready, so the first fetch may race and return empty.
    // If the list is empty, retry once shortly after to surface real data.
    if (this.trackedShows.length === 0) {
      setTimeout(async () => {
        const retry = await this.apiClient.listTrackedShows()
        if (retry.length > 0) {
          this.trackedShows = retry
          this.renderList()
        }
      }, 1000)
    }
  }

  private selectShow(trackedId: string): void {
    const show = this.trackedShows.find(s => s.id === trackedId)
    this.onNavigate(trackedId, show?.title ?? 'Unknown')
  }

  private async untrackShow(
    trackedId: string,
    showTitle: string,
  ): Promise<void> {
    const ok = await confirmDialog({
      title: `Remove "${showTitle}"?`,
      message: `Remove "${showTitle}" from tracked shows? This removes all scheduled posts and episode data.`,
      confirmLabel: 'Remove',
      danger: true,
    })
    if (!ok) return
    const subreddit = (await this.apiClient.getCurrentSubreddit()) || ''
    const success = await this.apiClient.untrackShow(trackedId, subreddit)
    if (success) {
      this.trackedShows = this.trackedShows.filter(s => s.id !== trackedId)
      this.renderList()
      document.dispatchEvent(new CustomEvent('dashboard-refresh'))
    }
  }

  private render(): void {
    this.container.innerHTML = `
      <div class="episode-dashboard">
        <div class="ep-dash-list"></div>
      </div>
    `
    this.listEl = this.container.querySelector('.ep-dash-list')
  }

  private renderList(): void {
    if (!this.listEl) return
    if (this.trackedShows.length === 0) {
      this.listEl.innerHTML =
        '<div class="empty-state">No shows tracked yet — search and track one first!</div>'
      return
    }

    this.listEl.innerHTML = this.trackedShows
      .map(
        s => `
        <div class="ep-dash-show" data-id="${this.escapeHtml(s.id)}">
          <span class="ep-dash-show-title">${this.escapeHtml(s.title)}${s.isComplete ? ' <span style="color:var(--accent);font-size:11px;font-weight:600;">✅ Complete</span>' : ''}</span>
          <span class="ep-dash-show-year">${s.year || ''}</span>
        </div>`,
      )
      .join('')

    this.listEl.querySelectorAll('.ep-dash-show').forEach(el => {
      el.addEventListener('click', () => {
        const id = (el as HTMLElement).dataset.id
        if (id) this.selectShow(id)
      })
    })
  }

  private escapeHtml(text: string): string {
    const div = document.createElement('div')
    div.textContent = text
    return div.innerHTML
  }
}

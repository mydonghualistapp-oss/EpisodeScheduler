import {confirmDialog, showAppToast} from '../components/ConfirmDialog.ts'
import {useApiClient} from '../hooks/useApiClient.ts'
import type {ApiClient} from '../services/apiClient.ts'
import type {SearchShowsResult} from '../../shared/api.ts'
import {TEST_SUBREDDIT} from '../../shared/api.ts'
import {detectSeasonFromTitle} from '../../shared/utils/seasonDetection.ts'
import {Icons} from '../components/Icons.ts'
import {ShowSearch} from '../components/ShowSearch.ts'
import {TrackConfigDialog} from '../components/TrackConfigDialog.ts'

export class SearchPage {
  private container: HTMLElement
  private showSearch: ShowSearch | null = null
  private trackedContainer: HTMLElement | null = null
  private trackedShows: SearchShowsResult[] = []
  private trackedLoaded = false
  private onTrackedChange: ((shows: SearchShowsResult[]) => void) | null = null

  constructor(container: HTMLElement) {
    this.container = container
    this.render()
    void this.loadTrackedFromApi()
  }

  private async loadTrackedFromApi(): Promise<void> {
    try {
      const api = useApiClient()
      const tracked = await api.listTrackedShows()
      if (tracked.length > 0) {
        this.trackedShows = tracked.map(ts => ({
          id: ts.showId,
          title: ts.title,
          year: ts.year,
          network: ts.network,
          imageUrl: ts.imageUrl,
        }))
        for (const s of this.trackedShows) {
          this.showSearch?.markTracked(s.id)
        }
        this.renderTracked()
      }
    } catch {
      // Non-fatal — search still works
    }
    this.trackedLoaded = true
    this.renderTracked()
  }
  getTrackedShows(): SearchShowsResult[] {
    return this.trackedShows
  }
  onTrackedChangeCallback(
    callback: (shows: SearchShowsResult[]) => void,
  ): void {
    this.onTrackedChange = callback
  }

  private render(): void {
    this.container.innerHTML = `<div class="page-inner search-inner"><div class="page-header"><h2>Search & Track Shows</h2><p class="page-subtitle">Find shows and add them to your tracking list</p></div><div class="search-section"></div><div class="tracked-section"><h3 class="section-title">Tracked Shows <span class="tracked-count"></span></h3><div class="tracked-list"></div></div></div>`
    const searchSection = this.container.querySelector(
      '.search-section',
    ) as HTMLElement
    this.trackedContainer = this.container.querySelector(
      '.tracked-list',
    ) as HTMLElement
    this.showSearch = new ShowSearch(searchSection, useApiClient())
    this.showSearch.onSelect(show => this.addShow(show))
    this.renderTracked()
  }

  private addShow(show: SearchShowsResult): void {
    if (!this.trackedShows.find(s => s.id === show.id)) {
      this.trackedShows.push(show)
      this.showSearch?.markTracked(show.id)
      this.renderTracked()
      this.onTrackedChange?.(this.trackedShows)
    }
  }

  removeShow(id: string): void {
    this.trackedShows = this.trackedShows.filter(s => s.id !== id)
    this.renderTracked()
    this.onTrackedChange?.(this.trackedShows)
  }

  private renderTracked(): void {
    if (!this.trackedContainer) return
    const countEl = this.container.querySelector('.tracked-count')
    if (countEl) countEl.textContent = `(${this.trackedShows.length})`
    if (this.trackedShows.length === 0) {
      if (!this.trackedLoaded) {
        this.trackedContainer.innerHTML = `<div class="empty-state" style="opacity:0.5;">${Icons.tv} Loading…</div>`
        return
      }
      this.trackedContainer.innerHTML = `<div class="empty-state">${Icons.tv} No shows tracked yet. Search above and click <strong>+ Track</strong> to add some!</div>`
      return
    }
    this.trackedContainer.innerHTML = this.trackedShows
      .map(
        show =>
          `<div class="tracked-item" data-id="${show.id}"><div class="tracked-info"><strong>${show.title}</strong>${show.year ? `<span style="color:var(--text-secondary)"> (${show.year})</span>` : ''}${show.network ? `<span style="color:var(--text-secondary);font-size:12px;display:block;">${Icons.network} ${show.network}</span>` : ''}</div><button class="btn-remove" data-id="${show.id}" title="Remove from tracking">${Icons.remove}</button></div>`,
      )
      .join('')
    this.trackedContainer.querySelectorAll('.btn-remove').forEach(btn => {
      btn.addEventListener('click', () => {
        const id = (btn as HTMLElement).dataset.id!
        this.removeShow(id)
      })
    })
  }
}

/**
 * Page-level components for the application.
 * Each page composes multiple components into a full view.
 */
import type {SearchShowsResult} from '../../shared/api.ts'
import {ShowSearch} from '../components/ShowSearch.ts'
import {ScheduleList} from '../components/ScheduleList.ts'
import {SettingsForm} from '../components/SettingsForm.ts'
import {useApiClient} from '../hooks/useApiClient.ts'

export class DashboardPage {
  private container: HTMLElement
  private scheduleList: ScheduleList | null = null

  constructor(container: HTMLElement) {
    this.container = container
    this.render()
  }

  updateStats(trackedCount: number): void {
    const statEl = this.container.querySelector('.stat-value')
    if (statEl) statEl.textContent = String(trackedCount)
  }

  private render(): void {
    this.container.innerHTML = `
      <div class="page-inner dashboard-inner">
        <div class="page-header">
          <h2>Dashboard</h2>
          <p class="page-subtitle">Overview of your episode schedule</p>
        </div>
        <div class="stats-row">
          <div class="stat-card">
            <div class="stat-value">0</div>
            <div class="stat-label">Tracked Shows</div>
          </div>
          <div class="stat-card">
            <div class="stat-value">0</div>
            <div class="stat-label">Upcoming Posts</div>
          </div>
          <div class="stat-card">
            <div class="stat-value">0</div>
            <div class="stat-label">Posted</div>
          </div>
        </div>
        <div class="schedule-section"></div>
      </div>
    `
    const scheduleSection = this.container.querySelector('.schedule-section') as HTMLElement
    this.scheduleList = new ScheduleList(scheduleSection)
  }
}

export class SearchPage {
  private container: HTMLElement
  private showSearch: ShowSearch | null = null
  private trackedContainer: HTMLElement | null = null
  private trackedShows: SearchShowsResult[] = []
  private onTrackedChange: ((shows: SearchShowsResult[]) => void) | null = null

  constructor(container: HTMLElement) {
    this.container = container
    this.render()
  }

  getTrackedShows(): SearchShowsResult[] {
    return this.trackedShows
  }

  onTrackedChangeCallback(callback: (shows: SearchShowsResult[]) => void): void {
    this.onTrackedChange = callback
  }

  private render(): void {
    this.container.innerHTML = `
      <div class="page-inner search-inner">
        <div class="page-header">
          <h2>Search & Track Shows</h2>
          <p class="page-subtitle">Find shows and add them to your tracking list</p>
        </div>
        <div class="search-section"></div>
        <div class="tracked-section">
          <h3 class="section-title">Tracked Shows <span class="tracked-count"></span></h3>
          <div class="tracked-list"></div>
        </div>
      </div>
    `

    const searchSection = this.container.querySelector('.search-section') as HTMLElement
    this.trackedContainer = this.container.querySelector('.tracked-list') as HTMLElement

    this.showSearch = new ShowSearch(searchSection, useApiClient())
    this.showSearch.onSelect((show) => this.addShow(show))

    this.renderTracked()
  }

  private addShow(show: SearchShowsResult): void {
    if (!this.trackedShows.find((s) => s.id === show.id)) {
      this.trackedShows.push(show)
      this.showSearch?.markTracked(show.id)
      this.renderTracked()
      this.onTrackedChange?.(this.trackedShows)
    }
  }

  removeShow(id: string): void {
    this.trackedShows = this.trackedShows.filter((s) => s.id !== id)
    this.renderTracked()
    this.onTrackedChange?.(this.trackedShows)
  }

  private renderTracked(): void {
    if (!this.trackedContainer) return

    const countEl = this.container.querySelector('.tracked-count')
    if (countEl) countEl.textContent = `(${this.trackedShows.length})`

    if (this.trackedShows.length === 0) {
      this.trackedContainer.innerHTML = '<div class="empty-state">📺 No shows tracked yet. Search above and click <strong>+ Track</strong> to add some!</div>'
      return
    }
    this.trackedContainer.innerHTML = this.trackedShows
      .map(
        (show) => `
      <div class="tracked-item" data-id="${show.id}">
        <div class="tracked-info">
          <strong>${show.title}</strong>
          ${show.year ? `<span style="color:var(--text-secondary)"> (${show.year})</span>` : ''}
          ${show.network ? `<span style="color:var(--text-secondary);font-size:12px;display:block;">📡 ${show.network}</span>` : ''}
        </div>
        <button class="btn-remove" data-id="${show.id}" title="Remove from tracking">✕</button>
      </div>
    `,
      )
      .join('')

    this.trackedContainer.querySelectorAll('.btn-remove').forEach((btn) => {
      btn.addEventListener('click', () => {
        const id = (btn as HTMLElement).dataset.id!
        this.removeShow(id)
      })
    })
  }
}

export class SettingsPage {
  private container: HTMLElement
  private settingsForm: SettingsForm | null = null

  constructor(container: HTMLElement) {
    this.container = container
    this.render()
  }

  private render(): void {
    this.container.innerHTML = `
      <div class="page-inner settings-inner">
        <div class="page-header">
          <h2>Settings</h2>
          <p class="page-subtitle">Configure app preferences</p>
        </div>
        <div class="settings-section"></div>
      </div>
    `
    const settingsSection = this.container.querySelector('.settings-section') as HTMLElement
    this.settingsForm = new SettingsForm(settingsSection, useApiClient())
  }
}
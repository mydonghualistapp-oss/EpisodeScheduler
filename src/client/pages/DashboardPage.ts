import {confirmDialog, showAppToast} from '../components/ConfirmDialog.ts'
import {useApiClient} from '../hooks/useApiClient.ts'
import type {ApiClient} from '../services/apiClient.ts'
import {ShowSearch} from '../components/ShowSearch.ts'
import {EpisodeDashboard} from '../components/EpisodeDashboard.ts'
import {ShowDetailPage} from './ShowDetailPage.ts'

export class DashboardPage {
  private container: HTMLElement
  private episodeDashboard: EpisodeDashboard | null = null
  private showSearch: ShowSearch | null = null
  private apiClient = useApiClient()

  constructor(container: HTMLElement) {
    this.container = container
    this.render()

    document.addEventListener('dashboard-refresh', () => {
      void this.episodeDashboard?.load()
      void this.loadSummary()
      void this.loadTrackedIds()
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
            <span class="summary-stat"><span class="summary-stat-value" id="val-failed">—</span><span class="summary-stat-label">Failed</span><button class="btn btn-sm" id="btn-clear-all-failed" style="display:none;margin-top:2px;font-size:10px;padding:2px 6px;">Clear All</button></span>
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

    const searchSection = this.container.querySelector(
      '.dashboard-search-section',
    ) as HTMLElement
    this.showSearch = new ShowSearch(searchSection, this.apiClient)
    this.showSearch.onSelect(() => {
      document.dispatchEvent(new CustomEvent('dashboard-refresh'))
      void this.loadTrackedIds()
    })

    const dashSection = this.container.querySelector(
      '.episode-dashboard-section',
    ) as HTMLElement
    this.episodeDashboard = new EpisodeDashboard(
      dashSection,
      this.apiClient,
      (trackedId, title) => {
        document.querySelectorAll('.sidebar-item').forEach(item => {
          item.classList.remove('active')
        })
        document.querySelectorAll('.page').forEach(p => {
          p.classList.remove('active')
        })
        const detailPage = document.getElementById('page-shows') as HTMLElement
        if (detailPage) {
          detailPage.classList.add('active')
          if (!detailPage.dataset.mounted) {
            detailPage.dataset.mounted = '1'
            new ShowDetailPage(detailPage, this.apiClient)
          }
          detailPage.dispatchEvent(
            new CustomEvent('show-detail', {detail: {trackedId, title}}),
          )
        }
      },
    )

    void this.loadSummary()
    void this.loadTrackedIds()
  }

  private async loadTrackedIds(): Promise<void> {
    const tracked = await this.apiClient.listTrackedShows()
    // Generate both base IDs and expanded season IDs for TVMaze shows
    // so the search results correctly match individual seasons.
    const ids: string[] = []
    const titles: string[] = []
    for (const t of tracked) {
      ids.push(t.showId)
      titles.push(t.title)
      // TVMaze shows are expanded with -s{season} suffix
      if (t.showId.startsWith('tvmaze-')) {
        ids.push(`${t.showId}-s${t.season}`)
      }
    }
    // Always call setTrackedIds even when tracked is empty to clear stale IDs
    this.showSearch?.setTrackedIds(ids, titles)
  }

  private setVal(id: string, val: string): void {
    const el = this.container.querySelector(`#${id}`) as HTMLElement | null
    if (el) el.textContent = val
  }


  private async loadSummary(): Promise<void> {
    const data = await this.apiClient.getDashboardSummary()
    if (!data) return
    this.setVal(
      'val-upcoming',
      String(data.upcomingCount ?? data.upcoming.length),
    )
    this.setVal('val-published', String(data.publishedCount))
    this.setVal('val-failed', String(data.failedCount))
    this.setVal('val-shows', String(data.trackedShowsCount))

    // Show "Clear All" button when there are failed posts
    const clearAllBtn = document.getElementById('btn-clear-all-failed')
    if (clearAllBtn) {
      clearAllBtn.style.display = data.failedCount > 0 ? '' : 'none'
      clearAllBtn.onclick = () => {
        void confirmDialog({
          title: 'Clear all failed posts?',
          message: 'Delete all failed post records? These posts never reached Reddit.',
          confirmLabel: 'Clear All',
          danger: true,
        }).then(async ok => {
          if (!ok) return
          const {deleted} = await this.apiClient.clearAllFailed()
          if (deleted > 0) {
            void this.loadSummary()
            document.dispatchEvent(new CustomEvent('dashboard-refresh'))
          }
        })
      }
    }
  }
}

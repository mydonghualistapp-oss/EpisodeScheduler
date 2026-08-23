/**
 * Page-level components for the application.
 * Each page composes multiple components into a full view.
 */

import type {SearchShowsResult} from '../../shared/api.ts'
import {TEST_SUBREDDIT} from '../../shared/api.ts'
import {detectSeasonFromTitle} from '../../shared/utils/seasonDetection.ts'
import {confirmDialog, showAppToast} from '../components/ConfirmDialog.ts'
import {
  EditPostDialog,
  renderRedditMarkdown,
} from '../components/EditPostDialog.ts'
import {openEpisodeActionsSheet} from '../components/EpisodeActionsSheet.ts'
import {EpisodeDashboard} from '../components/EpisodeDashboard.ts'
import {Icons} from '../components/Icons.ts'
import {ShowSearch} from '../components/ShowSearch.ts'
import type {TrackConfig} from '../components/TrackConfigDialog.ts'
import {TrackConfigDialog} from '../components/TrackConfigDialog.ts'
import {useApiClient} from '../hooks/useApiClient.ts'
import type {ApiClient} from '../services/apiClient.ts'
import {navigateToRedditPost, navigateToUrl} from '../utils/navigation.ts'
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
      void this.episodeDashboard?.load()
      void this.loadSummary()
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

export class ShowDetailPage {
  private container: HTMLElement
  private apiClient: ApiClient
  private gridEl: HTMLElement | null = null
  private titleEl: HTMLElement | null = null
  private subtitleEl: HTMLElement | null = null
  private actionsEl: HTMLElement | null = null
  private currentTrackedId: string | null = null
  private currentIsComplete: boolean = false

  constructor(container: HTMLElement, apiClient: ApiClient) {
    this.container = container
    this.apiClient = apiClient
    this.render()
    this.container.addEventListener('show-detail', ((e: CustomEvent) => {
      void this.loadShow(e.detail.trackedId, e.detail.title)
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
            <button class="btn" id="btn-toggle-complete">Mark as Complete</button>
            <button class="btn" id="btn-clear-failed" hidden>Clear Failed</button>
            <button class="btn" id="btn-reset-episodes" hidden>Reset &amp; Re-sync</button>
          </div>
          <button class="btn" id="btn-untrack-show">Untrack</button>
          <button class="btn btn-danger" id="btn-delete-show">Delete</button>
        </div>
      </div>
    `
    this.titleEl = this.container.querySelector('#show-detail-title')
    this.subtitleEl = this.container.querySelector('#show-detail-subtitle')
    this.gridEl = this.container.querySelector('.episode-grid-container')
    this.actionsEl = this.container.querySelector('#show-actions')

    this.container
      .querySelector('#btn-back-shows')
      ?.addEventListener('click', () => this.goBack())
    this.container
      .querySelector('#btn-untrack-show')
      ?.addEventListener('click', () => this.showUntrackConfirm())
    this.container
      .querySelector('#btn-delete-show')
      ?.addEventListener('click', () => this.confirmDeleteShow())
    this.container
      .querySelector('#btn-sync-now')
      ?.addEventListener('click', () => this.syncNow())
    this.container
      .querySelector('#btn-clear-failed')
      ?.addEventListener('click', () => this.clearFailed())
    this.container
      .querySelector('#btn-reset-episodes')
      ?.addEventListener('click', () => this.resetEpisodes())
    this.container
      .querySelector('#btn-toggle-complete')
      ?.addEventListener('click', () => this.toggleComplete())
    this.container
      .querySelector('#btn-edit-settings')
      ?.addEventListener('click', async () => {
        if (!this.currentTrackedId) return
        const settings = await this.apiClient.getTrackedShowSettings(
          this.currentTrackedId,
        )
        if (!settings) return
        const dialog = new TrackConfigDialog(
          settings.show as SearchShowsResult,
          settings.season,
          async (config: TrackConfig) => {
            const ok = await this.apiClient.updateTrackedShow(
              this.currentTrackedId!,
              {
                titleTemplate: config.titleTemplate,
                bodyTemplateOverride: config.bodyTemplateOverride,
                postLeadTimeMinutes: config.postLeadTimeMinutes,
                flairTemplateId: config.flairTemplateId ?? null,
                flairText: config.flairText ?? null,
                backfillAiredEpisodes: config.backfillAiredEpisodes,
                spoilerSynopsis: config.spoilerSynopsis,
                titleSeason: config.titleSeason ?? null,
              },
            )
            if (ok) {
              document.dispatchEvent(new CustomEvent('dashboard-refresh'))
              void this.loadShow(
                this.currentTrackedId!,
                this.titleEl?.textContent ?? '',
              )
            }
          },
          () => {},
          undefined,
          undefined,
          {
            titleTemplate: settings.titleTemplate,
            bodyTemplateOverride: settings.bodyTemplateOverride,
            postLeadTimeMinutes: settings.postLeadTimeMinutes,
            flairTemplateId: settings.flairTemplateId ?? undefined,
            flairText: settings.flairText ?? undefined,
            backfillAiredEpisodes: settings.backfillAiredEpisodes,
            spoilerSynopsis: settings.spoilerSynopsis,
            titleSeason: settings.titleSeason,
          },
        )
        dialog.open()
      })
  }

  private goBack(): void {
    document.querySelectorAll('.sidebar-item').forEach(item => {
      item.classList.remove('active')
    })
    const dashItem = document.querySelector('[data-page="dashboard"]')
    if (dashItem) dashItem.classList.add('active')
    document.querySelectorAll('.page').forEach(p => {
      p.classList.remove('active')
    })
    const dashPage = document.getElementById('page-dashboard')
    if (dashPage) dashPage.classList.add('active')
  }

  private showUntrackConfirm(): void {
    if (!this.currentTrackedId) return
    const title = this.titleEl?.textContent ?? 'this show'
    const overlay = document.createElement('div')
    overlay.className = 'track-dialog-overlay'
    Object.assign(overlay.style, {
      position: 'fixed',
      top: '0',
      right: '0',
      bottom: '0',
      left: '0',
      width: '100vw',
      height: '100vh',
      background: 'rgba(0, 0, 0, 0.55)',
      display: 'flex',
      alignItems: 'center',
      justifyContent: 'center',
      zIndex: '100000',
      padding: '20px',
    })
    overlay.innerHTML = `<div class="track-dialog" style="max-width:420px;"><div class="track-dialog-header"><h3>Untrack ${this.esc(title)}?</h3></div><div class="track-dialog-body"><p style="color:var(--text-secondary);font-size:14px;margin-bottom:16px;">This will stop scheduling future episode discussions and remove all episode data.</p><div class="track-dialog-footer" style="border-top:none;padding:0;gap:8px;"><button class="btn" id="confirm-cancel" style="flex:1;">Cancel</button><button class="btn btn-danger" id="confirm-untrack" style="flex:1;">Untrack</button></div></div></div>`
    document.documentElement.appendChild(overlay)
    const closeDialog = () => overlay.remove()
    overlay
      .querySelector('#confirm-cancel')
      ?.addEventListener('click', closeDialog)
    overlay.addEventListener('mousedown', e => {
      if (e.target === overlay) closeDialog()
    })
    document.addEventListener('keydown', function onKey(e: KeyboardEvent) {
      if (e.key === 'Escape') {
        closeDialog()
        document.removeEventListener('keydown', onKey)
      }
    })
    overlay
      .querySelector('#confirm-untrack')
      ?.addEventListener('click', async () => {
        closeDialog()
        if (!this.currentTrackedId) return
        const subreddit = (await this.apiClient.getCurrentSubreddit()) || ''
        const ok = await this.apiClient.untrackShow(
          this.currentTrackedId,
          subreddit,
        )
        if (ok) {
          document.dispatchEvent(new CustomEvent('dashboard-refresh'))
          this.goBack()
        }
      })
  }

  private confirmDeleteShow(): void {
    if (!this.currentTrackedId) return
    const title = this.titleEl?.textContent ?? 'this show'
    void confirmDialog({
      title: `Delete "${title}"?`,
      message:
        'This will permanently delete the Discussion Hub and every episode discussion thread on Reddit, cancel pending posts, and remove all tracking data. This cannot be undone.',
      confirmLabel: 'Delete',
      danger: true,
    }).then(ok => {
      if (!ok) return
      void (async () => {
        const subreddit = (await this.apiClient.getCurrentSubreddit()) || ''
        const rsp = await this.apiClient.deleteShow(
          this.currentTrackedId!,
          subreddit,
        )
        if (rsp.success) {
          document.dispatchEvent(new CustomEvent('dashboard-refresh'))
          this.goBack()
        } else {
          showAppToast(
            `Delete failed${rsp.failed > 0 ? ` (${rsp.failed} Reddit post(s) could not be deleted)` : ''}.`,
          )
        }
      })()
    })
  }

  private syncNow(): void {
    if (!this.currentTrackedId) return
    const btn = this.container.querySelector(
      '#btn-sync-now',
    ) as HTMLButtonElement | null
    if (btn) {
      btn.disabled = true
      btn.textContent = 'Syncing...'
    }
    this.apiClient
      .syncShow(this.currentTrackedId)
      .then(() => {
        if (this.currentTrackedId && this.titleEl)
          void this.loadShow(
            this.currentTrackedId,
            this.titleEl.textContent ?? '',
          )
        document.dispatchEvent(new CustomEvent('dashboard-refresh'))
      })
      .catch(() => {})
      .finally(() => {
        if (btn) {
          btn.disabled = false
          btn.textContent = 'Sync Now'
        }
      })
  }

  /** Toggle the show's complete status. */
  private async toggleComplete(): Promise<void> {
    if (!this.currentTrackedId) return
    const newComplete = !this.currentIsComplete
    const ok = await this.apiClient.setComplete(
      this.currentTrackedId,
      newComplete,
    )
    if (ok) {
      this.currentIsComplete = newComplete
      this.updateCompleteButton()
      document.dispatchEvent(new CustomEvent('dashboard-refresh'))
    }
  }

  private updateCompleteButton(): void {
    const btn = this.container.querySelector('#btn-toggle-complete')
    if (btn) {
      btn.textContent = this.currentIsComplete
        ? 'Mark as Active'
        : 'Mark as Complete'
      if (this.currentIsComplete) {
        btn.classList.add('btn-primary')
      } else {
        btn.classList.remove('btn-primary')
      }
    }
    // Update subtitle to show complete status
    if (this.subtitleEl && this.currentIsComplete) {
      const season = this.subtitleEl.textContent ?? ''
      if (!season.includes('Complete')) {
        this.subtitleEl.textContent = `${season} — ✅ All episodes aired`
      }
    }
  }

  /** Delete every failed post record for this show (they are pure metadata — no Reddit thread exists). */
  private clearFailed(): void {
    if (!this.currentTrackedId) return
    const trackedId = this.currentTrackedId
    void confirmDialog({
      title: 'Clear failed posts?',
      message: 'Delete all failed post records for this show?',
      confirmLabel: 'Clear',
      danger: true,
    }).then(ok => {
      if (!ok) return
      this.apiClient
        .clearFailedPosts(trackedId, false)
        .then(({cleared}) => {
          if (trackedId && this.titleEl)
            void this.loadShow(trackedId, this.titleEl.textContent ?? '')
          document.dispatchEvent(new CustomEvent('dashboard-refresh'))
          if (cleared === 0) showAppToast('No failed posts to clear.')
        })
        .catch(() => showAppToast('Clear failed posts failed.'))
    })
  }

  /** Wipe this show's episode records and re-sync them from the provider (purges contaminated data). */
  private resetEpisodes(): void {
    if (!this.currentTrackedId) return
    const trackedId = this.currentTrackedId
    void confirmDialog({
      title: 'Reset & re-sync episodes?',
      message:
        'Delete ALL episode records for this show and re-sync from the provider?\n\nUse this if the dashboard shows episodes from other shows (data contamination).',
      confirmLabel: 'Reset & Re-sync',
      danger: true,
    }).then(ok => {
      if (!ok) return
      this.apiClient
        .clearFailedPosts(trackedId, true)
        .then(({episodesReset}) => {
          if (trackedId && this.titleEl)
            void this.loadShow(trackedId, this.titleEl.textContent ?? '')
          document.dispatchEvent(new CustomEvent('dashboard-refresh'))
          if (episodesReset === 0)
            showAppToast('Episodes re-synced (no new posts scheduled).')
        })
        .catch(() => showAppToast('Reset failed.'))
    })
  }

  private async loadShow(trackedId: string, title: string): Promise<void> {
    this.currentTrackedId = trackedId
    if (this.titleEl) this.titleEl.textContent = title
    if (this.subtitleEl) this.subtitleEl.textContent = ''
    if (this.actionsEl) this.actionsEl.style.display = 'flex'
    if (!this.gridEl) return
    this.gridEl.innerHTML =
      '<div class="episode-grid-loading">Loading episodes...</div>'
    try {
      const [episodes, settings] = await Promise.all([
        this.apiClient.getTrackedEpisodes(trackedId),
        this.apiClient.getTrackedShowSettings(trackedId),
      ])
      this.currentIsComplete = settings?.isComplete ?? false
      this.updateCompleteButton()
      this.renderGrid(episodes, title, settings)
    } catch (err) {
      this.gridEl.innerHTML = `<div class="search-error">Failed to load: ${err instanceof Error ? err.message : ''}</div>`
    }
  }

  private formatDate(iso: string): string {
    if (!iso) return ''
    try {
      return new Date(iso).toLocaleDateString('en-US', {
        month: 'short',
        day: 'numeric',
        year: 'numeric',
      })
    } catch {
      return iso
    }
  }

  private renderGrid(
    episodes: any[],
    title: string,
    settings?: {
      titleSeason?: number | null
      hubPostId?: string | null
      postLeadTimeMinutes?: number
    } | null,
  ): void {
    const titleSeason = settings?.titleSeason ?? undefined
    const hubPostId = settings?.hubPostId ?? undefined
    if (episodes.length > 0 && this.subtitleEl) {
      const detectedSeason = detectSeasonFromTitle(title)
      const displaySeason =
        titleSeason ?? detectedSeason ?? episodes[0].seasonNumber
      const hasExplicitSeason = titleSeason != null || detectedSeason != null
      this.subtitleEl.textContent =
        hasExplicitSeason || displaySeason > 1
          ? `Season ${displaySeason}`
          : ''
    }
    if (!this.gridEl) return
    const STATUS_ICONS: Record<string, string> = {
      pending: Icons.statusPending,
      scheduled: Icons.statusScheduled,
      delayed: Icons.statusPending,
      posting: Icons.statusPending,
      posted: Icons.statusPosted,
      retrying: Icons.statusPending,
      failed: Icons.statusFailed,
      cancelled: Icons.statusCancelled,
      archived: Icons.statusArchived,
    }
    const STATUS_LABELS: Record<string, string> = {
      pending: 'Pending',
      scheduled: 'Scheduled',
      delayed: 'Delayed',
      posting: 'Posting...',
      posted: 'Posted',
      retrying: 'Retrying',
      failed: 'Failed',
      cancelled: 'Cancelled',
      archived: 'Archived',
    }
    if (episodes.length === 0) {
      this.gridEl.innerHTML =
        '<div class="empty-state">No episodes found.</div>'
      return
    }
    const hasFailed = episodes.some(
      (ep: any) => ep.postStatus === 'failed' || ep.postStatus === 'retrying',
    )
    const clearFailedBtn =
      this.container.querySelector<HTMLElement>('#btn-clear-failed')
    if (clearFailedBtn) clearFailedBtn.hidden = !hasFailed
    const resetEpisodesBtn = this.container.querySelector<HTMLElement>(
      '#btn-reset-episodes',
    )
    if (resetEpisodesBtn) resetEpisodesBtn.hidden = false
    const rows = episodes
      .map((ep: any) => {
        const rawStatus = ep.postStatus || 'none'
        // A delayed episode still has a pending/scheduled post — show the
        // "Delayed" badge instead of its underlying status so mods can see
        // at a glance that an episode's air time moved.
        const isDelayed =
          ep.delayed === true &&
          (rawStatus === 'pending' || rawStatus === 'scheduled')
        const displayStatus = isDelayed
          ? 'delayed'
          : (rawStatus === 'cancelled' && ep.isAired) ||
              (rawStatus === 'none' && ep.isAired)
            ? 'aired'
            : rawStatus
        const icon =
          displayStatus === 'aired'
            ? Icons.statusPosted
            : STATUS_ICONS[displayStatus] || ''
        const label =
          displayStatus === 'aired'
            ? 'Aired'
            : STATUS_LABELS[displayStatus] || 'No post'
        const redditId = ep.redditPostId
        const cleanId = redditId?.startsWith('t3_')
          ? redditId.slice(3)
          : redditId
        const canEdit = ep.postStatus === 'posted'
        const postStatus = ep.postStatus ?? ''
        // Show the ⋮ menu for any post with a live thread OR an actionable
        // (not-yet-published) ScheduledPost record.
        const hasActionableRecord =
          !!ep.redditPostId ||
          ['pending', 'scheduled', 'retrying', 'failed'].includes(postStatus)
        const canPostNow =
          !ep.redditPostId &&
          ['pending', 'scheduled', 'retrying', 'failed'].includes(postStatus)
        const actionsBtn = hasActionableRecord
          ? `<button class="ep-grid-menu-btn" data-pid="${ep.postId ?? ''}" data-reddit-pid="${cleanId ?? ''}" data-can-edit="${canEdit ? '1' : '0'}" data-post-status="${postStatus}" title="Actions">⋮</button>`
          : ''
        const postNowBtn = canPostNow
          ? `<button class="ep-grid-post-now" data-pid="${ep.postId ?? ''}" title="Post this episode now">Post Now</button>`
          : ''
        const error = ep.errorMessage
          ? `<div class="ep-grid-error">${this.esc(ep.errorMessage)}</div>`
          : ''
        // Compute the post go-live time (air time minus lead time) for display
        let postTimeHtml = ''
        const leadMin = settings?.postLeadTimeMinutes ?? 0
        if (leadMin !== 0 && ep.airDate) {
          try {
            const airMs = new Date(
              ep.airTime ? `${ep.airDate}T${ep.airTime}` : ep.airDate,
            ).getTime()
            if (!Number.isNaN(airMs)) {
              const postMs = airMs - leadMin * 60_000
              const postDate = new Date(postMs)
              const postTime = postDate.toLocaleTimeString('en-US', {
                hour: 'numeric',
                minute: '2-digit',
              })
              const absLead = Math.abs(leadMin)
              const lH = Math.floor(absLead / 60)
              const lM = absLead % 60
              const leadStr =
                lH > 0 ? (lM > 0 ? `${lH}h ${lM}m` : `${lH}h`) : `${lM}m`
              const dir = leadMin > 0 ? 'before' : 'after'
              postTimeHtml = `<span class="ep-grid-post-time">Post: ${postTime} (${leadStr} ${dir})</span>`
            }
          } catch { /* ignore */ }
        }
        return `<div class="episode-grid-item status-${displayStatus}"><span class="ep-grid-number">${ep.episodeNumber}</span><span class="ep-grid-title">${this.esc(ep.title)}</span><span class="ep-grid-date">${this.formatDate(ep.airDate)}${ep.airTime ? ` ${ep.airTime}` : ''}${postTimeHtml}</span><span class="ep-grid-status">${icon}<span class="ep-grid-status-label">${label}</span></span>${postNowBtn}${actionsBtn}${error}</div>`
      })
      .join('')
    const hubHtml = hubPostId
      ? `<div class="hub-panel" style="display:flex;align-items:center;gap:12px;background:var(--bg-elevated);border:1px solid var(--border);border-radius:var(--radius);padding:12px 14px;margin-bottom:12px;">
          <span style="font-size:20px;">📌</span>
          <div style="flex:1;min-width:0;">
            <div style="font-size:14px;font-weight:600;">Episode Discussion Hub</div>
            <div style="font-size:11px;color:var(--text-secondary);">Master index of every episode thread for this show</div>
          </div>
          <button class="ep-grid-menu-btn" id="btn-hub-actions" data-hub="1" title="Hub actions">⋮</button>
        </div>`
      : ''
    const completeBanner = this.currentIsComplete
      ? `<div style="background:var(--bg-elevated);border:1px solid var(--accent);border-radius:var(--radius);padding:10px 14px;margin-bottom:12px;font-size:13px;">✅ <strong>Show Complete</strong> — all episodes have aired. Discovery is paused for this show.</div>`
      : ''
    this.gridEl.innerHTML = `${completeBanner}${hubHtml}<div class="episode-grid-items">${rows}</div>`

    // Wire the hub "⋮" menu — the same View / Edit / Delete bottom sheet the
    // episode rows use. The hub is a Reddit post but not a ScheduledPost, so
    // Edit/Delete go through the hub endpoints keyed by trackedId.
    this.gridEl
      .querySelector('#btn-hub-actions')
      ?.addEventListener('click', e => {
        e.stopPropagation()
        if (!hubPostId) return
        openEpisodeActionsSheet({
          episodeLabel: 'Discussion Hub',
          hasPost: true,
          onView: () => navigateToRedditPost(hubPostId),
          onEdit: () => this.openEditHubDialog(),
          onDelete: () => this.confirmDeleteHub(),
        })
      })

    // Wire ⋮ buttons — show bottom sheet
    this.gridEl
      .querySelectorAll<HTMLElement>('.ep-grid-menu-btn')
      .forEach(btn => {
        // The hub card's menu button also uses .ep-grid-menu-btn for styling —
        // it is wired separately above, so skip it here.
        if (btn.hasAttribute('data-hub')) return
        btn.addEventListener('click', e => {
          e.stopPropagation()
          // `data-pid` is the ScheduledPost ID (what the edit/delete endpoints
          // expect); `data-reddit-pid` is the Reddit post ID used for View Post.
          const pid = (btn as HTMLElement).dataset.pid
          const rid = (btn as HTMLElement).dataset.redditPid
          if (!pid) return
          const episodeNumber =
            btn.closest('.episode-grid-item')?.querySelector('.ep-grid-number')
              ?.textContent || '?'
          openEpisodeActionsSheet({
            episodeLabel: `Episode ${episodeNumber}`,
            hasPost: !!rid,
            canEdit: (btn as HTMLElement).dataset.canEdit === '1',
            postStatus: (btn as HTMLElement).dataset.postStatus,
            onView: () => navigateToRedditPost(rid ?? ''),
            onEdit: () =>
              this.openEditPostDialog(pid, `Episode ${episodeNumber}`),
            onPostNow: () => void this.postNowPost(pid),
            onDelete: () => this.showDeleteConfirm(pid),
          })
        })
      })
    // "Post Now" quick-action on individual grid rows.
    this.gridEl.querySelectorAll('.ep-grid-post-now').forEach(btn => {
      btn.addEventListener('click', e => {
        e.stopPropagation()
        const pid = (btn as HTMLElement).dataset.pid
        if (pid) void this.postNowPost(pid)
      })
    })
  }

  private openEditPostDialog(postId: string, episodeLabel: string): void {
    const dialog = new EditPostDialog({
      postId,
      label: episodeLabel,
      apiClient: this.apiClient,
      onSaved: () =>
        this.loadShow(this.currentTrackedId!, this.titleEl?.textContent ?? ''),
    })
    dialog.open()
  }

  private showDeleteConfirm(postId: string): void {
    void confirmDialog({
      title: 'Delete discussion thread?',
      message:
        'Delete this Reddit discussion thread?\n\nThis action cannot be undone.',
      confirmLabel: 'Delete',
      danger: true,
    }).then(ok => {
      if (!ok) return
      this.apiClient
        .deletePost(postId)
        .then(deleted => {
          if (deleted)
            void this.loadShow(
              this.currentTrackedId!,
              this.titleEl?.textContent ?? '',
            )
          else showAppToast('Delete failed.')
        })
        .catch(() => showAppToast('Delete failed.'))
    })
  }

  /** Immediately publish an episode thread ("Post Now") and refresh the grid. */
  private async postNowPost(postId: string): Promise<void> {
    const result = await this.apiClient.postNow(postId)
    if (result.success) showAppToast('Post created!')
    else showAppToast(`Post Now failed: ${result.message ?? 'unknown error'}`)
    if (this.currentTrackedId)
      void this.loadShow(this.currentTrackedId, this.titleEl?.textContent ?? '')
  }

  /** Edit the show's Discussion Hub post (loads the live Reddit content). */
  private openEditHubDialog(): void {
    if (!this.currentTrackedId) return
    const dialog = new EditPostDialog({
      label: 'Discussion Hub',
      dialogTitle: 'Edit Discussion Hub',
      apiClient: this.apiClient,
      loadContent: () =>
        this.apiClient.getHubPostContent(this.currentTrackedId!),
      saveContent: (body: string) =>
        this.apiClient.updateHubPost(this.currentTrackedId!, body),
      onSaved: () =>
        this.loadShow(this.currentTrackedId!, this.titleEl?.textContent ?? ''),
    })
    dialog.open()
  }

  private confirmDeleteHub(): void {
    if (!this.currentTrackedId) return
    const trackedId = this.currentTrackedId
    void confirmDialog({
      title: 'Delete Discussion Hub?',
      message:
        'Delete the Discussion Hub post for this show?\n\nThe hub will be recreated automatically on the next schedule sync.',
      confirmLabel: 'Delete',
      danger: true,
    }).then(ok => {
      if (!ok) return
      this.apiClient
        .deleteHubPost(trackedId)
        .then(deleted => {
          if (deleted) {
            void this.loadShow(trackedId, this.titleEl?.textContent ?? '')
            document.dispatchEvent(new CustomEvent('dashboard-refresh'))
          } else {
            showAppToast('Delete failed.')
          }
        })
        .catch(() => showAppToast('Delete failed.'))
    })
  }

  private esc(text: string): string {
    const div = document.createElement('div')
    div.textContent = text
    return div.innerHTML
  }
}

/**
 * Generate timezone options HTML using the comprehensive IANA timezone list.
 */
export function generateTimezoneOptions(selectedTz: string): string {
  const zones = TimezoneSelectorUtils.getAllTimezones()

  return zones
    .map(z => {
      const offset = TimezoneSelectorUtils.getUtcOffset(z)
      const label = TimezoneSelectorUtils.getFriendlyLabel(z)
      const displayText = `${label} (UTC${offset})`
      return `<option value="${z}"${z === selectedTz ? ' selected' : ''}>${displayText}</option>`
    })
    .join('')
}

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

export class PostSettingsPage {
  private container: HTMLElement
  constructor(container: HTMLElement) {
    this.container = container
    void this.render()
  }

  private async render(): Promise<void> {
    const detectedTz = Intl.DateTimeFormat().resolvedOptions().timeZone
    const tzOptions = generateTimezoneOptions(detectedTz)
    const apiClient = useApiClient()
    const subreddit = (await apiClient.getCurrentSubreddit()) || ''
    this.container.innerHTML = `<div class="page-inner postsettings-inner"><div class="page-header"><h2>Post Settings</h2><p class="page-subtitle">Configure how episode discussion posts are created</p></div><div class="form-group"><label for="lead-time">Post Lead Time Offset (minutes)</label><input type="number" id="lead-time" class="form-input" value="0" min="-1440" max="1440" /><span>Signed offset from air time: positive posts before airing, negative posts after (e.g. -180 = 3 hours after), 0 = at air time.</span></div><div class="form-group"><label for="flairs">Default Post Flair</label><select id="flairs" class="form-input"><option value="">None</option></select><span>Choose from the community's available flairs</span></div><div class="form-group"><label for="timezone">Timezone</label><div class="timezone-select-wrapper"><select id="timezone" class="form-input">${tzOptions}</select></div><span>Auto-detected from your browser</span></div><button class="btn btn-primary" id="save-post-settings" style="margin-top:20px;width:100%;">Save Post Settings</button></div>`
    const btn = this.container.querySelector<HTMLButtonElement>(
      '#save-post-settings',
    )!
    btn.addEventListener('click', async () => {
      const leadInput = this.container.querySelector(
        '#lead-time',
      ) as HTMLInputElement | null
      const flairSelect = this.container.querySelector(
        '#flairs',
      ) as HTMLSelectElement | null
      const tzSelect = this.container.querySelector(
        '#timezone',
      ) as HTMLSelectElement | null
      btn.disabled = true
      btn.textContent = 'Saving...'
      try {
        await apiClient.saveSettings(
          {
            defaultPostLeadTimeMinutes: Number(leadInput?.value ?? 0),
            timezone: tzSelect?.value ?? 'UTC',
            postFlairTemplateId: flairSelect?.value || undefined,
            postFlairText:
              flairSelect?.selectedOptions[0]?.textContent || undefined,
          },
          subreddit,
        )
        showAppToast('Post settings saved.')
      } catch {
        showAppToast('Failed to save post settings.')
      } finally {
        btn.disabled = false
        btn.textContent = 'Save Post Settings'
      }
    })
    void this.loadFlairs().then(() => this.loadSettings(apiClient, subreddit))
  }

  /** Populate the form from the persisted settings. */
  private async loadSettings(
    apiClient: ApiClient,
    subreddit: string,
  ): Promise<void> {
    try {
      const settings = await apiClient.getSettings(subreddit)
      if (!settings) return
      const leadInput = this.container.querySelector(
        '#lead-time',
      ) as HTMLInputElement | null
      if (leadInput)
        leadInput.value = String(settings.defaultPostLeadTimeMinutes)
      const tzSelect = this.container.querySelector(
        '#timezone',
      ) as HTMLSelectElement | null
      if (tzSelect && settings.timezone) {
        // Add the saved zone as an option when this browser's Intl list lacks
        // it, so the field always displays the configured value.
        if (
          !Array.from(tzSelect.options).some(o => o.value === settings.timezone)
        ) {
          const opt = document.createElement('option')
          opt.value = settings.timezone
          opt.textContent = settings.timezone
          tzSelect.appendChild(opt)
        }
        tzSelect.value = settings.timezone
      }
      if (settings.postFlairTemplateId) {
        const flairSelect = this.container.querySelector(
          '#flairs',
        ) as HTMLSelectElement | null
        if (flairSelect) flairSelect.value = settings.postFlairTemplateId
      }
    } catch {
      // Load failure keeps the defaults.
    }
  }

  private async loadFlairs(): Promise<void> {
    const select = this.container.querySelector(
      '#flairs',
    ) as HTMLSelectElement | null
    if (!select) return
    try {
      const rsp = await fetch('/api/v1/flairs')
      if (!rsp.ok) return
      const data = (await rsp.json()) as {
        success: boolean
        flairs: {id: string; text: string}[]
      }
      if (data.success && data.flairs.length > 0)
        for (const flair of data.flairs) {
          const opt = document.createElement('option')
          opt.value = flair.id
          opt.textContent = flair.text
          select.appendChild(opt)
        }
    } catch {}
  }
}

export class TemplatesPage {
  private container: HTMLElement
  private titleInput: HTMLTextAreaElement | null = null
  private bodyInput: HTMLTextAreaElement | null = null
  private titlePreviewEl: HTMLElement | null = null
  private bodyPreviewEl: HTMLElement | null = null
  private saveBtn: HTMLButtonElement | null = null
  private validationEl: HTMLElement | null = null

  /** Real show preview state — when set, the preview renders with real data. */
  private realShowTitle = ''
  private realShowYear = 0
  private realShowNetwork = ''
  private realShowType = ''
  private realSeason = 1
  private realEpisodeIndex = 0
  private realEpisodes: Array<{
    episodeNumber: number
    seasonNumber: number
    title: string
    airDate: string
    airTime: string | null
    airDateTimeUtc: string | null
    summary: string
    isAired: boolean
  }> = []

  /** Default body template matching the server's DiscussionFormatter.DEFAULT_BODY_TEMPLATE */
  private static readonly DEFAULT_BODY = [
    '# Season {season}, Episode {episode}{episodeTitle}',
    '',
    '**Airdate:** {airdate} at {airtime}',
    '',
    '**Network:** {network}',
    '',
    '{studios}',
    '{producers}',
    '{writers}',
    '{directors}',
    '{runtime}',
    '{watchLinks}',
    '',
    '{synopsis}',
    '',
    '{hubLink}',
    '',
    '{previousLink}',
    '',
    '---',
    '',
    '{discussionPrompt}',
    '',
  ].join('\n')

  /** All available variables for each template type. */
  private static readonly TITLE_VARS = [
    {var: '{title}', desc: 'Show title (e.g. "Dark Matter")'},
    {var: '{season}', desc: 'Season number (e.g. "2")'},
    {var: '{episode}', desc: 'Episode number (e.g. "1")'},
    {var: '{episodeTitle}', desc: 'Episode title with quotes (e.g. \u201cA Quiet Life\u201d)'},
    {var: '{year}', desc: 'Show premiere year (e.g. "2024")'},
    {var: '{network}', desc: 'Network/platform (e.g. "Apple TV")'},
  ]

  private static readonly BODY_VARS = [
    {var: '{title}', desc: 'Show title'},
    {var: '{season}', desc: 'Season number'},
    {var: '{episode}', desc: 'Episode number'},
    {var: '{episodeTitle}', desc: 'Episode title (": Title" or empty if default)'},
    {var: '{year}', desc: 'Show premiere year'},
    {var: '{network}', desc: 'Network/platform name'},
    {var: '{airdate}', desc: 'Formatted air date (e.g. "Friday, August 28, 2026")'},
    {var: '{airtime}', desc: 'Formatted air time (e.g. "12:00 PM EDT")'},
    {var: '{heading}', desc: 'Full heading ("Season 2, Episode 1: A Quiet Life")'},
    {var: '{studios}', desc: 'Studio names (markdown bold label, or empty)'},
    {var: '{producers}', desc: 'Producer names (markdown bold label, or empty)'},
    {var: '{writers}', desc: 'Writer names (markdown bold label, or empty)'},
    {var: '{directors}', desc: 'Director names (markdown bold label, or empty)'},
    {var: '{runtime}', desc: 'Runtime in minutes (markdown bold label, or empty)'},
    {var: '{watchLinks}', desc: 'Watch/streaming links (markdown)'},
    {var: '{synopsis}', desc: 'Episode synopsis (with optional spoiler markup)'},
    {var: '{hubLink}', desc: 'Discussion Hub link (markdown, or empty)'},
    {var: '{previousLink}', desc: 'Previous Episode link (markdown, or empty)'},
    {var: '{discussionPrompt}', desc: 'Discussion thread opening text'},
  ]

  constructor(container: HTMLElement) {
    this.container = container
    void this.render()
  }

  /** Replace {variables} in a template with sample values for the preview. */
  private static sampleTitle(template: string): string {
    const vars: Record<string, string> = {
      title: 'Dark Matter',
      season: '2',
      episode: '1',
      episodeTitle: ' \u201cA Quiet Life\u201d',
      year: '2024',
      network: 'Apple TV',
    }
    return template.replace(/\{(\w+)\}/g, (_: string, k: string) => vars[k] ?? `{${k}}`)
  }

  /** Render a title template using real show/episode data. */
  private renderRealTitle(template: string): string {
    const ep = this.realEpisodes[this.realEpisodeIndex]
    const epTitle = ep?.title && ep.title !== 'TBA' ? ` \u201c${ep.title}\u201d` : ''
    const vars: Record<string, string> = {
      title: this.realShowTitle || 'Show',
      season: String(this.realSeason),
      episode: String(ep?.episodeNumber ?? 1),
      episodeTitle: epTitle,
      year: this.realShowYear > 0 ? String(this.realShowYear) : '',
      network: this.realShowNetwork || '',
    }
    return template.replace(/\{(\w+)\}/g, (_: string, k: string) => vars[k] ?? `{${k}}`)
  }

  /** Build a preview markdown from the body template using real show/episode data. */
  private renderRealBody(template: string): string {
    const ep = this.realEpisodes[this.realEpisodeIndex]
    const epTitle = ep?.title && ep.title !== 'TBA' ? `: ${ep.title}` : ''
    const epTitleQuoted = ep?.title && ep.title !== 'TBA' ? ` \u201c${ep.title}\u201d` : ''
    const heading = `Season ${this.realSeason}, Episode ${ep?.episodeNumber ?? 1}${epTitle}`

    let airdate = ''
    let airtime = ''
    if (ep?.airDateTimeUtc) {
      try {
        const d = new Date(ep.airDateTimeUtc)
        const userTz = Intl.DateTimeFormat().resolvedOptions().timeZone
        airdate = d.toLocaleDateString('en-US', {weekday: 'long', year: 'numeric', month: 'long', day: 'numeric', timeZone: userTz})
        airtime = d.toLocaleTimeString('en-US', {hour: 'numeric', minute: '2-digit', timeZone: userTz})
      } catch {
        airdate = ep.airDate || ''
        airtime = ep.airTime || ''
      }
    } else {
      airdate = ep?.airDate || ''
      airtime = ep?.airTime || ''
    }

    const watchLinks = ep?.summary ? `**Watch:** ${this.realShowNetwork || 'Check provider'}` : ''
    const synopsis = ep?.summary ? `**Synopsis:** ${ep.summary.replace(/<br\s*\/?>/gi, '\n\n').replace(/<[^>]+>/g, '')}` : ''

    const vars: Record<string, string> = {
      title: this.realShowTitle || 'Show',
      season: String(this.realSeason),
      episode: String(ep?.episodeNumber ?? 1),
      episodeTitle: epTitle,
      year: this.realShowYear > 0 ? String(this.realShowYear) : '',
      network: this.realShowNetwork || '',
      airdate,
      airtime,
      heading,
      studios: '',
      producers: '',
      writers: '',
      directors: '',
      runtime: '',
      watchLinks,
      synopsis,
      hubLink: '**[Episode Discussion Hub](https://reddit.com/r/yoursubreddit/)**',
      previousLink: ep && ep.episodeNumber > 1
        ? `**[Previous Episode](https://reddit.com/r/yoursubreddit/comments/prev)**`
        : '',
      discussionPrompt: `Hello everyone, this is the discussion thread for episode ${ep?.episodeNumber ?? 1} of ${this.realShowTitle || 'this show'}. Please do not post any spoilers for future episodes.`,
    }
    return template.replace(/\{(\w+)\}/g, (_: string, k: string) => vars[k] ?? `{${k}}`)
  }

  /** Build a preview markdown from the body template using sample values. */
  private static sampleBody(template: string): string {
    const vars: Record<string, string> = {
      title: 'Dark Matter',
      season: '2',
      episode: '1',
      episodeTitle: ': A Quiet Life',
      year: '2024',
      network: 'Apple TV',
      airdate: 'Friday, August 28, 2026',
      airtime: '12:00 PM UTC',
      heading: 'Season 2, Episode 1: A Quiet Life',
      studios: '',
      producers: '',
      writers: '**Writers:** Chris Mundy, Damon Lindelof',
      directors: '**Director:** James Hawes',
      runtime: '**Runtime:** 60 minutes',
      watchLinks: '**Watch:** [Apple TV](https://tv.apple.com/)',
      synopsis: '**Synopsis:** Jason Dessen wakes in a world that is not his own and must find his way back to the family he loves.',
      hubLink: '**[Episode Discussion Hub](https://reddit.com/r/example/)**',
      previousLink: '**[Previous Episode](https://reddit.com/r/example/comments/abc)**',
      discussionPrompt: 'Hello everyone, this is the discussion thread for episode 1 of Dark Matter. Please do not post any spoilers for future episodes.',
    }
    return template.replace(/\{(\w+)\}/g, (_: string, k: string) => vars[k] ?? `{${k}}`)
  }

  /** Validate templates: check for unclosed {variables} and unknown vars. */
  private validate(): {valid: boolean; errors: string[]} {
    const errors: string[] = []
    const titleVal = this.titleInput?.value ?? ''
    const bodyVal = this.bodyInput?.value ?? ''

    // Check for unclosed braces
    const unclosedTitle = titleVal.match(/\{[^}]*$/)
    if (unclosedTitle) errors.push(`Title: unclosed variable "${unclosedTitle[0]}"`)
    const unclosedBody = bodyVal.match(/\{[^}]*$/)
    if (unclosedBody) errors.push(`Body: unclosed variable "${unclosedBody[0]}"`)

    // Check for unknown variables
    const knownTitleVars = new Set(TemplatesPage.TITLE_VARS.map(v => v.var))
    const knownBodyVars = new Set(TemplatesPage.BODY_VARS.map(v => v.var))

    const titleVars = [...titleVal.matchAll(/\{(\w+)\}/g)].map(m => `{${m[1]}}`)
    for (const v of titleVars) {
      if (!knownTitleVars.has(v)) errors.push(`Title: unknown variable ${v}`)
    }

    const bodyVars = [...bodyVal.matchAll(/\{(\w+)\}/g)].map(m => `{${m[1]}}`)
    for (const v of bodyVars) {
      if (!knownBodyVars.has(v)) errors.push(`Body: unknown variable ${v}`)
    }

    return {valid: errors.length === 0, errors}
  }

  private updatePreview(): void {
    const titleTemplate = this.titleInput?.value ?? '{title} | S{season}E{episode}{episodeTitle} | Episode Discussion'
    const bodyTemplate = this.bodyInput?.value ?? TemplatesPage.DEFAULT_BODY
    const useReal = this.realEpisodes.length > 0

    // Title preview
    if (this.titlePreviewEl) {
      this.titlePreviewEl.textContent = useReal
        ? this.renderRealTitle(titleTemplate)
        : TemplatesPage.sampleTitle(titleTemplate)
    }

    // Body preview — render as markdown
    if (this.bodyPreviewEl) {
      const bodyMarkdown = useReal
        ? this.renderRealBody(bodyTemplate)
        : TemplatesPage.sampleBody(bodyTemplate)
      this.bodyPreviewEl.innerHTML = renderRedditMarkdown(bodyMarkdown)
    }

    // Validation
    const {valid, errors} = this.validate()
    if (this.validationEl) {
      if (errors.length > 0) {
        this.validationEl.innerHTML = errors.map(e => `<div style="color:#ef4444;">\u26a0 ${this.esc(e)}</div>`).join('')
        this.validationEl.style.display = ''
      } else {
        this.validationEl.style.display = 'none'
      }
    }
    if (this.saveBtn) this.saveBtn.disabled = !valid
  }

  private async render(): Promise<void> {
    const apiClient = useApiClient()
    const subreddit = (await apiClient.getCurrentSubreddit()) || ''

    const titleVarRef = TemplatesPage.TITLE_VARS.map(v =>
      `<code style="cursor:pointer;font-size:11px;background:var(--bg-elevated);padding:1px 4px;border-radius:3px;" title="${this.esc(v.desc)}">${this.esc(v.var)}</code>`
    ).join(' ')
    const bodyVarRef = TemplatesPage.BODY_VARS.map(v =>
      `<code style="cursor:pointer;font-size:11px;background:var(--bg-elevated);padding:1px 4px;border-radius:3px;" title="${this.esc(v.desc)}">${this.esc(v.var)}</code>`
    ).join(' ')

    this.container.innerHTML = `
      <div class="page-inner templates-inner">
        <div class="page-header">
          <h2>Templates</h2>
          <p class="page-subtitle">Customize episode discussion post titles and bodies</p>
        </div>

        <div class="template-tabs">
          <button class="template-tab active" id="template-tab-episode" type="button">Episode</button>
          <button class="template-tab" id="template-tab-hub" type="button">Hub</button>
        </div>

        <div id="template-panel-episode">
          <div class="form-group" style="margin-bottom:12px;">
            <label for="title-template">Title Template</label>
            <textarea id="title-template" class="form-input" rows="2"
              style="resize:vertical;font-family:monospace;font-size:13px;"
              placeholder="{title} | S{season}E{episode}{episodeTitle} | Episode Discussion"></textarea>
            <div style="margin-top:4px;">${titleVarRef}</div>
          </div>

          <div class="form-group" style="margin-bottom:12px;">
            <label for="body-template">Body Template</label>
            <textarea id="body-template" class="form-input" rows="14"
              style="resize:vertical;font-family:monospace;font-size:12px;line-height:1.5;"
              placeholder="Paste the default body template here..."></textarea>
            <div style="margin-top:4px;display:flex;flex-wrap:wrap;gap:3px;">${bodyVarRef}</div>
            <span style="font-size:11px;color:var(--text-secondary);">Leave empty to use the built-in default body. Each variable on a separate line controls its section — remove the variable line to hide that section.</span>
          </div>

          <div id="template-validation" style="display:none;padding:8px 12px;margin-bottom:12px;background:rgba(239,68,68,0.1);border:1px solid rgba(239,68,68,0.3);border-radius:6px;font-size:12px;"></div>

          <div style="margin-bottom:12px;padding:10px 12px;background:var(--bg-elevated, rgba(255,255,255,0.03));border:1px solid var(--border);border-radius:6px;">
            <div style="display:flex;align-items:center;gap:8px;margin-bottom:6px;">
              <span style="font-size:12px;font-weight:600;">Test with real show</span>
              <select id="test-show-select" class="form-input" style="flex:1;font-size:12px;padding:4px 8px;">
                <option value="">Sample data (Dark Matter)</option>
              </select>
            </div>
            <div id="test-episode-row" style="display:none;align-items:center;gap:8px;">
              <label style="font-size:11px;color:var(--text-secondary);white-space:nowrap;">Episode:</label>
              <select id="test-episode-select" class="form-input" style="flex:1;font-size:12px;padding:4px 8px;"></select>
              <span id="test-real-info" style="font-size:10px;color:var(--text-secondary);"></span>
            </div>
          </div>

          <div class="template-preview" style="margin-top:12px;">
            <h3 style="font-size:14px;font-weight:600;margin-bottom:8px;">Preview</h3>
            <div style="background:var(--bg);border:1px solid var(--border);border-radius:6px;padding:10px;margin-bottom:10px;">
              <div style="font-size:10px;color:var(--text-secondary);text-transform:uppercase;margin-bottom:4px;">Generated Title</div>
              <div id="preview-title" style="font-size:14px;font-weight:600;color:var(--primary);word-break:break-word;"></div>
            </div>
            <div style="background:var(--bg);border:1px solid var(--border);border-radius:6px;padding:10px;">
              <div style="font-size:10px;color:var(--text-secondary);text-transform:uppercase;margin-bottom:4px;">Generated Post Body</div>
              <div class="edit-post-preview" id="preview-body"></div>
            </div>
          </div>

          <button class="btn btn-primary" id="save-template" style="margin-top:16px;width:100%;">Save Templates</button>
          <button class="btn" id="reset-body-template" style="margin-top:8px;width:100%;font-size:12px;">Reset Body to Default</button>
        </div>

        <div id="template-panel-hub" hidden>
          <div class="form-group">
            <label for="hub-template">Hub Post Title</label>
            <textarea id="hub-template" class="form-input" rows="2"
              style="resize:vertical;font-family:monospace;font-size:13px;" readonly
              >{title} | Episode Discussion Hub</textarea>
            <span>One hub post per show/season, created automatically on the first sync and updated as episode threads go live.</span>
          </div>
          <div class="template-preview" style="margin-top:20px;">
            <h3 style="font-size:14px;font-weight:600;margin-bottom:8px;">Hub Preview</h3>
            <div style="background:var(--bg);border:1px solid var(--border);border-radius:6px;padding:10px;margin-bottom:10px;">
              <div style="font-size:10px;color:var(--text-secondary);text-transform:uppercase;margin-bottom:4px;">Generated Title</div>
              <div id="hub-title-preview" style="font-size:14px;font-weight:600;color:var(--primary);word-break:break-word;"></div>
            </div>
            <div style="background:var(--bg);border:1px solid var(--border);border-radius:6px;padding:10px;">
              <div style="font-size:10px;color:var(--text-secondary);text-transform:uppercase;margin-bottom:4px;">Generated Post Body</div>
              <div class="edit-post-preview" id="hub-preview"></div>
            </div>
          </div>
        </div>

        <div style="margin-top:20px;padding:12px 14px;border:1px solid var(--border);border-radius:var(--radius);font-size:11px;color:var(--text-secondary);line-height:1.6;">
          <strong style="font-size:12px;display:block;margin-bottom:4px;">Data Sources</strong>
          Episode data provided by <a href="https://www.tvmaze.com/" target="_blank" rel="noopener" style="color:var(--primary);text-decoration:none;">TVMaze</a> (Western TV), <a href="https://animeschedule.net/" target="_blank" rel="noopener" style="color:var(--primary);text-decoration:none;">AnimeSchedule.net</a>, <a href="https://anilist.co/" target="_blank" rel="noopener" style="color:var(--primary);text-decoration:none;">AniList</a> and SIMKL (anime & donghua).
        </div>
      </div>
    `

    // Wire up elements
    this.titleInput = this.container.querySelector('#title-template')!
    this.bodyInput = this.container.querySelector('#body-template')!
    this.titlePreviewEl = this.container.querySelector('#preview-title')!
    this.bodyPreviewEl = this.container.querySelector('#preview-body')!
    this.validationEl = this.container.querySelector('#template-validation')!
    this.saveBtn = this.container.querySelector('#save-template') as HTMLButtonElement

    // Live preview on input
    this.titleInput.addEventListener('input', () => this.updatePreview())
    this.bodyInput.addEventListener('input', () => this.updatePreview())
    this.updatePreview()

    // Clicking a variable code tag inserts it at cursor
    this.container.querySelectorAll<HTMLElement>('.form-group code').forEach(tag => {
      tag.addEventListener('click', () => {
        const varName = tag.textContent ?? ''
        const target = tag.closest('.form-group')?.querySelector('textarea') as HTMLTextAreaElement | null
        if (!target || !varName) return
        const pos = target.selectionStart ?? target.value.length
        target.setRangeText(varName, pos, pos, 'end')
        target.focus()
        this.updatePreview()
      })
    })

    // Links in the rendered preview navigate through the native container
    this.bodyPreviewEl?.addEventListener('click', e => {
      const target = e.target as HTMLElement | null
      const anchor = target?.closest?.('a')
      if (anchor?.href) {
        e.preventDefault()
        navigateToUrl(anchor.href)
      }
    })

    // Hub tab preview
    const hubPreviewEl = this.container.querySelector('#hub-preview') as HTMLElement | null
    if (hubPreviewEl) hubPreviewEl.innerHTML = renderRedditMarkdown(buildHubPreviewMarkdown())
    const hubTitlePreviewEl = this.container.querySelector('#hub-title-preview') as HTMLElement | null
    if (hubTitlePreviewEl) hubTitlePreviewEl.textContent = 'Dark Matter | Episode Discussion Hub'

    // Tab switching
    this.container.querySelector('#template-tab-episode')?.addEventListener('click', () => this.showTemplateTab('episode'))
    this.container.querySelector('#template-tab-hub')?.addEventListener('click', () => this.showTemplateTab('hub'))

    // Reset body to default
    this.container.querySelector('#reset-body-template')?.addEventListener('click', () => {
      if (this.bodyInput) {
        this.bodyInput.value = TemplatesPage.DEFAULT_BODY
        this.updatePreview()
      }
    })

    // === Test with real show ===
    const testShowSelect = this.container.querySelector('#test-show-select') as HTMLSelectElement | null
    const testEpisodeRow = this.container.querySelector('#test-episode-row') as HTMLElement | null
    const testEpisodeSelect = this.container.querySelector('#test-episode-select') as HTMLSelectElement | null
    const testInfoEl = this.container.querySelector('#test-real-info') as HTMLElement | null

    // Populate the tracked-shows dropdown
    apiClient.listTrackedShows().then(shows => {
      if (!testShowSelect || shows.length === 0) return
      for (const s of shows) {
        const opt = document.createElement('option')
        opt.value = s.id
        opt.textContent = `${s.title}${s.year ? ` (${s.year})` : ''}`
        testShowSelect.appendChild(opt)
      }
    }).catch(() => {})

    // When a show is selected, load its episodes and populate the episode picker
    testShowSelect?.addEventListener('change', async () => {
      const trackedId = testShowSelect.value
      if (!trackedId) {
        // Revert to sample data
        this.realEpisodes = []
        this.realShowTitle = ''
        this.realShowYear = 0
        this.realShowNetwork = ''
        this.realShowType = ''
        this.realSeason = 1
        this.realEpisodeIndex = 0
        if (testEpisodeRow) testEpisodeRow.style.display = 'none'
        if (testInfoEl) testInfoEl.textContent = ''
        this.updatePreview()
        return
      }
      try {
        const [episodes, settings] = await Promise.all([
          apiClient.getTrackedEpisodes(trackedId),
          apiClient.getTrackedShowSettings(trackedId),
        ])
        if (!settings) return
        this.realShowTitle = settings.show.title
        this.realShowYear = settings.show.year
        this.realShowNetwork = settings.show.network ?? ''
        this.realSeason = settings.season
        this.realEpisodes = episodes
          .filter(ep => ep.seasonNumber === this.realSeason)
          .sort((a, b) => a.episodeNumber - b.episodeNumber)
          .map(ep => ({
            episodeNumber: ep.episodeNumber,
            seasonNumber: ep.seasonNumber,
            title: ep.title,
            airDate: ep.airDate,
            airTime: ep.airTime ?? null,
            airDateTimeUtc: ep.airDateTimeUtc ?? null,
            summary: ep.summary ?? '',
            isAired: ep.isAired,
          }))

        // Populate episode picker
        if (testEpisodeRow && testEpisodeSelect) {
          testEpisodeRow.style.display = 'flex'
          testEpisodeSelect.innerHTML = ''
          for (let i = 0; i < this.realEpisodes.length; i++) {
            const ep = this.realEpisodes[i]!
            const opt = document.createElement('option')
            opt.value = String(i)
            const status = ep.isAired ? '\u2705' : '\ud83d\udd52'
            opt.textContent = `${status} E${ep.episodeNumber}: ${ep.title || 'TBA'}`
            testEpisodeSelect.appendChild(opt)
          }
          // Default to the latest aired or first upcoming episode
          const nextIdx = this.realEpisodes.findIndex(ep => !ep.isAired)
          this.realEpisodeIndex = nextIdx >= 0 ? nextIdx : Math.max(0, this.realEpisodes.length - 1)
          testEpisodeSelect.value = String(this.realEpisodeIndex)
          if (testInfoEl) {
            const aired = this.realEpisodes.filter(ep => ep.isAired).length
            testInfoEl.textContent = `${aired}/${this.realEpisodes.length} aired`
          }
        }
        this.updatePreview()
      } catch (err) {
        console.error('[Templates] Failed to load real show data:', err)
        showAppToast('Failed to load show data')
      }
    })

    // When episode is changed
    testEpisodeSelect?.addEventListener('change', () => {
      this.realEpisodeIndex = Number(testEpisodeSelect.value) || 0
      this.updatePreview()
    })

    // Load saved templates from settings
    apiClient.getSettings(subreddit).then(settings => {
      if (settings) {
        if (settings.defaultTitleTemplate && this.titleInput) {
          this.titleInput.value = settings.defaultTitleTemplate
        }
        if (settings.defaultBodyTemplate && this.bodyInput) {
          this.bodyInput.value = settings.defaultBodyTemplate
        }
        this.updatePreview()
      }
    }).catch(() => {})

    // Save button
    this.saveBtn?.addEventListener('click', async () => {
      if (!this.saveBtn) return
      this.saveBtn.disabled = true
      this.saveBtn.textContent = 'Saving...'
      try {
        const titleTemplate = this.titleInput?.value ?? ''
        const bodyTemplate = this.bodyInput?.value ?? ''
        const ok = await apiClient.saveSettings(
          {defaultTitleTemplate: titleTemplate, defaultBodyTemplate: bodyTemplate},
          subreddit,
        )
        showAppToast(ok ? 'Templates saved!' : 'Save failed')
      } catch {
        showAppToast('Save failed')
      } finally {
        if (this.saveBtn) {
          this.saveBtn.disabled = false
          this.saveBtn.textContent = 'Save Templates'
        }
      }
    })
  }

  private showTemplateTab(tab: 'episode' | 'hub'): void {
    this.container.querySelector('#template-tab-episode')?.classList.toggle('active', tab === 'episode')
    this.container.querySelector('#template-tab-hub')?.classList.toggle('active', tab === 'hub')
    const epPanel = this.container.querySelector('#template-panel-episode') as HTMLElement | null
    const hubPanel = this.container.querySelector('#template-panel-hub') as HTMLElement | null
    if (epPanel) epPanel.hidden = tab !== 'episode'
    if (hubPanel) hubPanel.hidden = tab !== 'hub'
  }

  private esc(text: string): string {
    const div = document.createElement('div')
    div.textContent = text
    return div.innerHTML
  }
}

/** Mock hub body for the Template page preview — mirrors the server's formatHubBody(). */
function buildHubPreviewMarkdown(): string {
  return [
    'All episode discussion threads for **Dark Matter** in one place. Click an episode to jump to its thread.',
    '',
    'This hub updates automatically as new episodes air. Bookmark this post for easy navigation all season.',
    '',
    '---',
    '',
    '| # | Episode | Air Date | Discussion |',
    '|---|---------|----------|------------|',
    '| 1 | A Quiet Life | Friday, August 28, 2026 | ✅ [Thread](https://reddit.com/comments/1vj9bo4) |',
    '| 2 | TBA | Friday, September 4, 2026 | 🕐 Scheduled — 12:00 |',
    '| 3 | TBA | Friday, September 11, 2026 | 🕐 Scheduled |',
    '| 4 | TBA | Friday, September 18, 2026 | 🕐 Scheduled |',
    '| 5 | TBA | Friday, September 25, 2026 | ⏳ Not covered |',
    '',
    '---',
    '',
    '**Legend:**',
    '- ✅ **[Thread]** — aired, discussion thread live',
    '- 🕐 **Scheduled** — upcoming, thread not yet created',
    '- 🕐 **Pending** — aired or upcoming, thread queued but not yet posted',
    '- ⚠️ **Delayed** — air date moved later after scheduling',
    '- ⏳ **Not covered** — aired before this show was tracked, no thread was created',
    '',
    'Missing an episode or see an error above? Message the mods.',
    '',
    '*Powered and automatically maintained by [Episode Scheduler](https://developers.reddit.com/apps/episodescheduler)*',
  ].join('\n')
}

export class GeneralSettingsPage {
  private container: HTMLElement
  constructor(container: HTMLElement) {
    this.container = container
    void this.render()
  }

  private async render(): Promise<void> {
    const detectedTz = Intl.DateTimeFormat().resolvedOptions().timeZone
    const tzOptions = generateTimezoneOptions(detectedTz)
    const apiClient = useApiClient()

    // Dev-only "Delete Test Posts" tool. Only surfaced in the test subreddit
    // (and in local dev/playtest, where the current subreddit resolves to '')
    // so it never appears in other subreddits once the app is published.
    const currentSubreddit = (await apiClient.getCurrentSubreddit()) || ''
    // Reddit's getCurrentSubreddit() returns the display casing (e.g.
    // "LanternsTVShow"), while TEST_SUBREDDIT is stored lowercase — subreddit
    // names are case-insensitive, so compare case-insensitively.
    const isTestSubreddit =
      currentSubreddit.toLowerCase() === TEST_SUBREDDIT.toLowerCase() ||
      currentSubreddit === ''
    const deleteTestPostsHtml = isTestSubreddit
      ? `
      <label class="settings-row">
        <div class="settings-row-text">
          <span>Delete Test Posts</span>
          <span class="settings-label">Permanently delete all posts this app created in this subreddit</span>
        </div>
        <button class="btn btn-danger" id="btn-delete-test-posts" type="button">Delete Test Posts</button>
      </label>
      <div class="cleanup-status" id="cleanup-status" hidden></div>`
      : ''

    this.container.innerHTML = `<div class="page-inner settings-inner"><div class="page-header"><h2>General Settings</h2><p class="page-subtitle">Manage app behavior and preferences</p></div><div class="settings-section"><div class="settings-section-title">Scheduling</div><label class="settings-row"><div class="settings-row-text"><span>Automatic Scheduling</span><span class="settings-label">Auto-create discussion posts on schedule</span></div><input type="checkbox" id="scheduling-toggle" checked /></label><label class="settings-row"><div class="settings-row-text"><span>Auto Sync Episode Data</span><span class="settings-label">Every</span></div><select class="form-input" id="sync-interval" style="width:auto;min-width:130px;"><option value="1">1 hour</option><option value="3">3 hours</option><option value="6" selected>6 hours</option><option value="12">12 hours</option><option value="24">24 hours</option></select></label></div><div class="settings-section"><div class="settings-section-title">Defaults</div><div class="form-group"><label for="default-tz">Default Time Zone</label><div class="timezone-select-wrapper"><select id="default-tz" class="form-input">${tzOptions}</select></div></div><div class="form-group"><label for="default-lead">Default Post Lead Time</label><input type="number" id="default-lead" class="form-input" value="0" min="-1440" max="1440" step="5" /><span>Signed minutes offset from air time: positive = before airing, negative = after airing (e.g. -180 = 3 hours after), 0 = at air time.</span></div><div class="form-group"><label for="default-flair">Default Post Flair</label><select id="default-flair" class="form-input"><option value="">None</option></select></div></div><div class="settings-section"><div class="settings-section-title">Notifications</div><label class="settings-row"><div class="settings-row-text"><span>Failed posts</span></div><input type="checkbox" id="notify-failed" checked /></label><label class="settings-row"><div class="settings-row-text"><span>Episode schedule changes</span></div><input type="checkbox" id="notify-schedule" checked /></label><label class="settings-row"><div class="settings-row-text"><span>Provider outages</span></div><input type="checkbox" id="notify-outage" /></label></div><div class="settings-section"><div class="settings-section-title">Maintenance</div><div style="display:flex;gap:10px;"><button class="btn" id="btn-sync-all" style="flex:1;">Sync All Shows</button><button class="btn" id="btn-refresh-cache" style="flex:1;">Refresh Cache</button></div></div><div class="settings-section danger"><div class="settings-section-title">Danger Zone</div>${deleteTestPostsHtml}</div><button class="btn btn-primary" id="save-general" style="margin-top:20px;width:100%;">Save Settings</button></div>`
    const btn =
      this.container.querySelector<HTMLButtonElement>('#save-general')!
    btn.addEventListener('click', async () => {
      const schedulingToggle = this.container.querySelector(
        '#scheduling-toggle',
      ) as HTMLInputElement | null
      const syncInterval = this.container.querySelector(
        '#sync-interval',
      ) as HTMLSelectElement | null
      const leadInput = this.container.querySelector(
        '#default-lead',
      ) as HTMLInputElement | null
      const tzSelect = this.container.querySelector(
        '#default-tz',
      ) as HTMLSelectElement | null
      const flairSelect = this.container.querySelector(
        '#default-flair',
      ) as HTMLSelectElement | null
      const notifyFailed = this.container.querySelector(
        '#notify-failed',
      ) as HTMLInputElement | null
      const notifySchedule = this.container.querySelector(
        '#notify-schedule',
      ) as HTMLInputElement | null
      const notifyOutage = this.container.querySelector(
        '#notify-outage',
      ) as HTMLInputElement | null

      btn.disabled = true
      btn.textContent = 'Saving...'
      try {
        await apiClient.saveSettings(
          {
            schedulingEnabled: schedulingToggle?.checked ?? true,
            autoSyncIntervalHours: Number(syncInterval?.value ?? 6),
            defaultPostLeadTimeMinutes: Number(leadInput?.value ?? 0),
            timezone: tzSelect?.value ?? 'UTC',
            postFlairTemplateId: flairSelect?.value || undefined,
            postFlairText:
              flairSelect?.selectedOptions[0]?.textContent || undefined,
            notifyFailedPosts: notifyFailed?.checked ?? true,
            notifyScheduleChanges: notifySchedule?.checked ?? true,
            notifyProviderOutages: notifyOutage?.checked ?? false,
          },
          currentSubreddit,
        )
        showAppToast('Settings saved.')
      } catch {
        showAppToast('Failed to save settings.')
      } finally {
        btn.disabled = false
        btn.textContent = 'Save Settings'
      }
    })

    // Automatic scheduling is the app's core feature — warn before it can be
    // turned off (the toggle reverts unless the moderator confirms).
    const schedulingToggleEl = this.container.querySelector(
      '#scheduling-toggle',
    ) as HTMLInputElement | null
    schedulingToggleEl?.addEventListener('change', () => {
      if (schedulingToggleEl.checked) return
      void confirmDialog({
        title: 'Disable automatic scheduling?',
        message:
          'Automatic scheduling is the core of this app — it discovers new episodes and creates discussion posts on time.\n\nWith it disabled, no new posts will be created until you turn it back on.',
        confirmLabel: 'Disable',
        danger: true,
      }).then(ok => {
        if (!ok) schedulingToggleEl.checked = true
      })
    })

    this.container
      .querySelector('#btn-sync-all')
      ?.addEventListener('click', async () => {
        const syncBtn = this.container.querySelector(
          '#btn-sync-all',
        ) as HTMLButtonElement | null
        if (syncBtn) {
          syncBtn.disabled = true
          syncBtn.textContent = 'Syncing...'
        }
        try {
          const apiClient = useApiClient()
          const result = await apiClient.syncAll()
          const toast = document.getElementById('toast-container')
          if (toast) {
            const el = document.createElement('div')
            el.className = 'toast'
            el.textContent = `Sync complete — ${result.showsSynced} shows refreshed`
            toast.appendChild(el)
            setTimeout(() => el.remove(), 2500)
          }
        } catch {
          const toast = document.getElementById('toast-container')
          if (toast) {
            const el = document.createElement('div')
            el.className = 'toast'
            el.textContent = 'Sync failed'
            toast.appendChild(el)
            setTimeout(() => el.remove(), 2500)
          }
        } finally {
          if (syncBtn) {
            syncBtn.disabled = false
            syncBtn.textContent = 'Sync All Shows'
          }
        }
      })
    this.container
      .querySelector('#btn-refresh-cache')
      ?.addEventListener('click', () => {
        const toast = document.getElementById('toast-container')
        if (toast) {
          const el = document.createElement('div')
          el.className = 'toast'
          el.textContent = 'Cache refreshed!'
          toast.appendChild(el)
          setTimeout(() => el.remove(), 2500)
        }
      })
    void this.loadFlairs().then(() =>
      this.loadSettings(apiClient, currentSubreddit),
    )
    this.wireDeleteTestPosts(apiClient)
  }

  /**
   * Wire the dev-only "Delete Test Posts" action in the Danger Zone.
   * Two-step confirm: first click dry-runs the cleanup and arms the button,
   * second click actually deletes. Kept fully client-side (server enforces the
   * test-subreddit guard independently).
   */
  private wireDeleteTestPosts(apiClient: ApiClient): void {
    const btn = this.container.querySelector(
      '#btn-delete-test-posts',
    ) as HTMLButtonElement | null
    const statusEl = this.container.querySelector(
      '#cleanup-status',
    ) as HTMLElement | null
    if (!btn) return

    const showStatus = (message: string, ok: boolean): void => {
      if (!statusEl) return
      statusEl.textContent = message
      statusEl.classList.toggle('cleanup-status-ok', ok)
      statusEl.classList.toggle('cleanup-status-err', !ok)
      statusEl.hidden = false
    }

    btn.addEventListener('click', async () => {
      if (btn.dataset.armed === '1') {
        // Second click — actually delete.
        btn.disabled = true
        btn.textContent = 'Deleting...'
        const result = await apiClient.runDevCleanup()
        btn.disabled = false
        delete btn.dataset.armed
        btn.textContent = 'Delete Test Posts'
        if (!result || !('success' in result)) {
          const detail =
            result && 'error' in result ? result.error : 'request failed'
          showStatus(`Delete failed: ${detail}`, false)
          return
        }
        // Green only if something was actually removed; otherwise keep it
        // amber/red so it's clear the Reddit posts may still exist.
        const removed = (result.deleted ?? 0) + (result.recordsCleaned ?? 0)
        showStatus(result.summary, removed > 0)
        return
      }

      // First click — dry-run preview of what would be deleted.
      btn.disabled = true
      btn.textContent = 'Checking...'
      const preview = await apiClient.previewDevCleanup()
      btn.disabled = false
      if (!preview || !('success' in preview)) {
        const detail =
          preview && 'error' in preview ? preview.error : 'request failed'
        showStatus(`Could not run cleanup: ${detail}`, false)
        btn.textContent = 'Delete Test Posts'
        return
      }
      const count = preview.matched ?? preview.totalFound ?? 0
      if (count === 0) {
        showStatus('No test posts found to delete.', true)
        btn.textContent = 'Delete Test Posts'
        return
      }
      const fromDb = preview.fromDb ?? 0
      const fromReddit = preview.fromReddit ?? 0
      const source =
        fromReddit > 0
          ? `${fromDb} in records, ${fromReddit} live on Reddit`
          : `${fromDb} in records, none live on Reddit`
      showStatus(
        `Found ${count} test post${count === 1 ? '' : 's'} (${source}). Click again to permanently delete them.`,
        false,
      )
      btn.dataset.armed = '1'
      btn.textContent = 'Confirm Delete'
    })
  }

  /** Populate the form from the persisted settings (server is source of truth). */
  private async loadSettings(
    apiClient: ApiClient,
    subreddit: string,
  ): Promise<void> {
    try {
      const settings = await apiClient.getSettings(subreddit)
      if (!settings) return
      const setChecked = (id: string, value: boolean): void => {
        const el = this.container.querySelector(id) as HTMLInputElement | null
        if (el) el.checked = value
      }
      const setSelect = (
        id: string,
        value: string | number | undefined,
      ): void => {
        const el = this.container.querySelector(id) as
          | HTMLSelectElement
          | HTMLInputElement
          | null
        if (!el || value === undefined || value === null) return
        const v = String(value)
        if (el instanceof HTMLSelectElement) {
          // Some stored timezones may not exist in this browser's Intl option
          // list — add the option so the select displays the saved value
          // instead of silently falling back to the first entry.
          if (!Array.from(el.options).some(o => o.value === v)) {
            const opt = document.createElement('option')
            opt.value = v
            opt.textContent = v
            el.appendChild(opt)
          }
          el.value = v
        } else {
          el.value = v
        }
      }
      setChecked('#scheduling-toggle', settings.schedulingEnabled)
      setChecked('#notify-failed', settings.notifyFailedPosts)
      setChecked('#notify-schedule', settings.notifyScheduleChanges)
      setChecked('#notify-outage', settings.notifyProviderOutages)
      setSelect('#sync-interval', settings.autoSyncIntervalHours)
      setSelect('#default-lead', settings.defaultPostLeadTimeMinutes)
      setSelect('#default-tz', settings.timezone)
      if (settings.postFlairTemplateId)
        setSelect('#default-flair', settings.postFlairTemplateId)
    } catch {
      // Load failure keeps the built-in defaults.
    }
  }

  private async loadFlairs(): Promise<void> {
    const select = this.container.querySelector(
      '#default-flair',
    ) as HTMLSelectElement | null
    if (!select) return
    try {
      const rsp = await fetch('/api/v1/flairs')
      if (!rsp.ok) return
      const data = (await rsp.json()) as {
        success: boolean
        flairs: {id: string; text: string}[]
      }
      if (data.success && data.flairs.length > 0)
        for (const flair of data.flairs) {
          const opt = document.createElement('option')
          opt.value = flair.id
          opt.textContent = flair.text
          select.appendChild(opt)
        }
    } catch {}
  }
}

/**
 * Logs page — persistent structured log viewer backed by Redis.
 * Shows recent logs with level/component filters.
 */
export class LogsPage {
  private container: HTMLElement
  private apiClient = useApiClient()
  private refreshInterval: ReturnType<typeof setInterval> | null = null

  constructor(container: HTMLElement) {
    this.container = container
    this.render()
  }

  private render(): void {
    this.container.innerHTML = `
      <div class="page-inner">
        <div class="page-header">
          <h2>Logs</h2>
          <p class="page-subtitle">Persistent log viewer — survives restarts</p>
        </div>
        <div class="logs-toolbar" style="display:flex;gap:8px;margin-bottom:12px;align-items:center;flex-wrap:wrap;">
          <select id="log-level" class="form-input" style="width:auto;min-width:100px;">
            <option value="">All levels</option>
            <option value="info">Info</option>
            <option value="warn">Warning</option>
            <option value="error">Error</option>
            <option value="debug">Debug</option>
          </select>
          <input id="log-component" class="form-input" style="width:auto;min-width:140px;" placeholder="Filter component..." />
          <button id="log-refresh" class="btn">Refresh</button>
          <button id="log-clear" class="btn" style="color:var(--danger);">Clear Logs</button>
          <label style="font-size:12px;color:var(--text-secondary);display:flex;align-items:center;gap:4px;">
            <input type="checkbox" id="log-auto-refresh" checked /> Auto-refresh
          </label>
        </div>
        <div id="log-entries" style="font-family:var(--font-mono);font-size:12px;background:var(--card-bg);border:1px solid var(--border);border-radius:var(--radius);padding:12px;max-height:calc(100vh - 200px);overflow-y:auto;white-space:pre-wrap;word-break:break-all;">
          Loading...
        </div>
      </div>
    `

    const levelSelect = this.container.querySelector('#log-level') as HTMLSelectElement
    const compInput = this.container.querySelector('#log-component') as HTMLInputElement
    const refreshBtn = this.container.querySelector('#log-refresh') as HTMLButtonElement
    const clearBtn = this.container.querySelector('#log-clear') as HTMLButtonElement
    const autoRefresh = this.container.querySelector('#log-auto-refresh') as HTMLInputElement

    levelSelect.addEventListener('change', () => void this.loadLogs())
    compInput.addEventListener('input', () => void this.loadLogs())
    refreshBtn.addEventListener('click', () => void this.loadLogs())
    clearBtn.addEventListener('click', () => void this.clearLogs())
    autoRefresh.addEventListener('change', () => {
      if (autoRefresh.checked) {
        this.startAutoRefresh()
      } else {
        this.stopAutoRefresh()
      }
    })

    void this.loadLogs()
    this.startAutoRefresh()
  }

  private async loadLogs(): Promise<void> {
    const el = this.container.querySelector('#log-entries')
    if (!el) return

    try {
      const level = (this.container.querySelector('#log-level') as HTMLSelectElement)?.value || ''
      const component = (this.container.querySelector('#log-component') as HTMLInputElement)?.value || ''

      const params = new URLSearchParams({limit: '300'})
      if (level) params.set('level', level)
      if (component) params.set('component', component)

      const rsp = await fetch(`/api/v1/logs?${params}`)
      const data = await rsp.json() as {success: boolean; data: Array<{
        id: string
        timestamp: string
        level: string
        component: string
        message: string
      }>}

      if (!data.success || !data.data.length) {
        el.innerHTML = '<span style="color:var(--text-tertiary);">No log entries found.</span>'
        return
      }

      const levelColors: Record<string, string> = {
        info: 'var(--text-secondary)',
        warn: 'var(--warning)',
        error: 'var(--danger)',
        debug: 'var(--text-tertiary)',
      }

      el.innerHTML = data.data.map(e => {
        const ts = new Date(e.timestamp).toLocaleTimeString('en-US', {hour12: false})
        const color = levelColors[e.level] || 'var(--text-secondary)'
        const comp = e.component.padEnd(18)
        const msg = this.esc(e.message)
        return `<div style="margin-bottom:2px;"><span style="color:var(--text-tertiary);">${ts}</span> <span style="color:${color};font-weight:600;">[${e.level.toUpperCase().padEnd(5)}]</span> <span style="color:var(--primary);">${comp}</span> ${msg}</div>`
      }).join('')
    } catch (err) {
      el.innerHTML = `<span style="color:var(--danger);">Failed to load logs: ${err instanceof Error ? err.message : String(err)}</span>`
    }
  }

  private async clearLogs(): Promise<void> {
    try {
      await fetch('/api/v1/logs/clear', {method: 'POST'})
      void this.loadLogs()
    } catch {}
  }

  private startAutoRefresh(): void {
    this.stopAutoRefresh()
    this.refreshInterval = setInterval(() => void this.loadLogs(), 10_000)
  }

  private stopAutoRefresh(): void {
    if (this.refreshInterval) {
      clearInterval(this.refreshInterval)
      this.refreshInterval = null
    }
  }

  destroy(): void {
    this.stopAutoRefresh()
  }

  private esc(text: string): string {
    const div = document.createElement('div')
    div.textContent = text
    return div.innerHTML
  }
}

import type {SearchShowsResult} from '../../shared/api.ts'
import {detectSeasonFromTitle} from '../../shared/utils/seasonDetection.ts'
import {confirmDialog, showAppToast} from '../components/ConfirmDialog.ts'
import {EditPostDialog} from '../components/EditPostDialog.ts'
import {openEpisodeActionsSheet} from '../components/EpisodeActionsSheet.ts'
import {Icons} from '../components/Icons.ts'
import type {TrackConfig} from '../components/TrackConfigDialog.ts'
import {TrackConfigDialog} from '../components/TrackConfigDialog.ts'
import type {ApiClient} from '../services/apiClient.ts'
import {navigateToRedditPost} from '../utils/navigation.ts'
import {TimezoneSelectorUtils} from '../utils/TimezoneSelectorUtils.ts'

export class ShowDetailPage {
  private container: HTMLElement
  private apiClient: ApiClient
  private gridEl: HTMLElement | null = null
  private titleEl: HTMLElement | null = null
  private subtitleEl: HTMLElement | null = null
  private statsEl: HTMLElement | null = null
  private cachedStats: import('../../shared/api.ts').SeasonStats | null = null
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
        <div class="episode-stats-container" id="episode-stats" style="display:none;"></div>
        <div id="stats-modal-overlay" class="stats-modal-overlay" style="display:none;"></div>
        <div class="episode-grid-container shows-scroll"></div>
        <div class="show-actions" id="show-actions">
          <div class="show-actions-left">
            <button class="btn" id="btn-edit-settings">Edit Settings</button>
            <button class="btn" id="btn-sync-now">Sync Now</button>
            <button class="btn" id="btn-toggle-complete">Mark as Complete</button>
            <button class="btn" id="btn-clear-failed" hidden>Clear Failed</button>
            <button class="btn" id="btn-reconcile"><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" style="vertical-align:-2px;margin-right:4px;"><path d="M12 2v4M12 18v4M4.93 4.93l2.83 2.83M16.24 16.24l2.83 2.83M2 12h4M18 12h4M4.93 19.07l2.83-2.83M16.24 7.76l2.83-2.83"/></svg>Clean Up</button>
            <button class="btn" id="btn-reset-episodes" hidden>Reset &amp; Re-sync</button>
          </div>
          <button class="btn" id="btn-untrack-show">Untrack</button>
          <button class="btn btn-danger" id="btn-delete-show">Delete</button>
        </div>
      </div>
    `
    this.titleEl = this.container.querySelector('#show-detail-title')
    this.subtitleEl = this.container.querySelector('#show-detail-subtitle')
    this.statsEl = this.container.querySelector('#episode-stats')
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
      .querySelector('#btn-reconcile')
      ?.addEventListener('click', () => this.reconcileShow())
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
        // Fetch the upcoming episode so the lead-time preview can show
        // the actual air time the post timing is relative to.
        const upcoming = await this.apiClient.getUpcomingEpisode(
          settings.show.id,
          settings.season,
        )
        const dialog = new TrackConfigDialog(
          settings.show as SearchShowsResult,
          settings.season,
          async (config: TrackConfig) => {
            const result = await this.apiClient.updateTrackedShow(
              this.currentTrackedId!,
              {
                titleTemplate: config.titleTemplate,
                bodyTemplateOverride: config.bodyTemplateOverride,
                postLeadTimeMinutes: config.postLeadTimeMinutes,
                flairTemplateId: config.flairTemplateId ?? null,
                flairText: config.flairText ?? null,
                backfillAiredEpisodes: config.backfillAiredEpisodes,
                spoilerSynopsis: config.spoilerSynopsis,
                extraImageUrl: config.extraImageUrl || null,
                extraImageData: config.extraImageData ?? null,
                titleSeason: config.titleSeason ?? null,
                stickyPosition: config.stickyPosition ?? null,
                stickyDurationMinutes: config.stickyDurationMinutes ?? null,
              },
            )
            if (result.success) {
              document.dispatchEvent(new CustomEvent('dashboard-refresh'))
              void this.loadShow(
                this.currentTrackedId!,
                this.titleEl?.textContent ?? '',
              )
            } else {
              showAppToast(
                result.error ??
                  'Settings could not be saved. Please try again.',
              )
            }
          },
          () => {},
          settings.subreddit,
          upcoming ?? undefined,
          {
            titleTemplate: settings.titleTemplate,
            bodyTemplateOverride: settings.bodyTemplateOverride,
            postLeadTimeMinutes: settings.postLeadTimeMinutes,
            flairTemplateId: settings.flairTemplateId ?? undefined,
            flairText: settings.flairText ?? undefined,
            backfillAiredEpisodes: settings.backfillAiredEpisodes,
            spoilerSynopsis: settings.spoilerSynopsis,
            extraImageUrl: settings.extraImageUrl ?? '',
            titleSeason: settings.titleSeason,
            stickyPosition: settings.stickyPosition ?? undefined,
            stickyDurationMinutes: settings.stickyDurationMinutes ?? undefined,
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

  /** Reconcile storage with Reddit reality — scan first, show modal, then clean. */
  private reconcileShow(): void {
    if (!this.currentTrackedId) return
    const btn = this.container.querySelector(
      '#btn-reconcile',
    ) as HTMLButtonElement | null
    if (btn) {
      btn.disabled = true
      btn.textContent = 'Scanning...'
    }
    // Phase 1: Dry run — scan and report what would be cleaned
    this.apiClient
      .reconcileShow(this.currentTrackedId, true)
      .then(result => {
        if (!result.success || !result.data) {
          alert(`Scan failed: ${result.error ?? 'unknown error'}`)
          return
        }
        const {fixed, cleaned, issues} = result.data
        this.showReconcileModal(fixed, cleaned, issues ?? [])
      })
      .catch(err => alert(`Scan failed: ${err}`))
      .finally(() => {
        if (btn) {
          btn.disabled = false
          btn.innerHTML =
            '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" style="vertical-align:-2px;margin-right:4px;"><path d="M12 2v4M12 18v4M4.93 4.93l2.83 2.83M16.24 16.24l2.83 2.83M2 12h4M18 12h4M4.93 19.07l2.83-2.83M16.24 7.76l2.83-2.83"/></svg>Clean Up'
        }
      })
  }

  /** Show modal with reconciliation findings and confirm button. */
  private showReconcileModal(
    fixed: number,
    cleaned: number,
    issues: string[],
  ): void {
    const overlay = document.getElementById('stats-modal-overlay')!
    overlay.innerHTML = `
      <div class="stats-modal" style="max-width:460px;">
        <div class="stats-modal-header">
          <span>Clean Up Results</span>
          <button class="stats-modal-close" id="btn-close-reconcile">✕</button>
        </div>
        <div class="stats-modal-body">
          ${
            fixed === 0 && cleaned === 0
              ? `
            <div style="text-align:center;padding:16px 0;">
              <svg width="40" height="40" viewBox="0 0 24 24" fill="none" stroke="var(--accent)" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" style="margin-bottom:8px;"><path d="M22 11.08V12a10 10 0 1 1-5.93-9.14"/><polyline points="22 4 12 14.01 9 11.01"/></svg>
              <div style="font-size:14px;font-weight:600;margin-bottom:4px;">All Clean</div>
              <div style="font-size:13px;color:var(--text-secondary);">No issues found. Storage is in sync with Reddit.</div>
            </div>
          `
              : `
            <div style="margin-bottom:12px;">
              <div style="font-size:14px;color:var(--text-secondary);margin-bottom:8px;">Found <strong>${fixed}</strong> post(s) with wrong status and <strong>${cleaned}</strong> orphan(s) to clean.</div>
            </div>
            ${
              issues.length > 0
                ? `<div style="font-size:13px;font-family:var(--font-mono);background:var(--bg);border:1px solid var(--border);border-radius:var(--radius);padding:8px 10px;max-height:200px;overflow-y:auto;margin-bottom:12px;">
              ${issues.map(i => `<div style="padding:2px 0;color:var(--text-secondary);">• ${i}</div>`).join('')}
            </div>`
                : ''
            }
          `
          }
          <div style="display:flex;gap:8px;justify-content:flex-end;">
            <button class="btn" id="btn-cancel-reconcile">${fixed === 0 && cleaned === 0 ? 'Close' : 'Cancel'}</button>
            ${fixed > 0 || cleaned > 0 ? `<button class="btn btn-primary" id="btn-confirm-reconcile">Clean Now</button>` : ''}
          </div>
        </div>
      </div>
    `
    overlay.style.display = 'flex'
    overlay
      .querySelector('#btn-close-reconcile')
      ?.addEventListener('click', () => {
        overlay.style.display = 'none'
      })
    overlay
      .querySelector('#btn-cancel-reconcile')
      ?.addEventListener('click', () => {
        overlay.style.display = 'none'
      })
    overlay
      .querySelector('#btn-confirm-reconcile')
      ?.addEventListener('click', () => {
        overlay.style.display = 'none'
        this.executeReconcile()
      })
  }

  /** Execute the actual reconciliation after user confirms. */
  private executeReconcile(): void {
    if (!this.currentTrackedId) return
    const btn = this.container.querySelector(
      '#btn-reconcile',
    ) as HTMLButtonElement | null
    if (btn) {
      btn.disabled = true
      btn.textContent = 'Cleaning...'
    }
    this.apiClient
      .reconcileShow(this.currentTrackedId, false)
      .then(result => {
        if (result.success && result.data) {
          const {fixed, cleaned} = result.data
          alert(`Done! Fixed ${fixed} post(s), cleaned ${cleaned} orphan(s).`)
          if (this.currentTrackedId && this.titleEl) {
            void this.loadShow(
              this.currentTrackedId,
              this.titleEl.textContent ?? '',
            )
          }
        } else {
          alert(`Clean up failed: ${result.error ?? 'unknown error'}`)
        }
      })
      .catch(err => alert(`Clean up failed: ${err}`))
      .finally(() => {
        if (btn) {
          btn.disabled = false
          btn.innerHTML =
            '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" style="vertical-align:-2px;margin-right:4px;"><path d="M12 2v4M12 18v4M4.93 4.93l2.83 2.83M16.24 16.24l2.83 2.83M2 12h4M18 12h4M4.93 19.07l2.83-2.83M16.24 7.76l2.83-2.83"/></svg>Clean Up'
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
    if (this.statsEl) this.statsEl.style.display = 'none'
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
      // Load engagement stats in the background (non-blocking)
      void this.loadStats(trackedId, settings?.titleSeason)
    } catch (err) {
      this.gridEl.innerHTML = `<div class="search-error">Failed to load: ${err instanceof Error ? err.message : ''}</div>`
    }
  }

  /** Load engagement stats from the API and render them. */
  private async loadStats(
    trackedId: string,
    titleSeason?: number | null,
  ): Promise<void> {
    if (!this.statsEl) return
    const season = titleSeason ?? undefined
    const stats = await this.apiClient.getEpisodeStats(trackedId, season)
    if (!stats || stats.episodes.length === 0) return
    // Only render if still on the same show
    if (this.currentTrackedId !== trackedId) return
    this.renderStats(stats)
  }

  // SVG icon constants for stats (14×14 viewBox, currentColor fill)
  // biome-ignore lint/correctness/noUnusedPrivateClassMembers: consumed via `const {SVG} = ShowDetailPage` in openStatsModal
  private static readonly SVG = {
    fire: '<svg class="stats-icon stats-icon-fire" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 12c2-2.96 0-7-1-8 0 3.038-1.773 4.741-3 6-1.226 1.26-2 3.24-2 5a6 6 0 1 0 12 0c0-1.532-1.056-3.94-2-5-1.786 3-2.791 3-4 2z"/></svg>',
    comment:
      '<svg class="stats-icon stats-icon-comment" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/></svg>',
    upvote:
      '<svg class="stats-icon stats-icon-upvote" viewBox="0 0 24 24" fill="currentColor"><path d="M12 4l-8 8h5v8h6v-8h5z"/></svg>',
    star: '<svg class="stats-icon stats-icon-star" viewBox="0 0 24 24" fill="currentColor"><path d="M12 2l3.09 6.26L22 9.27l-5 4.87L18.18 22 12 18.27 5.82 22 7 14.14 2 9.27l6.91-1.01L12 2z"/></svg>',
  }

  /** Render the engagement statistics section. */
  /** Render the engagement statistics section — button that opens a popup. */
  private renderStats(stats: import('../../shared/api.ts').SeasonStats): void {
    if (!this.statsEl) return
    this.cachedStats = stats
    this.statsEl.innerHTML = `<button class="btn stats-toggle-btn" id="btn-show-stats"><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" style="vertical-align:-2px;margin-right:4px;"><line x1="18" y1="20" x2="18" y2="10"/><line x1="12" y1="20" x2="12" y2="4"/><line x1="6" y1="20" x2="6" y2="14"/></svg>Community Statistics</button>`
    this.statsEl.style.display = 'block'
    this.statsEl
      .querySelector('#btn-show-stats')
      ?.addEventListener('click', () => this.openStatsModal())
  }

  private openStatsModal(): void {
    const s = this.cachedStats
    if (!s) return
    const {SVG} = ShowDetailPage
    const pad2 = (n: number) => String(n).padStart(2, '0')
    const mostEngaging = s.mostEngagingEpisode
      ? `<span class="stats-highlight">${SVG.fire} Most engaging: S${pad2(s.seasonNumber)}E${pad2(s.mostEngagingEpisode.episodeNumber)}</span>`
      : ''
    const mostDiscussed = s.mostDiscussedEpisode
      ? `<span class="stats-highlight">${SVG.comment} Most discussed: S${pad2(s.seasonNumber)}E${pad2(s.mostDiscussedEpisode.episodeNumber)}</span>`
      : ''
    const topScore = Math.max(...s.episodes.map(e => e.score), 0)
    const topComments = Math.max(...s.episodes.map(e => e.numberOfComments), 0)
    const episodeRows = s.episodes
      .map(e => {
        const label = `S${pad2(s.seasonNumber)}E${pad2(e.episodeNumber)}`
        const isTop =
          (e.score === topScore && topScore > 0) ||
          (e.numberOfComments === topComments && topComments > 0)
        return `<div class="stats-episode-row${isTop ? ' stats-top' : ''}">
        <span class="stats-ep-label">${label}</span>
        <span class="stats-ep-score">${SVG.upvote} ${this.formatNum(e.score)}</span>
        <span class="stats-ep-comments">${SVG.comment} ${this.formatNum(e.numberOfComments)}</span>
        ${isTop ? `<span class="stats-star">${SVG.star}</span>` : ''}
      </div>`
      })
      .join('')

    const overlay = document.getElementById('stats-modal-overlay')!
    overlay.innerHTML = `
      <div class="stats-modal">
        <div class="stats-modal-header">
          <span>Community Statistics</span>
          <button class="stats-modal-close" id="btn-close-stats">✕</button>
        </div>
        <div class="stats-modal-body">
          <div class="stats-summary">
            <span>Episodes aired: <strong>${s.episodesAired}</strong>${s.totalEpisodes > 0 ? ` / ${s.totalEpisodes}` : ''}</span>
            <span>${SVG.upvote} Total: <strong>${this.formatNum(s.totalScore)}</strong></span>
            <span>${SVG.comment} Total: <strong>${this.formatNum(s.totalComments)}</strong></span>
            <span>Avg ${SVG.upvote}: <strong>${this.formatNum(s.averageScore)}</strong></span>
            <span>Avg ${SVG.comment}: <strong>${this.formatNum(s.averageComments)}</strong></span>
          </div>
          <div class="stats-highlights">
            ${mostEngaging}
            ${mostDiscussed}
          </div>
          <div class="stats-episodes">
            ${episodeRows}
          </div>
        </div>
      </div>
    `
    overlay.style.display = 'flex'
    overlay.querySelector('#btn-close-stats')?.addEventListener('click', () => {
      overlay.style.display = 'none'
    })
    overlay.addEventListener('click', e => {
      if (e.target === overlay) overlay.style.display = 'none'
    })
  }

  /** Format large numbers with K/M suffixes. */
  private formatNum(n: number): string {
    if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`
    if (n >= 1_000) return `${(n / 1_000).toFixed(1)}K`
    return String(n)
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
      timezone?: string | null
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
        hasExplicitSeason || displaySeason > 1 ? `Season ${displaySeason}` : ''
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
        const dupCount = ep.duplicateCount ?? 0
        const dupBadge =
          dupCount > 1
            ? `<span class="ep-grid-dup-badge" title="${dupCount} posts for this episode — click to clean up" data-episode-id="${ep.episodeId}" data-tracked-id="${ep.trackedShowId}">${dupCount}× Duplicate</span>`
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
          } catch {
            /* ignore */
          }
        }
        // Format air time in the show's broadcast timezone (e.g. 12:00 PM EDT)
        const showTz = settings?.timezone ?? null
        let airTimeDisplay = ''
        if (ep.airDateTimeUtc && showTz) {
          try {
            const dt = new Date(ep.airDateTimeUtc)
            airTimeDisplay = ` ${dt.toLocaleTimeString('en-US', {hour: 'numeric', minute: '2-digit', timeZone: showTz, timeZoneName: 'short'})}`
          } catch {
            airTimeDisplay = ep.airTime ? ` ${ep.airTime}` : ''
          }
        } else if (ep.airDateTimeUtc) {
          // No show timezone known — fall back to UTC
          try {
            const dt = new Date(ep.airDateTimeUtc)
            airTimeDisplay = ` ${dt.toLocaleTimeString('en-US', {hour: 'numeric', minute: '2-digit', timeZone: 'UTC', timeZoneName: 'short'})}`
          } catch {
            airTimeDisplay = ep.airTime ? ` ${ep.airTime}` : ''
          }
        } else if (ep.airTime) {
          airTimeDisplay = ` ${ep.airTime}`
        }
        return `<div class="episode-grid-item status-${displayStatus}"><span class="ep-grid-number">${ep.episodeNumber}</span><span class="ep-grid-title">${this.esc(ep.title)}</span><span class="ep-grid-date">${this.formatDate(ep.airDate)}${airTimeDisplay}${postTimeHtml}</span><span class="ep-grid-status">${icon}<span class="ep-grid-status-label">${label}</span></span>${dupBadge}${postNowBtn}${actionsBtn}${error}</div>`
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
            onRepost: () => void this.repostPost(pid),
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
    // Duplicate badge click → clean up extra posts for this episode.
    this.gridEl.querySelectorAll('.ep-grid-dup-badge').forEach(btn => {
      btn.addEventListener('click', e => {
        e.stopPropagation()
        const el = btn as HTMLElement
        const episodeId = el.dataset.episodeId
        const trackedId = el.dataset.trackedId
        if (!episodeId || !trackedId) return
        void confirmDialog({
          title: 'Remove duplicate posts?',
          message: `This will delete all but the most recent Reddit post for this episode.`,
          confirmLabel: 'Clean Up',
          danger: true,
        }).then(ok => {
          if (!ok) return
          void this.apiClient
            .cleanDuplicates(episodeId, trackedId)
            .then(deleted => {
              if (deleted > 0) {
                showAppToast(`Removed ${deleted} duplicate post(s)`)
                void this.loadShow(
                  this.currentTrackedId!,
                  this.titleEl?.textContent ?? '',
                )
              } else {
                showAppToast('No duplicates found')
              }
            })
        })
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

  private async repostPost(postId: string): Promise<void> {
    const result = await this.apiClient.repostPost(postId)
    if (result.success) showAppToast('Re-posted!')
    else showAppToast(`Re-post failed: ${result.message ?? 'unknown error'}`)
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

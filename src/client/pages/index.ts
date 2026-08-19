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
    } | null,
  ): void {
    const titleSeason = settings?.titleSeason ?? undefined
    const hubPostId = settings?.hubPostId ?? undefined
    if (episodes.length > 0 && this.subtitleEl) {
      const displaySeason =
        titleSeason ?? detectSeasonFromTitle(title) ?? episodes[0].seasonNumber
      this.subtitleEl.textContent = `Season ${displaySeason}`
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
        const actionsBtn = redditId
          ? `<button class="ep-grid-menu-btn" data-pid="${ep.postId ?? ''}" data-reddit-pid="${cleanId ?? ''}" data-can-edit="${canEdit ? '1' : '0'}" title="Actions">⋮</button>`
          : ''
        const error = ep.errorMessage
          ? `<div class="ep-grid-error">${this.esc(ep.errorMessage)}</div>`
          : ''
        return `<div class="episode-grid-item status-${displayStatus}"><span class="ep-grid-number">${ep.episodeNumber}</span><span class="ep-grid-title">${this.esc(ep.title)}</span><span class="ep-grid-date">${this.formatDate(ep.airDate)}${ep.airTime ? ` ${ep.airTime}` : ''}</span><span class="ep-grid-status">${icon}<span class="ep-grid-status-label">${label}</span></span>${actionsBtn}${error}</div>`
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
    this.gridEl.innerHTML = `${hubHtml}<div class="episode-grid-items">${rows}</div>`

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
            onView: () => navigateToRedditPost(rid ?? ''),
            onEdit: () =>
              this.openEditPostDialog(pid, `Episode ${episodeNumber}`),
            onDelete: () => this.showDeleteConfirm(pid),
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
          // Count down to when the discussion POST goes live (air − lead time)
          // when a lead time is configured; otherwise the air time itself.
          // Once the post time passes (post is live) but the episode hasn't
          // aired yet, switch the target to the AIR time so the countdown
          // never sits at zeros for the lead-time gap.
          const now = Date.now()
          const airMs = new Date(d.airDateTimeUtc).getTime()
          const postMs = d.postAtUtc ? new Date(d.postAtUtc).getTime() : airMs
          const postIsLive = postMs <= now
          const targetMs = postIsLive ? airMs : postMs
          const targetUtc = postIsLive
            ? d.airDateTimeUtc
            : d.postAtUtc || d.airDateTimeUtc

          // Type/release badge text
          const releaseType = d.type
            ? d.type.charAt(0).toUpperCase() + d.type.slice(1)
            : 'TV'
          const network = d.network || ''
          const badge = network
            ? `EP ${d.episodeNumber} • ${releaseType} (${network})`
            : `EP ${d.episodeNumber} • ${releaseType}`

          // Formatted air date in selected timezone. When a lead time shifts
          // the post earlier, show both so it's clear what's counting down.
          const airDate = this.formatAirDate(d.airDateTimeUtc)
          const postDate = this.formatAirDate(targetUtc)
          const airLabel =
            d.postLeadMinutes > 0
              ? postIsLive
                ? `Post is live — Airs ${airDate}`
                : `Post goes live ${postDate} · Airs ${airDate}`
              : airDate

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
    this.container.innerHTML = `<div class="page-inner postsettings-inner"><div class="page-header"><h2>Post Settings</h2><p class="page-subtitle">Configure how episode discussion posts are created</p></div><div class="form-group"><label for="lead-time">Post Lead Time (minutes before airing)</label><input type="number" id="lead-time" class="form-input" value="0" min="0" max="1440" /><span>How many minutes before the episode airs should the post go live?</span></div><div class="form-group"><label for="flairs">Default Post Flair</label><select id="flairs" class="form-input"><option value="">None</option></select><span>Choose from the community's available flairs</span></div><div class="form-group"><label for="timezone">Timezone</label><div class="timezone-select-wrapper"><select id="timezone" class="form-input">${tzOptions}</select></div><span>Auto-detected from your browser</span></div><button class="btn btn-primary" id="save-post-settings" style="margin-top:20px;width:100%;">Save Post Settings</button></div>`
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
            defaultPostLeadTimeMinutes: Math.max(
              0,
              Number(leadInput?.value ?? 0),
            ),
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
      if (tzSelect && settings.timezone) tzSelect.value = settings.timezone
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
  private templateInput: HTMLTextAreaElement | null = null
  private titlePreviewEl: HTMLElement | null = null
  private bodyPreviewEl: HTMLElement | null = null

  constructor(container: HTMLElement) {
    this.container = container
    this.render()
  }

  private updatePreview(): void {
    const template =
      this.templateInput?.value ??
      '{title} | S{season}E{episode}{episodeTitle} | Episode Discussion'
    const vars: Record<string, string> = {
      title: 'Dark Matter',
      season: '2',
      episode: '1',
      episodeTitle: ' "A Quiet Life"',
      year: '2024',
      network: 'Apple TV',
    }
    const title = template.replace(
      /\{(\w+)\}/g,
      (_: string, key: string) => vars[key] ?? `{${key}}`,
    )
    if (this.titlePreviewEl) this.titlePreviewEl.textContent = title
    // Render the generated body as markdown so links (network, hub, previous
    // episode) are actually clickable in the preview.
    const bodyMarkdown = [
      '# Season 2, Episode 1: A Quiet Life',
      '',
      '**Airdate:** Friday, August 28, 2026 at 12:00 UTC',
      '',
      '**Network:** [Apple TV](https://tv.apple.com/)',
      '',
      '**Writers:** Chris Mundy, Damon Lindelof, Tom King',
      '',
      '**Director:** James Hawes',
      '',
      '**Runtime:** 60 minutes',
      '',
      '**Synopsis:** Jason Dessen wakes in a world that is not his own and must find his way back to the family he loves.',
      '',
      '**[Episode Discussion Hub](https://reddit.com/r/episodescheduler_dev/)**',
      '',
      '**[Previous Episode](https://reddit.com/r/episodescheduler_dev/comments/1vj9bo4)**',
      '',
      '---',
      '',
      'Hello everyone, this is the discussion thread for episode 1 of Dark Matter. Please do not post any spoilers for future episodes.',
    ].join('\n')
    if (this.bodyPreviewEl)
      this.bodyPreviewEl.innerHTML = renderRedditMarkdown(bodyMarkdown)
  }

  private render(): void {
    this.container.innerHTML = `<div class="page-inner templates-inner"><div class="page-header"><h2>Templates</h2><p class="page-subtitle">Customize episode discussion posts and the season discussion hub</p></div><div class="template-tabs"><button class="template-tab active" id="template-tab-episode" type="button">Episode</button><button class="template-tab" id="template-tab-hub" type="button">Hub</button></div><div id="template-panel-episode"><div class="form-group"><label for="title-template">Title Template</label><textarea id="title-template" class="form-input" rows="2" style="resize:vertical;font-family:monospace;font-size:13px;">{title} | S{season}E{episode}{episodeTitle} | Episode Discussion</textarea><span>Variables: <code>{title}</code> <code>{season}</code> <code>{episode}</code> <code>{episodeTitle}</code> <code>{year}</code> <code>{network}</code></span></div><div class="template-preview" style="margin-top:20px;"><h3 style="font-size:14px;font-weight:600;margin-bottom:8px;">Preview</h3><div style="background:var(--bg);border:1px solid var(--border);border-radius:6px;padding:10px;margin-bottom:10px;"><div style="font-size:10px;color:var(--text-secondary);text-transform:uppercase;margin-bottom:4px;">Generated Title</div><div id="preview-title" style="font-size:14px;font-weight:600;color:var(--primary);word-break:break-word;"></div></div><div style="background:var(--bg);border:1px solid var(--border);border-radius:6px;padding:10px;"><div style="font-size:10px;color:var(--text-secondary);text-transform:uppercase;margin-bottom:4px;">Generated Post Body</div><div class="edit-post-preview" id="preview-body"></div></div></div><button class="btn btn-primary" id="save-template" style="margin-top:16px;width:100%;">Save Template</button></div><div id="template-panel-hub" hidden><div class="form-group"><label for="hub-template">Hub Post Template</label><textarea id="hub-template" class="form-input" rows="2" style="resize:vertical;font-family:monospace;font-size:13px;" readonly>{title} | Episode Discussion Hub</textarea><span>One hub post per show/season, created automatically on the first sync and updated as episode threads go live.</span></div><div class="template-preview" style="margin-top:20px;"><h3 style="font-size:14px;font-weight:600;margin-bottom:8px;">Hub Preview</h3><div style="background:var(--bg);border:1px solid var(--border);border-radius:6px;padding:10px;margin-bottom:10px;"><div style="font-size:10px;color:var(--text-secondary);text-transform:uppercase;margin-bottom:4px;">Generated Title</div><div id="hub-title-preview" style="font-size:14px;font-weight:600;color:var(--primary);word-break:break-word;"></div></div><div style="background:var(--bg);border:1px solid var(--border);border-radius:6px;padding:10px;"><div style="font-size:10px;color:var(--text-secondary);text-transform:uppercase;margin-bottom:4px;">Generated Post Body</div><div class="edit-post-preview" id="hub-preview"></div></div></div></div><div style="margin-top:20px;padding:12px 14px;border:1px solid var(--border);border-radius:var(--radius);font-size:11px;color:var(--text-secondary);line-height:1.6;"><strong style="font-size:12px;display:block;margin-bottom:4px;">Data Sources</strong>Episode data provided by <a href="https://www.tvmaze.com/" target="_blank" rel="noopener" style="color:var(--primary);text-decoration:none;">TVMaze</a> (Western TV), <a href="https://animeschedule.net/" target="_blank" rel="noopener" style="color:var(--primary);text-decoration:none;">AnimeSchedule.net</a>, <a href="https://anilist.co/" target="_blank" rel="noopener" style="color:var(--primary);text-decoration:none;">AniList</a> and SIMKL (anime & donghua).</div></div>`
    this.templateInput = this.container.querySelector('#title-template')!
    this.titlePreviewEl = this.container.querySelector('#preview-title')!
    this.bodyPreviewEl = this.container.querySelector('#preview-body')!
    this.templateInput.addEventListener('input', () => this.updatePreview())
    this.updatePreview()

    // Links in the rendered preview navigate through the native container
    // (regular <a target="_blank"> is blocked in the sandboxed webview).
    this.bodyPreviewEl?.addEventListener('click', e => {
      const target = e.target as HTMLElement | null
      const anchor = target?.closest?.('a')
      if (anchor?.href) {
        e.preventDefault()
        navigateToUrl(anchor.href)
      }
    })

    // Hub tab preview (mirrors the server's formatHubBody output for the mock show)
    const hubPreviewEl = this.container.querySelector(
      '#hub-preview',
    ) as HTMLElement | null
    if (hubPreviewEl)
      hubPreviewEl.innerHTML = renderRedditMarkdown(buildHubPreviewMarkdown())
    const hubTitlePreviewEl = this.container.querySelector(
      '#hub-title-preview',
    ) as HTMLElement | null
    if (hubTitlePreviewEl)
      hubTitlePreviewEl.textContent = 'Dark Matter | Episode Discussion Hub'

    // Episode / Hub tab switching
    this.container
      .querySelector('#template-tab-episode')
      ?.addEventListener('click', () => this.showTemplateTab('episode'))
    this.container
      .querySelector('#template-tab-hub')
      ?.addEventListener('click', () => this.showTemplateTab('hub'))

    useApiClient()
      .getSettings()
      .then(settings => {
        if (
          settings &&
          typeof settings === 'object' &&
          'defaultTitleTemplate' in settings
        ) {
          const saved = (settings as Record<string, unknown>)
            .defaultTitleTemplate as string
          if (saved && this.templateInput) {
            this.templateInput.value = saved
            this.updatePreview()
          }
        }
      })
      .catch(() => {})

    const btn = this.container.querySelector(
      '#save-template',
    ) as HTMLButtonElement
    btn.addEventListener('click', async () => {
      const template = this.templateInput?.value ?? ''
      const apiClient = useApiClient()
      btn.disabled = true
      btn.textContent = 'Saving...'
      try {
        await apiClient.saveSettings({defaultTitleTemplate: template})
        const toast = document.getElementById('toast-container')
        if (toast) {
          const el = document.createElement('div')
          el.className = 'toast'
          el.textContent = 'Template saved!'
          toast.appendChild(el)
          setTimeout(() => el.remove(), 2500)
        }
      } catch {
        const toast = document.getElementById('toast-container')
        if (toast) {
          const el = document.createElement('div')
          el.className = 'toast'
          el.textContent = 'Save failed'
          toast.appendChild(el)
          setTimeout(() => el.remove(), 2500)
        }
      } finally {
        btn.disabled = false
        btn.textContent = 'Save Template'
      }
    })
  }

  /** Toggle between the Episode and Hub template panels. */
  private showTemplateTab(tab: 'episode' | 'hub'): void {
    this.container
      .querySelector('#template-tab-episode')
      ?.classList.toggle('active', tab === 'episode')
    this.container
      .querySelector('#template-tab-hub')
      ?.classList.toggle('active', tab === 'hub')
    const epPanel = this.container.querySelector(
      '#template-panel-episode',
    ) as HTMLElement | null
    const hubPanel = this.container.querySelector(
      '#template-panel-hub',
    ) as HTMLElement | null
    if (epPanel) epPanel.hidden = tab !== 'episode'
    if (hubPanel) hubPanel.hidden = tab !== 'hub'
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

    this.container.innerHTML = `<div class="page-inner settings-inner"><div class="page-header"><h2>General Settings</h2><p class="page-subtitle">Manage app behavior and preferences</p></div><div class="settings-section"><div class="settings-section-title">Scheduling</div><label class="settings-row"><div class="settings-row-text"><span>Automatic Scheduling</span><span class="settings-label">Auto-create discussion posts on schedule</span></div><input type="checkbox" id="scheduling-toggle" checked /></label><label class="settings-row"><div class="settings-row-text"><span>Auto Sync Episode Data</span><span class="settings-label">Every</span></div><select class="form-input" id="sync-interval" style="width:auto;min-width:130px;"><option value="1">1 hour</option><option value="3">3 hours</option><option value="6" selected>6 hours</option><option value="12">12 hours</option><option value="24">24 hours</option></select></label></div><div class="settings-section"><div class="settings-section-title">Defaults</div><div class="form-group"><label for="default-tz">Default Time Zone</label><div class="timezone-select-wrapper"><select id="default-tz" class="form-input">${tzOptions}</select></div></div><div class="form-group"><label for="default-lead">Default Post Lead Time</label><select id="default-lead" class="form-input"><option value="0" selected>At air time</option><option value="5">5 minutes before</option><option value="15">15 minutes before</option><option value="30">30 minutes before</option><option value="60">1 hour before</option><option value="120">2 hours before</option></select></div><div class="form-group"><label for="default-flair">Default Post Flair</label><select id="default-flair" class="form-input"><option value="">None</option></select></div></div><div class="settings-section"><div class="settings-section-title">Notifications</div><label class="settings-row"><div class="settings-row-text"><span>Failed posts</span></div><input type="checkbox" id="notify-failed" checked /></label><label class="settings-row"><div class="settings-row-text"><span>Episode schedule changes</span></div><input type="checkbox" id="notify-schedule" checked /></label><label class="settings-row"><div class="settings-row-text"><span>Provider outages</span></div><input type="checkbox" id="notify-outage" /></label></div><div class="settings-section"><div class="settings-section-title">Maintenance</div><div style="display:flex;gap:10px;"><button class="btn" id="btn-sync-all" style="flex:1;">Sync All Shows</button><button class="btn" id="btn-refresh-cache" style="flex:1;">Refresh Cache</button></div></div><div class="settings-section danger"><div class="settings-section-title">Danger Zone</div>${deleteTestPostsHtml}</div><button class="btn btn-primary" id="save-general" style="margin-top:20px;width:100%;">Save Settings</button></div>`
    const btn =
      this.container.querySelector<HTMLButtonElement>('#save-general')!
    btn.addEventListener('click', async () => {
      const schedulingToggle = this.container.querySelector(
        '#scheduling-toggle',
      ) as HTMLInputElement | null
      const syncInterval = this.container.querySelector(
        '#sync-interval',
      ) as HTMLSelectElement | null
      const leadSelect = this.container.querySelector(
        '#default-lead',
      ) as HTMLSelectElement | null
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
            defaultPostLeadTimeMinutes: Number(leadSelect?.value ?? 0),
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
        const el = this.container.querySelector(id) as HTMLSelectElement | null
        if (el && value !== undefined && value !== null)
          el.value = String(value)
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

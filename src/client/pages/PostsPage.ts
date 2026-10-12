import {confirmDialog, showAppToast} from '../components/ConfirmDialog.ts'
import {openEpisodeActionsSheet} from '../components/EpisodeActionsSheet.ts'
import {useApiClient} from '../hooks/useApiClient.ts'
import {navigateToRedditPost} from '../utils/navigation.ts'

export class PostsPage {
  private container: HTMLElement
  private apiClient = useApiClient()

  constructor(container: HTMLElement) {
    this.container = container
    this.render()
  }

  private render(): void {
    this.container.innerHTML = `
      <div class="page-inner">
        <div class="page-header">
          <h2>Posts</h2>
          <p class="page-subtitle">All discussion posts made by the bot, grouped by subreddit</p>
        </div>
        <div id="posts-stats" style="margin-bottom:12px;"></div>
        <div id="posts-filters" style="display:flex;gap:8px;margin-bottom:12px;flex-wrap:wrap;"></div>
        <div id="posts-list"></div>
      </div>
    `
    void this.load()
  }

  private async load(): Promise<void> {
    const listEl = this.container.querySelector('#posts-list') as HTMLElement
    const statsEl = this.container.querySelector('#posts-stats') as HTMLElement
    const filtersEl = this.container.querySelector(
      '#posts-filters',
    ) as HTMLElement
    listEl.innerHTML =
      '<p style="color:var(--text-secondary);font-size:13px;">Scanning Reddit...</p>'

    const data = await this.apiClient.managePosts()
    if (!data) {
      listEl.innerHTML =
        '<p style="color:var(--danger);font-size:13px;">Failed to load posts.</p>'
      return
    }

    const {posts, stats} = data

    // Stats summary
    statsEl.innerHTML = `
      <div style="display:flex;gap:16px;flex-wrap:wrap;">
        <span style="font-size:13px;"><strong>${stats.total}</strong> total</span>
        <span style="font-size:13px;color:var(--success);"><strong>${stats.linked}</strong> tracked</span>
        <span style="font-size:13px;color:var(--danger);"><strong>${stats.orphaned}</strong> orphaned</span>
      </div>
    `

    // Filter buttons
    const filterState = {filter: 'all' as 'all' | 'linked' | 'orphan'}
    filtersEl.innerHTML = `
      <button class="btn btn-sm btn-active" data-filter="all">All (${stats.total})</button>
      <button class="btn btn-sm" data-filter="linked" style="color:var(--success);">Tracked (${stats.linked})</button>
      <button class="btn btn-sm" data-filter="orphan" style="color:var(--danger);">Orphaned (${stats.orphaned})</button>
    `
    filtersEl.querySelectorAll('button').forEach(btn => {
      btn.addEventListener('click', () => {
        filterState.filter = (btn as HTMLElement).dataset
          .filter as typeof filterState.filter
        filtersEl.querySelectorAll('button').forEach(b => {
          b.classList.remove('btn-active')
        })
        btn.classList.add('btn-active')
        this.renderList(listEl, posts, filterState.filter)
      })
    })

    this.renderList(listEl, posts, 'all')
  }

  private renderList(
    listEl: HTMLElement,
    posts: Array<{
      redditPostId: string
      title: string
      subreddit: string
      author: string
      score: number
      numComments: number
      created: number
      removedByModerator: boolean
      removedByReddit: boolean
      storageStatus: 'linked' | 'orphan'
      showTitle: string
      isHub: boolean
    }>,
    filter: 'all' | 'linked' | 'orphan',
  ): void {
    const filtered =
      filter === 'all' ? posts : posts.filter(p => p.storageStatus === filter)
    if (filtered.length === 0) {
      listEl.innerHTML = `<p style="color:var(--text-secondary);font-size:13px;text-align:center;padding:24px 0;">No ${filter === 'all' ? '' : `${filter} `}posts found.</p>`
      return
    }

    // Group by subreddit, then by show within each
    const bySub = new Map<string, Map<string, typeof filtered>>()
    for (const p of filtered) {
      const sub = p.subreddit
      if (!bySub.has(sub)) bySub.set(sub, new Map())
      const byShow = bySub.get(sub)!
      const show = p.showTitle || 'Unknown Show'
      if (!byShow.has(show)) byShow.set(show, [])
      byShow.get(show)!.push(p)
    }

    let html = ''
    for (const [subreddit, shows] of bySub) {
      const subPostCount = [...shows.values()].reduce(
        (n, arr) => n + arr.length,
        0,
      )
      html += `<div class="posts-sub-section" style="margin-bottom:24px;">
        <div style="display:flex;align-items:center;gap:10px;margin-bottom:12px;padding-bottom:8px;border-bottom:2px solid var(--border);">
          <h3 style="font-size:16px;font-weight:700;margin:0;color:var(--text);">r/${this.esc(subreddit)}</h3>
          <span style="font-size:11px;color:var(--text-secondary);background:var(--bg-elevated);padding:3px 10px;border-radius:10px;">${subPostCount} post${subPostCount > 1 ? 's' : ''}</span>
        </div>
      `
      for (const [show, showPosts] of shows) {
        html += `<div class="posts-show-section" style="margin-bottom:12px;background:var(--bg);border:1px solid var(--border);border-radius:8px;overflow:hidden;">
          <div style="display:flex;align-items:center;justify-content:space-between;padding:10px 14px;border-bottom:1px solid var(--border);background:var(--bg-elevated);">
            <h4 style="font-size:14px;font-weight:600;margin:0;color:var(--text);">${this.esc(show)}</h4>
            <span style="font-size:11px;color:var(--text-secondary);background:var(--bg);padding:2px 8px;border-radius:10px;">${showPosts.length} post${showPosts.length > 1 ? 's' : ''}</span>
          </div>
          <div style="display:flex;flex-direction:column;gap:4px;padding:6px;">
        `
        for (const p of showPosts) {
          const dateStr =
            p.created > 0
              ? new Date(p.created * 1000).toLocaleDateString('en-US', {
                  month: 'short',
                  day: 'numeric',
                  year: 'numeric',
                })
              : ''
          const timeAgo = p.created > 0 ? this.timeAgo(p.created * 1000) : ''
          const statusBadge =
            p.storageStatus === 'orphan'
              ? '<span style="background:rgba(239,68,68,0.12);color:var(--danger);font-size:10px;font-weight:600;padding:2px 6px;border-radius:8px;">Orphaned</span>'
              : p.isHub
                ? '<span style="background:rgba(59,130,246,0.12);color:var(--primary);font-size:10px;font-weight:600;padding:2px 6px;border-radius:8px;">Hub</span>'
                : '<span style="background:rgba(34,197,94,0.12);color:var(--success);font-size:10px;font-weight:600;padding:2px 6px;border-radius:8px;">Tracked</span>'
          const removeBadge = p.removedByModerator
            ? '<span style="background:rgba(239,68,68,0.08);color:var(--danger);font-size:10px;padding:1px 5px;border-radius:6px;">Removed by mod</span>'
            : p.removedByReddit
              ? '<span style="background:rgba(234,179,8,0.1);color:var(--warning);font-size:10px;padding:1px 5px;border-radius:6px;">Removed</span>'
              : ''
          const scoreColor =
            p.score > 0
              ? 'var(--success)'
              : p.score < 0
                ? 'var(--danger)'
                : 'var(--text-secondary)'
          const isRemoved = p.removedByModerator || p.removedByReddit
          const redditUrl = `https://www.reddit.com/comments/${p.redditPostId.replace('t3_', '')}`
          html += `<div class="post-card" style="${isRemoved ? 'opacity:0.7;' : ''}background:var(--card-bg, var(--bg-elevated));border:1px solid var(--border);border-radius:8px;padding:10px 14px;display:flex;align-items:center;gap:12px;min-width:0;">
            <a href="${redditUrl}" target="_blank" rel="noopener" style="font-size:13px;font-weight:500;color:var(--text);text-decoration:none;flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;" onmouseover="this.style.color='var(--primary)'" onmouseout="this.style.color='var(--text)'" title="${this.esc(p.title)}">${this.esc(p.title)}</a>
            <div style="display:flex;align-items:center;gap:6px;flex-shrink:0;">
              ${statusBadge}
              ${removeBadge}
            </div>
            <div style="display:flex;align-items:center;gap:8px;font-size:11px;color:var(--text-secondary);flex-shrink:0;white-space:nowrap;">
              ${dateStr ? `<span title="${dateStr}">${timeAgo}</span>` : ''}
              <span style="color:${scoreColor};display:flex;align-items:center;gap:2px;">
                <svg width="10" height="10" viewBox="0 0 24 24" fill="currentColor"><path d="M12 4l-8 8h5v8h6v-8h5z"/></svg>
                ${p.score}
              </span>
              <span style="display:flex;align-items:center;gap:2px;">
                <svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/></svg>
                ${p.numComments}
              </span>
            </div>
            <button class="ep-grid-menu-btn manage-menu-btn" data-reddit-id="${p.redditPostId}" data-title="${this.esc(p.title)}" data-storage-status="${p.storageStatus}" data-is-hub="${p.isHub ? '1' : '0'}" title="Actions">⋮</button>
          </div>
        `
        }
        html += '</div></div></div>'
      }
      html += '</div>'
    }
    listEl.innerHTML = html

    // ⋮ menu handlers
    listEl.querySelectorAll<HTMLElement>('.manage-menu-btn').forEach(btn => {
      btn.addEventListener('click', e => {
        e.stopPropagation()
        const redditId = btn.dataset.redditId ?? ''
        const title = btn.dataset.title ?? ''
        openEpisodeActionsSheet({
          episodeLabel: title,
          hasPost: true,
          onView: () => navigateToRedditPost(redditId),
          onDelete: () => this.confirmDeletePost(redditId, title, btn),
        })
      })
    })
  }

  private confirmDeletePost(
    redditId: string,
    title: string,
    btn: HTMLElement,
  ): void {
    void confirmDialog({
      title: 'Delete from Reddit?',
      message: `Delete this Reddit post?\n\n"${title}"\n\nThis action cannot be undone.`,
      confirmLabel: 'Delete',
      danger: true,
    }).then(async ok => {
      if (!ok) return
      const deleted = await this.apiClient.deleteRedditPost(redditId)
      if (deleted) {
        btn.closest('.post-card')?.remove()
        showAppToast('Post deleted from Reddit.')
      } else {
        showAppToast(
          'Delete failed — post may have been removed by a mod already.',
        )
      }
    })
  }

  private esc(text: string): string {
    const d = document.createElement('div')
    d.textContent = text
    return d.innerHTML
  }

  private timeAgo(ms: number): string {
    const diff = Date.now() - ms
    const mins = Math.floor(diff / 60_000)
    if (mins < 1) return 'just now'
    if (mins < 60) return `${mins}m ago`
    const hours = Math.floor(mins / 60)
    if (hours < 24) return `${hours}h ago`
    const days = Math.floor(hours / 24)
    if (days < 30) return `${days}d ago`
    const months = Math.floor(days / 30)
    return `${months}mo ago`
  }
}

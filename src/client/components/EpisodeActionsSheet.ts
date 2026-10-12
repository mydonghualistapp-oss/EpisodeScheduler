/**
 * Bottom-sheet action menu for an episode row (View Post / Edit / Delete).
 * Replaces a floating/anchored popover with a full-width sheet that slides
 * up from the bottom — easier to tap on mobile, and never overlaps or gets
 * clipped by neighboring rows the way an absolutely-positioned popover can.
 *
 * Usage (wherever the "⋮" menu button is wired, e.g. ShowDetailPage.renderGrid):
 *
 *   import {openEpisodeActionsSheet} from '../components/EpisodeActionsSheet.ts'
 *
 *   menuBtn.addEventListener('click', () => {
 *     openEpisodeActionsSheet({
 *       episodeLabel: `Episode ${ep.episodeNumber}`,
 *       hasPost: !!ep.redditPostId,
 *       onView: () => navigateToRedditPost(cleanId),
 *       onEdit: () => { ...existing edit prompt/flow... },
 *       onDelete: () => { ...existing delete confirm/flow... },
 *     })
 *   })
 */

export interface EpisodeActionsSheetOptions {
  /** Shown as the sheet's header, e.g. "Episode 5". */
  episodeLabel: string
  /** Whether this episode has a live Reddit post (controls whether View/Edit/Delete show at all). */
  hasPost: boolean
  /**
   * Whether the posted-post editor should be offered. The Edit action is only
   * shown when the ScheduledPost is in "posted" status (it needs a live Reddit
   * post to edit). Defaults to `hasPost` for backward compatibility.
   */
  canEdit?: boolean
  /** ScheduledPost status for the episode. When it's pending/scheduled/
   *  retrying/failed and there's no live thread, a "Post Now" action appears. */
  postStatus?: string
  onView?: () => void
  onEdit?: () => void
  /** Immediately publish the thread, bypassing the scheduled time. */
  onPostNow?: () => void
  /** Re-post an episode whose Reddit post was deleted. */
  onRepost?: () => void
  onDelete?: () => void
}

const ICONS = {
  view: `<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2 2V8a2 2 0 0 1 2-2h6"/><polyline points="15 3 21 3 21 9"/><line x1="10" y1="14" x2="21" y2="3"/></svg>`,
  edit: `<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7"/><path d="M18.5 2.5a2.121 2.121 0 0 1 3 3L12 15l-4 1 1-4Z"/></svg>`,
  postNow: `<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><line x1="22" y1="2" x2="11" y2="13"/><polygon points="22 2 15 22 11 13 2 9 22 2"/></svg>`,
  repost: `<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="23 4 23 10 17 10"/><path d="M20.49 15a9 9 0 1 1-2.12-9.36L23 10"/></svg>`,
  delete: `<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="3 6 5 6 21 6"/><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/><line x1="10" y1="11" x2="10" y2="17"/><line x1="14" y1="11" x2="14" y2="17"/></svg>`,
}

/** Prevents two sheets from ever being open at once (e.g. rapid double-tap on the menu button). */
let activeSheet: HTMLElement | null = null

export function openEpisodeActionsSheet(
  opts: EpisodeActionsSheetOptions,
): void {
  if (activeSheet) closeSheet(activeSheet, () => {})

  const overlay = document.createElement('div')
  overlay.className = 'ep-actions-sheet-overlay'

  const items: string[] = []
  // "Post Now" — only for posts that haven't been published yet.
  if (
    !opts.hasPost &&
    opts.onPostNow &&
    ['pending', 'scheduled', 'retrying', 'failed'].includes(
      opts.postStatus ?? '',
    )
  ) {
    items.push(
      `<button class="ep-actions-item ep-actions-postnow" data-action="postnow">${ICONS.postNow}<span>Post Now</span></button>`,
    )
  }
  if (opts.hasPost && opts.onView) {
    items.push(
      `<button class="ep-actions-item" data-action="view">${ICONS.view}<span>View Post</span></button>`,
    )
  }
  if (opts.hasPost && opts.onEdit && (opts.canEdit ?? opts.hasPost)) {
    items.push(
      `<button class="ep-actions-item" data-action="edit">${ICONS.edit}<span>Edit</span></button>`,
    )
  } // Only show Re-post when the Reddit post was deleted or failed — not on healthy posted threads
  if (
    opts.onRepost &&
    ['cancelled', 'failed'].includes(opts.postStatus ?? '')
  ) {
    items.push(
      `<button class="ep-actions-item" data-action="repost">${ICONS.repost}<span>Re-post</span></button>`,
    )
  }
  if (opts.hasPost && opts.onDelete) {
    items.push(
      `<button class="ep-actions-item ep-actions-delete" data-action="delete">${ICONS.delete}<span>Delete</span></button>`,
    )
  }

  // When there's no live thread yet, explain why only "Post Now" is available
  // (a scheduled/pending post has no Reddit thread to view/edit/delete yet).
  const statusLine = opts.hasPost
    ? ''
    : `<div class="ep-actions-sheet-sub">${
        ['pending', 'scheduled', 'retrying', 'failed'].includes(
          opts.postStatus ?? '',
        )
          ? `Not posted yet · ${opts.postStatus}`
          : 'No post yet'
      }</div>`

  overlay.innerHTML = `
    <div class="ep-actions-sheet" role="dialog" aria-modal="true" aria-label="${escapeHtml(opts.episodeLabel)} actions">
      <div class="ep-actions-sheet-handle"></div>
      <div class="ep-actions-sheet-title">${escapeHtml(opts.episodeLabel)}</div>
      ${statusLine}
      ${items.join('')}
      <button class="ep-actions-item ep-actions-cancel" data-action="cancel">Cancel</button>
    </div>
  `

  document.documentElement.appendChild(overlay)
  activeSheet = overlay

  const close = () =>
    closeSheet(overlay, () => {
      activeSheet = null
    })

  // Tap backdrop to dismiss (but not the sheet itself)
  overlay.addEventListener('mousedown', e => {
    if (e.target === overlay) close()
  })

  // Escape key to dismiss
  const onKey = (e: KeyboardEvent) => {
    if (e.key === 'Escape') {
      close()
      document.removeEventListener('keydown', onKey)
    }
  }
  document.addEventListener('keydown', onKey)

  // Wire action buttons
  overlay
    .querySelectorAll<HTMLButtonElement>('.ep-actions-item')
    .forEach(btn => {
      btn.addEventListener('click', () => {
        const action = btn.dataset.action
        close()
        // Defer callback slightly so the sheet's close animation isn't
        // interrupted by whatever the callback does (e.g. opening a prompt/confirm).
        setTimeout(() => {
          if (action === 'view') opts.onView?.()
          else if (action === 'edit') opts.onEdit?.()
          else if (action === 'postnow') opts.onPostNow?.()
          else if (action === 'repost') opts.onRepost?.()
          else if (action === 'delete') opts.onDelete?.()
        }, 180)
      })
    })
}

function closeSheet(overlay: HTMLElement, onDone: () => void): void {
  const sheet = overlay.querySelector('.ep-actions-sheet') as HTMLElement | null
  overlay.style.animation = 'sheetFadeIn 0.15s ease reverse'
  if (sheet) sheet.style.animation = 'sheetSlideUp 0.18s ease reverse'
  setTimeout(() => {
    overlay.remove()
    onDone()
  }, 170)
}

function escapeHtml(text: string): string {
  const div = document.createElement('div')
  div.textContent = text
  return div.innerHTML
}

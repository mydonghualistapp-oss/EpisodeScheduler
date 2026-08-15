/**
 * In-page replacements for window.confirm() / window.alert().
 *
 * Devvit webviews run in sandboxed iframes WITHOUT the `allow-modals` flag, so
 * native confirm()/alert() are silently blocked (confirm() always returns
 * false and alert() does nothing). Every confirmation in the app must therefore
 * render an in-page overlay — same approach as TrackConfigDialog,
 * EditPostDialog, and the Untrack dialog.
 */

export interface ConfirmDialogOptions {
  /** Dialog heading, e.g. "Delete discussion thread?". */
  title: string
  /** Body text — newlines (\n) render as line breaks (like native confirm). */
  message: string
  /** Confirm button label. Defaults to "Confirm". */
  confirmLabel?: string
  /** Cancel button label. Defaults to "Cancel". */
  cancelLabel?: string
  /** Renders the confirm button with the danger (red) style. */
  danger?: boolean
}

/** Ask the user to confirm an action. Resolves `true` only on explicit confirm. */
export function confirmDialog(options: ConfirmDialogOptions): Promise<boolean> {
  return new Promise<boolean>(resolve => {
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

    const confirmClass = options.danger ? 'btn btn-danger' : 'btn btn-primary'
    overlay.innerHTML = `
      <div class="track-dialog" style="max-width:420px;" role="dialog" aria-modal="true" aria-label="${escapeHtml(options.title)}">
        <div class="track-dialog-header">
          <h3>${escapeHtml(options.title)}</h3>
        </div>
        <div class="track-dialog-body">
          <p style="color:var(--text-secondary);font-size:14px;line-height:1.6;margin:0;white-space:pre-line;">${escapeHtml(options.message)}</p>
          <div class="track-dialog-footer" style="border-top:none;padding:0;gap:8px;margin-top:20px;">
            <button class="btn" id="confirm-dialog-cancel" type="button">${escapeHtml(options.cancelLabel ?? 'Cancel')}</button>
            <button class="${confirmClass}" id="confirm-dialog-ok" type="button">${escapeHtml(options.confirmLabel ?? 'Confirm')}</button>
          </div>
        </div>
      </div>
    `
    document.documentElement.appendChild(overlay)
    document.body.style.overflow = 'hidden'

    function done(value: boolean): void {
      overlay.remove()
      document.removeEventListener('keydown', onKey)
      document.body.style.overflow = ''
      // biome-ignore lint/nursery/noFloatingPromises: resolve() settles this promise — not a floating promise
      resolve(value)
    }

    function onKey(e: KeyboardEvent): void {
      if (e.key === 'Escape') done(false)
    }
    document.addEventListener('keydown', onKey)
    overlay.addEventListener('mousedown', e => {
      if (e.target === overlay) done(false)
    })
    overlay
      .querySelector('#confirm-dialog-cancel')
      ?.addEventListener('click', () => done(false))
    overlay
      .querySelector('#confirm-dialog-ok')
      ?.addEventListener('click', () => done(true))
  })
}

/** Show a transient toast in the app's toast container (replaces window.alert()). */
export function showAppToast(text: string): void {
  const toast = document.getElementById('toast-container')
  if (!toast) return
  const el = document.createElement('div')
  el.className = 'toast'
  el.textContent = text
  toast.appendChild(el)
  setTimeout(() => el.remove(), 2500)
}

function escapeHtml(text: string): string {
  const div = document.createElement('div')
  div.textContent = text
  return div.innerHTML
}

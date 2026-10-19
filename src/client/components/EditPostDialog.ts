/**
 * Edit Discussion Post dialog.
 *
 * Opens from the episode action sheet for POSTED episodes, or from the show's
 * Discussion Hub menu, and replaces the old `prompt()`-based editing
 * experience. It:
 *   1. Fetches the CURRENT Reddit post title/body from the server
 *      (ScheduledPost does NOT persist the body, and the Reddit post may have
 *      been manually edited since it was published — the live Reddit post is
 *      always the source of truth, never a regenerated DiscussionFormatter body).
 *   2. Lets the moderator edit the body. The title is shown read-only
 *      (Reddit does not allow renaming an already-published post).
 *   3. Provides a lightweight Markdown preview (no external dependency).
 *   4. Saves through the existing schedule/edit endpoint, which updates the
 *      existing Reddit post in place.
 *
 * On failure the dialog stays open, the moderator's content is preserved, and a
 * useful error is shown. On success a toast is displayed and onSaved() is called
 * so the episode view can refresh.
 */
import type {ApiClient} from '../services/apiClient.ts'
import {fileToDataUrl} from '../utils/imageUpload.ts'
import {showAppToast} from './ConfirmDialog.ts'

export interface EditPostDialogOptions {
  /** Header label shown under the dialog title, e.g. "Episode 5" or "Discussion Hub". */
  label: string
  apiClient: ApiClient
  /** ScheduledPost ID — used by the default load/save when editing an episode post. */
  postId?: string
  /** Overrides the default content loader (e.g. the Discussion Hub, which is
   *  not a ScheduledPost and is loaded by trackedId instead). */
  loadContent?: () => Promise<{title: string; body: string} | null>
  /** Overrides the default content saver (e.g. the Discussion Hub flow). */
  saveContent?: (
    body: string,
    imageUrl?: string,
    imageData?: string,
  ) => Promise<{success: boolean; error?: string}>
  /** Dialog title / aria-label. Defaults to "Edit Discussion Post". */
  dialogTitle?: string
  /** Called after a successful save so the caller can refresh its view. */
  onSaved: () => void
}

export class EditPostDialog {
  /** Prevent double-open from fast clicks or duplicate handlers. */
  private static isOpen = false

  private overlay: HTMLElement | null = null
  private episodeLabel: string
  private apiClient: ApiClient
  private postId?: string
  private loadContent: () => Promise<{title: string; body: string} | null>
  private saveContent: (
    body: string,
    imageUrl?: string,
    imageData?: string,
  ) => Promise<{success: boolean; error?: string}>
  private onSaved: () => void
  private dialogTitle: string

  constructor(options: EditPostDialogOptions) {
    this.episodeLabel = options.label
    this.apiClient = options.apiClient
    this.postId = options.postId
    this.loadContent =
      options.loadContent ??
      (() => this.apiClient.getPostContent(this.postId ?? ''))
    this.saveContent =
      options.saveContent ??
      ((body: string, imageUrl?: string, imageData?: string) =>
        this.apiClient.editPost(this.postId ?? '', body, imageUrl, imageData))
    this.onSaved = options.onSaved
    this.dialogTitle = options.dialogTitle ?? 'Edit Discussion Post'
  }

  open(): void {
    if (EditPostDialog.isOpen) {
      console.warn(
        '[EditPostDialog] Another dialog is already open — ignoring duplicate open() call',
      )
      return
    }
    EditPostDialog.isOpen = true

    document.body.style.overflow = 'hidden'

    this.overlay = document.createElement('div')
    this.overlay.className = 'track-dialog-overlay edit-post-overlay'
    this.overlay.innerHTML = `
      <div class="track-dialog edit-post-dialog" role="dialog" aria-modal="true" aria-label="${this.dialogTitle}">
        <div class="track-dialog-header">
          <div class="edit-post-heading">
            <h3>${this.dialogTitle}</h3>
            <p class="edit-post-subtitle">${this.escapeHtml(this.episodeLabel)}</p>
          </div>
          <button class="track-dialog-close" id="edit-post-close" title="Cancel" type="button">&times;</button>
        </div>
        <div class="track-dialog-body edit-post-loading">
          <div class="loading-spinner"></div>
          <p>Loading current Reddit post...</p>
        </div>
      </div>
    `
    document.documentElement.appendChild(this.overlay)

    this.overlay
      .querySelector('#edit-post-close')
      ?.addEventListener('click', () => this.close())
    document.addEventListener('keydown', this.onKeydown)
    this.overlay.addEventListener('mousedown', e => {
      if (e.target === this.overlay) this.close()
    })

    this.load().catch(err => {
      console.error('[EditPostDialog] Failed to load post content:', err)
      this.renderLoadError(err instanceof Error ? err.message : String(err))
    })
  }

  /** Fetch the current Reddit post content and render the editor. */
  private async load(): Promise<void> {
    const content = await this.loadContent()
    if (!content) {
      throw new Error(
        'Could not load the current Reddit post. It may have been deleted.',
      )
    }
    this.renderEditor(content.title, content.body)
  }

  private renderEditor(title: string, body: string): void {
    if (!this.overlay) return
    this.overlay.querySelector('.track-dialog-body')?.remove()
    const dialog = this.overlay.querySelector(
      '.track-dialog',
    ) as HTMLElement | null
    if (!dialog) return

    const bodySection = document.createElement('div')
    bodySection.className = 'track-dialog-body'
    bodySection.innerHTML = `
      <div class="form-group">
        <label class="track-dialog-label">Title</label>
        <div class="edit-post-title-display">${this.escapeHtml(title)}</div>
        <span class="track-dialog-hint">Post titles cannot be changed after publishing — shown read-only.</span>
      </div>
      <div class="form-group">
        <label for="edit-post-body" class="track-dialog-label">Post Body</label>
        <textarea id="edit-post-body" class="form-input edit-post-body-input" rows="12" spellcheck="false">${this.escapeHtml(body)}</textarea>
        <span class="track-dialog-hint">Reddit Markdown is preserved exactly — line breaks, links and formatting are submitted as-is.</span>
      </div>
      ${
        this.postId
          ? `<div class="form-group">
        <label for="edit-post-image-file" class="track-dialog-label">Add a picture (optional)</label>
        <input type="file" id="edit-post-image-file" accept="image/*" class="form-input edit-post-image-file" />
        <div class="edit-post-image-picked" id="edit-post-image-picked" hidden>
          <span id="edit-post-image-name"></span>
          <button type="button" class="btn btn-sm" id="edit-post-image-remove">Remove</button>
        </div>
        <input type="url" id="edit-post-image" class="form-input" placeholder="…or paste an image URL" style="margin-top:6px;" />
        <span class="track-dialog-hint">Upload an image from your device (JPEG, PNG, WEBP or GIF) or paste a URL — it is uploaded to Reddit and embedded below the episode artwork. Leave both empty to keep the post's images unchanged.</span>
      </div>`
          : ''
      }
      <button class="btn" id="edit-post-preview-btn" type="button">Preview</button>
      <div class="edit-post-preview" id="edit-post-preview" hidden></div>
      <div class="edit-post-error" id="edit-post-error" hidden></div>
    `

    const footer = document.createElement('div')
    footer.className = 'track-dialog-footer'
    footer.innerHTML = `
      <button class="btn" id="edit-post-cancel" type="button">Cancel</button>
      <button class="btn btn-primary" id="edit-post-save" type="button">Save Changes</button>
    `

    dialog.appendChild(bodySection)
    dialog.appendChild(footer)
    this.wireEditor()
  }

  private wireEditor(): void {
    if (!this.overlay) return
    const bodyInput = this.overlay.querySelector(
      '#edit-post-body',
    ) as HTMLTextAreaElement | null
    const previewBtn = this.overlay.querySelector(
      '#edit-post-preview-btn',
    ) as HTMLButtonElement | null
    const previewEl = this.overlay.querySelector(
      '#edit-post-preview',
    ) as HTMLElement | null
    const errorEl = this.overlay.querySelector(
      '#edit-post-error',
    ) as HTMLElement | null
    const saveBtn = this.overlay.querySelector(
      '#edit-post-save',
    ) as HTMLButtonElement | null
    const cancelBtn = this.overlay.querySelector(
      '#edit-post-cancel',
    ) as HTMLButtonElement | null
    const imageInput = this.overlay.querySelector(
      '#edit-post-image',
    ) as HTMLInputElement | null
    const imageFileInput = this.overlay.querySelector(
      '#edit-post-image-file',
    ) as HTMLInputElement | null
    const imagePickedEl = this.overlay.querySelector(
      '#edit-post-image-picked',
    ) as HTMLElement | null
    const imageNameEl = this.overlay.querySelector(
      '#edit-post-image-name',
    ) as HTMLElement | null
    const imageRemoveBtn = this.overlay.querySelector(
      '#edit-post-image-remove',
    ) as HTMLButtonElement | null
    /** Base64 data URL of a file the moderator picked this session. */
    let pendingImageData: string | undefined

    const showError = (message: string): void => {
      if (!errorEl) return
      errorEl.textContent = message
      errorEl.hidden = false
    }
    const hideError = (): void => {
      if (errorEl) errorEl.hidden = true
    }

    const clearPickedFile = (): void => {
      pendingImageData = undefined
      if (imageFileInput) imageFileInput.value = ''
      if (imagePickedEl) imagePickedEl.hidden = true
    }

    imageFileInput?.addEventListener('change', async () => {
      const file = imageFileInput.files?.[0]
      if (!file) return
      try {
        pendingImageData = await fileToDataUrl(file)
        if (imageNameEl) {
          const kb = Math.max(1, Math.round(file.size / 1024))
          imageNameEl.textContent = `Selected: ${file.name} (${kb} KB)`
        }
        if (imagePickedEl) imagePickedEl.hidden = false
        // A chosen file wins over a typed URL on save.
        if (imageInput) imageInput.value = ''
        hideError()
      } catch (err) {
        clearPickedFile()
        showError(err instanceof Error ? err.message : String(err))
      }
    })

    imageRemoveBtn?.addEventListener('click', () => clearPickedFile())

    imageInput?.addEventListener('input', () => {
      // Typing a URL replaces a picked file (they are mutually exclusive).
      if (imageInput.value.trim() && pendingImageData) clearPickedFile()
    })

    // Preview toggle — renders a lightweight, dependency-free Markdown preview.
    previewBtn?.addEventListener('click', () => {
      if (!previewEl) return
      if (previewEl.hidden) {
        previewEl.innerHTML = renderRedditMarkdown(bodyInput?.value ?? '')
        previewEl.hidden = false
        previewBtn.textContent = 'Hide Preview'
      } else {
        previewEl.hidden = true
        previewBtn.textContent = 'Preview'
      }
    })

    cancelBtn?.addEventListener('click', () => this.close())

    saveBtn?.addEventListener('click', async () => {
      if (!bodyInput) return
      const newBody = bodyInput.value

      if (!newBody.trim()) {
        showError('Post body cannot be empty.')
        bodyInput.focus()
        return
      }

      hideError()
      saveBtn.disabled = true
      saveBtn.textContent = 'Saving...'

      const result = await this.saveContent(
        newBody,
        imageInput?.value.trim() || undefined,
        pendingImageData,
      )
      if (result.success) {
        showAppToast('Post updated.')
        this.close()
        this.onSaved()
        return
      }

      saveBtn.disabled = false
      saveBtn.textContent = 'Save Changes'
      showError(result.error ?? 'Failed to save changes. Please try again.')
    })
  }

  private renderLoadError(message: string): void {
    if (!this.overlay) return
    const dialog = this.overlay.querySelector(
      '.track-dialog',
    ) as HTMLElement | null
    const loadingBody = this.overlay.querySelector(
      '.edit-post-loading',
    ) as HTMLElement | null
    if (!dialog) return

    const errorBody = document.createElement('div')
    errorBody.className = 'track-dialog-body'
    errorBody.innerHTML = `
      <div class="edit-post-error">${this.escapeHtml(message)}</div>
    `
    if (loadingBody) loadingBody.replaceWith(errorBody)
    else dialog.appendChild(errorBody)

    const footer = document.createElement('div')
    footer.className = 'track-dialog-footer'
    footer.innerHTML = `<button class="btn" id="edit-post-cancel" type="button">Cancel</button>`
    dialog.appendChild(footer)
    this.overlay
      .querySelector('#edit-post-cancel')
      ?.addEventListener('click', () => this.close())
  }

  private onKeydown = (e: KeyboardEvent): void => {
    if (e.key === 'Escape') this.close()
  }

  /** Clean up DOM without notifying anything. */
  private close(): void {
    document.removeEventListener('keydown', this.onKeydown)
    document.body.style.overflow = ''
    this.overlay?.remove()
    this.overlay = null
    EditPostDialog.isOpen = false
  }

  private escapeHtml(text: string): string {
    const div = document.createElement('div')
    div.textContent = text
    return div.innerHTML
  }
}

/**
 * Lightweight Reddit-Markdown preview renderer (no external dependency).
 * HTML is escaped FIRST so user content can never execute — the markdown
 * transforms then operate on escaped text only. Only http(s)/mailto links are
 * emitted; anything else degrades to a plain `#` href.
 */
export function renderRedditMarkdown(md: string): string {
  const escapeHtml = (text: string): string =>
    text
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')

  const inline = (text: string): string => {
    let s = text
    s = s.replace(/\[([^\]]+)\]\(([^)]+)\)/g, (_m, t: string, u: string) => {
      const url = u.replace(/&amp;/g, '&')
      const href = /^(https?:|mailto:)/i.test(url) ? url : '#'
      return `<a href="${href}" rel="noopener">${t}</a>`
    })
    s = s.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
    s = s.replace(/(^|[^*])\*([^*\n]+)\*/g, '$1<em>$2</em>')
    s = s.replace(/(^|[^_])_([^_\n]+)_/g, '$1<em>$2</em>')
    s = s.replace(/~~([^~]+)~~/g, '<del>$1</del>')
    s = s.replace(/`([^`]+)`/g, '<code>$1</code>')
    return s
  }

  const lines = md.split('\n')
  let html = ''
  let inList = false
  const closeList = (): void => {
    if (inList) {
      html += '</ul>'
      inList = false
    }
  }

  // Render a markdown pipe table (header row, separator row, data rows).
  const renderTable = (rows: string[]): string => {
    let out = '<table>'
    for (let r = 0; r < rows.length; r++) {
      const cells = (rows[r] ?? '')
        .trim()
        .replace(/^\||\|$/g, '')
        .split('|')
        .map(c => c.trim())
      // Skip "| --- | --- |" separator rows
      if (cells.length > 0 && cells.every(c => /^-+$/.test(c))) continue
      const tag = r === 0 ? 'th' : 'td'
      out += `<tr>${cells.map(c => `<${tag}>${inline(escapeHtml(c))}</${tag}>`).join('')}</tr>`
    }
    return `${out}</table>`
  }

  for (let i = 0; i < lines.length; i++) {
    const rawLine = lines[i] ?? ''
    const line = escapeHtml(rawLine)

    const heading = line.match(/^(#{1,6})\s+(.*)$/)
    if (heading) {
      closeList()
      const level = (heading[1] ?? '').length
      html += `<h${level}>${inline(heading[2] ?? '')}</h${level}>`
      continue
    }

    // Tables — consecutive lines starting with '|'
    if (line.trim().startsWith('|')) {
      closeList()
      const tableRows: string[] = []
      while (i < lines.length && (lines[i] ?? '').trim().startsWith('|')) {
        tableRows.push(lines[i] ?? '')
        i++
      }
      i-- // compensate for the for-loop increment
      html += renderTable(tableRows)
      continue
    }

    if (/^(-{3,}|\*{3,}|_{3,})$/.test(line.trim())) {
      closeList()
      html += '<hr/>'
      continue
    }

    if (line.startsWith('> ')) {
      closeList()
      html += `<blockquote>${inline(line.slice(2))}</blockquote>`
      continue
    }

    const listItem = line.match(/^\s*[-*]\s+(.*)$/)
    if (listItem) {
      if (!inList) {
        html += '<ul>'
        inList = true
      }
      html += `<li>${inline(listItem[1] ?? '')}</li>`
      continue
    }

    closeList()
    if (line.trim() === '') {
      html += '<div class="edit-post-preview-gap"></div>'
    } else {
      html += `<p>${inline(line)}</p>`
    }
  }
  closeList()

  return html
}

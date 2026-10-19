/**
 * Modal configuration dialog shown after clicking "+ Track".
 * Lets the moderator verify/override the schedule and configure the post:
 *   - Subreddit to post to
 *   - Airing schedule preview (from provider) with optional manual override
 *   - Title template (with live preview)
 *   - Post lead time (select dropdown)
 *   - Contest mode, post flair
 * Only after the moderator clicks Save is the show actually tracked.
 */
import type {
  ScheduleOverride,
  SearchShowsResult,
  UpcomingEpisodePreview,
} from '../../shared/api.ts'
import {detectSeasonFromTitle} from '../../shared/utils/seasonDetection.ts'
import {fileToDataUrl} from '../utils/imageUpload.ts'

export interface TrackConfig {
  subreddit: string
  titleTemplate: string
  /** Per-show body template override (empty string = use global default). */
  bodyTemplateOverride: string
  postLeadTimeMinutes: number
  /** Post flair template id applied to all episode threads + the hub. */
  flairTemplateId?: string
  /** Human-readable flair text (for display). */
  flairText?: string
  backfillAiredEpisodes: boolean
  /** Hide episode synopses behind `>!...!<` in posts and the hub. */
  spoilerSynopsis: boolean
  /** Extra picture URL embedded in every new thread (empty = none). */
  extraImageUrl: string
  /** File-picker upload (base64 data URL) — sent alongside; replaces the URL. */
  extraImageData?: string
  /** Optional season number shown in post titles (franchise season override). */
  titleSeason?: number | null
  /** Community Highlight slot (1-4) live episode threads are pinned to.
   *  null/undefined = use the global default (slot 1). */
  stickyPosition?: number | null
  /** Minutes after air time before the thread is unpinned. null/undefined =
   *  episode runtime + 15 min; 0 = never pin this show. */
  stickyDurationMinutes?: number | null
  scheduleOverride?: ScheduleOverride
}

const DEFAULT_TEMPLATE =
  '{title} | S{season}E{episode}{episodeTitle} | Episode Discussion'

export class TrackConfigDialog {
  /** Prevent double-open from fast clicks or duplicate handlers. */
  private static isOpen = false

  private overlay: HTMLElement | null = null
  private show: SearchShowsResult
  private season: number
  private titleSeason: number | null
  private onConfirm: (config: TrackConfig) => void
  private onCancel: () => void
  private subreddit: string | undefined
  private episode: UpcomingEpisodePreview | null
  /** Optional initial config for pre-filling (used by Edit Settings). */
  private initial?: Partial<TrackConfig>

  constructor(
    show: SearchShowsResult,
    season: number,
    onConfirm: (config: TrackConfig) => void,
    onCancel: () => void,
    subreddit?: string,
    episode?: UpcomingEpisodePreview,
    initial?: Partial<TrackConfig>,
  ) {
    this.show = show
    this.season = season
    // Prefer an explicit override (Edit Settings), otherwise auto-detect the
    // franchise season from the title (e.g. "Slay The Gods 2" → 2).
    this.titleSeason =
      initial?.titleSeason ?? detectSeasonFromTitle(this.show.title) ?? null
    this.onConfirm = onConfirm
    this.onCancel = onCancel
    this.subreddit = subreddit ?? undefined
    this.episode = episode ?? null
    this.initial = initial
  }

  /** Open the modal. Refuses if another instance is already visible. */
  open(): void {
    if (TrackConfigDialog.isOpen) {
      console.warn(
        '[TrackDialog] Another dialog is already open — ignoring duplicate open() call',
      )
      return
    }
    TrackConfigDialog.isOpen = true

    document.body.style.overflow = 'hidden'

    const defaultSubreddit =
      this.subreddit && this.subreddit.length > 0
        ? this.subreddit
        : this.show.title
            .replace(/[^a-zA-Z0-9]/g, '')
            .toLowerCase()
            .slice(0, 20)

    this.overlay = document.createElement('div')
    Object.assign(this.overlay.style, {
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
    const isEdit = !!this.initial
    this.overlay.innerHTML = this.renderDialogHtml(defaultSubreddit, isEdit)

    document.documentElement.appendChild(this.overlay)

    /** Base64 data URL of a file picked this session (wins over the URL field). */
    let pendingExtraImageData: string | undefined

    // Pre-fill form values when editing an existing tracked show
    if (this.initial) {
      const titleInput = this.overlay.querySelector(
        '#track-title-template',
      ) as HTMLInputElement | null
      if (titleInput && this.initial.titleTemplate)
        titleInput.value = this.initial.titleTemplate
      const leadInput = this.overlay.querySelector(
        '#track-lead-time',
      ) as HTMLInputElement | null
      if (leadInput && this.initial.postLeadTimeMinutes !== undefined)
        leadInput.value = String(this.initial.postLeadTimeMinutes)
      const backfillCheck = this.overlay.querySelector(
        '#track-backfill',
      ) as HTMLInputElement | null
      if (backfillCheck && this.initial.backfillAiredEpisodes !== undefined)
        backfillCheck.checked = this.initial.backfillAiredEpisodes
      const spoilerCheck = this.overlay.querySelector(
        '#track-spoiler',
      ) as HTMLInputElement | null
      if (spoilerCheck && this.initial.spoilerSynopsis !== undefined)
        spoilerCheck.checked = this.initial.spoilerSynopsis
      const extraImageInput = this.overlay.querySelector(
        '#track-extra-image',
      ) as HTMLInputElement | null
      if (extraImageInput && this.initial.extraImageUrl)
        extraImageInput.value = this.initial.extraImageUrl
      const bodyTextarea = this.overlay.querySelector(
        '#track-body-template',
      ) as HTMLTextAreaElement | null
      if (bodyTextarea && this.initial.bodyTemplateOverride)
        bodyTextarea.value = this.initial.bodyTemplateOverride
      const slotSelect = this.overlay.querySelector(
        '#track-sticky-slot',
      ) as HTMLSelectElement | null
      if (slotSelect && this.initial.stickyPosition != null)
        slotSelect.value = String(this.initial.stickyPosition)
      const durationInput = this.overlay.querySelector(
        '#track-sticky-duration',
      ) as HTMLInputElement | null
      if (durationInput && this.initial.stickyDurationMinutes != null)
        durationInput.value = String(this.initial.stickyDurationMinutes)
    }

    // Load the subreddit's link-flair templates into the flair select so the
    // moderator can pick one. Best-effort — failure just leaves "None".
    void (async () => {
      const flairSelect = this.overlay?.querySelector(
        '#track-flair',
      ) as HTMLSelectElement | null
      if (!flairSelect) return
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
            flairSelect.appendChild(opt)
          }
      } catch {
        // Non-fatal — "None" remains selected.
      }
      if (this.initial?.flairTemplateId)
        flairSelect.value = this.initial.flairTemplateId
    })()

    // Wire up the body template reset button
    const bodyResetBtn = this.overlay.querySelector(
      '#track-body-reset',
    ) as HTMLButtonElement | null
    bodyResetBtn?.addEventListener('click', async () => {
      const bodyTextarea = this.overlay?.querySelector(
        '#track-body-template',
      ) as HTMLTextAreaElement | null
      if (!bodyTextarea) return
      try {
        const rsp = await fetch('/api/v1/settings')
        const data = (await rsp.json()) as {
          success: boolean
          data?: {defaultBodyTemplate?: string}
        }
        if (data.success && data.data?.defaultBodyTemplate) {
          bodyTextarea.value = data.data.defaultBodyTemplate
        } else {
          bodyTextarea.value = ''
        }
      } catch {
        bodyTextarea.value = ''
      }
    })

    const titleInput = this.overlay.querySelector(
      '#track-title-template',
    ) as HTMLInputElement | null
    if (!titleInput) {
      console.error(
        '[TrackDialog] CRITICAL: #track-title-template NOT FOUND in DOM!',
      )
      return
    }
    const previewEl = this.overlay.querySelector(
      '#track-title-preview',
    ) as HTMLElement | null
    const seasonInput = this.overlay.querySelector(
      '#track-title-season',
    ) as HTMLInputElement | null
    const epNum = this.episode?.episodeNumber ?? 1
    const updatePreview = (): void => {
      const raw = seasonInput?.value.trim()
      const override = raw ? Math.max(1, Number(raw)) : null
      if (previewEl)
        previewEl.textContent = this.formatTitle(
          titleInput.value,
          epNum,
          override,
        )
    }
    titleInput.addEventListener('input', updatePreview)
    seasonInput?.addEventListener('input', updatePreview)

    // Wire up the lead time input to update the post go-live preview.
    const leadInput = this.overlay.querySelector(
      '#track-lead-time',
    ) as HTMLInputElement | null
    leadInput?.addEventListener('input', () => this.updatePostTimePreview())
    // Initialize the preview on first render
    this.updatePostTimePreview()

    // Override toggle
    const overrideCheck = this.overlay.querySelector(
      '#track-override',
    ) as HTMLInputElement | null
    const overrideFields = this.overlay.querySelector(
      '#track-override-fields',
    ) as HTMLElement | null
    overrideCheck?.addEventListener('change', () => {
      if (overrideFields) {
        overrideFields.style.display = overrideCheck.checked ? 'block' : 'none'
      }
    })

    const closeBtn = this.overlay.querySelector('#track-dialog-close')
    closeBtn?.addEventListener('click', () => this.cancel())
    this.overlay.addEventListener('mousedown', e => {
      if (e.target === this.overlay) this.cancel()
    })
    document.addEventListener('keydown', this.onKeydown)

    // ── Extra picture: file picker (upload from device) ──
    const extraFileInput = this.overlay.querySelector(
      '#track-extra-image-file',
    ) as HTMLInputElement | null
    const extraPickedEl = this.overlay.querySelector(
      '#track-extra-image-picked',
    ) as HTMLElement | null
    const extraNameEl = this.overlay.querySelector(
      '#track-extra-image-name',
    ) as HTMLElement | null
    const extraRemoveBtn = this.overlay.querySelector(
      '#track-extra-image-remove',
    ) as HTMLButtonElement | null
    const extraUrlInput = this.overlay.querySelector(
      '#track-extra-image',
    ) as HTMLInputElement | null
    const extraErrorEl = this.overlay.querySelector(
      '#track-extra-image-error',
    ) as HTMLElement | null
    const showExtraError = (message: string): void => {
      if (extraErrorEl) {
        extraErrorEl.textContent = message
        extraErrorEl.hidden = false
      }
    }
    const clearExtraFile = (): void => {
      pendingExtraImageData = undefined
      if (extraFileInput) extraFileInput.value = ''
      if (extraPickedEl) extraPickedEl.hidden = true
    }
    extraFileInput?.addEventListener('change', async () => {
      const file = extraFileInput.files?.[0]
      if (!file) return
      try {
        pendingExtraImageData = await fileToDataUrl(file)
        if (extraNameEl) {
          const kb = Math.max(1, Math.round(file.size / 1024))
          extraNameEl.textContent = `Selected: ${file.name} (${kb} KB)`
        }
        if (extraPickedEl) extraPickedEl.hidden = false
        // A chosen file wins over a typed URL.
        if (extraUrlInput) extraUrlInput.value = ''
        if (extraErrorEl) extraErrorEl.hidden = true
      } catch (err) {
        clearExtraFile()
        showExtraError(err instanceof Error ? err.message : String(err))
      }
    })
    extraRemoveBtn?.addEventListener('click', () => clearExtraFile())
    extraUrlInput?.addEventListener('input', () => {
      if (extraUrlInput.value.trim() && pendingExtraImageData) clearExtraFile()
    })

    this.overlay
      .querySelector('#track-dialog-cancel')
      ?.addEventListener('click', () => this.cancel())

    this.overlay
      .querySelector('#track-dialog-save')
      ?.addEventListener('click', async () => {
        const subredditRaw = (
          this.overlay!.querySelector('#track-subreddit') as HTMLInputElement
        ).value.trim()
        const subreddit = subredditRaw
          .replace(/^r\//i, '')
          .replace(/[^a-zA-Z0-9_]/g, '')
        if (!subreddit) {
          const input = this.overlay!.querySelector(
            '#track-subreddit',
          ) as HTMLInputElement
          input.style.borderColor = 'var(--error, #ff585b)'
          input.focus()
          return
        }

        const flairSelect = this.overlay!.querySelector(
          '#track-flair',
        ) as HTMLSelectElement
        const flairTemplateId = flairSelect.value || undefined
        const flairText = flairTemplateId
          ? (flairSelect.selectedOptions[0]?.textContent ?? undefined)
          : undefined

        const leadInput = this.overlay!.querySelector(
          '#track-lead-time',
        ) as HTMLInputElement
        const postLeadTimeMinutes = Number(leadInput.value) || 0

        const titleSeasonRaw = (
          this.overlay!.querySelector('#track-title-season') as HTMLInputElement
        ).value.trim()
        const titleSeason = titleSeasonRaw
          ? Math.max(1, Number(titleSeasonRaw))
          : null

        // Schedule override
        let scheduleOverride: ScheduleOverride | undefined
        if (overrideCheck?.checked) {
          const overrideDate = (
            this.overlay!.querySelector(
              '#track-override-date',
            ) as HTMLInputElement
          ).value
          const overrideTime = (
            this.overlay!.querySelector(
              '#track-override-time',
            ) as HTMLInputElement
          ).value
          if (overrideDate) {
            scheduleOverride = {
              airDate: overrideDate,
              airTime: overrideTime || undefined,
            }
          }
        }

        const bodyTemplateEl = this.overlay!.querySelector(
          '#track-body-template',
        ) as HTMLTextAreaElement | null
        const bodyTemplateOverride = bodyTemplateEl?.value.trim() ?? ''

        // Per-show Community Highlights overrides. Empty = use global default.
        const slotRaw = (
          this.overlay!.querySelector('#track-sticky-slot') as HTMLSelectElement
        ).value
        const stickyPosition = slotRaw ? Number(slotRaw) : null
        const durationRaw = (
          this.overlay!.querySelector(
            '#track-sticky-duration',
          ) as HTMLInputElement
        ).value.trim()
        const stickyDurationMinutes =
          durationRaw === '' ? null : Math.max(0, Number(durationRaw) || 0)

        const config: TrackConfig = {
          subreddit,
          titleTemplate: titleInput.value.trim() || DEFAULT_TEMPLATE,
          bodyTemplateOverride,
          extraImageUrl: (
            this.overlay!.querySelector(
              '#track-extra-image',
            ) as HTMLInputElement
          ).value.trim(),
          extraImageData: pendingExtraImageData,
          postLeadTimeMinutes,
          flairTemplateId,
          flairText,
          backfillAiredEpisodes: (
            this.overlay!.querySelector('#track-backfill') as HTMLInputElement
          ).checked,
          spoilerSynopsis: (
            this.overlay!.querySelector('#track-spoiler') as HTMLInputElement
          ).checked,
          titleSeason,
          stickyPosition,
          stickyDurationMinutes,
          scheduleOverride,
        }
        console.log(
          '[TrackDialog] Save clicked, config:',
          JSON.stringify({...config, extraImageData: undefined}, null, 2),
        )
        this.onConfirm(config)
        this.close()
      })
  }

  private onKeydown = (e: KeyboardEvent): void => {
    if (e.key === 'Escape') this.cancel()
  }

  /** Format a UTC ISO timestamp in a given timezone with short label. */
  private formatTimeInTz(utcIso: string, tz: string): string {
    try {
      const d = new Date(utcIso)
      const time = d.toLocaleTimeString('en-US', {
        timeZone: tz,
        hour: 'numeric',
        minute: '2-digit',
      })
      const offset = this.getTzOffset(tz)
      const label = this.getTzLabel(tz)
      return `${time} ${label} (UTC${offset})`
    } catch {
      return utcIso
    }
  }

  /** Short timezone label (e.g. "ET", "PT"). Falls back to IANA name. */
  private getTzLabel(tz: string): string {
    try {
      const d = new Date()
      const parts = new Intl.DateTimeFormat('en-US', {
        timeZone: tz,
        timeZoneName: 'short',
      })
        .formatToParts(d)
        .filter(p => p.type === 'timeZoneName')
      return parts[0]?.value ?? tz.split('/').pop() ?? ''
    } catch {
      return tz
    }
  }

  /** UTC offset string like "+03:00" or "-05:00". */
  private getTzOffset(tz: string): string {
    try {
      const now = new Date()
      const parts = new Intl.DateTimeFormat('en-US', {
        timeZone: tz,
        timeZoneName: 'longOffset',
      })
        .formatToParts(now)
        .filter(p => p.type === 'timeZoneName')
      const raw = parts[0]?.value ?? ''
      // raw is like "GMT+3" or "GMT-5" — normalize to "+03:00"
      const m = raw.match(/GMT([+-])(\d{1,2})(?::(\d{2}))?/)
      if (m) {
        const sign = m[1]!
        const h = (m[2] ?? '0').padStart(2, '0')
        const min = (m[3] ?? '00').padStart(2, '0')
        return `${sign}${h}:${min}`
      }
      return raw || '+0:00'
    } catch {
      return '+0:00'
    }
  }

  /** Build a human-readable air-time + post-time summary for the episode. */
  private buildAirTimeHtml(): string {
    if (!this.episode) return ''

    const ep = this.episode
    const userTz = Intl.DateTimeFormat().resolvedOptions().timeZone
    const showTz = ep.showTimezone

    // Determine the best air-time display.
    // If we have airDateTimeUtc, convert to both the show's timezone and
    // the user's local timezone. Otherwise fall back to the raw airTime string.
    let airTimeLines = ''
    if (ep.airDateTimeUtc) {
      // Air time in the show's broadcast timezone (when different from user)
      if (showTz && showTz !== userTz) {
        const showTime = this.formatTimeInTz(ep.airDateTimeUtc, showTz)
        airTimeLines += `<span class="track-dialog-episode-date" style="display:block;">Air time: ${showTime}</span>`
      }
      // Air time in the user's local timezone
      const localTime = this.formatTimeInTz(ep.airDateTimeUtc, userTz)
      airTimeLines += `<span class="track-dialog-episode-date" style="display:block;">Your time: ${localTime}</span>`
    } else if (ep.airTime) {
      // Fallback: raw airTime from provider (no timezone conversion possible)
      airTimeLines = `<span class="track-dialog-episode-date" style="display:block;">Air time: ${ep.airTime} (provider's local time)</span>`
    }

    // Determine the air time source label.
    // Prefer the explicit airTimeSource (set server-side based on whether
    // the time came from AnimeSchedule's weeklyAirSlot or the primary provider).
    const sourceLabel = ep.airTimeSource ?? this.show.source ?? 'provider'

    // Format the air date nicely (handle full ISO strings from SIMKL)
    const displayDate =
      ep.airDate.length > 10 ? ep.airDate.slice(0, 10) : ep.airDate

    // Post go-live preview
    const postTimeHtml = `<div id="track-post-time-preview" style="margin-top:8px;padding:8px 10px;background:var(--bg-elevated, rgba(255,255,255,0.05));border:1px solid var(--border, #333);border-radius:4px;font-size:12px;"></div>`

    return `
      <div class="track-dialog-section">
        <div class="track-dialog-section-title">Airing schedule</div>
        <div class="track-dialog-episode-preview">
          <span class="track-dialog-episode-label">Episode ${ep.episodeNumber}: ${this.escapeHtml(ep.title)}</span>
          ${airTimeLines}
          <span class="track-dialog-episode-source">${this.escapeHtml(sourceLabel)} · ${displayDate}</span>
        </div>
        ${postTimeHtml}
        <div class="track-dialog-checks" style="margin-bottom:0;margin-top:8px;">
          <label class="track-dialog-check">
            <input type="checkbox" id="track-override" />
            <span>Override schedule</span>
          </label>
        </div>
        <div id="track-override-fields" style="display:none;margin-top:10px;">
          <div style="display:flex;gap:8px;">
            <div class="form-group" style="flex:2;margin-bottom:0;">
              <label class="track-dialog-label" style="font-size:11px;">Date</label>
              <input type="date" id="track-override-date" class="form-input" value="${displayDate}" />
            </div>
            <div class="form-group" style="flex:1;margin-bottom:0;">
              <label class="track-dialog-label" style="font-size:11px;">Time</label>
              <input type="time" id="track-override-time" class="form-input" value="${ep.airTime ?? '10:00'}" />
            </div>
          </div>
        </div>
      </div>`
  }

  /** Compute and render the post go-live time preview. */
  private updatePostTimePreview(): void {
    const previewEl = this.overlay?.querySelector(
      '#track-post-time-preview',
    ) as HTMLElement | null
    if (!previewEl) return
    if (!this.episode?.airDateTimeUtc) {
      previewEl.style.display = 'none'
      return
    }
    const leadInput = this.overlay?.querySelector(
      '#track-lead-time',
    ) as HTMLInputElement | null
    const leadMinutes = Number(leadInput?.value ?? 0) || 0
    if (leadMinutes === 0) {
      previewEl.style.display = 'none'
      return
    }
    const userTz = Intl.DateTimeFormat().resolvedOptions().timeZone
    const airMs = new Date(this.episode.airDateTimeUtc).getTime()
    const postMs = airMs - leadMinutes * 60_000
    const postDate = new Date(postMs)
    const time = postDate.toLocaleTimeString('en-US', {
      timeZone: userTz,
      hour: 'numeric',
      minute: '2-digit',
    })
    const label = this.getTzLabel(userTz)
    const offset = this.getTzOffset(userTz)
    const absLead = Math.abs(leadMinutes)
    const h = Math.floor(absLead / 60)
    const m = absLead % 60
    const leadStr = h > 0 ? (m > 0 ? `${h}h ${m}m` : `${h}h`) : `${m}m`
    const when =
      leadMinutes > 0
        ? `${leadStr} before air time`
        : `${leadStr} after air time`
    previewEl.style.display = ''
    previewEl.textContent = `Post goes live at ${time} ${label} (UTC${offset}) — ${when}`
  }

  private renderDialogHtml(defaultSubreddit: string, isEdit = false): string {
    const displaySeason = this.titleSeason ?? this.season
    const seasonLabel =
      displaySeason > 1 ? `&mdash; Season ${displaySeason}` : ''

    const episodeHtml = this.buildAirTimeHtml()

    return `
      <div class="track-dialog" role="dialog" aria-modal="true" aria-label="Configure tracking for ${this.escapeHtml(this.show.title)}">
        <div class="track-dialog-header">
          <h3>Track: ${this.escapeHtml(this.show.title)} ${seasonLabel}</h3>
          <button id="track-dialog-close" class="track-dialog-close" title="Cancel" type="button">&times;</button>
        </div>
        <div class="track-dialog-body">
          <div class="track-dialog-section">
            <div class="track-dialog-section-title">Post content</div>
            <div class="form-group">
              <label for="track-subreddit" class="track-dialog-label">Subreddit</label>
              <input
                type="text"
                id="track-subreddit"
                class="form-input"
                value="r/${this.escapeHtml(defaultSubreddit)}"
                readonly
                aria-readonly="true"
                style="cursor:not-allowed;opacity:0.85;"
              />
              <span class="track-dialog-hint" style="margin-top:4px;display:block;">
                Discussion threads are always posted to the subreddit the app is
                installed in — this cannot be changed.
              </span>
            </div>
            <div class="form-group">
              <label for="track-title-template" class="track-dialog-label">Post title template</label>
              <input type="text" id="track-title-template" class="form-input" value="${this.escapeHtml(DEFAULT_TEMPLATE)}" />
              <span class="track-dialog-hint">Variables: <code>{title}</code> <code>{season}</code> <code>{episode}</code> <code>{episodeTitle}</code> <code>{year}</code> <code>{network}</code></span>
              <div class="form-group" style="margin-top:8px;">
                <label for="track-title-season" class="track-dialog-label">Season number shown in titles (optional)</label>
                <input type="number" id="track-title-season" class="form-input" value="${this.titleSeason ?? ''}" min="1" max="99" placeholder="default = real season" />
                <span class="track-dialog-hint">For sequel shows whose internal season is 1 but the franchise season is higher (e.g. set <code>2</code> so "Slay The Gods 2" renders <code>S2E&hellip;</code>).</span>
              </div>
              <div class="track-dialog-preview">
                <span class="track-dialog-preview-label">Preview:</span>
                <span id="track-title-preview">${this.escapeHtml(this.formatTitle(DEFAULT_TEMPLATE, this.episode?.episodeNumber ?? 1))}</span>
              </div>
            </div>
            <div class="form-group">
              <label for="track-body-template" class="track-dialog-label">Body template override</label>
              <textarea id="track-body-template" class="form-input" rows="5" placeholder="Leave empty to use the global default from Templates page." style="font-family:monospace;font-size:12px;resize:vertical;"></textarea>
              <span class="track-dialog-hint">Variables: <code>{title}</code> <code>{season}</code> <code>{episode}</code> <code>{episodeTitle}</code> <code>{year}</code> <code>{network}</code> <code>{airdate}</code> <code>{airtime}</code> <code>{heading}</code> <code>{synopsis}</code> <code>{watchLinks}</code> <code>{hubLink}</code> <code>{previousLink}</code></span>
              <div style="margin-top:6px;">
                <button type="button" class="btn btn-sm" id="track-body-reset" style="font-size:11px;">Reset to global default</button>
              </div>
            </div>
            <div class="form-group">
              <label for="track-extra-image-file" class="track-dialog-label">Extra picture in every thread (optional)</label>
              <input type="file" id="track-extra-image-file" accept="image/*" class="form-input" style="font-size:12px;" />
              <div class="edit-post-image-picked" id="track-extra-image-picked" hidden>
                <span id="track-extra-image-name"></span>
                <button type="button" class="btn btn-sm" id="track-extra-image-remove">Remove</button>
              </div>
              <input type="url" id="track-extra-image" class="form-input" placeholder="…or paste an image URL" style="margin-top:6px;" />
              <span class="track-dialog-hint">Embedded after the episode artwork in every new discussion thread for this show. Upload a file from your device or paste a URL — external URLs are uploaded to Reddit's CDN automatically; leave both empty for artwork only.</span>
              <span class="track-dialog-hint" id="track-extra-image-error" style="color:var(--error, #ff585b);" hidden></span>
            </div>
          </div>

          ${episodeHtml}

          <div class="track-dialog-section">
            <div class="track-dialog-section-title">Scheduling & moderation</div>
            <div class="form-group">
              <label for="track-lead-time" class="track-dialog-label">Post timing</label>
              <input type="number" id="track-lead-time" class="form-input" value="0" min="-1440" max="1440" step="5" />
              <span class="track-dialog-hint">
                Enter a signed number of minutes relative to air time: positive
                posts before airing (e.g. 60 = 1 hour early), negative posts
                after airing (e.g. -180 = 3 hours after), 0 = at air time.
              </span>
            </div>
            <div class="track-dialog-checks" style="margin-bottom:14px;">
              <label class="track-dialog-check">
                <input type="checkbox" id="track-backfill" />
                <span>Backfill already-aired episodes</span>
              </label>
              <label class="track-dialog-check">
                <input type="checkbox" id="track-spoiler" />
                <span>Hide synopses behind spoiler markup</span>
              </label>
            </div>
            <span class="track-dialog-hint" style="margin-bottom:14px;display:block;">
              Backfill creates discussion threads for episodes that already aired before this show was tracked (they post immediately, not stickied). Leave unchecked to only cover episodes airing from today onward.
            </span>
            <div class="form-group">
              <label for="track-flair" class="track-dialog-label">Post flair</label>
              <select id="track-flair" class="form-input"><option value="">None</option></select>
              <span class="track-dialog-hint">
                Applied to every episode thread and the Discussion Hub. The Hub
                is always auto-locked (no comments) — episode threads are never locked.
              </span>
            </div>
            <div class="form-group">
              <label for="track-sticky-slot" class="track-dialog-label">Community Highlight slot</label>
              <select id="track-sticky-slot" class="form-input">
                <option value="">Default (slot 1)</option>
                <option value="1">1 — top spot</option>
                <option value="2">2</option>
                <option value="3">3</option>
                <option value="4">4</option>
              </select>
              <span class="track-dialog-hint">
                Where live/upcoming episode threads are pinned. The Discussion
                Hub yields the top spot while an episode is live.
              </span>
            </div>
            <div class="form-group">
              <label for="track-sticky-duration" class="track-dialog-label">Pin duration (minutes after air time)</label>
              <input type="number" id="track-sticky-duration" class="form-input" min="0" step="15" placeholder="Default — episode runtime + 15 min" />
              <span class="track-dialog-hint">
                How long the thread stays pinned. Leave blank for the default,
                or set <code>0</code> to never pin this show.
              </span>
            </div>
          </div>
        </div>
        <div class="track-dialog-footer">
          <button class="btn" id="track-dialog-cancel" type="button">Cancel</button>
          <button class="btn btn-primary" id="track-dialog-save" type="button">${isEdit ? 'Save' : 'Save & Track'}</button>
        </div>
      </div>
    `
  }

  /** Clean up DOM without notifying cancel (used after save). */
  private close(): void {
    document.removeEventListener('keydown', this.onKeydown)
    document.body.style.overflow = ''
    this.overlay?.remove()
    this.overlay = null
    TrackConfigDialog.isOpen = false
  }

  /** User dismissed without saving — log, clean up, notify. */
  private cancel(): void {
    console.log('[TrackDialog] Cancelled — closing without saving')
    this.close()
    this.onCancel()
  }

  private formatTitle(
    template: string,
    episode: number,
    seasonOverride?: number | null,
  ): string {
    const epTitle =
      this.episode?.title && this.episode.title !== 'TBA'
        ? ` "${this.episode.title}"`
        : ''
    const vars: Record<string, string> = {
      title: this.show.title,
      season: String(seasonOverride ?? this.titleSeason ?? this.season),
      episode: String(episode),
      episodeTitle: epTitle,
      year: this.show.year > 0 ? String(this.show.year) : '',
      network: this.show.network ?? '',
    }
    return template.replace(
      /\{(\w+)\}/g,
      (_match: string, key: string): string => vars[key] ?? _match,
    )
  }

  private escapeHtml(text: string): string {
    const div = document.createElement('div')
    div.textContent = text
    return div.innerHTML
  }
}

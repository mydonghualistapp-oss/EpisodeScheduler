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

export interface TrackConfig {
  subreddit: string
  titleTemplate: string
  postLeadTimeMinutes: number
  /** Post flair template id applied to all episode threads + the hub. */
  flairTemplateId?: string
  /** Human-readable flair text (for display). */
  flairText?: string
  backfillAiredEpisodes: boolean
  /** Hide episode synopses behind `>!...!<` in posts and the hub. */
  spoilerSynopsis: boolean
  /** Optional season number shown in post titles (franchise season override). */
  titleSeason?: number | null
  scheduleOverride?: ScheduleOverride
}

const DEFAULT_TEMPLATE =
  '{title} | S{season}E{episode}{episodeTitle} | Episode Discussion'

/** Lead-time presets shown in the select dropdown. */
const LEAD_TIME_OPTIONS = [
  {value: 0, label: 'At air time'},
  {value: 5, label: '5 minutes before airing'},
  {value: 15, label: '15 minutes before airing'},
  {value: 30, label: '30 minutes before airing'},
  {value: 60, label: '1 hour before airing'},
  {value: 90, label: '1.5 hours before airing'},
  {value: 120, label: '2 hours before airing'},
  {value: 180, label: '3 hours before airing'},
  {value: 360, label: '6 hours before airing'},
  {value: 720, label: '12 hours before airing'},
  {value: 1440, label: '24 hours before airing'},
]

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

    // Pre-fill form values when editing an existing tracked show
    if (this.initial) {
      const titleInput = this.overlay.querySelector(
        '#track-title-template',
      ) as HTMLInputElement | null
      if (titleInput && this.initial.titleTemplate)
        titleInput.value = this.initial.titleTemplate
      const leadSelect = this.overlay.querySelector(
        '#track-lead-time',
      ) as HTMLSelectElement | null
      if (leadSelect && this.initial.postLeadTimeMinutes !== undefined)
        leadSelect.value = String(this.initial.postLeadTimeMinutes)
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
    this.overlay
      .querySelector('#track-dialog-cancel')
      ?.addEventListener('click', () => this.cancel())

    this.overlay
      .querySelector('#track-dialog-save')
      ?.addEventListener('click', () => {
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

        const leadSelect = this.overlay!.querySelector(
          '#track-lead-time',
        ) as HTMLSelectElement
        const postLeadTimeMinutes = Number(leadSelect.value) || 0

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

        const config: TrackConfig = {
          subreddit,
          titleTemplate: titleInput.value.trim() || DEFAULT_TEMPLATE,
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
          scheduleOverride,
        }
        console.log(
          '[TrackDialog] Save clicked, config:',
          JSON.stringify(config, null, 2),
        )
        this.onConfirm(config)
        this.close()
      })
  }

  private onKeydown = (e: KeyboardEvent): void => {
    if (e.key === 'Escape') this.cancel()
  }

  private formatDate(isoDate: string): string {
    try {
      return new Date(isoDate).toLocaleDateString('en-US', {
        weekday: 'short',
        year: 'numeric',
        month: 'short',
        day: 'numeric',
      })
    } catch {
      return isoDate
    }
  }

  private renderDialogHtml(defaultSubreddit: string, isEdit = false): string {
    const displaySeason = this.titleSeason ?? this.season
    const seasonLabel =
      displaySeason > 1 ? `&mdash; Season ${displaySeason}` : ''
    const leadOptionsHtml = LEAD_TIME_OPTIONS.map(
      opt =>
        `<option value="${opt.value}"${opt.value === 0 ? ' selected' : ''}>${opt.label}</option>`,
    ).join('')

    const episodeHtml = this.episode
      ? `
        <div class="track-dialog-section">
          <div class="track-dialog-section-title">Airing schedule</div>
          <div class="track-dialog-episode-preview">
            <span class="track-dialog-episode-label">Episode ${this.episode.episodeNumber}: ${this.escapeHtml(this.episode.title)}</span>
            <span class="track-dialog-episode-date">${this.formatDate(this.episode.airDate)}${this.episode.airTime ? ` at ${this.episode.airTime}` : ''}</span>
            <span class="track-dialog-episode-source">from ${this.escapeHtml(this.show.source ?? 'provider')}</span>
          </div>
          <div class="track-dialog-checks" style="margin-bottom:0;">
            <label class="track-dialog-check">
              <input type="checkbox" id="track-override" />
              <span>Override schedule</span>
            </label>
          </div>
          <div id="track-override-fields" style="display:none;margin-top:10px;">
            <div style="display:flex;gap:8px;">
              <div class="form-group" style="flex:2;margin-bottom:0;">
                <label class="track-dialog-label" style="font-size:11px;">Date</label>
                <input type="date" id="track-override-date" class="form-input" value="${this.episode.airDate}" />
              </div>
              <div class="form-group" style="flex:1;margin-bottom:0;">
                <label class="track-dialog-label" style="font-size:11px;">Time</label>
                <input type="time" id="track-override-time" class="form-input" value="${this.episode.airTime ?? '10:00'}" />
              </div>
            </div>
          </div>
        </div>`
      : ''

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
          </div>

          ${episodeHtml}

          <div class="track-dialog-section">
            <div class="track-dialog-section-title">Scheduling & moderation</div>
            <div class="form-group">
              <label for="track-lead-time" class="track-dialog-label">Lead time</label>
              <select id="track-lead-time" class="form-input">${leadOptionsHtml}</select>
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

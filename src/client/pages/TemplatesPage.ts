import {showAppToast} from '../components/ConfirmDialog.ts'
import {renderRedditMarkdown} from '../components/EditPostDialog.ts'
import {useApiClient} from '../hooks/useApiClient.ts'
import {navigateToUrl} from '../utils/navigation.ts'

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
  // biome-ignore lint/correctness/noUnusedPrivateClassMembers: write-only preview state reset alongside the other realShow* fields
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
    '{episodeArtwork}',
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
    {
      var: '{episodeTitle}',
      desc: 'Episode title with quotes (e.g. \u201cA Quiet Life\u201d)',
    },
    {var: '{year}', desc: 'Show premiere year (e.g. "2024")'},
    {var: '{network}', desc: 'Network/platform (e.g. "Apple TV")'},
  ]

  private static readonly BODY_VARS = [
    {var: '{title}', desc: 'Show title'},
    {var: '{season}', desc: 'Season number'},
    {var: '{episode}', desc: 'Episode number'},
    {
      var: '{episodeTitle}',
      desc: 'Episode title (": Title" or empty if default)',
    },
    {var: '{year}', desc: 'Show premiere year'},
    {var: '{network}', desc: 'Network/platform name'},
    {
      var: '{airdate}',
      desc: 'Formatted air date (e.g. "Friday, August 28, 2026")',
    },
    {var: '{airtime}', desc: 'Formatted air time (e.g. "12:00 PM EDT")'},
    {
      var: '{heading}',
      desc: 'Full heading ("Season 2, Episode 1: A Quiet Life")',
    },
    {var: '{studios}', desc: 'Studio names (markdown bold label, or empty)'},
    {
      var: '{producers}',
      desc: 'Producer names (markdown bold label, or empty)',
    },
    {var: '{writers}', desc: 'Writer names (markdown bold label, or empty)'},
    {
      var: '{directors}',
      desc: 'Director names (markdown bold label, or empty)',
    },
    {
      var: '{runtime}',
      desc: 'Runtime in minutes (markdown bold label, or empty)',
    },
    {var: '{watchLinks}', desc: 'Watch/streaming links (markdown)'},
    {
      var: '{synopsis}',
      desc: 'Episode synopsis (with optional spoiler markup)',
    },
    {var: '{hubLink}', desc: 'Discussion Hub link (markdown, or empty)'},
    {var: '{previousLink}', desc: 'Previous Episode link (markdown, or empty)'},
    {
      var: '{episodeArtwork}',
      desc: 'Episode artwork image (auto-uploaded to Reddit CDN, or empty)',
    },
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
    return template.replace(
      /\{(\w+)\}/g,
      (_: string, k: string) => vars[k] ?? `{${k}}`,
    )
  }

  /** Render a title template using real show/episode data. */
  private renderRealTitle(template: string): string {
    const ep = this.realEpisodes[this.realEpisodeIndex]
    const epTitle =
      ep?.title && ep.title !== 'TBA' ? ` \u201c${ep.title}\u201d` : ''
    const vars: Record<string, string> = {
      title: this.realShowTitle || 'Show',
      season: String(this.realSeason),
      episode: String(ep?.episodeNumber ?? 1),
      episodeTitle: epTitle,
      year: this.realShowYear > 0 ? String(this.realShowYear) : '',
      network: this.realShowNetwork || '',
    }
    return template.replace(
      /\{(\w+)\}/g,
      (_: string, k: string) => vars[k] ?? `{${k}}`,
    )
  }

  /** Build a preview markdown from the body template using real show/episode data. */
  private renderRealBody(template: string): string {
    const ep = this.realEpisodes[this.realEpisodeIndex]
    const epTitle = ep?.title && ep.title !== 'TBA' ? `: ${ep.title}` : ''
    const _epTitleQuoted =
      ep?.title && ep.title !== 'TBA' ? ` \u201c${ep.title}\u201d` : ''
    const heading = `Season ${this.realSeason}, Episode ${ep?.episodeNumber ?? 1}${epTitle}`

    let airdate = ''
    let airtime = ''
    if (ep?.airDateTimeUtc) {
      try {
        const d = new Date(ep.airDateTimeUtc)
        const userTz = Intl.DateTimeFormat().resolvedOptions().timeZone
        airdate = d.toLocaleDateString('en-US', {
          weekday: 'long',
          year: 'numeric',
          month: 'long',
          day: 'numeric',
          timeZone: userTz,
        })
        airtime = d.toLocaleTimeString('en-US', {
          hour: 'numeric',
          minute: '2-digit',
          timeZone: userTz,
        })
      } catch {
        airdate = ep.airDate || ''
        airtime = ep.airTime || ''
      }
    } else {
      airdate = ep?.airDate || ''
      airtime = ep?.airTime || ''
    }

    const watchLinks = ep?.summary
      ? `**Watch:** ${this.realShowNetwork || 'Check provider'}`
      : ''
    const synopsis = ep?.summary
      ? `**Synopsis:** ${ep.summary.replace(/<br\s*\/?>/gi, '\n\n').replace(/<[^>]+>/g, '')}`
      : ''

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
      hubLink:
        '**[Episode Discussion Hub](https://reddit.com/r/yoursubreddit/)**',
      previousLink:
        ep && ep.episodeNumber > 1
          ? `**[Previous Episode](https://reddit.com/r/yoursubreddit/comments/prev)**`
          : '',
      discussionPrompt: `Hello everyone, this is the discussion thread for episode ${ep?.episodeNumber ?? 1} of ${this.realShowTitle || 'this show'}. Please do not post any spoilers for future episodes.`,
    }
    return template.replace(
      /\{(\w+)\}/g,
      (_: string, k: string) => vars[k] ?? `{${k}}`,
    )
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
      synopsis:
        '**Synopsis:** Jason Dessen wakes in a world that is not his own and must find his way back to the family he loves.',
      hubLink: '**[Episode Discussion Hub](https://reddit.com/r/example/)**',
      previousLink:
        '**[Previous Episode](https://reddit.com/r/example/comments/abc)**',
      discussionPrompt:
        'Hello everyone, this is the discussion thread for episode 1 of Dark Matter. Please do not post any spoilers for future episodes.',
    }
    return template.replace(
      /\{(\w+)\}/g,
      (_: string, k: string) => vars[k] ?? `{${k}}`,
    )
  }

  /** Validate templates: check for unclosed {variables} and unknown vars. */
  private validate(): {valid: boolean; errors: string[]} {
    const errors: string[] = []
    const titleVal = this.titleInput?.value ?? ''
    const bodyVal = this.bodyInput?.value ?? ''

    // Check for unclosed braces
    const unclosedTitle = titleVal.match(/\{[^}]*$/)
    if (unclosedTitle)
      errors.push(`Title: unclosed variable "${unclosedTitle[0]}"`)
    const unclosedBody = bodyVal.match(/\{[^}]*$/)
    if (unclosedBody)
      errors.push(`Body: unclosed variable "${unclosedBody[0]}"`)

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
    const titleTemplate =
      this.titleInput?.value ??
      '{title} | S{season}E{episode}{episodeTitle} | Episode Discussion'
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
        this.validationEl.innerHTML = errors
          .map(e => `<div style="color:#ef4444;">\u26a0 ${this.esc(e)}</div>`)
          .join('')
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

    const titleVarRef = TemplatesPage.TITLE_VARS.map(
      v =>
        `<code style="cursor:pointer;font-size:11px;background:var(--bg-elevated);padding:1px 4px;border-radius:3px;" title="${this.esc(v.desc)}">${this.esc(v.var)}</code>`,
    ).join(' ')
    const bodyVarRef = TemplatesPage.BODY_VARS.map(
      v =>
        `<code style="cursor:pointer;font-size:11px;background:var(--bg-elevated);padding:1px 4px;border-radius:3px;" title="${this.esc(v.desc)}">${this.esc(v.var)}</code>`,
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
    this.saveBtn = this.container.querySelector(
      '#save-template',
    ) as HTMLButtonElement

    // Live preview on input
    this.titleInput.addEventListener('input', () => this.updatePreview())
    this.bodyInput.addEventListener('input', () => this.updatePreview())
    this.updatePreview()

    // Clicking a variable code tag inserts it at cursor
    this.container
      .querySelectorAll<HTMLElement>('.form-group code')
      .forEach(tag => {
        tag.addEventListener('click', () => {
          const varName = tag.textContent ?? ''
          const target = tag
            .closest('.form-group')
            ?.querySelector('textarea') as HTMLTextAreaElement | null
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

    // Tab switching
    this.container
      .querySelector('#template-tab-episode')
      ?.addEventListener('click', () => this.showTemplateTab('episode'))
    this.container
      .querySelector('#template-tab-hub')
      ?.addEventListener('click', () => this.showTemplateTab('hub'))

    // Reset body to default
    this.container
      .querySelector('#reset-body-template')
      ?.addEventListener('click', () => {
        if (this.bodyInput) {
          this.bodyInput.value = TemplatesPage.DEFAULT_BODY
          this.updatePreview()
        }
      })

    // === Test with real show ===
    const testShowSelect = this.container.querySelector(
      '#test-show-select',
    ) as HTMLSelectElement | null
    const testEpisodeRow = this.container.querySelector(
      '#test-episode-row',
    ) as HTMLElement | null
    const testEpisodeSelect = this.container.querySelector(
      '#test-episode-select',
    ) as HTMLSelectElement | null
    const testInfoEl = this.container.querySelector(
      '#test-real-info',
    ) as HTMLElement | null

    // Populate the tracked-shows dropdown
    apiClient
      .listTrackedShows()
      .then(shows => {
        if (!testShowSelect || shows.length === 0) return
        for (const s of shows) {
          const opt = document.createElement('option')
          opt.value = s.id
          opt.textContent = `${s.title}${s.year ? ` (${s.year})` : ''}`
          testShowSelect.appendChild(opt)
        }
      })
      .catch(() => {})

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
          this.realEpisodeIndex =
            nextIdx >= 0 ? nextIdx : Math.max(0, this.realEpisodes.length - 1)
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
    apiClient
      .getSettings(subreddit)
      .then(settings => {
        if (settings) {
          if (settings.defaultTitleTemplate && this.titleInput) {
            this.titleInput.value = settings.defaultTitleTemplate
          }
          if (settings.defaultBodyTemplate && this.bodyInput) {
            this.bodyInput.value = settings.defaultBodyTemplate
          }
          this.updatePreview()
        }
      })
      .catch(() => {})

    // Save button
    this.saveBtn?.addEventListener('click', async () => {
      if (!this.saveBtn) return
      this.saveBtn.disabled = true
      this.saveBtn.textContent = 'Saving...'
      try {
        const titleTemplate = this.titleInput?.value ?? ''
        const bodyTemplate = this.bodyInput?.value ?? ''
        const ok = await apiClient.saveSettings(
          {
            defaultTitleTemplate: titleTemplate,
            defaultBodyTemplate: bodyTemplate,
          },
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
    '| 1 | [A Quiet Life](https://reddit.com/comments/1vj9bo4) | Friday, August 28, 2026 | ✅ |',
    '| 2 | TBA | Friday, September 4, 2026 | 🕐 Scheduled — 12:00 |',
    '| 3 | TBA | Friday, September 11, 2026 | 🕐 Scheduled |',
    '| 4 | TBA | Friday, September 18, 2026 | 🕐 Scheduled |',
    '| 5 | TBA | Friday, September 25, 2026 | ⏳ Not covered |',
    '',
    '---',
    '',
    '**Legend:**',
    '- ✅ — aired, discussion thread live (click the episode title to open it)',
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

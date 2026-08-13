/**
 * Component for configuring app settings (post templates, lead times, flairs).
 * Settings are organized into collapsible sections for better readability.
 * Includes a live template preview showing how titles and discussion bodies render.
 */
import type {ApiClient} from '../services/apiClient.ts'

function showToast(message: string, type: 'success' | 'error' = 'success'): void {
  const container = document.getElementById('toast-container')
  if (!container) return
  const toast = document.createElement('div')
  toast.className = 'toast'
  toast.textContent = message
  container.appendChild(toast)
  setTimeout(() => toast.remove(), 2500)
}

/** Mock episode data for template preview. */
const previewEpisode = {
  seasonNumber: 2,
  episodeNumber: 1,
  title: 'A Quiet Life',
  airDate: '2026-08-28',
  airTime: '12:00',
  summary: 'Jason Dessen wakes in a world that is not his own and must find his way back to the family he loves.',
  runtime: 54,
}

/** Mock show data for template preview. */
const previewShow = {
  title: 'Dark Matter',
  year: 2024,
  network: 'Apple TV',
  genres: ['Sci-Fi', 'Thriller', 'Drama'],
  summary: 'A physicist is pulled into a multiverse of parallel realities where he must fight to get back to the family he left behind.',
}

function formatTitle(template: string): string {
  const vars: Record<string, string> = {
    title: previewShow.title,
    season: String(previewEpisode.seasonNumber),
    episode: String(previewEpisode.episodeNumber),
    year: String(previewShow.year),
    network: previewShow.network,
  }
  return template.replace(/\{(\w+)\}/g, (_: string, key: string): string => {
    const val = vars[key]
    return val !== undefined ? val : `{${key}}`
  })
}

function formatDiscussionBody(): string {
  const s = previewShow
  const e = previewEpisode
  const dateStr = new Date(e.airDate).toLocaleDateString('en-US', {
    weekday: 'long', year: 'numeric', month: 'long', day: 'numeric',
  })

  return [
    `# **${s.title}**`,
    '',
    `**Season ${e.seasonNumber}, Episode ${e.episodeNumber}**`,
    '',
    `*${e.title}*`,
    '',
    `**Airs:** ${dateStr} at ${e.airTime}`,
    '',
    `**Network:** ${s.network}`,
    '',
    `**Synopsis:** ${e.summary}`,
    '',
    '## Show Overview',
    '',
    s.summary,
    '',
    '## Episode Details',
    '',
    '| Field | Value |',
    '|---|---|',
    `| Show | ${s.title} |`,
    `| Season | ${e.seasonNumber} |`,
    `| Episode | ${e.episodeNumber} |`,
    `| Title | ${e.title} |`,
    `| Year | ${s.year} |`,
    `| Network | ${s.network} |`,
    `| Runtime | ${e.runtime} min |`,
    `| Air Date | ${e.airDate} |`,
    `| Genres | ${s.genres.join(', ')} |`,
    '',
    '---',
    '',
    '*Discussion post for [Dark Matter](https://www.tvmaze.com/shows/dark-matter)*',
  ].join('\n')
}

type SettingsSection = 'api' | 'posting' | 'templates'

const SECTION_LABELS: Record<SettingsSection, string> = {
  api: 'API Configuration',
  posting: 'Posting Settings',
  templates: 'Template Editor',
}

export class SettingsForm {
  private container: HTMLElement
  private apiClient: ApiClient
  private section: SettingsSection
  private leadTimeInput: HTMLInputElement | null = null
  private flairsInput: HTMLInputElement | null = null
  private templateInput: HTMLTextAreaElement | null = null
  private saveBtn: HTMLButtonElement | null = null
  private titlePreviewEl: HTMLElement | null = null
  private bodyPreviewEl: HTMLElement | null = null

  constructor(container: HTMLElement, apiClient: ApiClient, section: SettingsSection = 'api') {
    this.container = container
    this.apiClient = apiClient
    this.section = section
    this.render()
  }

  private updatePreview(): void {
    const template = this.templateInput?.value ?? '[Episode Discussion] {title} S{season}E{episode}'
    if (this.titlePreviewEl) {
      this.titlePreviewEl.textContent = formatTitle(template)
    }
    if (this.bodyPreviewEl) {
      this.bodyPreviewEl.textContent = formatDiscussionBody()
    }
  }

  private toggleSection(header: HTMLElement): void {
    const section = header.closest('.settings-section')
    if (!section) return
    const body = section.querySelector('.section-body') as HTMLElement
    const arrow = header.querySelector('.section-arrow') as HTMLElement
    if (!body || !arrow) return
    const isOpen = body.style.display !== 'none'
    body.style.display = isOpen ? 'none' : ''
    arrow.textContent = isOpen ? '▸' : '▾'
  }

  private renderSectionContent(): string {
    switch (this.section) {
      case 'api':
        return `
          <div style="padding:12px 14px;border:1px solid var(--border);border-radius:var(--radius);font-size:11px;color:var(--text-secondary);line-height:1.6;">
            <strong style="font-size:12px;display:block;margin-bottom:4px;">Data Sources</strong>
            Episode data provided by <a href="https://www.tvmaze.com/" target="_blank" rel="noopener" style="color:var(--primary);text-decoration:none;">TVMaze</a> (Western TV),
            <a href="https://animeschedule.net/" target="_blank" rel="noopener" style="color:var(--primary);text-decoration:none;">AnimeSchedule.net</a>,
            <a href="https://anilist.co/" target="_blank" rel="noopener" style="color:var(--primary);text-decoration:none;">AniList</a> and SIMKL (anime & donghua).
          </div>`
      case 'posting':
        return `
          <div class="form-group" style="margin-bottom:14px;">
            <label for="lead-time" style="display:block;font-size:13px;font-weight:500;margin-bottom:6px;color:var(--text);">Post Lead Time</label>
            <input type="number" id="lead-time" class="form-input" value="60" min="0" max="1440" />
            <span style="font-size:11px;color:var(--text-secondary);margin-top:4px;display:block;">Minutes before airing to create the post</span>
          </div>
          <div class="form-group" style="margin-bottom:14px;">
            <label for="flairs" style="display:block;font-size:13px;font-weight:500;margin-bottom:6px;color:var(--text);">Default Post Flairs</label>
            <input type="text" id="flairs" class="form-input" placeholder="e.g. Episode Discussion, Spoiler, Anime" />
            <span style="font-size:11px;color:var(--text-secondary);margin-top:4px;display:block;">Comma separated</span>
          </div>
          <div class="form-group">
            <label for="timezone" style="display:block;font-size:13px;font-weight:500;margin-bottom:6px;color:var(--text);">Timezone</label>
            <select id="timezone" class="form-input">
              <option value="UTC">UTC</option>
              <option value="America/New_York">US Eastern</option>
              <option value="America/Chicago">US Central</option>
              <option value="America/Los_Angeles">US Pacific</option>
              <option value="Europe/London">London</option>
              <option value="Europe/Paris">Paris/Berlin</option>
              <option value="Asia/Tokyo">Tokyo</option>
              <option value="Asia/Seoul">Seoul</option>
              <option value="Asia/Shanghai">Shanghai/Beijing</option>
              <option value="Africa/Nairobi">Nairobi</option>
            </select>
          </div>`
      case 'templates':
        return `
          <div class="form-group" style="margin-bottom:14px;">
            <label for="title-template" style="display:block;font-size:13px;font-weight:500;margin-bottom:6px;color:var(--text);">Title Template</label>
            <textarea id="title-template" class="form-input" rows="2" style="resize:vertical;font-family:monospace;font-size:13px;">[Episode Discussion] {title} S{season}E{episode}</textarea>
            <span style="font-size:11px;color:var(--text-secondary);margin-top:4px;display:block;">
              Variables: <code>{title}</code> <code>{season}</code> <code>{episode}</code> <code>{year}</code> <code>{network}</code>
            </span>
          </div>
          <div class="template-preview">
            <div style="background:var(--bg);border:1px solid var(--border);border-radius:6px;padding:10px;margin-bottom:10px;">
              <div style="font-size:10px;color:var(--text-secondary);text-transform:uppercase;margin-bottom:4px;">Generated Title</div>
              <div id="preview-title" style="font-size:14px;font-weight:600;color:var(--primary);word-break:break-word;"></div>
            </div>
            <div style="background:var(--bg);border:1px solid var(--border);border-radius:6px;padding:10px;">
              <div style="font-size:10px;color:var(--text-secondary);text-transform:uppercase;margin-bottom:4px;">Generated Post Body</div>
              <pre id="preview-body" style="margin:0;font-size:11px;font-family:monospace;white-space:pre-wrap;word-break:break-word;color:var(--text);line-height:1.5;max-height:300px;overflow-y:auto;"></pre>
            </div>
          </div>`
    }
  }

  private render(): void {
    this.container.innerHTML = `
      <div class="settings-form" style="max-width:600px;">
        <h3 style="font-size:15px;font-weight:600;margin-bottom:12px;">${SECTION_LABELS[this.section]}</h3>
        ${this.renderSectionContent()}
        <button class="btn btn-primary" id="save-settings" style="width:100%;margin-top:12px;">Save Settings</button>
      </div>
    `

    this.leadTimeInput = this.container.querySelector('#lead-time')!
    this.flairsInput = this.container.querySelector('#flairs')!
    this.templateInput = this.container.querySelector('#title-template')!
    this.saveBtn = this.container.querySelector('#save-settings')!
    this.titlePreviewEl = this.container.querySelector('#preview-title')!
    this.bodyPreviewEl = this.container.querySelector('#preview-body')!

    this.saveBtn.addEventListener('click', () => this.save())

    // Live preview on template input (only relevant for templates tab)
    if (this.templateInput) {
      this.templateInput.addEventListener('input', () => this.updatePreview())
      this.updatePreview()
    }
  }

  private async save(): Promise<void> {
    if (!this.saveBtn) return
    this.saveBtn.disabled = true
    this.saveBtn.textContent = 'Saving...'

    const settings: Record<string, unknown> = {
      postLeadTimeMinutes: parseInt(this.leadTimeInput?.value ?? '60', 10),
      defaultFlairs: (this.flairsInput?.value ?? '').split(',').map((s) => s.trim()).filter(Boolean),
      defaultTitleTemplate: this.templateInput?.value ?? '',
    }

    try {
      await this.apiClient.saveSettings(settings)
      showToast('Settings saved successfully!', 'success')
    } catch (err) {
      showToast(`Error saving: ${err instanceof Error ? err.message : 'Unknown error'}`, 'error')
    } finally {
      this.saveBtn.disabled = false
      this.saveBtn.textContent = 'Save Settings'
    }
  }
}
import {showAppToast} from '../components/ConfirmDialog.ts'
import {useApiClient} from '../hooks/useApiClient.ts'
import type {ApiClient} from '../services/apiClient.ts'
import {generateTimezoneOptions} from './ShowDetailPage.ts'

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
    this.container.innerHTML = `<div class="page-inner postsettings-inner"><div class="page-header"><h2>Post Settings</h2><p class="page-subtitle">Configure how episode discussion posts are created</p></div><div class="form-group"><label for="lead-time">Post Lead Time Offset (minutes)</label><input type="number" id="lead-time" class="form-input" value="0" min="-1440" max="1440" /><span>Signed offset from air time: positive posts before airing, negative posts after (e.g. -180 = 3 hours after), 0 = at air time.</span></div><div class="form-group"><label for="flairs">Default Post Flair</label><select id="flairs" class="form-input"><option value="">None</option></select><span>Choose from the community's available flairs</span></div><div class="form-group"><label for="timezone">Timezone</label><div class="timezone-select-wrapper"><select id="timezone" class="form-input">${tzOptions}</select></div><span>Auto-detected from your browser</span></div><button class="btn btn-primary" id="save-post-settings" style="margin-top:20px;width:100%;">Save Post Settings</button></div>`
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
            defaultPostLeadTimeMinutes: Number(leadInput?.value ?? 0),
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
      if (tzSelect && settings.timezone) {
        // Add the saved zone as an option when this browser's Intl list lacks
        // it, so the field always displays the configured value.
        if (
          !Array.from(tzSelect.options).some(o => o.value === settings.timezone)
        ) {
          const opt = document.createElement('option')
          opt.value = settings.timezone
          opt.textContent = settings.timezone
          tzSelect.appendChild(opt)
        }
        tzSelect.value = settings.timezone
      }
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

/**
 * Component for configuring app settings (post templates, lead times, flairs).
 */
import type {ApiClient} from '../services/apiClient.ts'

export class SettingsForm {
  private container: HTMLElement
  private apiClient: ApiClient
  private leadTimeInput: HTMLInputElement | null = null
  private flairsInput: HTMLInputElement | null = null

  constructor(container: HTMLElement, apiClient: ApiClient) {
    this.container = container
    this.apiClient = apiClient
    this.render()
  }

  private render(): void {
    this.container.innerHTML = `
      <div class="settings-form">
        <h3 class="section-title">Settings</h3>
        <div class="form-group">
          <label for="lead-time">Post Lead Time (minutes before airing)</label>
          <input type="number" id="lead-time" class="form-input" value="60" min="0" />
        </div>
        <div class="form-group">
          <label for="flairs">Default Post Flairs (comma separated)</label>
          <input type="text" id="flairs" class="form-input" placeholder="e.g. Episode Discussion, Spoiler" />
        </div>
        <button class="btn btn-primary" id="save-settings">Save</button>
      </div>
    `

    this.leadTimeInput = this.container.querySelector('#lead-time')!
    this.flairsInput = this.container.querySelector('#flairs')!

    this.container.querySelector('#save-settings')!.addEventListener('click', () => {
      this.save()
    })
  }

  private async save(): Promise<void> {
    const settings = {
      postLeadTimeMinutes: parseInt(this.leadTimeInput?.value ?? '60', 10),
      defaultFlairs: (this.flairsInput?.value ?? '').split(',').map((s) => s.trim()).filter(Boolean),
    }
    try {
      await this.apiClient.saveSettings(settings as unknown as Record<string, unknown>)
      alert('Settings saved!')
    } catch (err) {
      alert(`Error saving settings: ${err instanceof Error ? err.message : String(err)}`)
    }
  }
}
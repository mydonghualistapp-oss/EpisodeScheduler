/**
 * Component for configuring app settings (post templates, lead times, flairs).
 * Uses a toast notification for save feedback instead of alert().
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

export class SettingsForm {
  private container: HTMLElement
  private apiClient: ApiClient
  private leadTimeInput: HTMLInputElement | null = null
  private flairsInput: HTMLInputElement | null = null
  private saveBtn: HTMLButtonElement | null = null

  constructor(container: HTMLElement, apiClient: ApiClient) {
    this.container = container
    this.apiClient = apiClient
    this.render()
  }

  private render(): void {
    this.container.innerHTML = `
      <div class="settings-form">
        <div class="form-group">
          <label for="lead-time">Post Lead Time (minutes before airing)</label>
          <input type="number" id="lead-time" class="form-input" value="60" min="0" max="1440" />
          <span style="font-size:12px;color:var(--text-secondary);margin-top:4px;display:block;">How many minutes before the episode airs should the post go live?</span>
        </div>
        <div class="form-group">
          <label for="flairs">Default Post Flairs (comma separated)</label>
          <input type="text" id="flairs" class="form-input" placeholder="e.g. Episode Discussion, Spoiler, Anime" />
        </div>
        <div class="form-group">
          <label for="timezone">Timezone</label>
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
        </div>
        <button class="btn btn-primary" id="save-settings">Save Settings</button>
      </div>
    `

    this.leadTimeInput = this.container.querySelector('#lead-time')!
    this.flairsInput = this.container.querySelector('#flairs')!
    this.saveBtn = this.container.querySelector('#save-settings')!

    this.saveBtn.addEventListener('click', () => this.save())
  }

  private async save(): Promise<void> {
    if (!this.saveBtn) return
    this.saveBtn.disabled = true
    this.saveBtn.textContent = 'Saving...'

    const settings = {
      postLeadTimeMinutes: parseInt(this.leadTimeInput?.value ?? '60', 10),
      defaultFlairs: (this.flairsInput?.value ?? '').split(',').map((s) => s.trim()).filter(Boolean),
    }

    try {
      await this.apiClient.saveSettings(settings as unknown as Record<string, unknown>)
      showToast('Settings saved successfully!', 'success')
    } catch (err) {
      showToast(`Error saving: ${err instanceof Error ? err.message : 'Unknown error'}`, 'error')
    } finally {
      this.saveBtn.disabled = false
      this.saveBtn.textContent = 'Save Settings'
    }
  }
}
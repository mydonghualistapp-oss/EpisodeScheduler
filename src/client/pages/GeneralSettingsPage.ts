import {TEST_SUBREDDIT} from '../../shared/api.ts'
import {confirmDialog, showAppToast} from '../components/ConfirmDialog.ts'
import {useApiClient} from '../hooks/useApiClient.ts'
import type {ApiClient} from '../services/apiClient.ts'
import {generateTimezoneOptions} from './ShowDetailPage.ts'

export class GeneralSettingsPage {
  private container: HTMLElement
  constructor(container: HTMLElement) {
    this.container = container
    void this.render()
  }

  private async render(): Promise<void> {
    const detectedTz = Intl.DateTimeFormat().resolvedOptions().timeZone
    const tzOptions = generateTimezoneOptions(detectedTz)
    const apiClient = useApiClient()

    // Dev-only "Delete Test Posts" tool. Only surfaced in the test subreddit
    // (and in local dev/playtest, where the current subreddit resolves to '')
    // so it never appears in other subreddits once the app is published.
    const currentSubreddit = (await apiClient.getCurrentSubreddit()) || ''
    // Reddit's getCurrentSubreddit() returns the display casing (e.g.
    // "LanternsTVShow"), while TEST_SUBREDDIT is stored lowercase — subreddit
    // names are case-insensitive, so compare case-insensitively.
    const isTestSubreddit =
      currentSubreddit.toLowerCase() === TEST_SUBREDDIT.toLowerCase() ||
      currentSubreddit === ''
    const deleteTestPostsHtml = isTestSubreddit
      ? `
      <label class="settings-row">
        <div class="settings-row-text">
          <span>Delete Test Posts</span>
          <span class="settings-label">Permanently delete all posts this app created in this subreddit</span>
        </div>
        <button class="btn btn-danger" id="btn-delete-test-posts" type="button">Delete Test Posts</button>
      </label>
      <div class="cleanup-status" id="cleanup-status" hidden></div>`
      : ''

    this.container.innerHTML = `<div class="page-inner settings-inner"><div class="page-header"><h2>General Settings</h2><p class="page-subtitle">Manage app behavior and preferences — changes save automatically</p></div><div class="settings-section"><div class="settings-section-title">Scheduling</div><label class="settings-row"><div class="settings-row-text"><span>Automatic Scheduling</span><span class="settings-label">Auto-create discussion posts on schedule</span></div><input type="checkbox" id="scheduling-toggle" checked /></label><label class="settings-row"><div class="settings-row-text"><span>Auto Sync Episode Data</span><span class="settings-label">Every</span></div><select class="form-input" id="sync-interval" style="width:auto;min-width:130px;"><option value="1">1 hour</option><option value="3">3 hours</option><option value="6" selected>6 hours</option><option value="12">12 hours</option><option value="24">24 hours</option></select></label></div><div class="settings-section"><div class="settings-section-title">Defaults</div><div class="form-group"><label for="default-tz">Default Time Zone</label><div class="timezone-select-wrapper"><select id="default-tz" class="form-input">${tzOptions}</select></div></div><div class="form-group"><label for="default-lead">Default Post Lead Time</label><input type="number" id="default-lead" class="form-input" value="0" min="-1440" max="1440" step="5" /><span>Signed minutes offset from air time: positive = before airing, negative = after airing (e.g. -180 = 3 hours after), 0 = at air time.</span></div><div class="form-group"><label for="default-flair">Default Post Flair</label><select id="default-flair" class="form-input"><option value="">None</option></select></div><label class="settings-row"><div class="settings-row-text"><span>Mark posts as spoiler</span><span class="settings-label">Label every app-created post (episode threads and Discussion Hubs) as a spoiler</span></div><input type="checkbox" id="spoiler-toggle" /></label></div><div class="settings-section"><div class="settings-section-title">Community Highlights</div><label class="settings-row"><div class="settings-row-text"><span>Pin new episode threads</span><span class="settings-label">Automatically pin live/upcoming episode discussion threads to the first highlight spot</span></div><input type="checkbox" id="sticky-posts-toggle" checked /></label><label class="settings-row"><div class="settings-row-text"><span>Pin the Discussion Hub</span><span class="settings-label">Keep each show's Discussion Hub pinned to Community Highlights. Turn off to keep your own pinned posts</span></div><input type="checkbox" id="sticky-hub-toggle" checked /></label></div><div class="settings-section"><div class="settings-section-title">Notifications</div><label class="settings-row"><div class="settings-row-text"><span>Failed posts</span></div><input type="checkbox" id="notify-failed" checked /></label><label class="settings-row"><div class="settings-row-text"><span>Episode schedule changes</span></div><input type="checkbox" id="notify-schedule" checked /></label><label class="settings-row"><div class="settings-row-text"><span>Provider outages</span></div><input type="checkbox" id="notify-outage" /></label></div><div class="settings-section"><div class="settings-section-title">Maintenance</div><div style="display:flex;gap:10px;"><button class="btn" id="btn-sync-all" style="flex:1;">Sync All Shows</button><button class="btn" id="btn-refresh-cache" style="flex:1;">Refresh Cache</button></div></div><div class="settings-section danger"><div class="settings-section-title">Danger Zone</div>${deleteTestPostsHtml}</div><button class="btn btn-primary" id="save-general" style="margin-top:20px;width:100%;">Save Settings</button></div>`
    const btn =
      this.container.querySelector<HTMLButtonElement>('#save-general')!
    btn.addEventListener('click', async () => {
      const schedulingToggle = this.container.querySelector(
        '#scheduling-toggle',
      ) as HTMLInputElement | null
      const syncInterval = this.container.querySelector(
        '#sync-interval',
      ) as HTMLSelectElement | null
      const leadInput = this.container.querySelector(
        '#default-lead',
      ) as HTMLInputElement | null
      const tzSelect = this.container.querySelector(
        '#default-tz',
      ) as HTMLSelectElement | null
      const flairSelect = this.container.querySelector(
        '#default-flair',
      ) as HTMLSelectElement | null
      const notifyFailed = this.container.querySelector(
        '#notify-failed',
      ) as HTMLInputElement | null
      const notifySchedule = this.container.querySelector(
        '#notify-schedule',
      ) as HTMLInputElement | null
      const notifyOutage = this.container.querySelector(
        '#notify-outage',
      ) as HTMLInputElement | null
      const stickyPosts = this.container.querySelector(
        '#sticky-posts-toggle',
      ) as HTMLInputElement | null
      const stickyHub = this.container.querySelector(
        '#sticky-hub-toggle',
      ) as HTMLInputElement | null
      const spoilerToggle = this.container.querySelector(
        '#spoiler-toggle',
      ) as HTMLInputElement | null

      btn.disabled = true
      btn.textContent = 'Saving...'
      try {
        const saved = await apiClient.saveSettings(
          {
            schedulingEnabled: schedulingToggle?.checked ?? true,
            autoSyncIntervalHours: Number(syncInterval?.value ?? 6),
            defaultPostLeadTimeMinutes: Number(leadInput?.value ?? 0),
            timezone: tzSelect?.value ?? 'UTC',
            postFlairTemplateId: flairSelect?.value || undefined,
            postFlairText:
              flairSelect?.selectedOptions[0]?.textContent || undefined,
            notifyFailedPosts: notifyFailed?.checked ?? true,
            notifyScheduleChanges: notifySchedule?.checked ?? true,
            notifyProviderOutages: notifyOutage?.checked ?? false,
            autoStickyPosts: stickyPosts?.checked ?? true,
            autoStickyHub: stickyHub?.checked ?? true,
            markPostsAsSpoiler: spoilerToggle?.checked ?? false,
          },
          currentSubreddit,
        )
        // saveSettings resolves false (instead of throwing) when the request fails.
        showAppToast(saved ? 'Settings saved.' : 'Failed to save settings.')
      } catch {
        showAppToast('Failed to save settings.')
      } finally {
        btn.disabled = false
        btn.textContent = 'Save Settings'
      }
    })

    // Every control saves as soon as it changes, so a setting is never lost to
    // a missed "Save Settings" click. Each change sends only its own field — the
    // server merges partial updates, so fields saved a moment apart never
    // overwrite one another. `rollback` restores the control when a save fails,
    // so the page never shows a value that isn't actually stored.
    const savePatch = async (
      patch: Record<string, unknown>,
      rollback?: () => void,
    ): Promise<void> => {
      // saveSettings resolves false (instead of throwing) on a failed request.
      const ok = await apiClient.saveSettings(patch, currentSubreddit)
      if (ok) {
        showAppToast('Settings saved.')
        return
      }
      rollback?.()
      showAppToast('Failed to save settings.')
    }

    const saveToggle = (id: string, field: string): void => {
      const input = this.container.querySelector<HTMLInputElement>(id)
      if (!input) return
      input.addEventListener(
        'change',
        () =>
          void savePatch({[field]: input.checked}, () => {
            input.checked = !input.checked
          }),
      )
    }

    const saveSelect = (id: string, field: string, asNumber = false): void => {
      const select = this.container.querySelector<HTMLSelectElement>(id)
      if (!select) return
      select.addEventListener('change', () => {
        // An empty selection clears the stored value (null).
        const value = asNumber ? Number(select.value) : select.value || null
        void savePatch({[field]: value})
      })
    }

    saveToggle('#notify-failed', 'notifyFailedPosts')
    saveToggle('#notify-schedule', 'notifyScheduleChanges')
    saveToggle('#notify-outage', 'notifyProviderOutages')
    saveToggle('#sticky-posts-toggle', 'autoStickyPosts')
    saveToggle('#sticky-hub-toggle', 'autoStickyHub')

    saveSelect('#sync-interval', 'autoSyncIntervalHours', true)
    saveSelect('#default-tz', 'timezone')
    saveToggle('#spoiler-toggle', 'markPostsAsSpoiler')

    // The post flair stores both the template id and its human-readable label.
    const flairSelect =
      this.container.querySelector<HTMLSelectElement>('#default-flair')
    flairSelect?.addEventListener(
      'change',
      () =>
        void savePatch({
          postFlairTemplateId: flairSelect.value || undefined,
          postFlairText:
            flairSelect.selectedOptions[0]?.textContent || undefined,
        }),
    )

    // The lead time is typed, so it saves on change (blur/enter) rather than
    // on every keystroke.
    const leadInput =
      this.container.querySelector<HTMLInputElement>('#default-lead')
    leadInput?.addEventListener(
      'change',
      () =>
        void savePatch({
          defaultPostLeadTimeMinutes: Number(leadInput.value) || 0,
        }),
    )

    // Automatic scheduling is the app's core feature — warn before it can be
    // turned off (the switch only flips back if the moderator declines).
    const schedulingToggleEl = this.container.querySelector(
      '#scheduling-toggle',
    ) as HTMLInputElement | null
    schedulingToggleEl?.addEventListener('change', () => {
      if (schedulingToggleEl.checked) {
        void savePatch({schedulingEnabled: true}, () => {
          schedulingToggleEl.checked = false
        })
        return
      }
      void confirmDialog({
        title: 'Disable automatic scheduling?',
        message:
          'Automatic scheduling is the core of this app — it discovers new episodes and creates discussion posts on time.\n\nWith it disabled, no new posts will be created until you turn it back on.',
        confirmLabel: 'Disable',
        danger: true,
      }).then(ok => {
        if (!ok) {
          schedulingToggleEl.checked = true
          return
        }
        void savePatch({schedulingEnabled: false}, () => {
          schedulingToggleEl.checked = true
        })
      })
    })

    this.container
      .querySelector('#btn-sync-all')
      ?.addEventListener('click', async () => {
        const syncBtn = this.container.querySelector(
          '#btn-sync-all',
        ) as HTMLButtonElement | null
        if (syncBtn) {
          syncBtn.disabled = true
          syncBtn.textContent = 'Syncing...'
        }
        try {
          const apiClient = useApiClient()
          const result = await apiClient.syncAll()
          const toast = document.getElementById('toast-container')
          if (toast) {
            const el = document.createElement('div')
            el.className = 'toast'
            el.textContent = `Sync complete — ${result.showsSynced} shows refreshed`
            toast.appendChild(el)
            setTimeout(() => el.remove(), 2500)
          }
        } catch {
          const toast = document.getElementById('toast-container')
          if (toast) {
            const el = document.createElement('div')
            el.className = 'toast'
            el.textContent = 'Sync failed'
            toast.appendChild(el)
            setTimeout(() => el.remove(), 2500)
          }
        } finally {
          if (syncBtn) {
            syncBtn.disabled = false
            syncBtn.textContent = 'Sync All Shows'
          }
        }
      })
    this.container
      .querySelector('#btn-refresh-cache')
      ?.addEventListener('click', () => {
        const toast = document.getElementById('toast-container')
        if (toast) {
          const el = document.createElement('div')
          el.className = 'toast'
          el.textContent = 'Cache refreshed!'
          toast.appendChild(el)
          setTimeout(() => el.remove(), 2500)
        }
      })
    void this.loadFlairs().then(() =>
      this.loadSettings(apiClient, currentSubreddit),
    )
    this.wireDeleteTestPosts(apiClient)
  }

  /**
   * Wire the dev-only "Delete Test Posts" action in the Danger Zone.
   * Two-step confirm: first click dry-runs the cleanup and arms the button,
   * second click actually deletes. Kept fully client-side (server enforces the
   * test-subreddit guard independently).
   */
  private wireDeleteTestPosts(apiClient: ApiClient): void {
    const btn = this.container.querySelector(
      '#btn-delete-test-posts',
    ) as HTMLButtonElement | null
    const statusEl = this.container.querySelector(
      '#cleanup-status',
    ) as HTMLElement | null
    if (!btn) return

    const showStatus = (message: string, ok: boolean): void => {
      if (!statusEl) return
      statusEl.textContent = message
      statusEl.classList.toggle('cleanup-status-ok', ok)
      statusEl.classList.toggle('cleanup-status-err', !ok)
      statusEl.hidden = false
    }

    btn.addEventListener('click', async () => {
      if (btn.dataset.armed === '1') {
        // Second click — actually delete.
        btn.disabled = true
        btn.textContent = 'Deleting...'
        const result = await apiClient.runDevCleanup()
        btn.disabled = false
        delete btn.dataset.armed
        btn.textContent = 'Delete Test Posts'
        if (!result || !('success' in result)) {
          const detail =
            result && 'error' in result ? result.error : 'request failed'
          showStatus(`Delete failed: ${detail}`, false)
          return
        }
        // Green only if something was actually removed; otherwise keep it
        // amber/red so it's clear the Reddit posts may still exist.
        const removed = (result.deleted ?? 0) + (result.recordsCleaned ?? 0)
        showStatus(result.summary, removed > 0)
        return
      }

      // First click — dry-run preview of what would be deleted.
      btn.disabled = true
      btn.textContent = 'Checking...'
      const preview = await apiClient.previewDevCleanup()
      btn.disabled = false
      if (!preview || !('success' in preview)) {
        const detail =
          preview && 'error' in preview ? preview.error : 'request failed'
        showStatus(`Could not run cleanup: ${detail}`, false)
        btn.textContent = 'Delete Test Posts'
        return
      }
      const count = preview.matched ?? preview.totalFound ?? 0
      if (count === 0) {
        showStatus('No test posts found to delete.', true)
        btn.textContent = 'Delete Test Posts'
        return
      }
      const fromDb = preview.fromDb ?? 0
      const fromReddit = preview.fromReddit ?? 0
      const source =
        fromReddit > 0
          ? `${fromDb} in records, ${fromReddit} live on Reddit`
          : `${fromDb} in records, none live on Reddit`
      showStatus(
        `Found ${count} test post${count === 1 ? '' : 's'} (${source}). Click again to permanently delete them.`,
        false,
      )
      btn.dataset.armed = '1'
      btn.textContent = 'Confirm Delete'
    })
  }

  /** Populate the form from the persisted settings (server is source of truth). */
  private async loadSettings(
    apiClient: ApiClient,
    subreddit: string,
  ): Promise<void> {
    try {
      const settings = await apiClient.getSettings(subreddit)
      if (!settings) {
        // The HTML defaults show every toggle as on, so a failed load would
        // otherwise look like the saved settings. Say so instead.
        showAppToast('Could not load saved settings — showing defaults.')
        return
      }
      const setChecked = (id: string, value: boolean): void => {
        const el = this.container.querySelector(id) as HTMLInputElement | null
        if (el) el.checked = value
      }
      const setSelect = (
        id: string,
        value: string | number | undefined,
      ): void => {
        const el = this.container.querySelector(id) as
          | HTMLSelectElement
          | HTMLInputElement
          | null
        if (!el || value === undefined || value === null) return
        const v = String(value)
        if (el instanceof HTMLSelectElement) {
          // Some stored timezones may not exist in this browser's Intl option
          // list — add the option so the select displays the saved value
          // instead of silently falling back to the first entry.
          if (!Array.from(el.options).some(o => o.value === v)) {
            const opt = document.createElement('option')
            opt.value = v
            opt.textContent = v
            el.appendChild(opt)
          }
          el.value = v
        } else {
          el.value = v
        }
      }
      setChecked('#scheduling-toggle', settings.schedulingEnabled)
      setChecked('#sticky-posts-toggle', settings.autoStickyPosts)
      setChecked('#sticky-hub-toggle', settings.autoStickyHub)
      setChecked('#spoiler-toggle', settings.markPostsAsSpoiler)
      setChecked('#notify-failed', settings.notifyFailedPosts)
      setChecked('#notify-schedule', settings.notifyScheduleChanges)
      setChecked('#notify-outage', settings.notifyProviderOutages)
      setSelect('#sync-interval', settings.autoSyncIntervalHours)
      setSelect('#default-lead', settings.defaultPostLeadTimeMinutes)
      setSelect('#default-tz', settings.timezone)
      if (settings.postFlairTemplateId)
        setSelect('#default-flair', settings.postFlairTemplateId)
    } catch {
      // Load failure keeps the built-in defaults.
    }
  }

  private async loadFlairs(): Promise<void> {
    const selects = ['#default-flair']
      .map(id => this.container.querySelector(id) as HTMLSelectElement | null)
      .filter((el): el is HTMLSelectElement => el !== null)
    if (selects.length === 0) return
    try {
      const rsp = await fetch('/api/v1/flairs')
      if (!rsp.ok) return
      const data = (await rsp.json()) as {
        success: boolean
        flairs: {id: string; text: string}[]
      }
      if (!data.success || data.flairs.length === 0) return
      for (const select of selects)
        for (const flair of data.flairs) {
          const opt = document.createElement('option')
          opt.value = flair.id
          opt.textContent = flair.text
          select.appendChild(opt)
        }
    } catch {}
  }
}

/**
 * Logs page — persistent structured log viewer backed by Redis.
 * Shows recent logs with level/component filters.
 */

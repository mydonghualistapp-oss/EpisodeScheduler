export class LogsPage {
  private container: HTMLElement
  private refreshInterval: ReturnType<typeof setInterval> | null = null

  constructor(container: HTMLElement) {
    this.container = container
    this.render()
  }

  private render(): void {
    this.container.innerHTML = `
      <div class="page-inner">
        <div class="page-header">
          <h2>Logs</h2>
          <p class="page-subtitle">Persistent log viewer — survives restarts</p>
        </div>
        <div class="logs-toolbar" style="display:flex;gap:8px;margin-bottom:12px;align-items:center;flex-wrap:wrap;">
          <select id="log-level" class="form-input" style="width:auto;min-width:100px;">
            <option value="">All levels</option>
            <option value="info">Info</option>
            <option value="warn">Warning</option>
            <option value="error">Error</option>
            <option value="debug">Debug</option>
          </select>
          <input id="log-component" class="form-input" style="width:auto;min-width:140px;" placeholder="Filter component..." />
          <button id="log-refresh" class="btn">Refresh</button>
          <button id="log-copy" class="btn">📋 Copy</button>
          <button id="log-clear" class="btn" style="color:var(--danger);">Clear Logs</button>
          <label style="font-size:12px;color:var(--text-secondary);display:flex;align-items:center;gap:4px;">
            <input type="checkbox" id="log-auto-refresh" checked /> Auto-refresh
          </label>
        </div>
        <div id="log-entries" style="font-family:var(--font-mono);font-size:12px;background:var(--card-bg);border:1px solid var(--border);border-radius:var(--radius);padding:12px;max-height:calc(100vh - 200px);overflow-y:auto;white-space:pre-wrap;word-break:break-all;">
          Loading...
        </div>
      </div>
    `

    const levelSelect = this.container.querySelector(
      '#log-level',
    ) as HTMLSelectElement
    const compInput = this.container.querySelector(
      '#log-component',
    ) as HTMLInputElement
    const refreshBtn = this.container.querySelector(
      '#log-refresh',
    ) as HTMLButtonElement
    const clearBtn = this.container.querySelector(
      '#log-clear',
    ) as HTMLButtonElement
    const autoRefresh = this.container.querySelector(
      '#log-auto-refresh',
    ) as HTMLInputElement

    levelSelect.addEventListener('change', () => void this.loadLogs())
    compInput.addEventListener('input', () => void this.loadLogs())
    refreshBtn.addEventListener('click', () => void this.loadLogs())
    const copyBtn = this.container.querySelector(
      '#log-copy',
    ) as HTMLButtonElement
    copyBtn.addEventListener('click', () => this.copyLogs())
    clearBtn.addEventListener('click', () => void this.clearLogs())
    autoRefresh.addEventListener('change', () => {
      if (autoRefresh.checked) {
        this.startAutoRefresh()
      } else {
        this.stopAutoRefresh()
      }
    })

    void this.loadLogs()
    this.startAutoRefresh()
  }

  private async loadLogs(): Promise<void> {
    const el = this.container.querySelector('#log-entries')
    if (!el) return

    try {
      const level =
        (this.container.querySelector('#log-level') as HTMLSelectElement)
          ?.value || ''
      const component =
        (this.container.querySelector('#log-component') as HTMLInputElement)
          ?.value || ''

      const params = new URLSearchParams({limit: '300'})
      if (level) params.set('level', level)
      if (component) params.set('component', component)

      const rsp = await fetch(`/api/v1/logs?${params}`)
      const data = (await rsp.json()) as {
        success: boolean
        data: Array<{
          id: string
          timestamp: string
          level: string
          component: string
          message: string
        }>
      }

      if (!data.success || !data.data.length) {
        el.innerHTML =
          '<span style="color:var(--text-tertiary);">No log entries found.</span>'
        return
      }

      const levelColors: Record<string, string> = {
        info: 'var(--text-secondary)',
        warn: 'var(--warning)',
        error: 'var(--danger)',
        debug: 'var(--text-tertiary)',
      }

      el.innerHTML = data.data
        .map(e => {
          const ts = new Date(e.timestamp).toLocaleTimeString('en-US', {
            hour12: false,
          })
          const color = levelColors[e.level] || 'var(--text-secondary)'
          const comp = e.component.padEnd(18)
          const msg = this.esc(e.message)
          return `<div style="margin-bottom:2px;"><span style="color:var(--text-tertiary);">${ts}</span> <span style="color:${color};font-weight:600;">[${e.level.toUpperCase().padEnd(5)}]</span> <span style="color:var(--primary);">${comp}</span> ${msg}</div>`
        })
        .join('')
    } catch (err) {
      el.innerHTML = `<span style="color:var(--danger);">Failed to load logs: ${err instanceof Error ? err.message : String(err)}</span>`
    }
  }

  private copyLogs(): void {
    const el = this.container.querySelector('#log-entries')
    if (!el) return
    const text = (el as HTMLElement).innerText || el.textContent || ''
    navigator.clipboard.writeText(text).then(() => {
      const btn = this.container.querySelector('#log-copy') as HTMLButtonElement
      if (btn) {
        const orig = btn.textContent
        btn.textContent = '✓ Copied'
        setTimeout(() => {
          btn.textContent = orig
        }, 1500)
      }
    })
  }

  private async clearLogs(): Promise<void> {
    try {
      await fetch('/api/v1/logs/clear', {method: 'POST'})
      void this.loadLogs()
    } catch {}
  }

  private startAutoRefresh(): void {
    this.stopAutoRefresh()
    this.refreshInterval = setInterval(() => void this.loadLogs(), 10_000)
  }

  private stopAutoRefresh(): void {
    if (this.refreshInterval) {
      clearInterval(this.refreshInterval)
      this.refreshInterval = null
    }
  }

  destroy(): void {
    this.stopAutoRefresh()
  }

  private esc(text: string): string {
    const div = document.createElement('div')
    div.textContent = text
    return div.innerHTML
  }
}

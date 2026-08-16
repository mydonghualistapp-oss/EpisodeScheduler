/**
 * Main entry point for the Episode Scheduler WebView app.
 * Handles landing page, expanded mode, and mounts components.
 */

import {
  addWebViewModeListener,
  context,
  getWebViewMode,
  requestExpandedMode,
} from '@devvit/web/client'
import type {PublicCountdownItem} from '../shared/api.ts'
import {useApiClient} from './hooks/useApiClient.ts'
import {
  CountdownPage,
  DashboardPage,
  GeneralSettingsPage,
  PostSettingsPage,
  SearchPage,
  TemplatesPage,
} from './pages/index.ts'

const OPENED_KEY = 'ep-dash-open'
const isMobile = context.client != null

// Whether the current viewer is a moderator of the installed subreddit.
// Defaults to true (full dashboard) until the public session endpoint
// resolves, so moderators never see a locked flash.
let isModerator = true
let landingTickerId = 0

// Mobile workaround: reload if webview was hidden > 8s to prevent blank screen
function installReloadOnReturn(): void {
  if (!isMobile) return
  let wasVisible = document.visibilityState === 'visible'
  let hiddenAt: number | null = null
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') {
      if (wasVisible) hiddenAt = Date.now()
    } else if (document.visibilityState === 'visible') {
      wasVisible = true
      if (hiddenAt != null) {
        const hidden = Date.now() - hiddenAt
        hiddenAt = null
        if (hidden > 8000) window.location.reload()
      }
    }
  })
}

// Show the dashboard when the webview is expanded (fullscreen) and the
// landing page when inline. Desktop in particular can report the expanded
// mode asynchronously after load, so this is applied on every signal: init,
// a delayed re-check, the mode-change listener, and window focus (which
// fires when returning from fullscreen).
function applyPresentation(): void {
  const expanded = getWebViewMode() === 'expanded'
  // IMPORTANT: never set the landing's inline display to '' — the landing's
  // `display:flex` lives only in its style attribute, so clearing the inline
  // property destroys the flex layout (children lose align-items:center and
  // hug the left padding — the "gutter" look). Always set an explicit value.
  document
    .getElementById('landing-page')
    ?.style.setProperty('display', expanded ? 'none' : 'flex')
  document
    .getElementById('app-layout-wrapper')
    ?.style.setProperty('display', expanded ? '' : 'none')
  // Inline webviews (desktop posts) auto-size to content — don't force the
  // body to full viewport height, or the landing stretches full-page. The
  // expanded (fullscreen) webview still needs the full height.
  document.body.style.minHeight = expanded ? '100dvh' : 'auto'
}

function installModeListener(): void {
  window.addEventListener('focus', () => {
    applyPresentation()
    try {
      localStorage.removeItem(OPENED_KEY)
    } catch {}
  })
  addWebViewModeListener(applyPresentation)
}

function expandView(event: Event): void {
  try {
    requestExpandedMode(event as MouseEvent, isMobile ? 'mobile' : 'desktop')
  } catch (err) {
    console.error('Failed to expand:', err)
  }
}

function escapeHtml(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;')
}

/** Activate a sidebar page by name (toggles .active on sidebar + page). */
function activatePage(page: string): void {
  document.querySelectorAll('.sidebar-item').forEach(item => {
    item.classList.toggle('active', (item as HTMLElement).dataset.page === page)
  })
  document.querySelectorAll('.page').forEach(p => {
    p.classList.toggle('active', p.id === `page-${page}`)
  })
}

/** Tick the landing countdown digits once. */
function tickLandingCountdown(): void {
  const root = document.getElementById('landing-countdown')
  const block = root?.querySelector<HTMLElement>('.countdown-block')
  if (!root || !block) return

  const targetMs = Number(block.getAttribute('data-target') || 0)
  const diff = Math.max(0, targetMs - Date.now())
  const days = Math.floor(diff / 86_400_000)
  const hours = Math.floor((diff % 86_400_000) / 3_600_000)
  const mins = Math.floor((diff % 3_600_000) / 60_000)
  const secs = Math.floor((diff % 60_000) / 1000)

  const set = (unit: string, value: number): void => {
    const el = block.querySelector(`[data-unit="${unit}"]`)
    if (el) el.textContent = String(value)
  }
  set('days', days)
  set('hours', hours)
  set('mins', mins)
  set('secs', secs)
}

/**
 * Show a compact live countdown to the next episode on the landing page.
 * Visible to everyone — it's public schedule info served by the no-auth
 * /api/public/countdowns endpoint.
 */
function renderLandingCountdown(items: PublicCountdownItem[]): void {
  const el = document.getElementById('landing-countdown')
  if (!el) return
  window.clearInterval(landingTickerId)

  if (items.length === 0) {
    el.style.display = 'none'
    return
  }

  // Items arrive pre-sorted by air time (earliest first).
  const item = items[0]
  if (!item) {
    el.style.display = 'none'
    return
  }
  const now = Date.now()
  const airMs = new Date(item.airDateTimeUtc).getTime()
  const postMs = item.postAtUtc ? new Date(item.postAtUtc).getTime() : airMs
  // Count down to the post going live; once it's live but not yet aired,
  // keep counting down to the air time instead of sitting at zeros.
  const targetMs = postMs <= now ? airMs : postMs

  const tz = Intl.DateTimeFormat().resolvedOptions().timeZone
  const airText = new Intl.DateTimeFormat('en-US', {
    timeZone: tz,
    weekday: 'short',
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  }).format(new Date(airMs))

  el.innerHTML = `
    <div class="countdown-block" style="background:var(--card-bg);" data-target="${targetMs}">
      <div class="countdown-info">
        <span class="countdown-badge">Next Episode</span>
        <div class="countdown-label">
          <span class="countdown-show-title">${escapeHtml(item.showTitle)} <span class="countdown-year">(${item.showYear || ''})</span></span>
          <span class="countdown-airdate">EP ${item.episodeNumber} • Airs ${escapeHtml(airText)}</span>
        </div>
      </div>
      <div class="countdown-digits">
        <div class="digit-group"><span class="digit-value" data-unit="days">0</span><span class="digit-label">DAYS</span></div>
        <div class="digit-group"><span class="digit-value" data-unit="hours">0</span><span class="digit-label">HOURS</span></div>
        <div class="digit-group"><span class="digit-value" data-unit="mins">0</span><span class="digit-label">MINS</span></div>
        <div class="digit-group"><span class="digit-value" data-unit="secs">0</span><span class="digit-label">SEC</span></div>
      </div>
    </div>`
  el.style.display = ''
  tickLandingCountdown()
  landingTickerId = window.setInterval(tickLandingCountdown, 1000)
}

/**
 * Non-mods get a read-only view: only the Countdown page, a notice that
 * management tools are mod-only, and a relabeled landing button. The server
 * independently enforces this on every gated endpoint — this is UI only.
 */
function applyAccessState(): void {
  const locked = !isModerator
  document.body.classList.toggle('moderator-locked', locked)

  document.querySelectorAll<HTMLElement>('.sidebar-item').forEach(item => {
    item.style.display =
      locked && item.dataset.page !== 'countdown' ? 'none' : ''
  })

  const notice = document.getElementById('public-notice')
  if (notice) notice.style.display = locked ? 'flex' : 'none'

  if (locked) {
    const btn = document.getElementById('btn-open-dashboard')
    if (btn) btn.textContent = 'View Countdowns'
    activatePage('countdown')
  }
}

function init(): void {
  installReloadOnReturn()
  installModeListener()

  // Expand button - DON'T show dashboard in inline webview
  // The expanded webview will skip the landing and show dashboard
  document
    .getElementById('btn-open-dashboard')
    ?.addEventListener('click', e => {
      expandView(e)
    })

  // Initialize page containers
  const dashboardEl = document.getElementById('page-dashboard')!
  const searchEl = document.getElementById('page-search')!
  const postSettingsEl = document.getElementById('page-postsettings')!
  const countdownEl = document.getElementById('page-countdown')!
  const templatesEl = document.getElementById('page-templates')!
  const settingsEl = document.getElementById('page-settings')!

  // Apply the expanded/inline presentation, re-checking shortly after load
  // because desktop can report the expanded mode asynchronously.
  applyPresentation()
  setTimeout(applyPresentation, 250)
  setTimeout(applyPresentation, 1000)

  // Mount pages
  new DashboardPage(dashboardEl)
  new SearchPage(searchEl)
  new PostSettingsPage(postSettingsEl)
  new CountdownPage(countdownEl)
  new TemplatesPage(templatesEl)
  new GeneralSettingsPage(settingsEl)

  // Sidebar navigation
  document.querySelectorAll('.sidebar-item').forEach(item => {
    item.addEventListener('click', () => {
      const page = (item as HTMLElement).dataset.page!
      activatePage(page)
    })
  })

  // Public shell data — safe for everyone (no auth): the viewer's own mod
  // status (decides locked vs full dashboard) and the next-episode countdown
  // for the landing page.
  const api = useApiClient()
  void (async () => {
    const [session, countdowns] = await Promise.all([
      api.getSession(),
      api.getPublicCountdowns(),
    ])
    isModerator = session.isModerator
    renderLandingCountdown(countdowns)
    applyAccessState()
  })()
}

// Wait for DOM to be ready
if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', init)
} else {
  init()
}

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
// Defaults to false — the dashboard post is public, so most viewers are
// non-mods. The correct value arrives from the public session endpoint; until
// it does (sessionResolved = false) the mod-dependent UI is held hidden so it
// never flashes a wrong label or layout.
let isModerator = false
let sessionResolved = false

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
  const landing = document.getElementById('landing-page')
  const appLayout = document.getElementById('app-layout-wrapper')

  // Until the session endpoint resolves we don't know whether this viewer is
  // a moderator, so the mod-dependent views (landing CTA label, dashboard vs
  // countdown-only layout) must not render yet — show a neutral loading state
  // instead. This prevents the "Start Scheduling → View Countdowns" swap.
  if (!sessionResolved) {
    landing?.style.setProperty('display', expanded ? 'none' : 'flex')
    appLayout?.style.setProperty('display', 'none')
    document
      .getElementById('app-loading')
      ?.style.setProperty('display', expanded ? 'flex' : 'none')
    document.body.style.minHeight = expanded ? '100dvh' : 'auto'
    return
  }

  landing?.style.setProperty('display', expanded ? 'none' : 'flex')
  appLayout?.style.setProperty('display', expanded ? '' : 'none')
  document
    .getElementById('app-loading')
    ?.style.setProperty('display', 'none')
  // Inline webviews (desktop posts) auto-size to content — don't force the
  // body to full viewport height, or the landing stretches full-page. The
  // expanded (fullscreen) webview still needs the full height.
  document.body.style.minHeight = expanded ? '100dvh' : 'auto'
}

/**
 * The landing CTA reads differently for mods ("Start Scheduling") and non-mods
 * ("View Countdowns"), but that's only known after the session resolves. Keep
 * it invisible until then (visibility, not display, so the layout doesn't
 * jump) and reveal it once with the correct label — never a swap.
 */
function renderLandingButton(): void {
  const btn = document.getElementById('btn-open-dashboard')
  if (!btn) return
  if (!sessionResolved) {
    btn.style.visibility = 'hidden'
    return
  }
  btn.textContent = isModerator ? 'Start Scheduling' : 'View Countdowns'
  btn.style.visibility = 'visible'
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

/** Activate a sidebar page by name (toggles .active on sidebar + page). */
function activatePage(page: string): void {
  document.querySelectorAll('.sidebar-item').forEach(item => {
    item.classList.toggle('active', (item as HTMLElement).dataset.page === page)
  })
  document.querySelectorAll('.page').forEach(p => {
    p.classList.toggle('active', p.id === `page-${page}`)
  })
}

/**
 * Non-mods get a read-only view: only the Countdown page and a notice that
 * management tools are mod-only (the landing CTA label is handled by
 * renderLandingButton). The server independently enforces this on every
 * gated endpoint — this is UI only.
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
  // because desktop can report the expanded mode asynchronously. While the
  // session is pending the mod-dependent views stay hidden (see
  // applyPresentation).
  renderLandingButton()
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

  // Public session — the viewer's own mod status decides whether they get the
  // full dashboard or the locked countdown-only view. The server enforces
  // this independently; this only picks which UI to draw. The mod-dependent
  // views stay hidden until it resolves so they never flash the wrong state.
  const api = useApiClient()
  void (async () => {
    const session = await api.getSession()
    isModerator = session.isModerator
    sessionResolved = true
    renderLandingButton()
    applyAccessState()
    applyPresentation()
  })()
}

// Wait for DOM to be ready
if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', init)
} else {
  init()
}

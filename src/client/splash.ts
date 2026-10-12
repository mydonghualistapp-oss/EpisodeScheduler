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
  LogsPage,
  PostSettingsPage,
  PostsPage,
  SearchPage,
  TemplatesPage,
} from './pages/index.ts'

const OPENED_KEY = 'ep-dash-open'
// iOS detection: the Reddit iOS webview is WKWebView (Safari engine). Detect it
// explicitly so mobile-only workarounds (reload-on-return, expanded-mode
// handling) apply even if the Devvit `context.client` bridge reports null.
const isIOS =
  /iPad|iPhone|iPod/.test(navigator.userAgent) ||
  (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1)
const isMobile = context.client != null || isIOS

// Whether the current viewer is a moderator of the installed subreddit.
// Defaults to false — the dashboard post is public, so most viewers are
// non-mods. The correct value arrives from the public session endpoint; until
// it does (sessionResolved = false) the mod-dependent UI is held hidden so it
// never flashes a wrong label or layout.
let isModerator = false
let sessionResolved = false
let subredditName = ''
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
  const landing = document.getElementById('landing-page')
  const appLayout = document.getElementById('app-layout-wrapper')

  // Until the session endpoint resolves we don't know whether this viewer is
  // a moderator, so the mod-dependent views (landing CTA label, dashboard vs
  // countdown-only layout) must not render yet — show a neutral loading state
  // instead. This prevents the "Start Scheduling → View Countdowns" swap.
  if (!sessionResolved) {
    // While the session is pending we also can't fully trust the reported
    // mode (desktop reports it asynchronously), so hold the landing in every
    // mode and never stretch the body. The resolved branch below switches to
    // the true presentation once both the mode and session have settled.
    landing?.style.setProperty('display', 'flex')
    appLayout?.style.setProperty('display', 'none')
    document.getElementById('app-loading')?.style.setProperty('display', 'none')
    document.body.classList.remove('webview-expanded')
    return
  }

  landing?.style.setProperty('display', expanded ? 'none' : 'flex')
  appLayout?.style.setProperty('display', expanded ? '' : 'none')
  document.getElementById('app-loading')?.style.setProperty('display', 'none')
  // Inline webviews (desktop posts) auto-size to content — don't force the
  // body to full viewport height, or the landing stretches full-page. The
  // expanded (fullscreen) webview still needs the full height. The class is
  // toggled here; the CSS default is content-sized, so even a missed/late
  // mode report can never leave the inline view stretched.
  document.body.classList.toggle('webview-expanded', expanded)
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

function escapeHtml(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;')
}

/** Live-update the digit blocks on the non-mod landing countdowns. */
function tickUserCountdown(): void {
  const root = document.getElementById('landing-user-countdown')
  if (!root) return
  const now = Date.now()
  for (const block of root.querySelectorAll<HTMLElement>('.countdown-block')) {
    const targetMs = Number(block.getAttribute('data-target') || 0)
    const diff = Math.max(0, targetMs - now)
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
}

/**
 * Render the single next-episode countdown card on the non-mod landing page.
 * Shows only the earliest upcoming episode — the expanded Countdown page
 * (reached via the "View all countdowns" link or the main CTA) shows every
 * tracked show. The landing stays a normal scrollable page: no internal
 * scroll container is added here.
 */
function renderUserCountdown(items: PublicCountdownItem[]): void {
  const root = document.getElementById('landing-user-countdown')
  if (!root) return
  window.clearInterval(landingTickerId)

  if (items.length === 0) {
    root.innerHTML =
      '<div class="empty-state" style="padding:16px;">No upcoming episodes scheduled yet.</div>'
    return
  }

  // Items arrive pre-sorted by air time (earliest first) — show only the next one.
  const item = items[0]
  if (!item) {
    root.innerHTML =
      '<div class="empty-state" style="padding:16px;">No upcoming episodes scheduled yet.</div>'
    return
  }
  const tz = Intl.DateTimeFormat().resolvedOptions().timeZone
  const airFmt = new Intl.DateTimeFormat('en-US', {
    timeZone: tz,
    weekday: 'short',
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  })

  const now = Date.now()
  const airMs = new Date(item.airDateTimeUtc).getTime()
  const isLive = item.postStatus === 'posted'
  const scheduledMs = item.postScheduledAt
    ? new Date(item.postScheduledAt).getTime()
    : null
  const airText = airFmt.format(new Date(airMs))
  const releaseType = item.type
    ? item.type.charAt(0).toUpperCase() + item.type.slice(1)
    : 'TV'
  const badge = item.network
    ? `EP ${item.episodeNumber} • ${releaseType} (${item.network})`
    : `EP ${item.episodeNumber} • ${releaseType}`

  // Count down based on the ACTUAL post record, never a pure forecast: only a
  // 'posted' thread is labeled "Post is live". A scheduled post counts to its
  // real scheduledAt; if that already passed with no thread yet, we show the
  // air time with an honest "Post due" label.
  let targetMs = airMs
  let airLabel = `Airs ${airText}`
  if (isLive) {
    airLabel = `Post is live — Airs ${airText}`
  } else if (item.postStatus === 'scheduled' && scheduledMs !== null) {
    if (scheduledMs > now) {
      targetMs = scheduledMs
      airLabel = `Post goes live ${airFmt.format(new Date(scheduledMs))} · Airs ${airText}`
    } else {
      airLabel = `Post due — Airs ${airText}`
    }
  } else if (item.postStatus === 'pending') {
    airLabel = `Pending — Airs ${airText}`
  } else if (
    item.postStatus === 'posting' ||
    item.postStatus === 'retrying' ||
    item.postStatus === 'failed'
  ) {
    airLabel = `Post ${
      item.postStatus === 'failed' ? 'failed' : 'in progress'
    } — Airs ${airText}`
  }

  // When the subreddit tracks more than one show, offer a link to the full
  // Countdown page (expanded view) instead of stacking cards on the landing.
  const viewAllLink =
    items.length > 1
      ? `<button type="button" id="landing-view-all" style="display:inline-flex;align-items:center;gap:6px;margin-top:12px;background:none;border:none;color:var(--primary);font-family:var(--font-body);font-size:13px;font-weight:600;cursor:pointer;padding:6px 10px;">View all countdowns &rarr;</button>`
      : ''

  root.innerHTML = `
    <div class="countdown-block" style="background:var(--card-bg);padding:14px 16px;margin-bottom:0;" data-target="${targetMs}">
      <div class="countdown-info">
        <span class="countdown-badge">Next Episode</span>
        <div class="countdown-label">
          <span class="countdown-show-title">${escapeHtml(item.showTitle)} <span class="countdown-year">(${item.showYear || ''})</span></span>
          <span class="countdown-airdate">${escapeHtml(badge)} — ${escapeHtml(airLabel)}</span>
        </div>
      </div>
      <div class="countdown-digits">
        <div class="digit-group"><span class="digit-value" data-unit="days">0</span><span class="digit-label">DAYS</span></div>
        <div class="digit-group"><span class="digit-value" data-unit="hours">0</span><span class="digit-label">HOURS</span></div>
        <div class="digit-group"><span class="digit-value" data-unit="mins">0</span><span class="digit-label">MINS</span></div>
        <div class="digit-group"><span class="digit-value" data-unit="secs">0</span><span class="digit-label">SEC</span></div>
      </div>
    </div>
    ${viewAllLink}`

  document
    .getElementById('landing-view-all')
    ?.addEventListener('click', e => expandView(e))

  tickUserCountdown()
  landingTickerId = window.setInterval(tickUserCountdown, 1000)
}

/**
 * Switch the landing content between the mod marketing page, the non-mod
 * welcome + countdown page, and a neutral loading skeleton while the session
 * is still resolving. Called at init (pending) and again once the session
 * arrives, so no wrong variant is ever shown.
 */
function renderLandingAccess(countdowns: PublicCountdownItem[]): void {
  const modContent = document.getElementById('landing-mod-content')
  const userContent = document.getElementById('landing-user-content')
  const loading = document.getElementById('landing-loading')

  if (!sessionResolved) {
    modContent?.style.setProperty('display', 'none')
    userContent?.style.setProperty('display', 'none')
    loading?.style.setProperty('display', 'flex')
    return
  }

  loading?.style.setProperty('display', 'none')

  if (isModerator) {
    modContent?.style.setProperty('display', '')
    userContent?.style.setProperty('display', 'none')
    return
  }

  modContent?.style.setProperty('display', 'none')
  userContent?.style.setProperty('display', 'flex')

  const welcome = document.getElementById('landing-welcome')
  if (welcome) {
    const pretty = subredditName
      ? subredditName.charAt(0).toUpperCase() + subredditName.slice(1)
      : ''
    welcome.textContent = pretty ? `Welcome to r/${pretty}` : 'Welcome!'
  }

  renderUserCountdown(countdowns)
}

function installModeListener(): void {
  window.addEventListener('focus', () => {
    applyPresentation()
    try {
      localStorage.removeItem(OPENED_KEY)
    } catch {}
  })
  // iOS can change the reported mode / viewport on rotation, resize, or when
  // the Reddit app's bottom bar collapses — re-run the presentation so the
  // landing/dashboard swap and expanded-height class stay correct.
  window.addEventListener('resize', applyPresentation)
  window.addEventListener('orientationchange', () => {
    setTimeout(applyPresentation, 200)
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
 * Non-mods get a read-only view: only the Countdown page and a "View
 * Countdowns" CTA on the landing (handled by renderLandingButton). The server
 * independently enforces this on every gated endpoint — this is UI only.
 */
function applyAccessState(): void {
  const locked = !isModerator
  document.body.classList.toggle('moderator-locked', locked)

  document.querySelectorAll<HTMLElement>('.sidebar-item').forEach(item => {
    item.style.display =
      locked && item.dataset.page !== 'countdown' ? 'none' : ''
  })

  if (locked) {
    activatePage('countdown')
  }
}

function init(): void {
  // iOS/WebView diagnostics — the Devvit iOS webview can fail silently, so log
  // the environment plus every uncaught error/rejection to make the failure
  // point visible in the playtest console instead of a blank screen.
  if (isIOS) document.documentElement.classList.add('ios')
  console.log(
    `[webview] init: isMobile=${isMobile} isIOS=${isIOS} ` +
      `mode=${getWebViewMode()} ua=${navigator.userAgent}`,
  )
  window.addEventListener('error', e => {
    console.error(
      `[webview] uncaught error: ${e.message} (${e.filename}:${e.lineno})`,
    )
  })
  window.addEventListener('unhandledrejection', e => {
    console.error('[webview] unhandled rejection:', e.reason)
  })

  installReloadOnReturn()
  installModeListener()

  // The landing description (and non-mod welcome) must always be centered.
  // Some webview builds don't apply inherited text-align to <p>, and the HTML
  // shell can lag behind the JS bundle — so force it at runtime, which deploys
  // reliably via the watch.
  document
    .querySelectorAll<HTMLElement>(
      '#landing-mod-content > p, #landing-user-content > p',
    )
    .forEach(p => {
      p.style.textAlign = 'center'
      // Force block display: text-align is inert on flex/grid/inline boxes,
      // and getComputedStyle reports "center" regardless — so if any webview
      // framework CSS makes <p> a flex container, this restores real centering.
      p.style.display = 'block'
      // Center the box itself (same fix that centered the card grid): this
      // webview can leave width:100%+max-width flex items left-shifted, so
      // auto margins guarantee the paragraph sits on the page axis.
      p.style.marginLeft = 'auto'
      p.style.marginRight = 'auto'
    })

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
  // applyPresentation and renderLandingAccess).
  renderLandingAccess([])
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

  // Logs + Posts pages — mounted lazily on first visit to avoid unnecessary API calls
  const logsEl = document.getElementById('page-logs')!
  const postsEl = document.getElementById('page-posts')!
  let logsPage: LogsPage | null = null
  let postsPage: PostsPage | null = null
  document.querySelectorAll('.sidebar-item').forEach(item => {
    item.addEventListener('click', () => {
      const page = (item as HTMLElement).dataset.page!
      if (page === 'logs' && !logsPage) {
        logsPage = new LogsPage(logsEl)
      }
      if (page === 'posts' && !postsPage) {
        postsPage = new PostsPage(postsEl)
      }
    })
  })

  // Sidebar navigation
  document.querySelectorAll('.sidebar-item').forEach(item => {
    item.addEventListener('click', () => {
      const page = (item as HTMLElement).dataset.page!
      activatePage(page)
    })
  })

  // Public session + countdowns — the viewer's own mod status decides whether
  // they get the mod marketing landing / full dashboard or the non-mod welcome
  // + countdown landing / locked countdown-only view. The server enforces this
  // independently; this only picks which UI to draw. The mod-dependent views
  // stay hidden until it resolves so they never flash the wrong state.
  const api = useApiClient()
  void (async () => {
    const [session, countdowns, appInfo] = await Promise.all([
      api.getSession(),
      api.getPublicCountdowns(),
      api.getAppInfo(),
    ])
    isModerator = session.isModerator
    subredditName = session.subreddit
    sessionResolved = true
    renderLandingAccess(countdowns)
    renderLandingButton()
    applyAccessState()
    applyPresentation()

    // Version badge in the sidebar footer — visible on every page, so
    // moderators can always see what their community is running. Hidden in
    // dev, where the platform reports no version.
    if (appInfo.version) {
      const footer = document.getElementById('app-version-line')
      if (footer) {
        const version = appInfo.version.replace(/^v/, '')
        footer.textContent = `v${version}${
          appInfo.subreddit ? ` \u00b7 r/${appInfo.subreddit}` : ''
        }`
        footer.title =
          'Episode Scheduler version installed in this community. If a newer release exists, a moderator can apply it from the Apps settings.'
        footer.style.display = ''
      }
    }
  })()
}

// Wait for DOM to be ready
if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', init)
} else {
  init()
}

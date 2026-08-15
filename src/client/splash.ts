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
      document.querySelectorAll('.sidebar-item').forEach(t => {
        t.classList.remove('active')
      })
      item.classList.add('active')
      document.querySelectorAll('.page').forEach(p => {
        p.classList.remove('active')
      })
      const target = document.getElementById(`page-${page}`)
      if (target) target.classList.add('active')
    })
  })
}

// Wait for DOM to be ready
if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', init)
} else {
  init()
}

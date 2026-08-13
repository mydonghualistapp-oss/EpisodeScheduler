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

// Track mode changes - when returning from fullscreen, reset to landing page
function installModeListener(): void {
  addWebViewModeListener((mode: 'inline' | 'expanded') => {
    if (mode === 'inline') {
      // Returned from fullscreen - reset to landing page
      try {
        localStorage.removeItem(OPENED_KEY)
      } catch {}
      document.getElementById('landing-page')?.style.setProperty('display', '')
      document
        .getElementById('app-layout-wrapper')
        ?.style.setProperty('display', 'none')
    }
  })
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

  // Check if this is an expanded webview - if so, skip landing page
  const skipLanding = getWebViewMode() === 'expanded'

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

  // If this is an expanded webview, skip the landing page
  if (skipLanding) {
    document
      .getElementById('landing-page')
      ?.style.setProperty('display', 'none')
    document
      .getElementById('app-layout-wrapper')
      ?.style.setProperty('display', '')
  }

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

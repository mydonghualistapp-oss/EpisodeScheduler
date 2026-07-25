/**
 * Main entry point for the Episode Scheduler WebView app.
 * Initializes pages, handles tab navigation, and mounts components.
 */
import {DashboardPage, SearchPage, SettingsPage} from './pages/index.ts'
import {useApiClient} from './hooks/useApiClient.ts'
import type {SearchShowsResult} from '../shared/api.ts'

function init(): void {
  const api = useApiClient()

  // Initialize page containers
  const dashboardEl = document.getElementById('page-dashboard')!
  const searchEl = document.getElementById('page-search')!
  const settingsEl = document.getElementById('page-settings')!

  // Mount pages
  const dashboard = new DashboardPage(dashboardEl)
  const search = new SearchPage(searchEl)
  const settings = new SettingsPage(settingsEl)

  // Tab navigation
  const tabs = document.querySelectorAll('.tab')
  tabs.forEach((tab) => {
    tab.addEventListener('click', () => {
      const page = (tab as HTMLElement).dataset.page!
      // Update tab active state
      tabs.forEach((t) => t.classList.remove('active'))
      tab.classList.add('active')
      // Show selected page
      document.querySelectorAll('.page').forEach((p) => p.classList.remove('active'))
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
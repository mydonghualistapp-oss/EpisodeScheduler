/**
 * Dev server entry point for browser-based UI development.
 * Reuses the same components as the Devvit app but with mock data and hot reload.
 *
 * Run: cd dev && npx vite
 */
import {DashboardPage, SearchPage, SettingsPage} from '../src/client/pages/index.ts'
import {DevPanel} from '../src/client/components/DevPanel.ts'
import {setMockApiClient} from '../src/client/hooks/useApiClient.ts'
import {mockApiClient} from './mock.ts'
import './styles.css'

function init(): void {
  try {
    // Inject mock API client so all components use fake data
    setMockApiClient(mockApiClient)
    console.log('[Dev] Mock API client injected')
    
    const app = document.getElementById('app')!
    if (!app) {
      console.error('[Dev] #app element not found')
      return
    }

    app.innerHTML = `
      <header class="app-header">
        <img src="/snoo.png" width="28" height="28" alt="Snoo">
        <h1>Episode Scheduler <span class="dev-badge">DEV MODE</span></h1>
      </header>
      <nav class="tabs" id="tabs">
        <button class="tab active" data-page="dashboard">Dashboard</button>
        <button class="tab" data-page="search">Search</button>
        <button class="tab" data-page="settings">Settings</button>
        <button class="tab" data-page="dev">Dev</button>
      </nav>
      <main class="content">
        <div class="page active" id="page-dashboard"></div>
        <div class="page" id="page-search"></div>
        <div class="page" id="page-settings"></div>
        <div class="page" id="page-dev"></div>
      </main>
      <div class="toast-container" id="toast-container"></div>
    `
    console.log('[Dev] HTML rendered')

    // Mount pages using mock client
    const dashboardEl = document.getElementById('page-dashboard')!
    console.log('[Dev] Dashboard el:', dashboardEl)
    const dashboard = new DashboardPage(dashboardEl)
    
    const searchEl = document.getElementById('page-search')!
    console.log('[Dev] Search el:', searchEl)
    const search = new SearchPage(searchEl)
    
    // Pre-populate mock tracked shows to demonstrate the UI
    mockApiClient.searchShows('').then((results) => {
      const topShows = results.slice(0, 3)
      topShows.forEach((show) => search['addShow'](show))
      // Update dashboard stats
      dashboard['updateStats'](topShows.length)
    })
    
    const settingsEl = document.getElementById('page-settings')!
    console.log('[Dev] Settings el:', settingsEl)
    new SettingsPage(settingsEl)
    
    const devEl = document.getElementById('page-dev')!
    console.log('[Dev] Dev el:', devEl)
    new DevPanel(devEl)
    
    console.log('[Dev] All pages mounted')

    // Tab navigation
    const tabs = document.querySelectorAll('.tab')
    tabs.forEach((tab) => {
      tab.addEventListener('click', () => {
        const page = (tab as HTMLElement).dataset.page!
        tabs.forEach((t) => t.classList.remove('active'))
        tab.classList.add('active')
        document.querySelectorAll('.page').forEach((p) => p.classList.remove('active'))
        const target = document.getElementById(`page-${page}`)
        if (target) target.classList.add('active')
      })
    })
    console.log('[Dev] Tab navigation set up')
  } catch (err) {
    console.error('[Dev] Error during init:', err)
  }
}

// Vite loads modules as deferred, so DOM is already ready
init()

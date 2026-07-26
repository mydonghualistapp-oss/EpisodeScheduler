/**
 * Dev server entry point for browser-based UI development.
 * Reuses the same components as the Devvit app but with mock data and hot reload.
 *
 * Run: cd dev && npx vite
 */
import {ApiClient} from '../src/client/services/apiClient.ts'
import {DashboardPage, SearchPage, SettingsPage} from '../src/client/pages/index.ts'
import {DevPanel} from '../src/client/components/DevPanel.ts'
import {mockApiClient} from './mock.ts'
import './styles.css'

function init(): void {
  const app = document.getElementById('app')!
  if (!app) return

  app.innerHTML = `
    <header class="app-header">
      <img src="../public/snoo.png" width="28" height="28" alt="Snoo">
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

  // Mount pages using mock client
  const api = mockApiClient as unknown as ApiClient
  new DashboardPage(document.getElementById('page-dashboard')!)
  new SearchPage(document.getElementById('page-search')!)
  new SettingsPage(document.getElementById('page-settings')!)
  new DevPanel(document.getElementById('page-dev')!)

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
}

document.addEventListener('DOMContentLoaded', init)
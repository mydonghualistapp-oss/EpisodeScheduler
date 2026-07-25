/**
 * Component for searching and selecting shows to track.
 * Renders a search input, results list, and handles API calls via the provided client.
 */
import type {SearchShowsResult} from '../../shared/api.ts'
import type {ApiClient} from '../services/apiClient.ts'
import type {AsyncState} from '../types/index.ts'

export class ShowSearch {
  private container: HTMLElement
  private apiClient: ApiClient
  private searchInput: HTMLInputElement | null = null
  private resultsEl: HTMLElement | null = null
  private searchState: AsyncState<SearchShowsResult[]> = {status: 'idle'}
  private debounceTimer: ReturnType<typeof setTimeout> | null = null
  private onShowSelect: ((show: SearchShowsResult) => void) | null = null

  constructor(container: HTMLElement, apiClient: ApiClient) {
    this.container = container
    this.apiClient = apiClient
    this.render()
  }

  onSelect(callback: (show: SearchShowsResult) => void): void {
    this.onShowSelect = callback
  }

  private async handleSearch(query: string): Promise<void> {
    if (!query.trim()) {
      this.searchState = {status: 'idle'}
      this.renderResults()
      return
    }

    this.searchState = {status: 'loading'}
    this.renderResults()

    try {
      const data = await this.apiClient.searchShows(query.trim())
      this.searchState = {status: 'success', data}
    } catch (err) {
      this.searchState = {
        status: 'error',
        error: err instanceof Error ? err.message : 'Search failed',
      }
    }
    this.renderResults()
  }

  private onInput(): void {
    if (this.debounceTimer) clearTimeout(this.debounceTimer)
    this.debounceTimer = setTimeout(() => {
      const query = this.searchInput?.value ?? ''
      this.handleSearch(query)
    }, 300)
  }

  private render(): void {
    this.container.innerHTML = `
      <div class="show-search">
        <div class="search-bar">
          <input type="text" class="search-input" placeholder="Search for a show..." />
          <span class="search-icon">🔍</span>
        </div>
        <div class="search-results"></div>
      </div>
    `

    this.searchInput = this.container.querySelector('.search-input')!
    this.resultsEl = this.container.querySelector('.search-results')!
    this.searchInput.addEventListener('input', () => this.onInput())
  }

  private renderResults(): void {
    if (!this.resultsEl) return

    switch (this.searchState.status) {
      case 'idle':
        this.resultsEl.innerHTML =
          '<div class="search-hint">Type a show name to search</div>'
        break
      case 'loading':
        this.resultsEl.innerHTML = '<div class="search-loading">Searching...</div>'
        break
      case 'error':
        this.resultsEl.innerHTML = `<div class="search-error">${this.searchState.error}</div>`
        break
      case 'success': {
        const data = this.searchState.data
        if (data.length === 0) {
          this.resultsEl.innerHTML = '<div class="search-empty">No shows found</div>'
          break
        }
        this.resultsEl.innerHTML = data
          .map(
            (show) => `
          <div class="search-result" data-show-id="${show.id}">
            ${show.imageUrl ? `<img src="${show.imageUrl}" alt="${show.title}" class="result-image" />` : '<div class="result-image-placeholder">📺</div>'}
            <div class="result-info">
              <div class="result-title">${this.escapeHtml(show.title)}</div>
              <div class="result-meta">
                ${show.year ? `<span>${show.year}</span>` : ''}
                ${show.network ? `<span>${this.escapeHtml(show.network)}</span>` : ''}
                ${show.status ? `<span class="status-badge">${this.escapeHtml(show.status)}</span>` : ''}
              </div>
              ${show.summary ? `<div class="result-summary">${this.escapeHtml(show.summary.slice(0, 150))}${show.summary.length > 150 ? '...' : ''}</div>` : ''}
              ${show.genres?.length ? `<div class="result-genres">${show.genres.map(g => `<span class="genre-tag">${this.escapeHtml(g)}</span>`).join('')}</div>` : ''}
            </div>
            <button class="track-btn" data-show-id="${show.id}">+ Track</button>
          </div>
        `,
          )
            .join('')

        // Add click handlers
        this.resultsEl.querySelectorAll('.track-btn').forEach((btn) => {
          btn.addEventListener('click', () => {
            const id = (btn as HTMLElement).dataset.showId
            const show = data.find((s) => s.id === id)
            if (show && this.onShowSelect) {
              this.onShowSelect(show)
            }
          })
        })
        break
      }
    }
  }

  private escapeHtml(text: string): string {
    const div = document.createElement('div')
    div.textContent = text
    return div.innerHTML
  }
}
/**
 * API client for communicating with the Devvit server backend.
 * Uses fetch to call internal Devvit API endpoints.
 */
import type {
  SearchShowsReq,
  SearchShowsRsp,
  SearchShowsResult,
} from '../../shared/api.ts'

export class ApiClient {
  private baseUrl: string

  constructor(baseUrl = '') {
    this.baseUrl = baseUrl
  }

  private async request<T>(path: string, options?: RequestInit): Promise<T> {
    const url = `${this.baseUrl}/${path}`
    const rsp = await fetch(url, {
      ...options,
      headers: {
        'Content-Type': 'application/json',
        ...options?.headers,
      },
    })

    if (!rsp.ok) {
      const body = await rsp.text()
      throw new Error(`API error ${rsp.status}: ${body || rsp.statusText}`)
    }

    return rsp.json() as Promise<T>
  }

  async searchShows(query: string): Promise<SearchShowsResult[]> {
    const params: SearchShowsReq = {q: query}
    const qs = new URLSearchParams(params)
    const rsp = await this.request<SearchShowsRsp>(`api/v1/shows/search?${qs}`)
    if ('error' in rsp) {
      throw new Error(rsp.error ?? 'Search failed')
    }
    return rsp.data
  }

  async getSchedule(): Promise<unknown[]> {
    return this.request('api/v1/schedule')
  }

  async getSettings(): Promise<Record<string, unknown>> {
    return this.request('api/v1/settings')
  }

  async saveSettings(settings: Record<string, unknown>): Promise<void> {
    await this.request('api/v1/settings', {
      method: 'POST',
      body: JSON.stringify({settings}),
    })
  }
}
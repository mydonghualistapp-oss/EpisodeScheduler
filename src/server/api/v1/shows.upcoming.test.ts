/**
 * GET /shows/upcoming-episode must never pick an undated episode as the
 * preview target. A streaming-only season with no confirmed air dates
 * returns no target, and a dated episode is preferred over undated ones.
 */

import assert from 'node:assert/strict'
import {afterEach, beforeEach, describe, it} from 'node:test'
import {providerRegistry} from '../../providers/ProviderRegistry.ts'
import type {IEpisodeProvider} from '../../providers/types.ts'
import {handleGetUpcomingEpisode} from './shows.ts'

function fakeProvider(episodes: Array<Record<string, unknown>>) {
  return {
    name: 'TVMaze',
    async getEpisodes() {
      return episodes
    },
    async getShow() {
      return null
    },
    async searchShows() {
      return []
    },
    async getSchedule() {
      return []
    },
    async isAvailable() {
      return true
    },
  } as unknown as IEpisodeProvider
}

function episode(
  episodeNumber: number,
  airDate: string,
  isAired = false,
): Record<string, unknown> {
  return {
    id: `ep-${episodeNumber}`,
    showId: 'tvmaze-72575',
    externalId: `ext-${episodeNumber}`,
    seasonNumber: 3,
    episodeNumber,
    title: `Episode ${episodeNumber}`,
    airDate,
    isAired,
    airTimeVersion: 0,
  }
}

async function requestUpcoming(): Promise<{
  status: number
  body: {
    success: boolean
    data: {episodeNumber: number; airDate: string} | null
  }
}> {
  const reqMsg = {
    url: '/api/v1/shows/upcoming-episode?showId=tvmaze-72575&season=3',
    headers: {host: 'localhost'},
  }
  let status = 0
  let text = ''
  const rspMsg = {
    writeHead(code: number) {
      status = code
    },
    end(body: string) {
      text = body
    },
    setHeader() {},
  }
  await handleGetUpcomingEpisode(reqMsg as never, rspMsg as never)
  return {status, body: JSON.parse(text)}
}

describe('GET /shows/upcoming-episode undated episodes', () => {
  beforeEach(() => {
    for (const p of providerRegistry.getAllProviders()) {
      providerRegistry.unregister(p.name)
    }
  })

  afterEach(() => {
    for (const p of providerRegistry.getAllProviders()) {
      providerRegistry.unregister(p.name)
    }
  })

  it('returns no target when every episode in the season is undated', async () => {
    providerRegistry.register(fakeProvider([episode(1, ''), episode(2, '')]))

    const {status, body} = await requestUpcoming()

    assert.equal(status, 200)
    assert.equal(body.success, true)
    assert.equal(body.data, null, 'undated-only season must yield no target')
  })

  it('prefers the earliest dated episode over undated ones', async () => {
    providerRegistry.register(
      fakeProvider([episode(1, ''), episode(2, '2026-11-20'), episode(3, '')]),
    )

    const {body} = await requestUpcoming()

    assert.equal(body.data?.episodeNumber, 2)
    assert.equal(body.data?.airDate, '2026-11-20')
  })
})

/**
 * TVMazeProvider air-time tests.
 *
 * Proves that for a show with a broadcast network, an episode uses its local
 * airtime in the network's timezone rather than a shared streaming airstamp
 * (e.g. the same placeholder/iPlayer timestamp TVMaze repeats for every episode).
 */

import assert from 'node:assert/strict'
import {afterEach, beforeEach, describe, it} from 'node:test'

import {TVMazeProvider} from './TVMazeProvider.ts'

function jsonResponse(body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: {'Content-Type': 'application/json'},
  })
}

// Shared streaming airstamp that TVMaze repeats for every episode.
const sharedAirstamp = '2026-11-06T12:00:00+00:00'

// Local broadcast time: 19:30 on BBC One, Europe/London. On 6 and 13 Nov 2026
// the UK is on GMT (BST ended 25 Oct), so this is 19:30 UTC.
const episodes = [
  {
    id: 1,
    name: 'Episode 1',
    season: 3,
    number: 1,
    airdate: '2026-11-06',
    airtime: '19:30',
    airstamp: sharedAirstamp,
    runtime: 60,
    image: null,
    summary: null,
  },
  {
    id: 2,
    name: 'Episode 2',
    season: 3,
    number: 2,
    airdate: '2026-11-13',
    airtime: '19:30',
    airstamp: sharedAirstamp,
    runtime: 60,
    image: null,
    summary: null,
  },
]

const showWithNetwork = {
  id: 999001,
  name: 'Return to Paradise',
  network: {
    name: 'BBC One',
    country: {name: 'United Kingdom', timezone: 'Europe/London'},
  },
  webChannel: {
    name: 'iPlayer',
    country: {name: 'United Kingdom', timezone: 'Europe/London'},
  },
}

const showWithoutNetwork = {
  ...showWithNetwork,
  id: 999002,
  network: null,
}

describe('TVMazeProvider.getEpisodes air times', () => {
  let originalFetch: typeof globalThis.fetch

  beforeEach(() => {
    originalFetch = globalThis.fetch
  })

  afterEach(() => {
    globalThis.fetch = originalFetch
  })

  function stubFetch(show: unknown): void {
    globalThis.fetch = (async (input: string | URL | Request) => {
      const url = String(input)
      if (url.endsWith('/episodes')) return jsonResponse(episodes)
      if (url.includes('/shows/')) return jsonResponse(show)
      throw new Error(`Unexpected fetch: ${url}`)
    }) as typeof globalThis.fetch
  }

  it('uses local broadcast airtime instead of the shared airstamp', async () => {
    stubFetch(showWithNetwork)
    const provider = new TVMazeProvider()

    const result = await provider.getEpisodes('999001')

    assert.equal(result.length, 2)
    assert.equal(result[0]?.airDateTimeUtc, '2026-11-06T19:30:00.000Z')
    assert.equal(result[1]?.airDateTimeUtc, '2026-11-13T19:30:00.000Z')
  })

  it('gives streaming-only episodes their BBC One time from the alternate list', async () => {
    // Live shape of Return to Paradise (TVMaze 72575): network null, webChannel
    // BBC iPlayer. The main list shares one airstamp per series; the BBC One
    // alternate list (4063) gives each episode its own local time.
    const liveShow = {
      id: 72575,
      name: 'Return to Paradise',
      network: null,
      webChannel: {
        id: 26,
        name: 'BBC iPlayer',
        country: {
          name: 'United Kingdom',
          code: 'GB',
          timezone: 'Europe/London',
        },
      },
    }
    const liveEpisodes = [
      {
        id: 1,
        name: 'E1',
        season: 3,
        number: 1,
        airdate: '2026-11-06',
        airtime: '06:00',
        airstamp: '2026-11-06T06:00:00+00:00',
        runtime: 60,
        image: null,
        summary: null,
      },
      {
        id: 2,
        name: 'E2',
        season: 3,
        number: 2,
        airdate: '2026-11-06',
        airtime: '06:00',
        airstamp: '2026-11-06T06:00:00+00:00',
        runtime: 60,
        image: null,
        summary: null,
      },
      {
        id: 3,
        name: 'E3',
        season: 3,
        number: 3,
        airdate: '2026-11-06',
        airtime: '06:00',
        airstamp: '2026-11-06T06:00:00+00:00',
        runtime: 60,
        image: null,
        summary: null,
      },
      {
        id: 4,
        name: 'E9',
        season: 4,
        number: 1,
        airdate: '2026-12-01',
        airtime: '06:00',
        airstamp: '2026-12-01T06:00:00+00:00',
        runtime: 60,
        image: null,
        summary: null,
      },
    ]
    const bbcOneList = {
      id: 4063,
      name: null,
      network: {
        name: 'BBC One',
        country: {
          name: 'United Kingdom',
          code: 'GB',
          timezone: 'Europe/London',
        },
      },
      webChannel: null,
    }
    const bbcOneEpisodes = [
      {season: 3, number: 1, airdate: '2026-11-06', airtime: '19:30'},
      {season: 3, number: 2, airdate: '2026-11-06', airtime: '20:30'},
      {season: 3, number: 3, airdate: '2026-11-20', airtime: '20:00'},
    ]

    globalThis.fetch = (async (input: string | URL | Request) => {
      const url = String(input)
      if (url.endsWith('/episodes')) return jsonResponse(liveEpisodes)
      if (url.endsWith('/alternatelists')) return jsonResponse([bbcOneList])
      if (url.endsWith('/alternateepisodes'))
        return jsonResponse(bbcOneEpisodes)
      if (url.includes('/shows/')) return jsonResponse(liveShow)
      throw new Error(`Unexpected fetch: ${url}`)
    }) as typeof globalThis.fetch
    const provider = new TVMazeProvider()

    const result = await provider.getEpisodes('72575')

    // Matched episodes get their own BBC One local time (London = GMT in Nov).
    assert.equal(result[0]?.airDateTimeUtc, '2026-11-06T19:30:00.000Z')
    assert.equal(result[1]?.airDateTimeUtc, '2026-11-06T20:30:00.000Z')
    assert.equal(result[2]?.airDateTimeUtc, '2026-11-20T20:00:00.000Z')
    // Unmatched episode has its shared airstamp hidden, not shown as a date.
    assert.equal(result[3]?.airDate, '')
    assert.equal(result[3]?.airDateTimeUtc, undefined)
  })

  it('hides the air date of streaming-only episodes with no alternate match', async () => {
    // Same live shape as Return to Paradise, but the BBC One list only covers
    // episodes 1 to 3. Episodes 4 to 6 share the wrong iPlayer airstamp.
    const liveShow = {
      id: 72575,
      name: 'Return to Paradise',
      network: null,
      webChannel: {
        id: 26,
        name: 'BBC iPlayer',
        country: {
          name: 'United Kingdom',
          code: 'GB',
          timezone: 'Europe/London',
        },
      },
    }
    const episodes = [1, 2, 3, 4, 5, 6].map(n => ({
      id: n,
      name: `E${n}`,
      season: 3,
      number: n,
      airdate: '2026-11-06',
      airtime: '06:00',
      airstamp: '2026-11-06T06:00:00+00:00',
      runtime: 60,
      image: null,
      summary: null,
    }))
    const bbcOneList = {
      id: 4063,
      name: null,
      network: {
        name: 'BBC One',
        country: {
          name: 'United Kingdom',
          code: 'GB',
          timezone: 'Europe/London',
        },
      },
      webChannel: null,
    }
    const bbcOneEpisodes = [
      {season: 3, number: 1, airdate: '2026-11-06', airtime: '19:30'},
      {season: 3, number: 2, airdate: '2026-11-06', airtime: '20:30'},
      {season: 3, number: 3, airdate: '2026-11-20', airtime: '20:00'},
    ]

    globalThis.fetch = (async (input: string | URL | Request) => {
      const url = String(input)
      if (url.endsWith('/episodes')) return jsonResponse(episodes)
      if (url.endsWith('/alternatelists')) return jsonResponse([bbcOneList])
      if (url.endsWith('/alternateepisodes'))
        return jsonResponse(bbcOneEpisodes)
      if (url.includes('/shows/')) return jsonResponse(liveShow)
      throw new Error(`Unexpected fetch: ${url}`)
    }) as typeof globalThis.fetch
    const provider = new TVMazeProvider()

    const result = await provider.getEpisodes('72575')

    // Matched episodes keep their BBC One date.
    assert.equal(result[2]?.airDate, '2026-11-20')
    // Unmatched episodes 4 to 6 have no date instead of the wrong 6 Nov airstamp.
    for (const ep of result.slice(3)) {
      assert.equal(ep.airDate, '')
      assert.equal(ep.airDateTimeUtc, undefined)
      assert.equal(ep.isAired, false)
    }
  })

  it('hides the shared airstamp when the show has no broadcast network and no alternate list', async () => {
    stubFetch(showWithoutNetwork)
    const provider = new TVMazeProvider()

    const result = await provider.getEpisodes('999002')

    assert.equal(result[0]?.airDate, '')
    assert.equal(result[0]?.airDateTimeUtc, undefined)
  })
})

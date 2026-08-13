/**
 * Unit tests for SIMKLProvider search response handling.
 *
 * Covers two real-world parsing bugs that were fixed:
 *   1. SIMKL /search/anime returns a BARE JSON ARRAY, not `{data: [...]}` —
 *      the provider previously read `json.data` and always got zero results.
 *   2. Search items nest the ID under `ids.simkl_id` (not top-level) and
 *      provide an English title via `title_en` — both must be preferred.
 */
import assert from 'node:assert/strict'
import {afterEach, describe, it, mock} from 'node:test'
import {SIMKLProvider} from './SIMKLProvider.ts'

/** Stub global fetch to return a JSON body. */
function mockFetchJson(body: unknown): void {
  mock.method(
    globalThis,
    'fetch',
    async () =>
      new Response(JSON.stringify(body), {
        status: 200,
        headers: {'Content-Type': 'application/json'},
      }),
  )
}

afterEach(() => {
  mock.restoreAll()
})

describe('SIMKLProvider.searchShows', () => {
  it('should parse the bare-array response and prefer the English title', async () => {
    mockFetchJson([
      {
        title: 'Du Shi Gu Xian Yi',
        title_en: 'Urban Miracle Doctor',
        title_romaji: 'Du Shi Gu Xian Yi',
        year: 2024,
        endpoint_type: 'anime',
        type: 'ona',
        poster: '16/16530249ac05ec39db',
        ids: {simkl_id: 2599570, slug: 'du-shi-gu-xian-yi', tmdb: '273263'},
      },
    ])

    const provider = new SIMKLProvider('test-client-id')
    const results = await provider.searchShows('Urban Miracle Doctor')

    assert.equal(results.length, 1)
    const show = results[0]!.show
    assert.equal(show.title, 'Urban Miracle Doctor')
    assert.equal(show.id, 'simkl-2599570')
    assert.equal(show.externalId, '2599570')
    assert.equal(show.source, 'SIMKL')
    assert.equal(show.type, 'ona')
    assert.equal(show.year, 2024)
  })

  it('should defensively support the {data: [...]} response shape', async () => {
    mockFetchJson({
      data: [
        {
          title: 'Sousou no Frieren',
          title_en: 'Frieren: Beyond Journeys End',
          year: 2023,
          poster: 'x/y',
          ids: {simkl_id: 123},
        },
      ],
    })

    const provider = new SIMKLProvider('test-client-id')
    const results = await provider.searchShows('Frieren')

    assert.equal(results.length, 1)
    assert.equal(results[0]!.show.title, 'Frieren: Beyond Journeys End')
    assert.equal(results[0]!.show.externalId, '123')
  })

  it('should map the status returned by extended=full search responses', async () => {
    mockFetchJson([
      {
        title: 'Xian Ni',
        title_en: 'Renegade Immortal',
        year: 2023,
        poster: 'a/b',
        type: 'ona',
        status: 'airing',
        ids: {simkl_id: 1},
      },
      {
        title: 'Xian Ni: Shenlin Zhi Zhan',
        title_en: 'Renegade Immortal: Battle of Gods',
        year: 2025,
        poster: 'c/d',
        type: 'ona',
        status: 'ended',
        ids: {simkl_id: 2},
      },
    ])

    const provider = new SIMKLProvider('test-client-id')
    const results = await provider.searchShows('renegade')

    assert.equal(results.length, 2)
    assert.equal(results[0]!.show.status, 'airing')
    assert.equal(results[1]!.show.status, 'ended')
  })

  it('should skip items that have no resolvable SIMKL ID', async () => {
    mockFetchJson([
      {title: 'Ghost Show', title_en: 'Ghost Show', year: 2020, poster: 'a/b'},
    ])

    const provider = new SIMKLProvider('test-client-id')
    const results = await provider.searchShows('Ghost Show')

    assert.equal(results.length, 0)
  })

  it('should fall back to the primary title when title_en is missing', async () => {
    mockFetchJson([
      {title: 'Original Title', year: 2019, poster: 'c/d', ids: {simkl_id: 42}},
    ])

    const provider = new SIMKLProvider('test-client-id')
    const results = await provider.searchShows('Original Title')

    assert.equal(results.length, 1)
    assert.equal(results[0]!.show.title, 'Original Title')
  })
})

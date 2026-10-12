/**
 * RedditPostService Community Highlights tests.
 *
 * These guard the pinning behavior behind the "episodes aren't pinned"
 * report: `setStickyPost` must use the Devvit highlight API
 * (`Post.highlight()` + `Subreddit.reorderHighlightedPosts()`) so the newest
 * thread lands in the requested slot, and `unstickyPost` must call
 * `Post.unhighlight()` — never the legacy `sticky()` calls, one of which
 * (`sticky(false)`) re-pinned posts instead of removing them.
 */

import assert from 'node:assert/strict'
import {describe, it} from 'node:test'
import {RedditApiError, RedditPostService} from './RedditPostService.ts'

type HighlightOptions = {highlightUntil?: Date}

/** Mock Reddit client with a controllable highlight list. */
function makeMockReddit(initialHighlights: string[] = []) {
  const calls = {
    highlight: [] as (HighlightOptions | undefined)[],
    unhighlight: 0,
    reorder: [] as string[][],
  }
  let current = [...initialHighlights]

  const subreddit = {
    getHighlightedPosts: async () => current.map(id => ({postId: id})),
    reorderHighlightedPosts: async (ids: string[]) => {
      calls.reorder.push(ids)
      current = [...ids]
    },
  }
  const post = {
    id: 't3_abc123',
    subredditName: 'testsub',
    subredditId: 't5_xyz789',
    highlight: async (options?: HighlightOptions): Promise<void> => {
      calls.highlight.push(options)
    },
    unhighlight: async (): Promise<void> => {
      calls.unhighlight++
    },
  }
  const client = {
    getPostById: async () => post,
    getSubredditById: async () => subreddit,
  }
  return {client, calls, subreddit}
}

describe('RedditPostService.setStickyPost', () => {
  it('highlights the post and lands it in slot 1 by default', async () => {
    const {client, calls} = makeMockReddit(['t3_old1', 't3_old2'])
    const service = new RedditPostService(client)

    await service.setStickyPost('t3_abc123')

    assert.deepEqual(calls.highlight, [undefined])
    assert.equal(calls.unhighlight, 0)
    assert.deepEqual(
      calls.reorder,
      [['t3_abc123', 't3_old1', 't3_old2']],
      'the new thread must be moved to the top of the highlight order',
    )
  })

  it('lands the post in an explicit slot', async () => {
    const {client, calls} = makeMockReddit(['t3_old1', 't3_old2'])
    const service = new RedditPostService(client)

    await service.setStickyPost('t3_abc123', 2)

    assert.deepEqual(calls.reorder, [['t3_old1', 't3_abc123', 't3_old2']])
  })

  it('clamps a slot past the end of the list', async () => {
    const {client, calls} = makeMockReddit(['t3_old1'])
    const service = new RedditPostService(client)

    await service.setStickyPost('t3_abc123', 4)

    assert.deepEqual(calls.reorder, [['t3_old1', 't3_abc123']])
  })

  it('skips the reorder when the post is already in the requested slot', async () => {
    const {client, calls} = makeMockReddit(['t3_abc123', 't3_old1'])
    const service = new RedditPostService(client)

    await service.setStickyPost('t3_abc123', 1)

    assert.deepEqual(calls.reorder, [])
  })

  it('passes highlightUntil to the highlight API', async () => {
    const {client, calls} = makeMockReddit()
    const service = new RedditPostService(client)
    const until = new Date('2030-01-01T00:00:00Z')

    await service.setStickyPost('t3_abc123', 1, until)

    assert.deepEqual(calls.highlight, [{highlightUntil: until}])
  })

  it('normalizes a bare post id to a t3_ id', async () => {
    const {client, calls} = makeMockReddit()
    let requestedId: string | undefined
    const service = new RedditPostService({
      getPostById: async (id: string) => {
        requestedId = id
        return client.getPostById()
      },
      getSubredditById: client.getSubredditById,
    })

    await service.setStickyPost('abc123', 1)

    assert.equal(requestedId, 't3_abc123')
    assert.deepEqual(calls.reorder, [['t3_abc123']])
  })

  it('still pins when the reorder fails (highlight already succeeded)', async () => {
    const {client, calls} = makeMockReddit(['t3_old1'])
    client.getSubredditById = async () => ({
      getHighlightedPosts: async () => [{postId: 't3_old1'}],
      reorderHighlightedPosts: async () => {
        throw new Error('rate limited')
      },
    })
    const service = new RedditPostService(client)

    await service.setStickyPost('t3_abc123')

    assert.deepEqual(calls.highlight, [undefined], 'post must stay highlighted')
  })

  it('wraps API failures in a RedditApiError', async () => {
    const service = new RedditPostService({
      getPostById: async () => {
        throw new Error('forbidden')
      },
    })

    await assert.rejects(
      () => service.setStickyPost('t3_abc123'),
      (err: unknown) =>
        err instanceof RedditApiError && err.code === 'FORBIDDEN',
    )
  })
})

describe('RedditPostService.unstickyPost', () => {
  it('calls Post.unhighlight() and never Post.highlight()', async () => {
    const {client, calls} = makeMockReddit(['t3_abc123'])
    const service = new RedditPostService(client)

    await service.unstickyPost('t3_abc123')

    assert.equal(calls.unhighlight, 1)
    assert.deepEqual(
      calls.highlight,
      [],
      'unpinning must not highlight (sticky(false) used to re-pin the post)',
    )
  })

  it('wraps API failures in a RedditApiError', async () => {
    const service = new RedditPostService({
      getPostById: async () => {
        throw new Error('not found')
      },
    })

    await assert.rejects(
      () => service.unstickyPost('t3_abc123'),
      (err: unknown) =>
        err instanceof RedditApiError && err.code === 'NOT_FOUND',
    )
  })
})

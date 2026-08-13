/**
 * Unit tests for RedditPostService.
 *
 * Uses dependency injection to mock the Reddit API client
 * rather than module-level mocking, which isn't supported
 * by Node's --experimental-strip-types test runner.
 */
import assert from 'node:assert/strict'
import {describe, it, mock} from 'node:test'
import type {
  Comment,
  Post,
} from '@devvit/public-api/apis/reddit/models/index.js'

import {RedditApiError, RedditPostService} from './RedditPostService.ts'

// ---------------------------------------------------------------------------
// Test helpers
// ---------------------------------------------------------------------------

/** Create a minimal mock Post */
function mockPost(overrides: Partial<Post> = {}): Post {
  return {
    id: 't3_abc123',
    subredditName: 'testsub',
    title: 'Test Post',
    body: 'Test body',
    delete: mock.fn<() => Promise<void>>(),
    ...overrides,
  } as unknown as Post
}

/** Create a minimal mock Comment */
function mockComment(overrides: Partial<Comment> = {}): Comment {
  return {
    id: 't1_def456',
    distinguish: mock.fn<(makeSticky?: boolean) => Promise<void>>(),
    ...overrides,
  } as unknown as Comment
}

/** Create a mock Reddit API client matching the `@devvit/web/server` reddit export shape */
function createMockReddit() {
  return {
    submitPost: mock.fn<(...args: unknown[]) => Promise<Post>>(),
    submitComment: mock.fn<(...args: unknown[]) => Promise<Comment>>(),
    getPostById: mock.fn<(...args: unknown[]) => Promise<Post>>(),
    setPostFlair: mock.fn<(...args: unknown[]) => Promise<void>>(),
  }
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe('RedditPostService', () => {
  describe('createDiscussionPost', () => {
    it('should submit a post and return its ID', async () => {
      const mockReddit = createMockReddit()
      mockReddit.submitPost.mock.mockImplementation(async () => mockPost())
      const service = new RedditPostService(mockReddit as any)

      const postId = await service.createDiscussionPost(
        'testsub',
        'Test Title',
        'Test body',
      )

      assert.equal(postId, 't3_abc123')
      assert.equal(mockReddit.submitPost.mock.callCount(), 1)

      const [opts] = mockReddit.submitPost.mock.calls[0]!.arguments as [
        Record<string, unknown>,
      ]
      assert.equal(opts.subredditName, 'testsub')
      assert.equal(opts.title, 'Test Title')
      assert.equal(opts.text, 'Test body')
      assert.equal(opts.sendreplies, false)
    })

    it('should throw RedditApiError on rate limits', async () => {
      const mockReddit = createMockReddit()
      mockReddit.submitPost.mock.mockImplementation(async () => {
        throw new Error('RATE_LIMIT: you are doing that too much')
      })
      const service = new RedditPostService(mockReddit as any)

      await assert.rejects(
        () => service.createDiscussionPost('testsub', 'Title', 'Body'),
        (err: unknown) => {
          assert(err instanceof RedditApiError)
          assert.equal(err.operation, 'createDiscussionPost')
          assert.equal(err.code, 'RATE_LIMITED')
          assert(err.message.includes('r/testsub'))
          return true
        },
      )
    })

    it('should throw RedditApiError for forbidden errors', async () => {
      const mockReddit = createMockReddit()
      mockReddit.submitPost.mock.mockImplementation(async () => {
        throw new Error('403 FORBIDDEN: you do not have permission')
      })
      const service = new RedditPostService(mockReddit as any)

      await assert.rejects(
        () => service.createDiscussionPost('private', 'Title', 'Body'),
        (err: unknown) => {
          assert(err instanceof RedditApiError)
          assert.equal(err.code, 'FORBIDDEN')
          return true
        },
      )
    })
  })

  describe('postStickyComment', () => {
    it('should submit a comment and distinguish it as sticky', async () => {
      const comment = mockComment()
      const mockReddit = createMockReddit()
      mockReddit.submitComment.mock.mockImplementation(async () => comment)
      const service = new RedditPostService(mockReddit as any)

      await service.postStickyComment('t3_abc123', 'Welcome to the discussion!')

      assert.equal(mockReddit.submitComment.mock.callCount(), 1)
      const [submitOpts] = mockReddit.submitComment.mock.calls[0]!
        .arguments as [Record<string, unknown>]
      assert.equal(submitOpts.id, 't3_abc123')
      assert.equal(submitOpts.text, 'Welcome to the discussion!')
      assert.equal(submitOpts.runAs, 'APP')

      assert.equal((comment.distinguish as any).mock.callCount(), 1)
      const [sticky] = (comment.distinguish as any).mock.calls[0]!
        .arguments as [boolean]
      assert.equal(sticky, true)
    })

    it('should prepend t3_ prefix to bare post IDs', async () => {
      const comment = mockComment()
      const mockReddit = createMockReddit()
      mockReddit.submitComment.mock.mockImplementation(async () => comment)
      const service = new RedditPostService(mockReddit as any)

      await service.postStickyComment('abc123', 'Comment')

      const [opts] = mockReddit.submitComment.mock.calls[0]!.arguments as [
        Record<string, unknown>,
      ]
      assert.equal(opts.id, 't3_abc123')
    })

    it('should throw RedditApiError on failure', async () => {
      const mockReddit = createMockReddit()
      mockReddit.submitComment.mock.mockImplementation(async () => {
        throw new Error('not found: invalid post id')
      })
      const service = new RedditPostService(mockReddit as any)

      await assert.rejects(
        () => service.postStickyComment('t3_badid', 'Comment'),
        (err: unknown) => {
          assert(err instanceof RedditApiError)
          assert.equal(err.code, 'NOT_FOUND')
          return true
        },
      )
    })
  })

  describe('assignPostFlair', () => {
    it('should fetch the post and set flair', async () => {
      const post = mockPost()
      const mockReddit = createMockReddit()
      mockReddit.getPostById.mock.mockImplementation(async () => post)
      mockReddit.setPostFlair.mock.mockImplementation(async () => {})
      const service = new RedditPostService(mockReddit as any)

      await service.assignPostFlair('t3_abc123', 'flair_template_42')

      assert.equal(mockReddit.getPostById.mock.callCount(), 1)
      const [getArg] = mockReddit.getPostById.mock.calls[0]!.arguments as [
        string,
      ]
      assert.equal(getArg, 't3_abc123')

      assert.equal(mockReddit.setPostFlair.mock.callCount(), 1)
      const [flairOpts] = mockReddit.setPostFlair.mock.calls[0]!.arguments as [
        Record<string, unknown>,
      ]
      assert.equal(flairOpts.subredditName, 'testsub')
      assert.equal(flairOpts.postId, 't3_abc123')
      assert.equal(flairOpts.flairTemplateId, 'flair_template_42')
    })

    it('should throw RedditApiError when flair template is invalid', async () => {
      const post = mockPost()
      const mockReddit = createMockReddit()
      mockReddit.getPostById.mock.mockImplementation(async () => post)
      mockReddit.setPostFlair.mock.mockImplementation(async () => {
        throw new Error('Invalid flair template')
      })
      const service = new RedditPostService(mockReddit as any)

      await assert.rejects(
        () => service.assignPostFlair('t3_abc123', 'bad_template'),
        (err: unknown) => {
          assert(err instanceof RedditApiError)
          assert.equal(err.code, 'FLAIR_ERROR')
          return true
        },
      )
    })
  })

  describe('deletePost', () => {
    it('should fetch the post and call delete', async () => {
      const post = mockPost()
      const mockReddit = createMockReddit()
      mockReddit.getPostById.mock.mockImplementation(async () => post)
      const service = new RedditPostService(mockReddit as any)

      await service.deletePost('t3_abc123')

      assert.equal(mockReddit.getPostById.mock.callCount(), 1)
      assert.equal((post.delete as any).mock.callCount(), 1)
    })

    it('should throw RedditApiError when post not found', async () => {
      const mockReddit = createMockReddit()
      mockReddit.getPostById.mock.mockImplementation(async () => {
        throw new Error('not found')
      })
      const service = new RedditPostService(mockReddit as any)

      await assert.rejects(
        () => service.deletePost('t3_nonexistent'),
        (err: unknown) => {
          assert(err instanceof RedditApiError)
          assert.equal(err.code, 'NOT_FOUND')
          return true
        },
      )
    })
  })

  describe('getPostContent', () => {
    it('should return the current title and body from Reddit', async () => {
      const post = mockPost({
        title: 'Manually Edited Title',
        body: 'Manual body with **markdown**',
      })
      const mockReddit = createMockReddit()
      mockReddit.getPostById.mock.mockImplementation(async () => post)
      const service = new RedditPostService(mockReddit as any)

      const content = await service.getPostContent('t3_abc123')

      assert.deepEqual(content, {
        title: 'Manually Edited Title',
        body: 'Manual body with **markdown**',
      })
      const [getArg] = mockReddit.getPostById.mock.calls[0]!.arguments as [
        string,
      ]
      assert.equal(getArg, 't3_abc123')
    })

    it('should prepend t3_ prefix to bare post IDs', async () => {
      const mockReddit = createMockReddit()
      mockReddit.getPostById.mock.mockImplementation(async () => mockPost())
      const service = new RedditPostService(mockReddit as any)

      await service.getPostContent('abc123')

      const [getArg] = mockReddit.getPostById.mock.calls[0]!.arguments as [
        string,
      ]
      assert.equal(getArg, 't3_abc123')
    })

    it('should throw RedditApiError when the post is not found', async () => {
      const mockReddit = createMockReddit()
      mockReddit.getPostById.mock.mockImplementation(async () => {
        throw new Error('not found')
      })
      const service = new RedditPostService(mockReddit as any)

      await assert.rejects(
        () => service.getPostContent('t3_nonexistent'),
        (err: unknown) => {
          assert(err instanceof RedditApiError)
          assert.equal(err.operation, 'getPostContent')
          assert.equal(err.code, 'NOT_FOUND')
          return true
        },
      )
    })
  })

  describe('editPost', () => {
    it('should apply the body edit when the title is unchanged', async () => {
      const post = mockPost({edit: mock.fn<() => Promise<void>>()})
      const mockReddit = createMockReddit()
      mockReddit.getPostById.mock.mockImplementation(async () => post)
      const service = new RedditPostService(mockReddit as any)

      await service.editPost('t3_abc123', 'New body', 'Test Post')

      assert.equal((post.edit as any).mock.callCount(), 1)
      const [editOpts] = (post.edit as any).mock.calls[0]!.arguments as [
        Record<string, unknown>,
      ]
      assert.equal(editOpts.text, 'New body')
    })

    it('should prepend t3_ prefix and apply the body edit without a title argument', async () => {
      const post = mockPost({edit: mock.fn<() => Promise<void>>()})
      const mockReddit = createMockReddit()
      mockReddit.getPostById.mock.mockImplementation(async () => post)
      const service = new RedditPostService(mockReddit as any)

      await service.editPost('abc123', 'New body')

      const [getArg] = mockReddit.getPostById.mock.calls[0]!.arguments as [
        string,
      ]
      assert.equal(getArg, 't3_abc123')
      assert.equal((post.edit as any).mock.callCount(), 1)
    })

    it('should reject a title change with TITLE_EDIT_UNSUPPORTED and NOT touch the body', async () => {
      const post = mockPost({edit: mock.fn<() => Promise<void>>()})
      const mockReddit = createMockReddit()
      mockReddit.getPostById.mock.mockImplementation(async () => post)
      const service = new RedditPostService(mockReddit as any)

      await assert.rejects(
        () => service.editPost('t3_abc123', 'New body', 'A Different Title'),
        (err: unknown) => {
          assert(err instanceof RedditApiError)
          assert.equal(err.code, 'TITLE_EDIT_UNSUPPORTED')
          return true
        },
      )
      assert.equal((post.edit as any).mock.callCount(), 0)
    })

    it('should throw RedditApiError when the post is not found', async () => {
      const mockReddit = createMockReddit()
      mockReddit.getPostById.mock.mockImplementation(async () => {
        throw new Error('not found')
      })
      const service = new RedditPostService(mockReddit as any)

      await assert.rejects(
        () => service.editPost('t3_nonexistent', 'New body'),
        (err: unknown) => {
          assert(err instanceof RedditApiError)
          assert.equal(err.code, 'NOT_FOUND')
          return true
        },
      )
    })
  })

  describe('lockPost', () => {
    it('should fetch the post and call lock', async () => {
      const post = mockPost({lock: mock.fn<() => Promise<void>>()})
      const mockReddit = createMockReddit()
      mockReddit.getPostById.mock.mockImplementation(async () => post)
      const service = new RedditPostService(mockReddit as any)

      await service.lockPost('t3_abc123')

      assert.equal(mockReddit.getPostById.mock.callCount(), 1)
      assert.equal((post.lock as any).mock.callCount(), 1)
    })

    it('should prepend t3_ prefix to bare post IDs', async () => {
      const post = mockPost({lock: mock.fn<() => Promise<void>>()})
      const mockReddit = createMockReddit()
      mockReddit.getPostById.mock.mockImplementation(async () => post)
      const service = new RedditPostService(mockReddit as any)

      await service.lockPost('abc123')

      const [getArg] = mockReddit.getPostById.mock.calls[0]!.arguments as [
        string,
      ]
      assert.equal(getArg, 't3_abc123')
    })

    it('should throw RedditApiError when the post is not found', async () => {
      const mockReddit = createMockReddit()
      mockReddit.getPostById.mock.mockImplementation(async () => {
        throw new Error('not found')
      })
      const service = new RedditPostService(mockReddit as any)

      await assert.rejects(
        () => service.lockPost('t3_nonexistent'),
        (err: unknown) => {
          assert(err instanceof RedditApiError)
          assert.equal(err.operation, 'lockPost')
          assert.equal(err.code, 'NOT_FOUND')
          return true
        },
      )
    })
  })

  describe('RedditApiError', () => {
    it('should set name, operation, and code', () => {
      const err = new RedditApiError('test message', 'testOp', 'RATE_LIMITED')
      assert.equal(err.name, 'RedditApiError')
      assert.equal(err.operation, 'testOp')
      assert.equal(err.code, 'RATE_LIMITED')
      assert.equal(err.message, 'test message')
    })

    it('should allow undefined code', () => {
      const err = new RedditApiError('msg', 'op')
      assert.equal(err.code, undefined)
    })
  })
})

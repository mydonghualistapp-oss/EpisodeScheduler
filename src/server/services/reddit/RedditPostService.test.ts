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
import {
  extractEmbeddedImages,
  normalizeRedditMarkdown,
  RedditApiError,
  RedditPostService,
} from './RedditPostService.ts'

describe('normalizeRedditMarkdown (edit round-trip)', () => {
  it('restores bold-wrapped links from Reddit escaped serialization', () => {
    const out = normalizeRedditMarkdown(
      '[\\*\\*Episode Discussion Hub\\*\\*](https://reddit.com/comments/1x87b39)',
    )
    assert.equal(
      out,
      '**[Episode Discussion Hub](https://reddit.com/comments/1x87b39)**',
    )
  })

  it('restores unescaped bold-in-label serialization too', () => {
    const out = normalizeRedditMarkdown(
      '[**Previous Episode**](https://reddit.com/comments/1x87b43)',
    )
    assert.equal(
      out,
      '**[Previous Episode](https://reddit.com/comments/1x87b43)**',
    )
  })

  it('collapses 3+ asterisk runs to **', () => {
    assert.equal(
      normalizeRedditMarkdown('****Synopsis:** >!secret!<**'),
      '**Synopsis:** >!secret!<**',
    )
  })

  it('leaves canonical bodies unchanged (idempotent)', () => {
    const canonical =
      '**[Episode Discussion Hub](https://reddit.com/x)**\n**Synopsis:** ok'
    assert.equal(normalizeRedditMarkdown(canonical), canonical)
  })

  it('never leaves a literal escaped asterisk in the body', () => {
    const out = normalizeRedditMarkdown(
      '[\\*\\*Hub\\*\\*](https://reddit.com/a) and [*italics*](https://reddit.com/b)',
    )
    assert.ok(!out.includes('\\*'), `backslash-escaped asterisk left: ${out}`)
  })
})

describe('extractEmbeddedImages (edit round-trip)', () => {
  it('recovers a captioned Reddit-hosted artwork line and strips it', () => {
    const body =
      '# Title\n\n![Episode Artwork](https://i.redd.it/art.jpg)\n\n**Synopsis:** ok\n'
    const out = extractEmbeddedImages(body)
    assert.deepEqual(out.images, [
      {url: 'https://i.redd.it/art.jpg', caption: 'Episode Artwork'},
    ])
    assert.ok(!out.body.includes('i.redd.it'), 'line must be stripped')
    assert.ok(out.body.includes('**Synopsis:** ok'), 'body text preserved')
  })

  it('recovers a bare Reddit-hosted line as an uncaptioned image', () => {
    const out = extractEmbeddedImages(
      'text\n\nhttps://preview.redd.it/pic.png?width=640\n\nmore',
    )
    assert.deepEqual(out.images, [
      {url: 'https://preview.redd.it/pic.png?width=640'},
    ])
    assert.ok(!out.body.includes('redd.it'), 'line must be stripped')
    assert.ok(out.body.includes('text') && out.body.includes('more'))
  })

  it('preserves the s= signature on recovered URLs (dead URL = black box)', () => {
    // Reddit post media is served only from SIGNED preview URLs. Re-writing
    // one to a bare i.redd.it/<media-id>.jpg strips the authorization and
    // Reddit renders the re-embedded element as "image was probably deleted"
    // — the black placeholder below the post's pictures.
    const signed =
      'https://preview.redd.it/art-v0-c62idmlst1wh1.jpg?width=6000&format=pjpg&auto=webp&s=bfb1ae36f436'
    const out = extractEmbeddedImages(`[Episode Artwork](${signed})\n`)
    assert.deepEqual(out.images, [{url: signed, caption: 'Episode Artwork'}])
  })

  it('drops dead Processing img markers instead of re-submitting them', () => {
    const out = extractEmbeddedImages(
      '**Synopsis:** ok\n\n*Processing img 4x7bg39wc0wh1...*\n',
    )
    assert.equal(out.images.length, 0, 'nothing recoverable from a marker')
    assert.ok(!out.body.includes('Processing img'), 'marker line stripped')
    assert.ok(out.body.includes('**Synopsis:** ok'))
  })

  it('keeps moderator-authored external images and ordinary links', () => {
    const body =
      '![fan art](https://imgur.com/a/xyz)\n[link](https://i.redd.it/x.jpg)'
    const out = extractEmbeddedImages(body)
    assert.equal(out.images.length, 0)
    assert.ok(out.body.includes('![fan art](https://imgur.com/a/xyz)'))
    assert.ok(out.body.includes('[link](https://i.redd.it/x.jpg)'))
  })

  it('dedupes the same image serialized twice (caption + bare)', () => {
    const out = extractEmbeddedImages(
      '![Episode Artwork](https://i.redd.it/art.jpg)\nhttps://i.redd.it/art.jpg\n',
    )
    assert.equal(
      out.images.length,
      1,
      `expected dedupe, got ${out.images.length}`,
    )
  })

  it('dedupes the same asset across different signatures by host+path', () => {
    const out = extractEmbeddedImages(
      '[Episode Artwork](https://preview.redd.it/art.jpg?width=640&s=aaa)\n' +
        'https://preview.redd.it/art.jpg?width=6000&s=bbb\n',
    )
    assert.equal(
      out.images.length,
      1,
      `expected dedupe, got ${out.images.length}`,
    )
    // The captioned (first) serialization wins — signature kept verbatim.
    assert.deepEqual(out.images[0], {
      url: 'https://preview.redd.it/art.jpg?width=640&s=aaa',
      caption: 'Episode Artwork',
    })
  })

  it('recovers Devvit Post.body media-id lines (the edit dialog form)', () => {
    const out = extractEmbeddedImages(
      '![img](vtc3esibudwh1 "Episode Artwork")\n\n![img](vsj1pfjbudwh1)\n\n# Season 2\n',
    )
    assert.deepEqual(out.images, [
      {mediaId: 'vtc3esibudwh1', caption: 'Episode Artwork'},
      {mediaId: 'vsj1pfjbudwh1'},
    ])
    assert.ok(!out.body.includes('vtc3esibudwh1'), 'image line stripped')
    assert.ok(!out.body.includes('vsj1pfjbudwh1'), 'image line stripped')
    assert.ok(out.body.includes('# Season 2'), 'body text preserved')
  })

  it('treats a media-id artwork line as the artwork (no duplicate fallback)', () => {
    const out = extractEmbeddedImages(
      '![img](vtc3esibudwh1 "Episode Artwork")\n',
    )
    assert.equal(out.images.length, 1)
    assert.equal(out.images[0]?.caption, 'Episode Artwork')
  })

  it('dedupes a media-id line against the same asset as a CDN URL', () => {
    const out = extractEmbeddedImages(
      '![img](vtc3esibudwh1 "Episode Artwork")\nhttps://i.redd.it/vtc3esibudwh1.jpg\n',
    )
    assert.equal(
      out.images.length,
      1,
      `expected dedupe, got ${out.images.length}`,
    )
    assert.equal(
      out.images[0]?.mediaId,
      'vtc3esibudwh1',
      'the first serialization of the asset wins',
    )
  })
})

describe('RedditPostService richtext spoiler rendering', () => {
  /** Capture the RichTextBuilder passed to submitPost and return its JSON. */
  async function buildRichtextFor(body: string): Promise<any> {
    let captured: any
    const service = new RedditPostService({
      submitPost: async (opts: any) => {
        captured = opts.richtext
        return {id: 't3_abc123'}
      },
    })
    // artworkUrl forces the RichText path (plain markdown text otherwise).
    await service.createDiscussionPost(
      'testsub',
      'A title',
      body,
      'https://i.redd.it/art.jpg',
    )
    assert.ok(captured, 'submitPost must receive a richtext builder')
    return JSON.parse(captured.build())
  }

  it('emits >!spoiler!< as a spoilertext element, never as strikethrough', async () => {
    const doc = await buildRichtextFor('**Synopsis:** >!secret plot details!<')
    const json = JSON.stringify(doc)

    assert.ok(
      json.includes('"e":"spoilertext"'),
      `spoiler must be a spoilertext element, got: ${json}`,
    )
    assert.ok(
      json.includes('secret plot details'),
      'spoiler text must be preserved',
    )

    // The old bug: >!...!< was emitted with FormattingFlag 8
    // (strikethrough), which renders crossed-out instead of hidden.
    // Flag 8 must only ever come from ~~strikethrough~~ markup.
    const docRoot = doc.document ?? doc
    const findTextNodes = (node: any): any[] => {
      if (!node || typeof node !== 'object') return []
      if (Array.isArray(node)) {
        return node.flatMap(findTextNodes)
      }
      const out: any[] = []
      if (node.e === 'text') out.push(node)
      for (const child of node.c ?? []) out.push(...findTextNodes(child))
      return out
    }
    const textNodes = findTextNodes(docRoot)
    const spoilerNode = textNodes.find(t => t.t === 'secret plot details')
    assert.ok(spoilerNode, 'spoiler text must exist as a text node')
    assert.ok(
      !JSON.stringify(spoilerNode.f ?? []).includes('[8,'),
      'spoiler text must not carry strikethrough flag 8',
    )
  })

  it('emits multiple spoilers in one paragraph as separate elements', async () => {
    const doc = await buildRichtextFor(
      '>!first secret!< then >!second secret!<',
    )
    const json = JSON.stringify(doc)
    const count = json.split('"e":"spoilertext"').length - 1
    assert.equal(count, 2, `expected 2 spoilertext elements, got: ${json}`)
  })

  it('still maps ~~strikethrough~~ to flag 8 and **bold** to flag 1', async () => {
    const doc = await buildRichtextFor('~~struck~~ and **bold**')
    const json = JSON.stringify(doc)
    assert.ok(json.includes('[8,0,6]'), `strikethrough flag missing: ${json}`)
    assert.ok(json.includes('[1,11,4]'), `bold flag missing: ${json}`)
    assert.ok(!json.includes('spoilertext'), 'no spoiler element expected')
  })

  it('leaves an unterminated >! marker as plain text', async () => {
    const doc = await buildRichtextFor('broken >! unterminated spoiler')
    const json = JSON.parse(JSON.stringify(doc))
    const flat = JSON.stringify(json)
    assert.ok(!flat.includes('spoilertext'), 'no spoiler element expected')
    assert.ok(flat.includes('broken'), 'text before marker preserved')
    assert.ok(flat.includes('unterminated spoiler'), 'text after marker kept')
  })

  // Custom templates that wrap {synopsis} (which already carries its own
  // ** label) in bold produce ****… runs. Reddit renders unbalanced runs as
  // literal "**Synopsis:**" on the post — the reported regression.
  for (const [name, body] of [
    ['template wraps var in bold', '****Synopsis:** >!secret!<**'],
    [
      'template wraps var in bold with spaces',
      '** **Synopsis:** >!secret!< **',
    ],
    ['no space between label and spoiler', '**Synopsis:**>!secret!<'],
    ['triple asterisks on label', '***Synopsis:*** >!secret!<'],
  ] as const) {
    it(`renders ${name} without literal asterisks`, async () => {
      const doc = await buildRichtextFor(body)
      const flat = JSON.stringify(doc)
      assert.ok(
        !flat.includes('**'),
        `no literal ** may reach the richtext, got: ${flat}`,
      )
      assert.ok(
        flat.includes('spoilertext'),
        'spoiler must still become an element',
      )
      assert.ok(flat.includes('secret'), 'spoiler text preserved')

      // No zero-length format ranges — Reddit drops the whole node's flags
      // when it receives [spec, offset, 0].
      const zeroLen = flat.match(/\[\d+,\d+,0\]/)
      assert.equal(zeroLen, null, `zero-length format range emitted: ${flat}`)
    })
  }

  it('renders the wrapped-synopsis label as bold text', async () => {
    const doc = await buildRichtextFor('****Synopsis:** >!secret!<**')
    const flat = JSON.stringify(doc)
    assert.ok(
      flat.includes('[1,0,9]') && /"t":"Synopsis: ?"/.test(flat),
      `label must be bold "Synopsis:", got: ${flat}`,
    )
  })

  // Reddit's renderer literalizes a formatting range that ends exactly at the
  // end of its text node — a lone bold label came back as "**Synopsis:**" on
  // the live post. The emitted node must carry an unformatted trailing space
  // so the range stays strictly inside the node (this also restores the
  // markdown gap before an immediately following spoiler element).
  it('pads a fully-formatted text node with a trailing space', async () => {
    for (const body of [
      '**Synopsis:** >!secret!<',
      '**Synopsis:**>!secret!<',
    ]) {
      const doc = await buildRichtextFor(body)
      const par = (doc.document ?? doc).find((d: any) =>
        JSON.stringify(d).includes('Synopsis'),
      )
      const label = JSON.stringify(par)
      assert.ok(
        label.includes('"t":"Synopsis: "'),
        `label node must end with an unformatted space, got: ${label}`,
      )
      const textNode = JSON.parse(JSON.stringify(par.c[0]))
      assert.equal(textNode.f[0][0], 1, 'label stays bold')
      assert.equal(
        textNode.f[0][1] + textNode.f[0][2] < textNode.t.length,
        true,
        'bold range must end strictly inside the node',
      )
    }
  })

  it('leaves interior bold ranges unpadded (Airdate-style lines)', async () => {
    const doc = await buildRichtextFor(
      '**Airdate:** Friday, October 23, 2026 at 4:00 AM UTC',
    )
    const flat = JSON.stringify(doc)
    assert.ok(
      flat.includes('"t":"Airdate: Friday, October 23, 2026 at 4:00 AM UTC"'),
      `no padding may be added to nodes whose ranges are interior, got: ${flat}`,
    )
  })

  it('normalizes 3+ asterisk runs in the markdown (no-artwork) path too', async () => {
    let captured: any
    const service = new RedditPostService({
      submitPost: async (opts: any) => {
        captured = opts.text
        return {id: 't3_y'}
      },
    })
    await service.createDiscussionPost(
      'testsub',
      'A title',
      '****Synopsis:** plain body',
    )
    assert.ok(captured, 'markdown path must receive text')
    assert.ok(
      !captured.includes('****'),
      `3+ asterisk runs must collapse, got: ${captured}`,
    )
    assert.ok(
      captured.includes('**Synopsis:**'),
      `label must remain bold-marked markdown, got: ${captured}`,
    )
  })
})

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

describe('RedditPostService.editPost image re-registration', () => {
  /** Fake post capturing what editPost submits (richtext or plain text). */
  function makeEditHarness(): {
    client: any
    payload: () => any
  } {
    let payload: any
    const post = {
      title: 'A title',
      edit: async (p: any) => {
        payload = p
      },
    }
    return {
      client: {getPostById: async () => post},
      payload: () => payload,
    }
  }

  /** Parse a captured RichTextBuilder into its document JSON. */
  function richtextJson(p: any): string {
    assert.ok(
      p?.richtext,
      `expected a rich-text edit, got: ${JSON.stringify(p)}`,
    )
    return JSON.stringify(JSON.parse(p.richtext.build()))
  }

  it('re-uploads a recovered post-media URL instead of embedding it raw', async () => {
    const h = makeEditHarness()
    const uploads: {url?: string; mediaId?: string}[] = []
    const service = new RedditPostService(h.client, async src => {
      uploads.push(src)
      return 'https://i.redd.it/reupload1.jpg'
    })

    await service.editPost('abc123', '**Synopsis:** ok', undefined, [
      {
        url: 'https://preview.redd.it/art.jpg?width=640&s=sig',
        caption: 'Episode Artwork',
      },
    ])

    assert.deepEqual(
      uploads,
      [
        {
          url: 'https://preview.redd.it/art.jpg?width=640&s=sig',
          mediaId: undefined,
        },
      ],
      'a URL recovered from the body must be re-uploaded exactly once',
    )
    const json = richtextJson(h.payload())
    assert.ok(
      json.includes('https://i.redd.it/reupload1.jpg'),
      `the re-uploaded URL must be embedded, got: ${json}`,
    )
    assert.ok(
      !json.includes('preview.redd.it'),
      `a raw serialization URL must never reach the document, got: ${json}`,
    )
    assert.ok(json.includes('Episode Artwork'), 'caption preserved')
  })

  it('embeds fresh uploads as-is without re-uploading', async () => {
    const h = makeEditHarness()
    let uploaderCalls = 0
    const service = new RedditPostService(h.client, async () => {
      uploaderCalls++
      throw new Error('fresh URLs must not be re-uploaded')
    })

    await service.editPost('abc123', 'plain body', undefined, [
      {url: 'https://i.redd.it/xyz.png', fresh: true},
    ])

    assert.equal(uploaderCalls, 0, 'fresh images must bypass the uploader')
    const json = richtextJson(h.payload())
    assert.ok(json.includes('https://i.redd.it/xyz.png'), `got: ${json}`)
  })

  it('drops an image that fails to re-upload but still saves the others', async () => {
    const h = makeEditHarness()
    const service = new RedditPostService(h.client, async src => {
      const ref = src.url ?? src.mediaId ?? ''
      if (ref.includes('bad')) throw new Error('cannot re-register')
      return 'https://i.redd.it/kept.jpg'
    })

    await service.editPost('abc123', 'body text', undefined, [
      {url: 'https://preview.redd.it/bad.jpg?s=x', caption: 'Episode Artwork'},
      {url: 'https://i.redd.it/justuploaded.png', fresh: true},
    ])

    const json = richtextJson(h.payload())
    assert.ok(
      json.includes('https://i.redd.it/justuploaded.png'),
      `fresh image must survive, got: ${json}`,
    )
    assert.ok(
      !json.includes('bad.jpg'),
      `a dead image must be dropped, never embedded, got: ${json}`,
    )
  })

  it('re-uploads a recovered media-id image and embeds the fresh result', async () => {
    const h = makeEditHarness()
    const uploads: {url?: string; mediaId?: string}[] = []
    const service = new RedditPostService(h.client, async src => {
      uploads.push(src)
      return 'https://i.redd.it/roundtrip.jpg'
    })

    await service.editPost('abc123', 'body text', undefined, [
      {mediaId: 'vtc3esibudwh1', caption: 'Episode Artwork'},
    ])

    assert.deepEqual(uploads, [{mediaId: 'vtc3esibudwh1', url: undefined}])
    const json = richtextJson(h.payload())
    assert.ok(
      json.includes('https://i.redd.it/roundtrip.jpg'),
      `fresh re-upload must be embedded, got: ${json}`,
    )
    assert.ok(
      !json.includes('vtc3esibudwh1'),
      `a bare media id must never reach the document, got: ${json}`,
    )
    assert.ok(json.includes('Episode Artwork'), 'caption preserved')
  })

  it('falls back to a plain text edit when every image fails to re-upload', async () => {
    const h = makeEditHarness()
    const service = new RedditPostService(h.client, async () => {
      throw new Error('upload backend down')
    })

    await service.editPost('abc123', 'body only', undefined, [
      {url: 'https://preview.redd.it/art.jpg?s=x', caption: 'Episode Artwork'},
    ])

    const p = h.payload()
    assert.equal(p?.richtext, undefined, 'no rich-text document without images')
    assert.equal(p?.text, 'body only', 'body must still be saved as markdown')
  })
})

/**
 * ImageUploadService data-URL validation tests.
 *
 * `validateImageDataUrl` gates moderator file uploads before they reach
 * Reddit's Media Upload API — the webview→server endpoint payload cap is
 * 4 MB, and the API only accepts image data URLs, so these checks are the
 * last line of defense against oversized or malformed payloads.
 */

import assert from 'node:assert/strict'
import {describe, it} from 'node:test'
import {validateImageDataUrl} from './ImageUploadService.ts'

/** Tiny valid-looking base64 payload (contents are never decoded here). */
const JPEG = 'data:image/jpeg;base64,/9j/4AAQSkZJRg=='
const PNG = 'data:image/png;base64,iVBORw0KGgo='
const GIF = 'data:image/gif;base64,R0lGODlhAQABAAAAACw='
const WEBP = 'data:image/webp;base64,UklGRiQAAABXRUJQVlA4IBgAAAAwAQCdASo='

describe('validateImageDataUrl', () => {
  it('accepts supported image data URLs', () => {
    assert.equal(validateImageDataUrl(JPEG), null)
    assert.equal(validateImageDataUrl(PNG), null)
    assert.equal(validateImageDataUrl(GIF), null)
    assert.equal(validateImageDataUrl(WEBP), null)
  })

  it('rejects http(s) URLs — those go through uploadIfExternal', () => {
    const err = validateImageDataUrl('https://example.com/pic.jpg')
    assert.ok(err, 'a plain URL must not be accepted as image data')
    assert.match(err!, /supported image/i)
  })

  it('rejects non-image data URLs', () => {
    assert.match(
      validateImageDataUrl('data:text/plain;base64,aGVsbG8=')!,
      /supported image/i,
    )
    assert.match(
      validateImageDataUrl('data:image/svg+xml;base64,PHN2Zz4=')!,
      /supported image/i,
    )
  })

  it('rejects payloads over the endpoint size budget', () => {
    const oversized = `data:image/jpeg;base64,${'A'.repeat(3_500_001)}`
    assert.match(validateImageDataUrl(oversized)!, /too large/i)
  })

  it('rejects corrupted base64 bodies', () => {
    assert.match(
      validateImageDataUrl('data:image/jpeg;base64,not!!valid@@base64')!,
      /corrupted/i,
    )
  })

  it('rejects empty and malformed values', () => {
    assert.ok(validateImageDataUrl(''))
    assert.ok(validateImageDataUrl('data:image/jpeg;base64,'))
  })
})

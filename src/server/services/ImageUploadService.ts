/**
 * Service that uploads external show/episode poster images to Reddit's CDN
 * via Devvit's Media Upload API, and caches the resulting i.redd.it URLs.
 *
 * The webview CSP only allows images from 'self', Devvit domains, and
 * Reddit CDN domains (*.redd.it, *.redditmedia.com, *.redditstatic.com).
 * External URLs from TVMaze (static.tvmaze.com) and AnimeSchedule
 * (img.animeschedule.net) are blocked in img-src, so every poster must
 * be uploaded to Reddit before the client can display it.
 *
 * Cache key: img:upload:{hash(source-url)}
 * Cache value: Reddit CDN mediaUrl (e.g. "https://i.redd.it/abc123.jpg")
 * Cache backend: StorageService (Devvit's built-in KV store), NOT Redis.
 *
 * Concurrency: max 5 parallel uploads per batch. Single failures are
 * isolated — one bad upload won't fail the entire batch.
 *
 * Rate limits: Reddit's Media Upload API has its own limits (undocumented).
 * This service does NOT implement backoff/queueing yet — a search with many
 * cache-misses could trigger throttling. The mitigation is the KV cache
 * (posters only upload once, then served from cache forever).
 */
import {media} from '@devvit/web/server'
import type {StorageService} from './storage/StorageService.ts'

/** Max concurrent uploads per batch — prevents overwhelming Reddit's API. */
const MAX_CONCURRENT_UPLOADS = 5

/** Simple string hash for cache keys — stable, no crypto dependency. */
function hashUrl(url: string): string {
  let hash = 0
  for (let i = 0; i < url.length; i++) {
    const chr = url.charCodeAt(i)
    hash = (hash << 5) - hash + chr
    hash |= 0
  }
  return Math.abs(hash).toString(36)
}

export class ImageUploadService {
  private storage: StorageService

  constructor(storage: StorageService) {
    this.storage = storage
  }

  /**
   * Given an external image URL, returns a Reddit CDN URL.
   * Uses cached mapping from StorageService KV when available;
   * uploads via media.upload() on cache miss.
   *
   * Returns the original URL unchanged if:
   *   - URL is already a Reddit CDN URL (redd.it, redditmedia.com)
   *   - URL is empty/null/undefined
   *   - Upload fails (graceful degradation — no-image is better than a 500)
   */
  async uploadIfExternal(
    imageUrl: string | undefined,
  ): Promise<string | undefined> {
    if (!imageUrl) return undefined
    if (imageUrl.includes('redd.it') || imageUrl.includes('redditmedia.com'))
      return imageUrl
    if (imageUrl.startsWith('data:') || imageUrl.startsWith('/'))
      return imageUrl

    const cacheKey = `img:upload:${hashUrl(imageUrl)}`

    // Check KV store cache first
    const cached = await this.storage.get(cacheKey)
    if (cached) return cached

    // Upload to Reddit CDN
    try {
      const asset = await media.upload({url: imageUrl, type: 'image'})
      // Cache permanently (posters don't change)
      await this.storage.set(cacheKey, asset.mediaUrl)
      return asset.mediaUrl
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err)
      console.error(
        `[ImageUpload] Failed: ${imageUrl.slice(0, 60)} — ${message}`,
      )
      // Return original — the /api/v1/image proxy is the fallback
      return imageUrl
    }
  }

  /**
   * Upload posters for a batch of shows with a concurrency cap.
   * Each upload is isolated — one failure doesn't affect others.
   * Mutates items in place, replacing imageUrl with the Reddit CDN URL.
   */
  async uploadShowPosters<T extends {imageUrl?: string}>(
    items: T[],
  ): Promise<void> {
    // Split into batches to cap concurrency
    for (let i = 0; i < items.length; i += MAX_CONCURRENT_UPLOADS) {
      const batch = items.slice(i, i + MAX_CONCURRENT_UPLOADS)
      await Promise.all(
        batch.map(async item => {
          if (item.imageUrl) {
            item.imageUrl = await this.uploadIfExternal(item.imageUrl)
          }
        }),
      )
    }
  }
}

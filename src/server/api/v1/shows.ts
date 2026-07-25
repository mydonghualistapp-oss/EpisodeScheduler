/**
 * API v1 handler for show-related endpoints.
 * Prefix: /api/v1/shows
 *
 * GET /api/v1/shows/search?q=query — Search for shows
 */
import type {IncomingMessage, ServerResponse} from 'node:http'
import type {PartialJsonValue} from '@devvit/web/shared'
import type {SearchShowsRsp, SearchShowsResult} from '../../../shared/api.ts'
import {SearchService} from '../../services/SearchService.ts'

const searchService = new SearchService()

export async function handleSearchShows(
  reqMsg: IncomingMessage,
  rspMsg: ServerResponse,
): Promise<void> {
  // Parse query parameter from URL
  const url = new URL(reqMsg.url ?? '', `http://${reqMsg.headers.host ?? 'localhost'}`)
  const query = url.searchParams.get('q')

  if (!query || query.trim().length === 0) {
    const rsp: SearchShowsRsp = {error: 'Missing query parameter "q"', status: 400}
    writeJson<SearchShowsRsp>(400, rsp, rspMsg)
    return
  }

  try {
    const shows = await searchService.searchShows(query.trim())
    const data: SearchShowsResult[] = shows.map((s) => ({
      id: s.id,
      title: s.title,
      year: s.year,
      imageUrl: s.imageUrl,
      summary: s.summary,
      network: s.network,
      status: s.status,
      genres: s.genres,
      type: s.type,
    }))

    const rsp: SearchShowsRsp = {success: true, data}
    writeJson<SearchShowsRsp>(200, rsp, rspMsg)
  } catch (err) {
    const msg = `Search failed: ${err instanceof Error ? err.message : String(err)}`
    console.error(msg)
    const rsp: SearchShowsRsp = {error: msg, status: 500}
    writeJson<SearchShowsRsp>(500, rsp, rspMsg)
  }
}

function writeJson<T extends PartialJsonValue>(
  status: number,
  json: Readonly<T>,
  rsp: ServerResponse,
): void {
  const body = JSON.stringify(json)
  const len = Buffer.byteLength(body)
  rsp.writeHead(status, {
    'Content-Length': len,
    'Content-Type': 'application/json',
  })
  rsp.end(body)
}
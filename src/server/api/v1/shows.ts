/**
 * API v1 handler for show-related endpoints.
 * Prefix: /api/v1/shows
 *
 * GET  /api/v1/shows/search?q=query — Search for shows
 * POST /api/v1/shows/track — Track a show
 * GET  /api/v1/shows/tracked — List tracked shows
 * POST /api/v1/shows/untrack — Stop tracking a show
 */
import type {IncomingMessage, ServerResponse} from 'node:http'
import type {PartialJsonValue} from '@devvit/web/shared'
import type {
  SearchShowsRsp,
  SearchShowsResult,
  TrackShowReq,
  TrackShowRsp,
  ListTrackedShowsRsp,
  TrackedShowItem,
  UntrackShowRsp,
} from '../../../shared/api.ts'
import {SearchService} from '../../services/SearchService.ts'
import {StorageService} from '../../services/storage/StorageService.ts'

const searchService = new SearchService()
const storage = new StorageService()

export async function handleSearchShows(
  reqMsg: IncomingMessage,
  rspMsg: ServerResponse,
): Promise<void> {
  const url = new URL(reqMsg.url ?? '', `http://${reqMsg.headers.host ?? 'localhost'}`)
  const query = url.searchParams.get('q')

  if (!query || query.trim().length === 0) {
    const rsp: SearchShowsRsp = {error: 'Missing query parameter "q"', status: 400}
    writeJson(400, rsp, rspMsg)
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
    writeJson(200, rsp, rspMsg)
  } catch (err) {
    const msg = `Search failed: ${err instanceof Error ? err.message : String(err)}`
    console.error(msg)
    const rsp: SearchShowsRsp = {error: msg, status: 500}
    writeJson(500, rsp, rspMsg)
  }
}

export async function handleTrackShow(
  reqMsg: IncomingMessage,
  rspMsg: ServerResponse,
): Promise<void> {
  try {
    const body = await readJson<TrackShowReq>(reqMsg)
    if (!body.show || !body.subreddit) {
      const rsp: TrackShowRsp = {error: 'Missing show or subreddit', status: 400}
      writeJson(400, rsp, rspMsg)
      return
    }

    const id = storage.generateId()
    const now = new Date()
    const trackedShow = {
      id,
      show: {
        id: body.show.id,
        title: body.show.title,
        year: body.show.year,
        imageUrl: body.show.imageUrl,
        summary: body.show.summary,
        network: body.show.network,
        status: body.show.status,
        genres: body.show.genres,
        type: body.show.type,
        createdAt: now,
        updatedAt: now,
      },
      subreddit: body.subreddit,
      isActive: true,
      postLeadTimeMinutes: body.postLeadTimeMinutes ?? 60,
      createdAt: now,
      updatedAt: now,
    }

    await storage.set(`tracked:${id}`, JSON.stringify(trackedShow))
    await storage.hset('tracked:all', id, '1')
    await storage.hset(`tracked:subreddit:${body.subreddit}`, id, '1')
    await storage.set(`show:${body.show.id}`, JSON.stringify(trackedShow.show))

    const rsp: TrackShowRsp = {success: true, id}
    writeJson(200, rsp, rspMsg)
  } catch (err) {
    const msg = `Track failed: ${err instanceof Error ? err.message : String(err)}`
    console.error(msg)
    const rsp: TrackShowRsp = {error: msg, status: 500}
    writeJson(500, rsp, rspMsg)
  }
}

export async function handleListTracked(
  reqMsg: IncomingMessage,
  rspMsg: ServerResponse,
): Promise<void> {
  try {
    const url = new URL(reqMsg.url ?? '', `http://${reqMsg.headers.host ?? 'localhost'}`)
    const subreddit = url.searchParams.get('subreddit')

    let ids: string[]
    if (subreddit) {
      ids = await storage.hkeys(`tracked:subreddit:${subreddit}`)
    } else {
      ids = await storage.hkeys('tracked:all')
    }

    if (ids.length === 0) {
      const rsp: ListTrackedShowsRsp = {success: true, data: []}
      writeJson(200, rsp, rspMsg)
      return
    }

    const rawResults = await storage.mget(ids.map((id) => `tracked:${id}`))
    const data: TrackedShowItem[] = rawResults
      .filter((r): r is string => r !== null)
      .map((r) => {
        const t = JSON.parse(r)
        return {
          id: t.id,
          showId: t.show.id,
          title: t.show.title,
          year: t.show.year,
          imageUrl: t.show.imageUrl,
          network: t.show.network,
          isActive: t.isActive,
        }
      })

    const rsp: ListTrackedShowsRsp = {success: true, data}
    writeJson(200, rsp, rspMsg)
  } catch (err) {
    const msg = `List failed: ${err instanceof Error ? err.message : String(err)}`
    console.error(msg)
    const rsp: ListTrackedShowsRsp = {error: msg, status: 500}
    writeJson(500, rsp, rspMsg)
  }
}

export async function handleUntrackShow(
  reqMsg: IncomingMessage,
  rspMsg: ServerResponse,
): Promise<void> {
  try {
    const body = await readJson<{id: string; subreddit: string}>(reqMsg)
    if (!body.id) {
      const rsp: UntrackShowRsp = {error: 'Missing id', status: 400}
      writeJson(400, rsp, rspMsg)
      return
    }

    await storage.del(`tracked:${body.id}`)
    await storage.hdel('tracked:all', [body.id])
    if (body.subreddit) {
      await storage.hdel(`tracked:subreddit:${body.subreddit}`, [body.id])
    }

    const rsp: UntrackShowRsp = {success: true}
    writeJson(200, rsp, rspMsg)
  } catch (err) {
    const msg = `Untrack failed: ${err instanceof Error ? err.message : String(err)}`
    console.error(msg)
    const rsp: UntrackShowRsp = {error: msg, status: 500}
    writeJson(500, rsp, rspMsg)
  }
}

async function readJson<T>(reqMsg: IncomingMessage): Promise<T> {
  const chunks: Uint8Array[] = []
  for await (const chunk of reqMsg) {
    chunks.push(chunk as Uint8Array)
  }
  return JSON.parse(`${Buffer.concat(chunks)}`)
}

function writeJson<T extends PartialJsonValue>(
  status: number,
  json: Readonly<T>,
  rsp: ServerResponse,
): void {
  const body = JSON.stringify(json)
  rsp.writeHead(status, {
    'Content-Length': Buffer.byteLength(body),
    'Content-Type': 'application/json',
  })
  rsp.end(body)
}
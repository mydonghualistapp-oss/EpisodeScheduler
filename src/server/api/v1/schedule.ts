/**
 * API v1 handler for schedule-related endpoints.
 * Prefix: /api/v1/schedule
 *
 * GET /api/v1/schedule — Get upcoming scheduled posts
 */
import type {IncomingMessage, ServerResponse} from 'node:http'
import type {PartialJsonValue} from '@devvit/web/shared'
import type {GetScheduleRsp, ScheduleItem} from '../../../shared/api.ts'
import {StorageService} from '../../services/storage/StorageService.ts'

const storage = new StorageService()

export async function handleGetSchedule(
  _reqMsg: IncomingMessage,
  rspMsg: ServerResponse,
): Promise<void> {
  try {
    // Get pending/scheduled post IDs
    const pendingIds = await storage.hkeys('scheduled:status:pending')
    const scheduledIds = await storage.hkeys('scheduled:status:scheduled')
    const allIds = [...pendingIds, ...scheduledIds]

    if (allIds.length === 0) {
      const rsp: GetScheduleRsp = {success: true, data: []}
      writeJson(200, rsp, rspMsg)
      return
    }

    const rawResults = await storage.mget(allIds.map((id) => `scheduled:${id}`))
    const data: ScheduleItem[] = rawResults
      .filter((r): r is string => r !== null)
      .map((r) => {
        const p = JSON.parse(r)
        return {
          id: p.id,
          title: p.title,
          showTitle: p.showTitle ?? 'Unknown',
          seasonNumber: p.seasonNumber ?? 1,
          episodeNumber: p.episodeNumber ?? 1,
          scheduledAt: p.scheduledAt,
          status: p.status,
        }
      })
      .sort((a, b) => new Date(a.scheduledAt).getTime() - new Date(b.scheduledAt).getTime())

    const rsp: GetScheduleRsp = {success: true, data}
    writeJson(200, rsp, rspMsg)
  } catch (err) {
    const msg = `Schedule query failed: ${err instanceof Error ? err.message : String(err)}`
    console.error(msg)
    const rsp: GetScheduleRsp = {error: msg, status: 500}
    writeJson(500, rsp, rspMsg)
  }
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
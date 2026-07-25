/**
 * API v1 handler for settings-related endpoints.
 * Prefix: /api/v1/settings
 *
 * GET  /api/v1/settings — Get settings for a subreddit
 * POST /api/v1/settings — Update settings for a subreddit
 */
import type {IncomingMessage, ServerResponse} from 'node:http'
import type {PartialJsonValue} from '@devvit/web/shared'
import type {GetSettingsRsp, UpdateSettingsRsp, AppSettingsPayload} from '../../../shared/api.ts'
import {StorageService} from '../../services/storage/StorageService.ts'
import {SettingsService} from '../../services/SettingsService.ts'

const storage = new StorageService()
const settingsService = new SettingsService(storage)

export async function handleGetSettings(
  reqMsg: IncomingMessage,
  rspMsg: ServerResponse,
): Promise<void> {
  try {
    const url = new URL(reqMsg.url ?? '', `http://${reqMsg.headers.host ?? 'localhost'}`)
    const subreddit = url.searchParams.get('subreddit')

    if (!subreddit) {
      const rsp: GetSettingsRsp = {error: 'Missing subreddit parameter', status: 400}
      writeJson(400, rsp, rspMsg)
      return
    }

    const settings = await settingsService.getSettings(subreddit)
    const data: AppSettingsPayload = {
      defaultPostLeadTimeMinutes: settings.defaultPostLeadTimeMinutes,
      maxPostsPerTick: settings.maxPostsPerTick,
      scheduleCheckIntervalMinutes: settings.scheduleCheckIntervalMinutes,
      schedulingEnabled: settings.schedulingEnabled,
      defaultTitleTemplate: settings.defaultTitleTemplate,
      stickyCommentEnabled: settings.stickyCommentEnabled,
      postFlairText: settings.postFlairText,
      postFlairTemplateId: settings.postFlairTemplateId,
    }

    const rsp: GetSettingsRsp = {success: true, data}
    writeJson(200, rsp, rspMsg)
  } catch (err) {
    const msg = `Get settings failed: ${err instanceof Error ? err.message : String(err)}`
    console.error(msg)
    const rsp: GetSettingsRsp = {error: msg, status: 500}
    writeJson(500, rsp, rspMsg)
  }
}

export async function handleUpdateSettings(
  reqMsg: IncomingMessage,
  rspMsg: ServerResponse,
): Promise<void> {
  try {
    const chunks: Uint8Array[] = []
    for await (const chunk of reqMsg) {
      chunks.push(chunk as Uint8Array)
    }
    const body = JSON.parse(`${Buffer.concat(chunks)}`)

    if (!body.subreddit) {
      const rsp: UpdateSettingsRsp = {error: 'Missing subreddit', status: 400}
      writeJson(400, rsp, rspMsg)
      return
    }

    const updated = await settingsService.updateSettings(body.subreddit, body.settings ?? {})
    const data: AppSettingsPayload = {
      defaultPostLeadTimeMinutes: updated.defaultPostLeadTimeMinutes,
      maxPostsPerTick: updated.maxPostsPerTick,
      scheduleCheckIntervalMinutes: updated.scheduleCheckIntervalMinutes,
      schedulingEnabled: updated.schedulingEnabled,
      defaultTitleTemplate: updated.defaultTitleTemplate,
      stickyCommentEnabled: updated.stickyCommentEnabled,
      postFlairText: updated.postFlairText,
      postFlairTemplateId: updated.postFlairTemplateId,
    }

    const rsp: UpdateSettingsRsp = {success: true, data}
    writeJson(200, rsp, rspMsg)
  } catch (err) {
    const msg = `Update settings failed: ${err instanceof Error ? err.message : String(err)}`
    console.error(msg)
    const rsp: UpdateSettingsRsp = {error: msg, status: 500}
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
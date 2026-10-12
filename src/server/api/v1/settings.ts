/**
 * API v1 handler for settings-related endpoints.
 * Prefix: /api/v1/settings
 *
 * GET  /api/v1/settings — Get settings for a subreddit
 * POST /api/v1/settings — Update settings for a subreddit
 */
import type {IncomingMessage, ServerResponse} from 'node:http'
import {reddit} from '@devvit/web/server'
import type {
  AppSettingsPayload,
  GetSettingsRsp,
  UpdateSettingsRsp,
} from '../../../shared/api.ts'
import {SettingsService} from '../../services/SettingsService.ts'
import {StorageService} from '../../services/storage/StorageService.ts'
import {writeJson} from '../../utils/httpUtils.ts'

const storage = new StorageService()
const settingsService = new SettingsService(storage)

/** GET /api/v1/flairs — returns the subreddit's link flair templates. */
export async function handleGetFlairs(
  _reqMsg: IncomingMessage,
  rspMsg: ServerResponse,
): Promise<void> {
  try {
    const subreddit = await reddit.getCurrentSubreddit()
    // Devvit's Subreddit type exposes getPostFlairTemplates for link flairs
    const flairs = await (subreddit as any).getPostFlairTemplates()
    const data = flairs.map((f: any) => ({id: f.id, text: f.text}))
    writeJson(200, {success: true, flairs: data}, rspMsg)
  } catch (err) {
    console.warn('[settings] getLinkFlairTemplates failed:', err)
    writeJson(200, {success: true, flairs: []}, rspMsg)
  }
}

export async function handleGetSettings(
  reqMsg: IncomingMessage,
  rspMsg: ServerResponse,
): Promise<void> {
  try {
    const url = new URL(
      reqMsg.url ?? '',
      `http://${reqMsg.headers.host ?? 'localhost'}`,
    )
    const subreddit = url.searchParams.get('subreddit') || 'default'

    const settings = await settingsService.getSettings(subreddit)
    const data: AppSettingsPayload = {
      defaultPostLeadTimeMinutes: settings.defaultPostLeadTimeMinutes,
      maxPostsPerTick: settings.maxPostsPerTick,
      scheduleCheckIntervalMinutes: settings.scheduleCheckIntervalMinutes,
      schedulingEnabled: settings.schedulingEnabled,
      timezone: settings.timezone,
      autoSyncIntervalHours: settings.autoSyncIntervalHours,
      notifyFailedPosts: settings.notifyFailedPosts,
      notifyScheduleChanges: settings.notifyScheduleChanges,
      notifyProviderOutages: settings.notifyProviderOutages,
      defaultTitleTemplate: settings.defaultTitleTemplate,
      defaultBodyTemplate: settings.defaultBodyTemplate ?? '',
      stickyCommentEnabled: settings.stickyCommentEnabled,
      autoStickyPosts: settings.autoStickyPosts !== false,
      autoStickyHub: settings.autoStickyHub !== false,
      postFlairText: settings.postFlairText,
      postFlairTemplateId: settings.postFlairTemplateId,
      markPostsAsSpoiler: settings.markPostsAsSpoiler === true,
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

    const subreddit = body.subreddit || 'default'
    const updated = await settingsService.updateSettings(
      subreddit,
      body.settings ?? {},
    )
    const data: AppSettingsPayload = {
      defaultPostLeadTimeMinutes: updated.defaultPostLeadTimeMinutes,
      maxPostsPerTick: updated.maxPostsPerTick,
      scheduleCheckIntervalMinutes: updated.scheduleCheckIntervalMinutes,
      schedulingEnabled: updated.schedulingEnabled,
      timezone: updated.timezone,
      autoSyncIntervalHours: updated.autoSyncIntervalHours,
      notifyFailedPosts: updated.notifyFailedPosts,
      notifyScheduleChanges: updated.notifyScheduleChanges,
      notifyProviderOutages: updated.notifyProviderOutages,
      defaultTitleTemplate: updated.defaultTitleTemplate,
      defaultBodyTemplate: updated.defaultBodyTemplate ?? '',
      stickyCommentEnabled: updated.stickyCommentEnabled,
      autoStickyPosts: updated.autoStickyPosts !== false,
      autoStickyHub: updated.autoStickyHub !== false,
      postFlairText: updated.postFlairText,
      postFlairTemplateId: updated.postFlairTemplateId,
      markPostsAsSpoiler: updated.markPostsAsSpoiler === true,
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

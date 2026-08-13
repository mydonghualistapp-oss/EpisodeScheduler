/**
 * Repository for AppSettings data persistence.
 *
 * Storage pattern:
 *   settings:{subreddit} — JSON string of AppSettings
 */

import {
  DEFAULT_POST_LEAD_TIME_MINUTES,
  DEFAULT_SCHEDULE_CHECK_INTERVAL_MINUTES,
  MAX_POSTS_PER_TICK,
} from '../../shared/constants/index.ts'
import type {AppSettings} from '../../shared/models/AppSettings.ts'
import type {StorageService} from '../services/storage/StorageService.ts'

const DEFAULTS: Omit<
  AppSettings,
  'id' | 'subreddit' | 'createdAt' | 'updatedAt'
> = {
  defaultPostLeadTimeMinutes: DEFAULT_POST_LEAD_TIME_MINUTES,
  maxPostsPerTick: MAX_POSTS_PER_TICK,
  scheduleCheckIntervalMinutes: DEFAULT_SCHEDULE_CHECK_INTERVAL_MINUTES,
  schedulingEnabled: true,
  timezone: 'UTC',
  defaultTitleTemplate: '[Episode Discussion] {title} S{season}E{episode}',
  stickyCommentEnabled: false,
}

export class SettingsRepository {
  private storage: StorageService

  constructor(storage: StorageService) {
    this.storage = storage
  }

  /** Get settings for a subreddit. Returns defaults if none exist. */
  async getBySubreddit(subreddit: string): Promise<AppSettings> {
    const raw = await this.storage.get(`settings:${subreddit}`)
    if (raw) return JSON.parse(raw) as AppSettings
    return this.createDefaults(subreddit)
  }

  /** Save or update settings for a subreddit. */
  async save(
    subreddit: string,
    settings: Partial<AppSettings>,
  ): Promise<AppSettings> {
    const current = await this.getBySubreddit(subreddit)
    const updated: AppSettings = {
      ...current,
      ...settings,
      subreddit,
      updatedAt: new Date(),
    }
    await this.storage.set(`settings:${subreddit}`, JSON.stringify(updated))
    return updated
  }

  /** Delete settings for a subreddit (reset to defaults). */
  async deleteBySubreddit(subreddit: string): Promise<void> {
    await this.storage.del(`settings:${subreddit}`)
  }

  private createDefaults(subreddit: string): AppSettings {
    return {
      id: this.storage.generateId(),
      subreddit,
      ...DEFAULTS,
      createdAt: new Date(),
      updatedAt: new Date(),
    }
  }
}

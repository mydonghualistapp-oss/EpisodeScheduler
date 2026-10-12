/**
 * Service responsible for managing application settings.
 * Stores and retrieves subreddit-specific AppSettings.
 */

import {
  DEFAULT_AUTO_SYNC_INTERVAL_HOURS,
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
  defaultTitleTemplate: '[Episode Discussion] {title} S{season}E{episode}',
  defaultBodyTemplate: '',
  stickyCommentEnabled: false,
  // Pin new live episode threads and each show's Discussion Hub by default;
  // moderators can turn either off from the General Settings page.
  autoStickyPosts: true,
  autoStickyHub: true,
  // Posts are only labelled as spoilers when a moderator opts in.
  markPostsAsSpoiler: false,
  timezone: 'UTC',
  autoSyncIntervalHours: DEFAULT_AUTO_SYNC_INTERVAL_HOURS,
  notifyFailedPosts: true,
  notifyScheduleChanges: true,
  notifyProviderOutages: false,
}

export class SettingsService {
  private storage: StorageService

  constructor(storage: StorageService) {
    this.storage = storage
  }

  async getSettings(subreddit: string): Promise<AppSettings> {
    const raw = await this.storage.get(`settings:${subreddit}`)
    if (raw) return JSON.parse(raw) as AppSettings
    return this.createDefaults(subreddit)
  }

  async updateSettings(
    subreddit: string,
    partial: Partial<AppSettings>,
  ): Promise<AppSettings> {
    const current = await this.getSettings(subreddit)
    const updated: AppSettings = {...current, ...partial, updatedAt: new Date()}
    await this.storage.set(`settings:${subreddit}`, JSON.stringify(updated))
    return updated
  }

  async resetSettings(subreddit: string): Promise<AppSettings> {
    const defaults = this.createDefaults(subreddit)
    await this.storage.set(`settings:${subreddit}`, JSON.stringify(defaults))
    return defaults
  }

  async isSchedulingEnabled(subreddit: string): Promise<boolean> {
    const raw = await this.storage.get(`settings:${subreddit}`)
    if (!raw) return true
    const settings = JSON.parse(raw) as AppSettings
    return settings.schedulingEnabled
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

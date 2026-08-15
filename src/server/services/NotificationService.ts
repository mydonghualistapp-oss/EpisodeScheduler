/**
 * Moderator notification service.
 *
 * Sends in-app alerts to a subreddit's moderators through the Modmail
 * "Notifications" section (reddit.modMail.createModNotification) — the channel
 * Devvit provides for exactly this kind of app-to-moderator alert.
 *
 * Every notification type is gated by the subreddit's settings
 * (notifyFailedPosts / notifyScheduleChanges / notifyProviderOutages) and is
 * strictly best-effort: any failure is logged and swallowed so a notification
 * can never break scheduling or sync work.
 */
import {reddit} from '@devvit/web/server'
import type {AppSettings} from '../../shared/models/AppSettings.ts'
import {SettingsService} from './SettingsService.ts'
import type {StorageService} from './storage/StorageService.ts'

export interface PostFailureDetails {
  postId: string
  title: string
  episodeNumber?: number
  status: string
  error?: string
  retryCount: number
  maxRetries: number
}

export interface ScheduleChangeDetails {
  showTitle: string
  seasonNumber?: number
  episodeNumber?: number
  oldAirDateTimeUtc?: string
  newAirDateTimeUtc?: string
}

export interface ProviderOutageDetails {
  provider: string
  showTitle?: string
  error?: string
}

/** Per-type dedupe windows — the same incident must not re-notify repeatedly. */
const DEDUPE_TTL_MS: Record<'post' | 'schedule' | 'outage', number> = {
  post: 24 * 60 * 60 * 1000,
  schedule: 24 * 60 * 60 * 1000,
  outage: 60 * 60 * 1000,
}

const MAX_SUBJECT_LENGTH = 95

export class NotificationService {
  private settingsService: SettingsService
  /** In-process dedupe: notification key → last sent timestamp. */
  private lastSentAt = new Map<string, number>()

  constructor(storage: StorageService) {
    this.settingsService = new SettingsService(storage)
  }

  /** Notify moderators that a scheduled discussion post failed to publish. */
  async notifyPostFailed(
    subredditName: string,
    details: PostFailureDetails,
  ): Promise<void> {
    const settings = await this.loadSettings(subredditName)
    if (!settings?.notifyFailedPosts) return
    const key = `post-failed:${details.postId}`
    if (this.alreadySent(key, DEDUPE_TTL_MS.post)) return

    const finalFailure = details.status === 'failed'
    const body = [
      '**A scheduled episode discussion post failed to publish.**',
      '',
      details.episodeNumber ? `- **Episode:** EP ${details.episodeNumber}` : '',
      `- **Attempts:** ${details.retryCount}/${details.maxRetries}`,
      `- **Status:** ${finalFailure ? 'failed — retries exhausted' : 'retrying'}`,
      details.error ? `- **Error:** \`${this.sanitize(details.error)}\`` : '',
      '',
      finalFailure
        ? "No further attempts will be made. Check the show's episode list in the dashboard."
        : 'The app will retry automatically on the next scheduling tick.',
    ]
      .filter(Boolean)
      .join('\n')

    const subject = this.truncate(`❌ Post failed: ${details.title}`)
    await this.send(subredditName, subject, body)
    this.markSent(key)
  }

  /** Notify moderators that an upcoming episode's air time changed. */
  async notifyScheduleChange(
    subredditName: string,
    details: ScheduleChangeDetails,
  ): Promise<void> {
    const settings = await this.loadSettings(subredditName)
    if (!settings?.notifyScheduleChanges) return
    const key =
      `schedule-change:${details.showTitle}:${details.seasonNumber ?? ''}:` +
      `${details.episodeNumber ?? ''}`
    if (this.alreadySent(key, DEDUPE_TTL_MS.schedule)) return

    const episodeLabel =
      details.seasonNumber != null && details.episodeNumber != null
        ? `S${details.seasonNumber}E${details.episodeNumber}`
        : details.episodeNumber
          ? `EP ${details.episodeNumber}`
          : ''
    const body = [
      "**An upcoming episode's air time has changed.**",
      '',
      `- **Show:** ${details.showTitle}`,
      episodeLabel ? `- **Episode:** ${episodeLabel}` : '',
      `- **Before:** ${this.formatInstant(details.oldAirDateTimeUtc)}`,
      `- **Now:** ${this.formatInstant(details.newAirDateTimeUtc)}`,
      '',
      'Scheduled discussion posts are updated automatically — no action needed.',
    ]
      .filter(Boolean)
      .join('\n')

    const subject = this.truncate(
      `📅 Schedule change: ${details.showTitle}${episodeLabel ? ` ${episodeLabel}` : ''}`,
    )
    await this.send(subredditName, subject, body)
    this.markSent(key)
  }

  /** Notify moderators that a data provider is unavailable. */
  async notifyProviderOutage(
    subredditName: string,
    details: ProviderOutageDetails,
  ): Promise<void> {
    const settings = await this.loadSettings(subredditName)
    if (!settings?.notifyProviderOutages) return
    const key = `provider-outage:${details.provider}`
    if (this.alreadySent(key, DEDUPE_TTL_MS.outage)) return

    const body = [
      '**A data provider is unavailable.**',
      '',
      `- **Provider:** ${details.provider}`,
      details.showTitle ? `- **Affected show:** ${details.showTitle}` : '',
      details.error ? `- **Error:** \`${this.sanitize(details.error)}\`` : '',
      '',
      'Episode sync for affected shows is paused until the provider recovers. Existing schedules are unaffected.',
    ]
      .filter(Boolean)
      .join('\n')

    const subject = this.truncate(`⚠️ Provider outage: ${details.provider}`)
    await this.send(subredditName, subject, body)
    this.markSent(key)
  }

  /** Load the subreddit's settings (defaults are applied by SettingsService). */
  private async loadSettings(
    subredditName: string,
  ): Promise<AppSettings | null> {
    if (!subredditName) return null
    try {
      return await this.settingsService.getSettings(subredditName)
    } catch (err) {
      console.error(
        `[Notify] Failed to load settings for r/${subredditName}:`,
        err,
      )
      return null
    }
  }

  /** True if a notification for this key was sent within the TTL window. */
  private alreadySent(key: string, ttlMs: number): boolean {
    const last = this.lastSentAt.get(key)
    return last !== undefined && Date.now() - last < ttlMs
  }

  private markSent(key: string): void {
    this.lastSentAt.set(key, Date.now())
    // Opportunistic cleanup to keep the map bounded.
    if (this.lastSentAt.size > 500) {
      const now = Date.now()
      for (const [k, ts] of this.lastSentAt) {
        if (now - ts > 24 * 60 * 60 * 1000) this.lastSentAt.delete(k)
      }
    }
  }

  /** Send a modmail notification. Best-effort — never throws. */
  private async send(
    subredditName: string,
    subject: string,
    bodyMarkdown: string,
  ): Promise<void> {
    try {
      const subreddit = await reddit.getSubredditByName(subredditName)
      await reddit.modMail.createModNotification({
        subject,
        bodyMarkdown,
        subredditId: subreddit.id,
      })
      console.log(
        `[Notify] Modmail notification sent to r/${subredditName}: "${subject}"`,
      )
    } catch (err) {
      console.error(
        `[Notify] Failed to send modmail notification to r/${subredditName}:`,
        err,
      )
    }
  }

  private truncate(text: string): string {
    return text.length > MAX_SUBJECT_LENGTH
      ? `${text.slice(0, MAX_SUBJECT_LENGTH - 1)}…`
      : text
  }

  /** Keep error text safe inside a markdown code span. */
  private sanitize(text: string): string {
    return text.replace(/`/g, "'").replace(/\n/g, ' ')
  }

  private formatInstant(iso?: string): string {
    if (!iso) return 'unknown'
    try {
      return new Date(iso).toLocaleString('en-US', {
        timeZone: 'UTC',
        month: 'short',
        day: 'numeric',
        year: 'numeric',
        hour: 'numeric',
        minute: '2-digit',
      })
    } catch {
      return iso
    }
  }
}

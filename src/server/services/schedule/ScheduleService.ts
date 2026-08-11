/**
 * Service responsible for scheduling episode discussion posts.
 * Evaluates tracked shows, determines when upcoming episodes air,
 * and schedules Reddit posts to be created at the appropriate time.
 */
import type {TrackedShow} from '../../../shared/models/TrackedShow.ts'
import type {Episode} from '../../../shared/models/Episode.ts'
import type {Show} from '../../../shared/models/Show.ts'
import type {AppSettings} from '../../../shared/models/AppSettings.ts'
import type {ScheduledPost, ScheduledPostStatus} from '../../../shared/models/ScheduledPost.ts'
import {StorageService} from '../storage/StorageService.ts'
import {EpisodeRepository} from '../../repositories/EpisodeRepository.ts'
import {ShowRepository} from '../../repositories/ShowRepository.ts'
import {PostRepository} from '../../repositories/PostRepository.ts'
import {EpisodeWorker} from '../../workers/EpisodeWorker.ts'
import {TitleFormatter} from '../../formatters/TitleFormatter.ts'
import {DiscussionFormatter} from '../../formatters/DiscussionFormatter.ts'
import {RedditPostService} from '../reddit/RedditPostService.ts'
import {SettingsService} from '../SettingsService.ts'

const DEFAULT_LEAD_TIME_MINUTES = 60
const MAX_POSTS_PER_TICK = 5

export class ScheduleService {
  private postRepo: PostRepository
  private episodeWorker: EpisodeWorker
  private settingsService: SettingsService
  private storage: StorageService
  private episodeRepo: EpisodeRepository
  private showRepo: ShowRepository
  private titleFormatter = new TitleFormatter()
  private discussionFormatter = new DiscussionFormatter()
  private redditPostService: RedditPostService | null = null

  constructor(storage: StorageService, settingsService?: SettingsService) {
    this.storage = storage
    this.postRepo = new PostRepository(storage)
    this.episodeWorker = new EpisodeWorker(storage)
    this.episodeRepo = new EpisodeRepository(storage)
    this.showRepo = new ShowRepository(storage)
    this.settingsService = settingsService ?? new SettingsService(storage)
  }

  /** Inject RedditPostService when Reddit client is available. */
  setRedditPostService(service: RedditPostService): void {
    this.redditPostService = service
  }

  /**
   * Process all active tracked shows:
   * 1. Discover new episodes via providers
   * 2. Transition pending posts to scheduled based on lead time
   * 3. Respect maxPostsPerTick limit
   */
  async processScheduleTick(trackedShows: TrackedShow[]): Promise<{
    discovered: number
    scheduled: number
    posted: number
  }> {
    let discovered = 0
    let scheduled = 0
    let posted = 0

    // Step 1: Discover new episodes for tracked shows
    const newPosts = await this.episodeWorker.discoverNewEpisodes(trackedShows)
    discovered = newPosts.length

    // Step 2: Find pending posts and calculate if they should be scheduled
    const pending = await this.postRepo.getByStatus('pending')
    const postsToSchedule = pending.slice(0, MAX_POSTS_PER_TICK)

    for (const post of postsToSchedule) {
      if (scheduled >= MAX_POSTS_PER_TICK) break

      console.log(
        `[ScheduleService] processing pending post: id="${post.id}" ` +
        `title="${post.title}" episodeId="${post.episodeId}" ` +
        `trackedShowId="${post.trackedShowId}" airDate="${post.scheduledAt}"`,
      )

      // Calculate scheduled time (air date minus per-show lead time,
      // falling back to the app default). Skip posts whose air time has
      // already passed — we never want to create threads for old episodes.
      const airDate = new Date(post.scheduledAt)
      if (airDate <= new Date()) {
        console.log(
          `[ScheduleService] CANCELLED (air date in past): id="${post.id}" ` +
          `airDate="${post.scheduledAt}"`,
        )
        await this.postRepo.updateStatus(post.id, 'cancelled')
        continue
      }

      const leadTimeMinutes = await this.getLeadTimeForPost(post) ?? DEFAULT_LEAD_TIME_MINUTES
      const postTime = new Date(airDate.getTime() - leadTimeMinutes * 60_000)

      post.scheduledAt = postTime.toISOString()
      await this.postRepo.updateStatus(post.id, 'scheduled')
      console.log(
        `[ScheduleService] SCHEDULED: id="${post.id}" ` +
        `postAt="${post.scheduledAt}" leadTimeMin=${leadTimeMinutes}`,
      )
      scheduled++
    }

    // Step 3: Execute due posts (if RedditPostService is available)
    if (this.redditPostService) {
      posted = await this.executeDuePosts()
    }

    return {discovered, scheduled, posted}
  }

  /** Check for posts due to be created and execute them. */
  async executeDuePosts(): Promise<number> {
    const duePosts = await this.postRepo.getDuePosts()
    let posted = 0

    for (const post of duePosts) {
      if (posted >= MAX_POSTS_PER_TICK) break

      try {
        // Mark as posting (in-flight)
        await this.postRepo.updateStatus(post.id, 'posting')

        // Load the real episode and show data so the generated thread is
        // complete (season/episode numbers, air date, summary, etc.) instead
        // of a stub with zeros.
        const episode = await this.episodeRepo.getById(post.episodeId)
        const trackedShow = await this.loadTrackedShow(post.trackedShowId)
        const show: Show | null = trackedShow ? trackedShow.show : await this.loadShowByEpisode(episode)

        const title = episode && trackedShow
          ? this.titleFormatter.formatTitle(
              trackedShow.titleTemplate ?? this.titleFormatter.defaultTemplate,
              episode,
              show ?? trackedShow.show,
            )
          : post.title

        // Fail fast if episode data is missing — a null episode means the
        // repository can't find it, which is a data integrity problem.
        // The old code silently fell back to stub objects with hardcoded
        // season/episode numbers and the Reddit post title masquerading as
        // the episode title, producing broken discussion threads.
        if (!episode) {
          throw new Error(
            `Episode ${post.episodeId} not found in repository when creating Reddit post ${post.id}. ` +
            `This indicates a data integrity issue — the episode may have been deleted ` +
            `or the repository's id index is broken. Run a full sync to rebuild indexes.`,
          )
        }

        if (!show) {
          throw new Error(
            `Show not found for trackedShow ${post.trackedShowId} when creating Reddit post ${post.id}.`,
          )
        }

        // Load settings for timezone-aware date formatting in the discussion body
        const body = this.discussionFormatter.formatDiscussionBody(episode, show, {
          timezone: await this.getSubredditTimezone(post.subreddit),
        })

        console.log(
          `[ScheduleService] POSTING TO REDDIT: id="${post.id}" ` +
          `title="${title}" subreddit="${post.subreddit}" ` +
          `episodeId="${post.episodeId}"`,
        )

        if (this.redditPostService) {
          const redditPostId = await this.redditPostService.createDiscussionPost(
            post.subreddit,
            title,
            body,
          )
          console.log(
            `[ScheduleService] POSTED SUCCESS: id="${post.id}" ` +
            `redditPostId="${redditPostId}"`,
          )

          post.redditPostId = redditPostId
          post.postedAt = new Date().toISOString()

          // Per-show post options: sticky post + contest mode. Best-effort —
          // if they fail the post is still considered posted but we log it.
          try {
            const tracked = await this.loadTrackedShow(post.trackedShowId)
            if (tracked?.stickyPost) {
              await this.redditPostService.setStickyPost(redditPostId)
            }
            if (post.contestMode) {
              await this.redditPostService.setContestMode(redditPostId)
            }
            if (tracked?.lockAfterDays) {
              post.lockAfterDays = tracked.lockAfterDays
            }
          } catch (postOptErr) {
            console.error(`[Schedule] Post ${post.id} created but post options failed:`, postOptErr)
          }

          // Post-creation steps: sticky comment and flair
          // These are best-effort: if they fail, the post is still considered
          // posted but we log the error.
          try {
            const settings: AppSettings = await this.settingsService.getSettings(post.subreddit)

            // Post a sticky comment if enabled
            if (settings.stickyCommentEnabled && settings.stickyCommentTemplate) {
              await this.redditPostService.postStickyComment(redditPostId, settings.stickyCommentTemplate)
            }

            // Assign flair if a template ID is configured
            if (settings.postFlairTemplateId) {
              await this.redditPostService.assignPostFlair(redditPostId, settings.postFlairTemplateId)
            }
          } catch (postProcessErr) {
            // Post was created successfully; post-processing failure is non-fatal
            console.error(`[Schedule] Post ${post.id} created but post-processing failed:`, postProcessErr)
          }

          // Persist post-creation fields before the status transition, since
          // updateStatus() re-fetches the record from storage — fields set
          // in-memory (redditPostId/postedAt/lockAfterDays) would otherwise
          // be lost.
          const fresh = await this.postRepo.getById(post.id)
          if (fresh) {
            fresh.redditPostId = redditPostId
            fresh.postedAt = new Date().toISOString()
            fresh.lockAfterDays = post.lockAfterDays ?? fresh.lockAfterDays
            await this.postRepo.save(fresh)
          }

          await this.postRepo.updateStatus(post.id, 'posted')
          posted++
        }
      } catch (err) {
        console.error(`[Schedule] Failed to post ${post.id}:`, err)
        // Increment retry count and set to retrying
        post.retryCount++
        const newStatus: ScheduledPostStatus = post.retryCount >= post.maxRetries ? 'failed' : 'retrying'
        await this.postRepo.updateStatus(post.id, newStatus)
      }
    }

    return posted
  }

  /** Resolve the per-show lead time for a post by loading its TrackedShow. */
  private async getLeadTimeForPost(post: ScheduledPost): Promise<number | null> {
    const tracked = await this.loadTrackedShow(post.trackedShowId)
    return tracked?.postLeadTimeMinutes ?? null
  }

  /** Load a TrackedShow from storage by id. */
  private async loadTrackedShow(trackedShowId: string): Promise<TrackedShow | null> {
    try {
      const raw = await this.storage.get(`tracked:${trackedShowId}`)
      if (!raw) return null
      return JSON.parse(raw) as TrackedShow
    } catch {
      return null
    }
  }

  /** Best-effort: resolve a Show from the episode that owns it. */
  private async loadShowByEpisode(episode: Episode | null): Promise<Show | null> {
    if (!episode) return null
    try {
      return await this.showRepo.getById(episode.showId)
    } catch {
      return null
    }
  }

  /** Resolve the subreddit's configured timezone from settings. Falls back to "UTC". */
  private async getSubredditTimezone(subreddit: string): Promise<string> {
    try {
      const settings = await this.settingsService.getSettings(subreddit)
      return settings.timezone || 'UTC'
    } catch {
      return 'UTC'
    }
  }

  /** Cancel all pending posts for a tracked show. */
  async cancelPendingPosts(trackedShowId: string): Promise<number> {
    const posts = await this.postRepo.getByTrackedShowId(trackedShowId)
    let cancelled = 0

    for (const post of posts) {
      if (post.status === 'pending' || post.status === 'scheduled') {
        await this.postRepo.updateStatus(post.id, 'cancelled')
        cancelled++
      }
    }

    return cancelled
  }

  /** Get a summary of upcoming scheduled posts. */
  async getUpcomingSchedule(limit: number = 20): Promise<ScheduledPost[]> {
    const scheduled = await this.postRepo.getByStatus('scheduled')
    scheduled.sort((a, b) => new Date(a.scheduledAt).getTime() - new Date(b.scheduledAt).getTime())
    return scheduled.slice(0, limit)
  }
}
/**
 * Service responsible for scheduling episode discussion posts.
 * Evaluates tracked shows, determines when upcoming episodes air,
 * and schedules Reddit posts to be created at the appropriate time.
 */
import {reddit} from '@devvit/web/server'

import type {
  EpisodeWithStatus,
  ScheduledPostStatusForUI,
} from '../../../shared/api.ts'
import {DEFAULT_POST_LEAD_TIME_MINUTES} from '../../../shared/constants/index.ts'
import type {AppSettings} from '../../../shared/models/AppSettings.ts'
import type {Episode} from '../../../shared/models/Episode.ts'
import type {
  ScheduledPost,
  ScheduledPostStatus,
} from '../../../shared/models/ScheduledPost.ts'
import type {Show} from '../../../shared/models/Show.ts'
import type {TrackedShow} from '../../../shared/models/TrackedShow.ts'
import {decodeHtmlEntities} from '../../../shared/utils/decodeHtmlEntities.ts'
import {detectSeasonFromTitle} from '../../../shared/utils/seasonDetection.ts'
import {createEvent, eventBus} from '../../events/index.ts'
import {DiscussionFormatter} from '../../formatters/DiscussionFormatter.ts'
import {TitleFormatter} from '../../formatters/TitleFormatter.ts'
import {providerRegistry} from '../../providers/ProviderRegistry.ts'
import {metadataCache} from '../cache/MetadataCache.ts'
import {EpisodeRepository} from '../../repositories/EpisodeRepository.ts'
import {
  indexLatestPosts,
  PostRepository,
} from '../../repositories/PostRepository.ts'
import {ShowRepository} from '../../repositories/ShowRepository.ts'
import {enrichShowLinksFromAniList} from '../../utils/anilistLinkEnrichment.ts'
import {EpisodeWorker} from '../../workers/EpisodeWorker.ts'
import type {RedditPostService} from '../reddit/RedditPostService.ts'
import {SettingsService} from '../SettingsService.ts'
import type {StorageService} from '../storage/StorageService.ts'

import {extractExternalIdFromShowId} from '../../utils/showUtils.ts'

const MAX_POSTS_PER_TICK = 5

/** A post stuck in 'posting' longer than this (e.g. a scheduler process
 *  crashed mid-submit) is presumed orphaned and reset so it can be retried. */
const POSTING_STUCK_MS = 5 * 60_000

/** Tiny deterministic hash used to skip redundant hub edits between ticks. */
function simpleHash(input: string): string {
  let h = 2166136261
  for (let i = 0; i < input.length; i++) {
    h ^= input.charCodeAt(i)
    h = Math.imul(h, 16777619)
  }
  return (h >>> 0).toString(36)
}

/** Strip the t3_ prefix from a Reddit post ID for use in a URL. */
function cleanPostId(postId: string): string {
  return postId.startsWith('t3_') ? postId.slice(3) : postId
}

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

  // Per-show lock for hub creation/editing — prevents two concurrent
  // processScheduleTick calls (track handler background + scheduler cron)
  // from both creating a Reddit hub for the same tracked show.
  private static hubLocks = new Map<string, Promise<void>>()

  // Per-show timestamps for Reddit duplicate auto-scan (once per 60s).
  private lastRedditDupScan = new Map<string, number>()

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

    // Step 2: Find pending posts and calculate if they should be scheduled.
    // Sort by scheduledAt then season/episode so backfill batches are processed
    // episode-by-episode (keeps "Previous Episode" links resolvable).
    const pending = (await this.postRepo.getByStatus('pending')).sort(
      (a, b) => {
        const ta = new Date(a.scheduledAt).getTime()
        const tb = new Date(b.scheduledAt).getTime()
        if (ta !== tb) return ta - tb
        const sa = a.seasonNumber ?? 0
        const sb = b.seasonNumber ?? 0
        if (sa !== sb) return sa - sb
        return (a.episodeNumber ?? 0) - (b.episodeNumber ?? 0)
      },
    )
    const postsToSchedule = pending.slice(0, MAX_POSTS_PER_TICK)

    for (const post of postsToSchedule) {
      if (scheduled >= MAX_POSTS_PER_TICK) break

      console.log(
        `[ScheduleService] processing pending post: id="${post.id}" ` +
          `title="${post.title}" episodeId="${post.episodeId}" ` +
          `trackedShowId="${post.trackedShowId}" airDate="${post.scheduledAt}"`,
      )

      // Calculate the scheduled post time: air time minus the per-show SIGNED
      // offset (falling back to the app default). Positive = post before
      // airing, negative = post after airing, 0 = at air time. The subtraction
      // handles both signs naturally — a -180 offset lands 3 hours AFTER air.
      // Skip posts whose air time has already passed — we never want to create
      // threads for old episodes. Exception: if the moderator opted into
      // backfill for this show, let past-dated posts fall through — their
      // scheduled time has already passed, so they post immediately. This only
      // affects the initial backfill batch (the episodes' air dates were
      // already in the past at discovery); future episodes discovered late
      // still get cancelled.
      const airDate = new Date(post.scheduledAt)
      if (airDate <= new Date()) {
        const tracked = await this.loadTrackedShow(post.trackedShowId)
        if (!tracked?.backfillAiredEpisodes) {
          console.log(
            `[ScheduleService] CANCELLED (air date in past): id="${post.id}" ` +
              `airDate="${post.scheduledAt}"`,
          )
          await this.postRepo.updateStatus(post.id, 'cancelled')
          continue
        }
        console.log(
          `[ScheduleService] BACKFILL (air date in past, backfill enabled): id="${post.id}" ` +
            `airDate="${post.scheduledAt}"`,
        )
      }

      const offsetMinutes =
        (await this.getLeadTimeForPost(post)) ?? DEFAULT_POST_LEAD_TIME_MINUTES
      const postAt = new Date(airDate.getTime() - offsetMinutes * 60_000)

      // Pass the corrected scheduledAt into updateStatus so it persists
      // the lead-time-adjusted time (updateStatus re-reads from storage,
      // which would otherwise lose the in-memory change).
      post.scheduledAt = postAt.toISOString()
      await this.postRepo.updateStatus(post.id, 'scheduled', {
        scheduledAt: postAt.toISOString(),
      })
      console.log(
        `[ScheduleService] SCHEDULED: id="${post.id}" ` +
          `postAt="${post.scheduledAt}" offsetMin=${offsetMinutes}`,
      )
      scheduled++
    }

    // Step 3: Sync each active show's Discussion Hub post FIRST — create it on
    // the first tick where episodes exist, then edit it whenever statuses change.
    // The hub must exist before episodes are posted so their discussion bodies
    // can link back to it ("Episode Discussion Hub" link). Otherwise the very
    // first batch of threads is created without the hub link (the hub only
    // materializes in a later step and post bodies are immutable after creation).
    if (this.redditPostService) {
      for (const tracked of trackedShows) {
        if (tracked.isActive === false) continue
        if (tracked.isComplete) continue
        await this.syncHubPost(tracked)
      }
    }

    // Step 4: Execute due posts (if RedditPostService is available)
    if (this.redditPostService) {
      posted = await this.executeDuePosts()
    }

    // Step 5: Backfill missing links on already-posted threads. Posts created
    // before their predecessor posted (or before the hub existed) can't have
    // their body retroactively amended at creation — repair them by editing
    // the body to add whatever "Episode Discussion Hub" / "Previous Episode"
    // links are still missing. Best-effort; capped per tick.
    if (this.redditPostService) {
      await this.repairMissingLinks(trackedShows)
    }

    // Step 6: Auto-clean DISABLED — manual cleanup via Posts page preferred.
    // The Posts page (sidebar) shows all bot posts with delete buttons.
    // Duplication guards in episode posting still prevent new dupes.
    // if (this.redditPostService) {
    //   await this.autoCleanRedditDuplicates(trackedShows)
    // }

    return {discovered, scheduled, posted}
  }

  /** Check for posts due to be created and execute them. */
  async executeDuePosts(): Promise<number> {
    // Recover posts that got stuck in 'posting' — a scheduler process can die
    // between the claim and the final save, leaving a post that would never be
    // retried (getDuePosts only looks at 'scheduled').
    //
    // IMPORTANT: A timeout from Reddit does NOT mean the post wasn't created.
    // The request could have succeeded but the response was lost. So we never
    // blindly retry — instead we escalate to 'retrying' which lets the normal
    // retry mechanism handle it with proper dedup guards.
    try {
      const stuck = (await this.postRepo.getByStatus('posting')).filter(
        p =>
          !p.redditPostId &&
          Date.now() - new Date(p.updatedAt).getTime() > POSTING_STUCK_MS,
      )
      for (const post of stuck) {
        console.log(
          `[ScheduleService] RECOVERING stuck 'posting' post: id="${post.id}" ` +
            `episodeId="${post.episodeId}" — escalating to 'retrying' (NOT blind reset)`,
        )
        // Escalate to 'retrying' instead of resetting to 'scheduled'.
        // This ensures the retry path runs through claimForPosting() which
        // checks for an existing redditPostId before creating a new Reddit post.
        post.retryCount++
        const newStatus: ScheduledPostStatus =
          post.retryCount >= post.maxRetries ? 'failed' : 'retrying'
        await this.postRepo.updateStatus(post.id, newStatus, {
          retryCount: post.retryCount,
        })
      }
    } catch (err) {
      console.error('[ScheduleService] Stuck-posting recovery failed:', err)
    }

    // Also recover 'retrying' posts that have retries left.
    // The stuck-post recovery escalates to 'retrying', but getDuePosts()
    // only returns 'scheduled' posts. Reset eligible retrying posts back
    // to 'scheduled' so they enter the normal posting flow.
    try {
      const retryable = await this.postRepo.getRetryablePosts()
      for (const post of retryable) {
        // Safety: never re-schedule a post that already has a Reddit post
        if (post.redditPostId) {
          await this.postRepo.updateStatus(post.id, 'posted')
          continue
        }
        console.log(
          `[ScheduleService] RETRY: id="${post.id}" episodeId="${post.episodeId}" ` +
            `attempt ${post.retryCount}/${post.maxRetries} — resetting to 'scheduled'`,
        )
        await this.postRepo.updateStatus(post.id, 'scheduled')
      }
    } catch (err) {
      console.error('[ScheduleService] Retryable-post recovery failed:', err)
    }

    const duePosts = await this.postRepo.getDuePosts()
    let posted = 0

    for (const post of duePosts) {
      if (posted >= MAX_POSTS_PER_TICK) break

      // Instance identity for cross-process duplicate tracing. In dev, several
      // server processes (watch + playtest + manual builds) can run the
      // scheduler at once — each must post each post exactly once.
      const instance = `pid=${process.pid}`

      try {
        // Claim this post — only ONE instance may win. The claim only proceeds
        // when the post is still "scheduled" with no redditPostId; a concurrent
        // instance that already claimed it is skipped, preventing duplicate
        // Reddit threads.
        const claimed = await this.postRepo.claimForPosting(post.id)
        if (!claimed) {
          console.log(
            `[ScheduleService] SKIP (already claimed/posted): id="${post.id}" ` +
              `episodeId="${post.episodeId}" ${instance}`,
          )
          continue
        }
        console.log(
          `[ScheduleService] CLAIMED: id="${post.id}" episodeId="${post.episodeId}" ` +
            `trackedShowId="${post.trackedShowId}" ${instance}`,
        )

        // Load the real episode and show data so the generated thread is
        // complete (season/episode numbers, air date, summary, etc.) instead
        // of a stub with zeros.
        const episode = await this.episodeRepo.getById(post.episodeId)
        const trackedShow = await this.loadTrackedShow(post.trackedShowId)
        // Make sure the synopsis source exists BEFORE the body is built: search
        // results have no summary and the periodic sync can lag, so fetch the
        // provider's show detail on demand (no-op once the summary is cached).
        if (trackedShow) {
          await this.ensureShowSummary(trackedShow)
        }
        const show: Show | null = trackedShow
          ? trackedShow.show
          : await this.loadShowByEpisode(episode)

        // Load settings once: the default title template is the fallback for
        // shows without a per-show override, and the timezone drives the
        // body's air-time formatting. Best-effort — a failed read falls back
        // to defaults rather than failing the post.
        let settings: AppSettings | null = null
        try {
          settings = await this.settingsService.getSettings(post.subreddit)
        } catch (err) {
          console.error(
            `[ScheduleService] Settings load failed for r/${post.subreddit}:`,
            err,
          )
        }

        const title =
          episode && trackedShow
            ? this.titleFormatter.formatTitle(
                trackedShow.titleTemplate ??
                  settings?.defaultTitleTemplate ??
                  this.titleFormatter.defaultTemplate,
                episode,
                show ?? trackedShow.show,
                trackedShow.titleSeason,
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
        const hubUrl = trackedShow?.hubPostId
          ? `https://reddit.com/comments/${cleanPostId(trackedShow.hubPostId)}`
          : undefined
        const previousPostUrl = await this.getPreviousPostUrl(
          trackedShow,
          episode,
        )
        const body = this.discussionFormatter.formatBodyFromTemplate(
          trackedShow?.bodyTemplateOverride ||
            settings?.defaultBodyTemplate ||
            '',
          episode,
          show,
          {
            timezone: settings?.timezone || 'UTC',
            hubUrl,
            previousPostUrl,
            spoilerSynopsis: trackedShow?.spoilerSynopsis === true,
            seasonOverride: trackedShow?.titleSeason,
          },
        )

        console.log(
          `[ScheduleService] POSTING TO REDDIT: id="${post.id}" ` +
            `title="${title}" subreddit="${post.subreddit}" ` +
            `episodeId="${post.episodeId}" ${instance}`,
        )

        // Belt-and-braces: if another instance finished posting while we were
        // formatting (it would have persisted redditPostId), don't create a
        // duplicate thread.
        const freshCheck = await this.postRepo.getById(post.id)
        if (freshCheck?.redditPostId) {
          console.log(
            `[ScheduleService] SKIP — post already posted by another instance ` +
              `(redditPostId="${freshCheck.redditPostId}") ${instance}`,
          )
          continue
        }

        if (this.redditPostService) {
          const redditPostId =
            await this.redditPostService.createDiscussionPost(
              post.subreddit,
              title,
              body,
            )
          console.log(
            `[ScheduleService] POSTED SUCCESS: id="${post.id}" ` +
              `redditPostId="${redditPostId}" ${instance}`,
          )

          post.redditPostId = redditPostId
          post.postedAt = new Date().toISOString()

          // Post-creation steps: sticky comment and flair
          // These are best-effort: if they fail, the post is still considered
          // posted but we log the error.
          try {
            // Post a sticky comment if enabled
            if (
              settings?.stickyCommentEnabled &&
              settings.stickyCommentTemplate
            ) {
              await this.redditPostService.postStickyComment(
                redditPostId,
                settings.stickyCommentTemplate,
              )
            }

            // Assign flair: the per-show flair wins, otherwise the subreddit
            // default. Applied to every episode thread.
            const trackedForFlair = await this.loadTrackedShow(
              post.trackedShowId,
            )
            const flairId =
              trackedForFlair?.flairTemplateId || settings?.postFlairTemplateId
            if (flairId) {
              await this.redditPostService.assignPostFlair(
                redditPostId,
                flairId,
              )
              console.log(
                `[Schedule] Flair "${flairId}" applied to post ${redditPostId}`,
              )
            } else {
              console.log(
                `[Schedule] No flair configured for post ${redditPostId} ` +
                  `(tracked=${trackedForFlair?.flairTemplateId ?? 'none'}, ` +
                  `subreddit=${settings?.postFlairTemplateId ?? 'none'})`,
              )
            }
          } catch (postProcessErr) {
            // Post was created successfully; post-processing failure is non-fatal
            console.error(
              `[Schedule] Post ${post.id} created but post-processing failed:`,
              postProcessErr,
            )
          }

          // Persist post-creation fields before the status transition, since
          // updateStatus() re-fetches the record from storage — fields set
          // in-memory (redditPostId/postedAt) would otherwise be lost.
          const fresh = await this.postRepo.getById(post.id)
          if (fresh) {
            fresh.redditPostId = redditPostId
            fresh.postedAt = new Date().toISOString()
            // Remember what body we wrote so the link-repair pass can detect
            // posts created before the hub/predecessor existed (missing links)
            // without re-fetching every post body on every tick.
            fresh.bodyHash = simpleHash(body)
            await this.postRepo.save(fresh)
          }

          await this.postRepo.updateStatus(post.id, 'posted')
          posted++
        }
      } catch (err) {
        console.error(`[Schedule] Failed to post ${post.id}:`, err)
        // Increment retry count and set to retrying
        post.retryCount++
        const newStatus: ScheduledPostStatus =
          post.retryCount >= post.maxRetries ? 'failed' : 'retrying'
        await this.postRepo.updateStatus(post.id, newStatus)
        // Notify moderators (best-effort, async — never blocks the tick).
        void eventBus.emit(
          createEvent('post:failed', {
            postId: post.id,
            subreddit: post.subreddit,
            title: post.title,
            episodeNumber: post.episodeNumber,
            status: newStatus,
            error: err instanceof Error ? err.message : String(err),
            retryCount: post.retryCount,
            maxRetries: post.maxRetries,
          }),
        )
      }
    }

    return posted
  }

  /**
   * Immediately publish an episode discussion thread, bypassing the scheduled
   * time (a moderator clicks "Post Now"). Used for early posting or to push a
   * thread that missed its window. Refuses to re-post an already-published
   * episode; any other state (pending / scheduled / retrying / failed) is
   * eligible. The post is made due immediately and run through the exact same
   * claim → publish path as the scheduler tick, so duplicate guards and the
   * retry/failed transitions all apply.
   */
  async postNow(postId: string): Promise<{success: boolean; message?: string}> {
    const post = await this.postRepo.getById(postId)
    if (!post) return {success: false, message: 'Post not found'}
    if (
      post.redditPostId ||
      post.status === 'posted' ||
      post.status === 'cancelled' ||
      post.status === 'archived'
    ) {
      return {
        success: false,
        message: `Cannot post now — status is "${post.status}"`,
      }
    }
    if (!this.redditPostService) {
      return {success: false, message: 'Reddit posting is not available'}
    }

    // Make the post due immediately.
    if (post.status === 'scheduled') {
      // Already scheduled — just update the timestamp.
      post.scheduledAt = new Date().toISOString()
      await this.postRepo.save(post)
    } else {
      // Transition status (removes from old hash, adds to new).
      await this.postRepo.updateStatus(post.id, 'scheduled', {
        scheduledAt: new Date().toISOString(),
      })
    }

    await this.executeDuePosts()

    const after = await this.postRepo.getById(postId)
    if (after?.redditPostId) return {success: true}
    if (after?.status === 'failed' || after?.status === 'retrying') {
      return {
        success: false,
        message: after.errorMessage ?? `Post is in "${after.status}" status`,
      }
    }
    return {success: false, message: 'Post was not published'}
  }

  /**
   * Re-post an episode whose Reddit post was deleted (or needs to be recreated).
   * Resets the storage record and creates a fresh Reddit post.
   */
  async repostPost(postId: string): Promise<{success: boolean; message?: string}> {
    const post = await this.postRepo.getById(postId)
    if (!post) return {success: false, message: 'Post not found'}
    if (!this.redditPostService) {
      return {success: false, message: 'Reddit posting is not available'}
    }
    if (!['posted', 'cancelled', 'failed'].includes(post.status)) {
      return {success: false, message: `Cannot re-post — status is "${post.status}" (use Post Now instead)`}
    }

    console.log(`[Repost] Starting repost for postId=${postId} status=${post.status} episodeId=${post.episodeId} trackedShowId=${post.trackedShowId} redditPostId=${post.redditPostId}`)

    // Clean up duplicate records for the same episode.
    // When a post is cancelled, the EpisodeWorker may create a new record
    // for the same episode — we end up with 2+ records. Delete extras.
    const allPosts = await this.postRepo.getByTrackedShowId(post.trackedShowId)
    const sameEpisode = allPosts.filter(p => p.episodeId === post.episodeId)
    console.log(`[Repost] Found ${sameEpisode.length} total record(s) for episode ${post.episodeId}: ${sameEpisode.map(p => `{id=${p.id} status=${p.status} redditPostId=${p.redditPostId}}`).join(', ')}`)
    for (const other of sameEpisode) {
      if (other.id !== post.id) {
        console.log(`[Repost] Cleaning up duplicate record ${other.id} (status=${other.status}) for episode ${post.episodeId}`)
        await this.postRepo.delete(other.id)
      }
    }

    // Reset the record so postNow can pick it up.
    // CRITICAL: Use updateStatus (not save) to properly remove from the old
    // status hash. save() only adds to the new hash, which causes duplicates
    // when getByTrackedShowId iterates all hashes.
    await this.postRepo.updateStatus(post.id, 'scheduled', {
      redditPostId: undefined,
      postedAt: undefined,
      scheduledAt: new Date().toISOString(),
    })
    console.log(`[Repost] Reset post ${postId} to scheduled, calling postNow...`)

    // Now post it
    const result = await this.postNow(postId)
    console.log(`[Repost] postNow result: ${JSON.stringify(result)}`)
    return result
  }

  /**
   * Reconcile storage with Reddit reality for a tracked show.
   * Checks cancelled/failed posts against Reddit — if the post is actually
   * live, updates storage to 'posted'. If the post was removed by a mod,
   * marks it as 'cancelled'. Also cleans up orphaned hub records.
   */
  async reconcileShowPosts(trackedShowId: string, dryRun = false): Promise<{fixed: number; cleaned: number; errors: string[]; issues: string[]}> {
    if (!this.redditPostService) return {fixed: 0, cleaned: 0, errors: ['Reddit posting not available'], issues: []}

    const posts = await this.postRepo.getByTrackedShowId(trackedShowId)
    const allErrors: string[] = []
    const issues: string[] = []
    let fixed = 0
    let cleaned = 0

    console.log(`[Reconcile] ${dryRun ? 'DRY RUN' : 'EXECUTING'} for ${trackedShowId} (${posts.length} posts)`)

    // Phase 1: Fix cancelled/failed posts that are actually live on Reddit
    for (const post of posts) {
      if (!['cancelled', 'failed'].includes(post.status)) continue
      if (!post.redditPostId) continue

      try {
        // If we can read the post content, it's still live on Reddit
        await this.redditPostService.getPostContent(post.redditPostId)
        // Post is live — fix storage
        issues.push(`Post ${post.redditPostId} (${post.title ?? 'untitled'}) is live on Reddit but marked as "${post.status}" — will fix to "posted"`)
        if (!dryRun) {
          const oldStatus = post.status
          await this.postRepo.updateStatus(post.id, 'posted', {
            postedAt: post.postedAt ?? new Date().toISOString(),
          })
          console.log(`[Reconcile] Fixed post ${post.redditPostId}: status ${oldStatus} -> posted`)
        }
        fixed++
      } catch {
        // Post was removed or inaccessible — confirm cancelled status
        if (post.status !== 'cancelled') {
          issues.push(`Post ${post.redditPostId} (${post.title ?? 'untitled'}) is no longer on Reddit — will mark as "cancelled"`)
          if (!dryRun) {
            await this.postRepo.updateStatus(post.id, 'cancelled')
            console.log(`[Reconcile] Confirmed post ${post.redditPostId} is removed — status -> cancelled`)
          }
          fixed++
        }
      }
    }

    // Phase 2: Detect duplicate posts for same episode — keep the live one
    const episodePostMap = new Map<string, typeof posts>()
    for (const post of posts) {
      const key = post.episodeId
      if (!episodePostMap.has(key)) episodePostMap.set(key, [])
      episodePostMap.get(key)!.push(post)
    }
    for (const [episodeId, epPosts] of episodePostMap) {
      if (epPosts.length <= 1) continue
      // Multiple posts for same episode — find which ones are live
      const livePosts: typeof posts = []
      const deadPosts: typeof posts = []
      for (const p of epPosts) {
        if (!p.redditPostId) { deadPosts.push(p); continue }
        try {
          await this.redditPostService.getPostContent(p.redditPostId)
          livePosts.push(p)
        } catch {
          deadPosts.push(p)
        }
      }
      // If there's more than one live post, keep the newest and delete the rest
      if (livePosts.length > 1) {
        livePosts.sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime())
        const keep = livePosts[0]!
        const extras = livePosts.slice(1)
        for (const extra of extras) {
          issues.push(`Duplicate live post ${extra.redditPostId} (${extra.title ?? 'untitled'}) — keeping ${keep.redditPostId}`)
          if (!dryRun) {
            console.log(`[Reconcile] Removing duplicate live post ${extra.redditPostId} (keeping ${keep.redditPostId})`)
            await this.postRepo.delete(extra.id)
          }
          cleaned++
        }
      }
      // Delete dead posts that have no live Reddit post
      for (const dead of deadPosts) {
        if (dead.status === 'posted' && dead.redditPostId) {
          // Was marked posted but Reddit says it's gone
          issues.push(`Post ${dead.redditPostId} (${dead.title ?? 'untitled'}) is gone from Reddit — will mark as "cancelled"`)
          if (!dryRun) {
            await this.postRepo.updateStatus(dead.id, 'cancelled')
            console.log(`[Reconcile] Post ${dead.redditPostId} is gone from Reddit — status -> cancelled`)
          }
          fixed++
        }
      }
    }

    // Phase 3: Clean up hub post history for removed hubs
    const trackedRaw = await this.storage.get(`tracked:${trackedShowId}`)
    if (trackedRaw) {
      const tracked = JSON.parse(trackedRaw) as TrackedShow
      const currentHub = tracked.hubPostId
      const history = tracked.hubPostHistory ?? []
      let historyChanged = false

      // Check if current hub is still live
      if (currentHub) {
        try {
          await this.redditPostService.getPostContent(currentHub)
        } catch {
          issues.push(`Hub post ${currentHub} was removed by a mod — will recreate on next sync`)
          if (!dryRun) {
            console.log(`[Reconcile] Current hub ${currentHub} is removed — will recreate on next sync`)
            if (currentHub && !history.includes(currentHub)) {
              history.push(currentHub)
              historyChanged = true
            }
            tracked.hubPostId = undefined as unknown as string
            tracked.hubBodyHash = undefined as unknown as string
          }
          cleaned++
        }
      }
      // Clean history entries for posts that no longer exist
      const cleanHistory: string[] = []
      for (const histId of history) {
        try {
          await this.redditPostService.getPostContent(histId)
          cleanHistory.push(histId) // Still exists
        } catch {
          issues.push(`Old hub ${histId} no longer exists — removing from history`)
          cleaned++
        }
      }
      if (!dryRun && (cleanHistory.length !== history.length || historyChanged)) {
        tracked.hubPostHistory = cleanHistory
        await this.storage.set(`tracked:${trackedShowId}`, JSON.stringify(tracked))
      }
    }

    console.log(`[Reconcile] Done for ${trackedShowId}: fixed=${fixed} cleaned=${cleaned} issues=${issues.length}`)
    return {fixed, cleaned, errors: allErrors, issues}
  }

  /** Throttle for absent summary/timezone lookups — don't refetch every tick. */
  private static readonly METADATA_RETRY_MS = 30 * 60 * 1000
  private lastMetadataAttemptAt = new Map<string, number>()

  /**
   * If the tracked show lacks a summary, a broadcast timezone, or the
   * AniList external/streaming links, fetch the missing pieces and persist.
   * Episode-discussion bodies need the show description as the synopsis
   * fallback, the show's timezone to render air times in the broadcaster's
   * local time, and the Watch links to point at streaming services.
   *
   * Search results don't carry these, and the periodic sync can lag behind
   * the posting tick — so before a post's body is built (or a posted body is
   * repaired) this ensures they're available. Once present it becomes a no-op
   * (one provider call, then cached in the tracked show). Failed/absent
   * lookups are throttled per process so shows that genuinely lack them
   * aren't refetched on every tick.
   */
  private async ensureShowSummary(trackedShow: TrackedShow): Promise<void> {
    const show = trackedShow.show

    // HTML-entity cleanup: providers (especially AniList) may return titles
    // containing &#039; (apostrophe), &amp;, etc. Decode once at storage time
    // so all downstream consumers (posts, UI, countdowns) get clean text.
    const decodedTitle = decodeHtmlEntities(show.title)
    if (decodedTitle !== show.title) {
      show.title = decodedTitle
      await this.storage.set(
        `tracked:${trackedShow.id}`,
        JSON.stringify(trackedShow),
      )
      await this.storage.set(
        `show:${show.id}`,
        JSON.stringify(show),
      )
      console.log(
        `[Schedule] Decoded HTML entities in title for "${decodedTitle}"`,
      )
    }

    // Franchise-season auto-heal: shows tracked before the override existed
    // (or from a provider without season data) get it inferred from the title.
    // Fallback: use the tracked season number when > 1.
    // Pure computation — no network, no throttle needed.
    if (!trackedShow.titleSeason) {
      const detected = detectSeasonFromTitle(show.title)
      const fallback = trackedShow.season > 1 ? trackedShow.season : undefined
      const resolved = detected ?? fallback
      if (resolved) {
        trackedShow.titleSeason = resolved
        await this.storage.set(
          `tracked:${trackedShow.id}`,
          JSON.stringify(trackedShow),
        )
        console.log(
          `[Schedule] Auto-set titleSeason=${resolved} for "${show.title}"` +
            (detected ? ` (from title)` : ` (from season=${trackedShow.season})`),
        )
      }
    }

    const needsSummary = !show.summary?.trim()
    const needsTimezone = !show.timezone
    const needsLinks =
      (show.externalLinks?.length ?? 0) === 0 &&
      (show.streamingLinks?.length ?? 0) === 0
    if (!needsSummary && !needsTimezone && !needsLinks) return
    const now = Date.now()
    const lastAttempt = this.lastMetadataAttemptAt.get(trackedShow.id) ?? 0
    if (now - lastAttempt < ScheduleService.METADATA_RETRY_MS) return
    this.lastMetadataAttemptAt.set(trackedShow.id, now)

    // AniList external/streaming links — always safe to merge (matches by
    // title, only fills gaps, preserves the original show record).
    if (needsLinks) {
      const changed = await enrichShowLinksFromAniList(trackedShow, this.storage)
      if (changed) {
        await this.storage.set(
          `tracked:${trackedShow.id}`,
          JSON.stringify(trackedShow),
        )
        await this.storage.set(
          `show:${trackedShow.show.id}`,
          JSON.stringify(trackedShow.show),
        )
      }
    }

    const showTitle = trackedShow.show.title?.trim()
    const externalId =
      trackedShow.show.externalId ??
      extractExternalIdFromShowId(trackedShow.show.id)
    // Guard: a corrupted show id (e.g. "simkl-undefined") must never reach a provider.
    if (!externalId || externalId === 'undefined' || externalId === 'null')
      return

    const sourceProvider = trackedShow.show.source
      ? providerRegistry.getProvider(trackedShow.show.source)
      : null
    const providers = sourceProvider
      ? [sourceProvider]
      : providerRegistry.getAllProviders()

    for (const provider of providers) {
      try {
        const cacheKey = `show-meta:${provider.name}:${externalId}`
        const freshShow = await metadataCache.getOrCompute(
          cacheKey,
          () => provider.getShow(externalId),
          5 * 60 * 1000, // 5 min TTL
        )
        // Only accept a refresh that actually improves the record: the caller
        // needs a summary AND ideally the broadcast timezone.
        if (!freshShow?.summary?.trim() && !freshShow?.timezone) continue
        if (!freshShow.externalId) freshShow.externalId = externalId
        // Guard: never replace a valid show with a corrupted one.
        const idOk = freshShow.id && !freshShow.id.endsWith('undefined')
        if (!idOk || !freshShow.title) continue
        freshShow.createdAt = trackedShow.show.createdAt
        freshShow.updatedAt = new Date()
        // Preserve a previously-backfilled broadcast timezone and the AniList
        // external/streaming links when the fresh detail doesn't carry them
        // (e.g. SIMKL has no country and no link data for this show).
        if (!freshShow.timezone) freshShow.timezone = trackedShow.show.timezone
        if (!freshShow.externalLinks?.length)
          freshShow.externalLinks = trackedShow.show.externalLinks
        if (!freshShow.streamingLinks?.length)
          freshShow.streamingLinks = trackedShow.show.streamingLinks
        if (!freshShow.writers?.length)
          freshShow.writers = trackedShow.show.writers
        if (!freshShow.directors?.length)
          freshShow.directors = trackedShow.show.directors
        // Preserve enriched fields from the previous show record that
        // the provider never carries (SIMKL/AniList enrichment产物).
        if (!freshShow.weeklyAirSlot && trackedShow.show.weeklyAirSlot)
          freshShow.weeklyAirSlot = trackedShow.show.weeklyAirSlot
        if (!freshShow.certification && trackedShow.show.certification)
          freshShow.certification = trackedShow.show.certification
        if (!freshShow.country && trackedShow.show.country)
          freshShow.country = trackedShow.show.country
        if (!freshShow.simklId && trackedShow.show.simklId)
          freshShow.simklId = trackedShow.show.simklId
        // Decode HTML entities from provider title (e.g. &#039; → ')
        freshShow.title = decodeHtmlEntities(freshShow.title)
        trackedShow.show = freshShow
        await this.storage.set(
          `tracked:${trackedShow.id}`,
          JSON.stringify(trackedShow),
        )
        await this.storage.set(
          `show:${trackedShow.show.id}`,
          JSON.stringify(trackedShow.show),
        )
        console.log(
          `[Schedule] Refreshed show metadata for "${trackedShow.show.title}": ` +
            `summary=${freshShow.summary ? freshShow.summary.length : 0} chars, ` +
            `timezone=${freshShow.timezone ?? 'none'}`,
        )

        // Auto-detect completed shows:
        // 1. All tracked-season episodes have aired (regardless of provider status)
        //    — e.g. TVMaze says "Running" but all S2 episodes already aired
        // 2. OR provider says "Ended"/"Cancelled" (legacy check, now redundant)
        if (!trackedShow.isComplete) {
          const epRepo = new EpisodeRepository(this.storage)
          const allEps = await epRepo.getByShowId(trackedShow.show.id)
          let seasonEps = allEps.filter(
            ep => ep.seasonNumber === trackedShow.season,
          )
          if (seasonEps.length === 0 && allEps.length > 0) seasonEps = allEps
          const allAired = seasonEps.length > 0 && seasonEps.every(ep => ep.isAired)
          if (allAired) {
            trackedShow.isComplete = true
            trackedShow.updatedAt = new Date()
            await this.storage.set(
              `tracked:${trackedShow.id}`,
              JSON.stringify(trackedShow),
            )
            console.log(
              `[Schedule] Auto-marked "${trackedShow.show.title}" as COMPLETE ` +
                `(provider status="${freshShow.status ?? 'unknown'}", ` +
                `${seasonEps.length} episodes all aired)`,
            )
          }
        }

        return
      } catch {}
    }

    // Fallback: if the show's own provider can't supply a description (outage,
    // rate limit, or a title it doesn't cover), AnimeSchedule — the
    // anime/donghua specialist — often has it. Match by title and merge just
    // the summary + timezone rather than replacing the whole show record.
    if (!trackedShow.show.summary?.trim() && showTitle) {
      try {
        const asProvider = providerRegistry.getProvider('AnimeSchedule')
        if (asProvider) {
          const results = await asProvider.searchShows(showTitle)
          const match =
            results.find(
              r => r.show.title?.toLowerCase() === showTitle.toLowerCase(),
            ) ?? results[0]
          if (match?.show?.summary?.trim()) {
            trackedShow.show.summary = match.show.summary
            if (!trackedShow.show.timezone)
              trackedShow.show.timezone = match.show.timezone
            trackedShow.show.updatedAt = new Date()
            await this.storage.set(
              `tracked:${trackedShow.id}`,
              JSON.stringify(trackedShow),
            )
            await this.storage.set(
              `show:${trackedShow.show.id}`,
              JSON.stringify(trackedShow.show),
            )
            console.log(
              `[Schedule] Backfilled summary for "${showTitle}" from AnimeSchedule ` +
                `(${match.show.summary.length} chars, tz=${match.show.timezone ?? 'none'})`,
            )
            return
          }
        }
      } catch (err) {
        console.warn(
          `[Schedule] AnimeSchedule summary fallback failed for "${showTitle}": ` +
            (err instanceof Error ? err.message : String(err)),
        )
      }
    }

    // No provider had a summary/timezone for this show — log it so a missing
    // synopsis or unlabeled air time can be diagnosed from the scheduler logs.
    console.warn(
      `[Schedule] ensureShowSummary: no summary/timezone available for ` +
        `"${trackedShow.show.title}" (source=${trackedShow.show.source ?? '?'} externalId="${externalId}")`,
    )
  }

  /**
   * Backfill missing "Episode Discussion Hub" / "Previous Episode" links and
   * the synopsis line on already-posted threads.
   *
   * Post bodies are immutable after creation, so a thread posted before its
   * predecessor posted (or before the hub post existed, or while the show
   * summary was still empty) can never have its links/synopsis at creation.
   * This pass rebuilds the discussion body with the content that is now
   * available and edits the Reddit post ONLY when something is actually
   * missing — manual edits are otherwise left untouched.
   *
   * A body hash stored on each post keeps this cheap: posts whose stored hash
   * matches the rebuilt body are skipped without any Reddit API call. Posts
   * with a stale/missing hash are verified against their live body first.
   * Best-effort and capped per tick so a large back-catalog repairs gradually.
   */
  private async repairMissingLinks(trackedShows: TrackedShow[]): Promise<void> {
    if (!this.redditPostService) return
    const maxRepairsPerTick = 10
    let repaired = 0

    for (const tracked of trackedShows) {
      if (tracked.isActive === false) continue
      try {
        // Re-read the tracked show so we see the latest hubPostId, and make
        // sure the show description is available for the rebuilt synopsis.
        const fresh = await this.loadTrackedShow(tracked.id)
        if (!fresh) continue
        await this.ensureShowSummary(fresh)
        if (!fresh.hubPostId) continue // no hub yet — nothing to link back to
        const hubUrl = `https://reddit.com/comments/${cleanPostId(fresh.hubPostId)}`

        const posts = await this.postRepo.getByTrackedShowId(fresh.id)
        for (const post of posts) {
          if (repaired >= maxRepairsPerTick) return
          if (post.status !== 'posted' || !post.redditPostId) continue

          const episode = await this.episodeRepo.getById(post.episodeId)
          if (!episode) continue

          const previousPostUrl = await this.getPreviousPostUrl(fresh, episode)
          const repairSettings = await this.settingsService.getSettings(fresh.subreddit)
          const rebuilt = this.discussionFormatter.formatBodyFromTemplate(
            fresh.bodyTemplateOverride ||
              repairSettings?.defaultBodyTemplate ||
              '',
            episode,
            fresh.show,
            {
              timezone: await this.getSubredditTimezone(fresh.subreddit),
              hubUrl,
              previousPostUrl,
              spoilerSynopsis: fresh.spoilerSynopsis === true,
              seasonOverride: fresh.titleSeason,
            },
          )
          const rebuiltHash = simpleHash(rebuilt)
          if (post.bodyHash === rebuiltHash) continue // already up to date

          // Compare against the LIVE body before editing — only add missing
          // links, never overwrite a moderator's manual edit.
          let currentBody = ''
          try {
            const content = await this.redditPostService.getPostContent(
              post.redditPostId,
            )
            currentBody = content.body ?? ''
          } catch {
            // treat as unknown → repair
          }
          const missingHub = hubUrl.length > 0 && !currentBody.includes(hubUrl)
          const missingPrev =
            !!previousPostUrl && !currentBody.includes(previousPostUrl)
          // A post created while the show summary was still empty never got a
          // synopsis line — backfill it just like a missing link.
          const missingSynopsis =
            rebuilt.includes('**Synopsis:**') &&
            !currentBody.includes('**Synopsis:**')
          // Posts created before the AniList link enrichment never got the
          // Watch section — backfill it too.
          const missingWatch =
            rebuilt.includes('**Watch:**') &&
            !currentBody.includes('**Watch:**')
          // Likewise, posts created before the air-time enrichment or the
          // broadcast-timezone rendering never got a time/label — repair any
          // Airdate line that differs from the rebuilt one (time added, or
          // re-rendered in the show's timezone, e.g. "3:00 PM" → "6:00 PM GMT+8").
          const airLine = (body: string): string =>
            (body.match(/\*\*Airdate:\*\*[^\n]*/) ?? [])[0] ?? ''
          const rebuiltAir = airLine(rebuilt)
          const airLineDiffers =
            rebuiltAir !== airLine(currentBody) && rebuiltAir.includes(' at ')
          // Posts created before a franchise-season override was set keep a
          // stale "Season 1, Episode N" heading — fix it to match the title.
          const headingLine = (body: string): string =>
            (body.match(/^# Season \d+, Episode \d+[^\n]*/) ?? [])[0] ?? ''
          const headingDiffers =
            headingLine(rebuilt) !== headingLine(currentBody)
          if (
            !missingHub &&
            !missingPrev &&
            !missingSynopsis &&
            !missingWatch &&
            !airLineDiffers &&
            !headingDiffers
          ) {
            // Links already present (body differs only for other reasons, e.g.
            // a manual edit) — record the hash so we stop re-checking.
            const record = await this.postRepo.getById(post.id)
            if (record) {
              record.bodyHash = rebuiltHash
              await this.postRepo.save(record)
            }
            continue
          }

          // Concurrent-instance guard: another scheduler may have just applied
          // the same rebuilt body while we were formatting. Re-read the post
          // and skip if its stored hash is already current.
          const latest = await this.postRepo.getById(post.id)
          if (latest?.bodyHash === rebuiltHash) continue

          await this.redditPostService.editPost(post.redditPostId, rebuilt)
          const record = await this.postRepo.getById(post.id)
          if (record) {
            record.bodyHash = rebuiltHash
            await this.postRepo.save(record)
          }
          repaired++
          console.log(
            `[Schedule] Link repair: ${post.id} (${post.redditPostId}) ` +
              `hub=${missingHub ? 'added' : 'ok'} previous=${missingPrev ? 'added' : 'ok'} ` +
              `synopsis=${missingSynopsis ? 'added' : 'ok'} ` +
              `watch=${missingWatch ? 'added' : 'ok'} ` +
              `airTime=${airLineDiffers ? 'fixed' : 'ok'} ` +
              `heading=${headingDiffers ? 'fixed' : 'ok'}`,
          )
        }
      } catch (err) {
        console.error(
          `[Schedule] Link repair failed for trackedShow=${tracked.id}: ` +
            (err instanceof Error ? err.message : String(err)),
        )
      }
    }

    if (repaired > 0)
      console.log(
        `[Schedule] Link repair complete: ${repaired} post(s) updated`,
      )
  }

  /**
   * Auto-scan for duplicate Reddit posts once per 60 seconds per tracked show.
   * Deletes any post not linked in the hub body. Works for live, removed,
   * and hidden posts since the bot is the author and can always delete.
   */
  private async autoCleanRedditDuplicates(trackedShows: TrackedShow[]): Promise<void> {
    if (!this.redditPostService) {
      console.log('[AutoClean] SKIP: redditPostService is null')
      return
    }
    console.log(`[AutoClean] Running for ${trackedShows.length} tracked shows`)
    const now = Date.now()
    const SCAN_INTERVAL_MS = 60_000

    for (const tracked of trackedShows) {
      if (tracked.isActive === false) continue
      const lastScan = this.lastRedditDupScan.get(tracked.id) ?? 0
      if (now - lastScan < SCAN_INTERVAL_MS) {
        console.log(`[AutoClean] Throttled for "${tracked.show.title}" (last scan ${Math.round((now - lastScan) / 1000)}s ago)`)
        continue
      }
      this.lastRedditDupScan.set(tracked.id, now)
      console.log(`[AutoClean] Scanning "${tracked.show.title}"...`)

      try {
        await this.cleanEpisodeDuplicatesForShow(tracked)
        await this.cleanHubDuplicatesForShow(tracked)
      } catch (err) {
        console.error(`[AutoClean] Scan failed for "${tracked.show.title}":`, err)
      }
    }
  }

  /**
   * Check if a post has significant community engagement.
   * Posts with real engagement should not be auto-deleted as duplicates.
   * Threshold: score > 5 OR numberOfComments > 5.
   */
  private async hasSignificantEngagement(redditPostId: string): Promise<boolean> {
    if (!this.redditPostService) return false
    try {
      const engagement = await this.redditPostService.getPostEngagement(redditPostId)
      if (!engagement) return false
      return engagement.score > 5 || engagement.numberOfComments > 5
    } catch {
      return false
    }
  }

  /**
   * Delete any Reddit post not linked in the hub body.
   * Checks all stored posted records against hub links — the bot is the
   * author so it can always delete its own posts, even if a mod removed them.
   */
  private async cleanEpisodeDuplicatesForShow(tracked: TrackedShow): Promise<void> {
    if (!this.redditPostService) return
    const showTitle = tracked.show.title ?? ''
    console.log(`[AutoClean-Ep] Starting for "${showTitle}" (hubPostId=${tracked.hubPostId ?? 'null'})`)

    // Re-read from storage to get latest hubPostId
    let hubPostId = tracked.hubPostId ?? null
    try {
      const fresh = await this.storage.get(`tracked:${tracked.id}`)
      if (fresh) {
        const freshTracked = JSON.parse(fresh) as TrackedShow
        if (freshTracked.hubPostId) hubPostId = freshTracked.hubPostId
      }
    } catch { /* ignore */ }
    // Normalize hubPostId: strip all t3_ prefixes then add exactly one
    if (hubPostId) {
      const bare = hubPostId.replace(/t3_/g, '')
      hubPostId = `t3_${bare}`
    }
    if (!hubPostId) {
      console.log(`[AutoClean-Ep] SKIP: no hubPostId for "${showTitle}"`)
      return
    }

    // Fetch hub body and extract all linked post IDs
    let hubBody = ''
    try {
      const content = await this.redditPostService.getPostContent(hubPostId)
      hubBody = content.body
      // DEBUG: show link patterns to diagnose regex issues
      const redditComLinks = (hubBody.match(/reddit\.com\/comments\/[a-z0-9]+/gi) ?? []).length
      const t3Links = (hubBody.match(/t3_[a-z0-9]+/gi) ?? []).length
      const reddItLinks = (hubBody.match(/redd\.it\/[a-z0-9]+/gi) ?? []).length
      const richTextLinks = (hubBody.match(/"u":\s*"[^"]*comments[^"]*"/gi) ?? []).length
      const htmlLinks = (hubBody.match(/href="[^"]*comments[^"]*"/gi) ?? []).length
      console.log(`[AutoClean-Ep] Hub body link patterns for "${showTitle}": reddit.com=${redditComLinks} t3=${t3Links} redd.it=${reddItLinks} richtext=${richTextLinks} html=${htmlLinks} totalChars=${hubBody.length}`)
      // Show a sample row from the middle to see actual link format
      const sampleIdx = hubBody.indexOf('| 1 |')
      if (sampleIdx >= 0) console.log(`[AutoClean-Ep] Hub sample row for "${showTitle}": ${hubBody.slice(sampleIdx, sampleIdx + 300).replace(/\n/g, '\\n')}`)
      else if (hubBody.length > 500) console.log(`[AutoClean-Ep] Hub body mid-section for "${showTitle}": ${hubBody.slice(500, 800).replace(/\n/g, '\\n')}`)
    } catch (err) {
      console.log(`[AutoClean-Ep] SKIP: can't read hub ${hubPostId} for "${showTitle}": ${err}`)
      return // Can't read hub — skip
    }

    // Extract post IDs from hub links — cover all Reddit URL formats
    const linkedIds = new Set<string>()
    // Standard: reddit.com/comments/XXXXX or r/sub/comments/XXXXX
    for (const m of hubBody.matchAll(/(?:reddit\.com|r\.[a-z]+)\/comments\/([a-z0-9]+)/gi)) {
      if (m[1]) linkedIds.add(m[1].toLowerCase())
    }
    // Rich text format: t3_XXXXX
    for (const m of hubBody.matchAll(/t3_([a-z0-9]+)/gi)) {
      if (m[1]) linkedIds.add(m[1].toLowerCase())
    }
    // Short links: redd.it/XXXXX
    for (const m of hubBody.matchAll(/redd\.it\/([a-z0-9]+)/gi)) {
      if (m[1]) linkedIds.add(m[1].toLowerCase())
    }
    // The hub itself should not be treated as a duplicate
    linkedIds.add(hubPostId.replace('t3_', '').toLowerCase())
    console.log(`[AutoClean-Ep] Hub body length=${hubBody.length} for "${showTitle}" — extracted ${linkedIds.size} linked IDs from body`)

    // Get all posted records from storage
    const allPosts = await this.postRepo.getByTrackedShowId(tracked.id)
    const postedRecords = allPosts.filter(
      p => p.status === 'posted' && p.redditPostId,
    )
    // CRITICAL: Build a set of ALL stored reddit IDs — never delete a post that has a storage record
    const storedRedditIds = new Set<string>()
    for (const p of postedRecords) {
      if (p.redditPostId) storedRedditIds.add(p.redditPostId.replace('t3_', '').toLowerCase())
    }

    if (postedRecords.length === 0) return

    // SAFETY GUARD: If hub has fewer linked posts than half of our stored posts,
    // something is wrong (hub body malformed, regex missed, or hub is outdated).
    // Only count links that are NOT the hub itself.
    const linkedEpisodeIds = new Set(linkedIds)
    linkedEpisodeIds.delete(hubPostId.replace('t3_', '').toLowerCase())
    if (linkedEpisodeIds.size < Math.floor(postedRecords.length / 2)) {
      console.log(`[AutoClean] SAFETY: Hub has ${linkedEpisodeIds.size} linked posts but we have ${postedRecords.length} stored posts — hub may be stale or malformed. Skipping episode cleanup for "${showTitle}"`)
      return
    }
    console.log(`[AutoClean-Ep] Comparing ${postedRecords.length} stored posts vs ${linkedEpisodeIds.size} hub links for "${showTitle}"`)

    // Delete any stored post whose Reddit ID is NOT linked in the hub
    let deleted = 0
    let kept = 0
    let skippedEngaged = 0
    for (const post of postedRecords) {
      const redditId = post.redditPostId!.replace('t3_', '').toLowerCase()
      if (linkedIds.has(redditId)) {
        kept++
        continue // Linked in hub — keep it
      }

      // FRESHNESS GUARD: Don't delete posts that were just created.
      // The hub sync runs BEFORE executeDuePosts in the scheduler tick,
      // so a newly-posted thread won't be linked in the hub yet.
      // Give it 5 minutes for the next hub sync to link it.
      const postedAt = post.postedAt ? new Date(post.postedAt).getTime() : 0
      if (postedAt && Date.now() - postedAt < 5 * 60 * 1000) {
        kept++
        console.log(`[AutoClean] SKIP: ${post.redditPostId} for "${post.title}" — posted ${Math.round((Date.now() - postedAt) / 1000)}s ago, waiting for hub sync`)
        continue
      }

      // ENGAGEMENT GUARD: If the post has real community engagement,
      // it's not a phantom duplicate — don't auto-delete it.
      const engaged = await this.hasSignificantEngagement(post.redditPostId!)
      if (engaged) {
        console.log(`[AutoClean] SKIP: ${post.redditPostId} for "${post.title}" has significant engagement — keeping despite missing hub link`)
        skippedEngaged++
        continue
      }

      // Not linked — delete from Reddit and cancel in storage
      try {
        await this.redditPostService.deletePost(post.redditPostId!)
        await this.postRepo.updateStatus(post.id, 'cancelled')
        deleted++
        console.log(`[AutoClean] Deleted orphaned post ${post.redditPostId} for "${post.title}" (not linked in hub)`)
      } catch {
        // Best-effort
      }
    }

    // Layer 2: Search Reddit for episode posts that have no storage record
    // (phantom duplicates from race conditions in older versions).
    try {
      console.log(`[AutoClean-Ep] Starting Reddit search for phantom duplicates of "${showTitle}" in r/${tracked.subreddit}`)
      const subreddit = await reddit.getSubredditByName(tracked.subreddit)
      const botUsername = 'episodescheduler'
      console.log(`[AutoClean-Ep] Search params: subreddit=${tracked.subreddit}, botUsername=${botUsername}`)
      // Try multiple query formats — Devvit search API may not support all Reddit search syntax
      const queries = [
        `author:${botUsername} "${showTitle}" "Episode Discussion"`,
        `"${showTitle}" "Episode Discussion"`,
        `"${showTitle}" Episode Discussion`,
      ]
      let searchCount = 0
      let foundAny = false
      for (const query of queries) {
        if (foundAny) break
        console.log(`[AutoClean-Ep] Trying query: ${query}`)
        const searchResults = await (subreddit as any).searchPosts({
          query,
          sort: 'new',
          limit: 100,
        })
        for await (const post of searchResults) {
          searchCount++
          foundAny = true
          const postId: string = (post as any).id ?? ''
          const author: string = (post as any).authorName ?? ''
          const title: string = (post as any).title ?? ''
          // Normalize: strip all t3_ prefixes (search API may double-prefix)
          const cleanId = postId.replace(/^t3_t3_/, '').replace(/^t3_/, '').toLowerCase()
          console.log(`[AutoClean-Ep] Found post: t3_${cleanId} by u/${author} "${title}"`)
          if (!title.includes('Episode Discussion')) continue
          if (title.includes('Discussion Hub')) continue
          // Skip author filter — getCurrentUsername() returns wrong value in cron context
          // Title match + hub link check is sufficient to identify our own posts
          const redditId = cleanId
          if (linkedIds.has(redditId)) continue // Linked in hub — keep it
          if (storedRedditIds.has(redditId)) continue // Has storage record — keep it
          // ENGAGEMENT GUARD: Don't delete posts with real community engagement
          const engaged = await this.hasSignificantEngagement(cleanId)
          if (engaged) {
            console.log(`[AutoClean] SKIP: phantom t3_${cleanId}: "${title}" has engagement — keeping`)
            continue
          }
          // Not linked — this is a phantom duplicate, delete it
          try {
            await this.redditPostService.deletePost(cleanId)
            deleted++
            console.log(`[AutoClean] Deleted phantom episode post t3_${cleanId}: "${title}" (not linked in hub)`)
          } catch {
            // Best-effort
          }
        }
      }
      console.log(`[AutoClean-Ep] Reddit search found ${searchCount} post(s) for "${showTitle}"`)
    } catch (err) {
      console.log(`[AutoClean-Ep] Reddit search failed for "${showTitle}": ${err instanceof Error ? err.message : err}`)
    }

    console.log(`[AutoClean-Ep] Storage layer complete for "${showTitle}": ${kept} kept (linked), ${skippedEngaged} skipped (engaged), ${deleted} deleted (orphans)`)
    if (deleted > 0)
      console.log(`[AutoClean] Removed ${deleted} orphaned episode post(s) total for "${showTitle}"`)
    else
      console.log(`[AutoClean-Ep] No orphaned episode posts found for "${showTitle}"`)
  }

  /**
   * Find Discussion Hub posts on Reddit that aren't the current hub and
   * delete them. The bot is the author, so it can always delete.
   */
  private async cleanHubDuplicatesForShow(tracked: TrackedShow): Promise<void> {
    if (!this.redditPostService) return
    const showTitle = tracked.show.title ?? ''

    let hubPostId = tracked.hubPostId ?? null
    let hubHistory: string[] = []
    try {
      const fresh = await this.storage.get(`tracked:${tracked.id}`)
      if (fresh) {
        const freshTracked = JSON.parse(fresh) as TrackedShow
        if (freshTracked.hubPostId) hubPostId = freshTracked.hubPostId
        if (freshTracked.hubPostHistory) hubHistory = freshTracked.hubPostHistory
      }
    } catch { /* ignore */ }
    // Normalize hubPostId: strip all t3_ prefixes then add exactly one
    if (hubPostId) {
      const bare = hubPostId.replace(/t3_/g, '')
      hubPostId = `t3_${bare}`
    }
    if (!hubPostId) return

    let deleted = 0
    console.log(`[AutoClean-Hub] Starting for "${showTitle}" (current hub=${hubPostId}, history=${hubHistory.length} old hubs)`)

    // 1. Delete any historical hub IDs that are no longer current.
    //    These are stored in hubPostHistory — we know the exact IDs so
    //    we can delete them even if a mod removed them from the sub.
    //    SAFETY: Verify the current hub is still accessible before
    //    deleting old ones (prevents deleting the only copy).
    try {
      // SAFETY: Verify current hub is accessible before deleting old ones
      console.log(`[AutoClean-Hub] Verifying current hub ${hubPostId} is accessible...`)
      await this.redditPostService.getPostContent(hubPostId)
    } catch {
      // Current hub was removed (by mod or otherwise).
      // Still clean up history — those old hubs are also likely gone.
      // Reset hubPostId so the next sync creates a fresh hub.
      console.log(`[AutoClean-Hub] Current hub ${hubPostId} is not accessible — will recreate on next sync`)
      if (hubHistory.length > 0) {
        for (const oldId of hubHistory) {
          if (oldId === hubPostId) continue
          try {
            await this.redditPostService.deletePost(oldId)
          } catch { /* best-effort */ }
        }
      }
      try {
        const fresh = await this.storage.get(`tracked:${tracked.id}`)
        if (fresh) {
          const trackedShow = JSON.parse(fresh) as TrackedShow
          trackedShow.hubPostId = undefined as unknown as string
          trackedShow.hubPostHistory = []
          trackedShow.hubBodyHash = undefined as unknown as string
          await this.saveTrackedShow(trackedShow)
        }
      } catch { /* ignore */ }
      return
    }
    for (const oldId of hubHistory) {
      if (oldId === hubPostId) continue // safety: skip if somehow current
      try {
        await this.redditPostService.deletePost(oldId)
        deleted++
        console.log(`[AutoClean] Deleted historical hub ${oldId}`)
      } catch {
        // Best-effort: post may already be deleted or inaccessible
      }
    }
    // Clear the history only after successful deletion attempts
    if (hubHistory.length > 0) {
      try {
        const fresh = await this.storage.get(`tracked:${tracked.id}`)
        if (fresh) {
          const trackedShow = JSON.parse(fresh) as TrackedShow
          trackedShow.hubPostHistory = []
          await this.saveTrackedShow(trackedShow)
        }
      } catch { /* ignore */ }
    }

    // 2. Search Reddit for all hub posts — collect them all first,
    //    then compare engagement to decide which to keep.
    const hubCandidates: { id: string; title: string; score: number; comments: number }[] = []
    try {
      const sub = await reddit.getSubredditByName(tracked.subreddit)
      const searchResults = await sub.searchPosts({
        query: `title:"${showTitle}" "Discussion Hub"`,
        sort: 'new',
        limit: 20,
      })

      for await (const post of searchResults) {
        const postId: string = (post as any).id ?? ''
        const title: string = (post as any).title ?? ''
        if (!title.includes('Discussion Hub')) continue
        hubCandidates.push({ id: postId, title, score: 0, comments: 0 })
      }
    } catch (searchErr) {
      console.log(`[AutoClean-Hub] Reddit search failed for hubs: ${searchErr instanceof Error ? searchErr.message : String(searchErr)}`)
    }

    // Also include the current hub and any history IDs as candidates
    const currentHubId = hubPostId.replace('t3_', '')
    if (!hubCandidates.find(c => c.id === currentHubId || c.id === `t3_${currentHubId}`)) {
      hubCandidates.push({ id: currentHubId, title: 'current hub', score: 0, comments: 0 })
    }
    for (const oldId of hubHistory) {
      const cleanId = oldId.replace('t3_', '')
      if (!hubCandidates.find(c => c.id === cleanId || c.id === `t3_${cleanId}`)) {
        hubCandidates.push({ id: cleanId, title: 'historical hub', score: 0, comments: 0 })
      }
    }

    if (hubCandidates.length <= 1) return // No duplicates found

    // Fetch engagement for each hub candidate to decide which to keep
    for (const candidate of hubCandidates) {
      try {
        const engagement = await this.redditPostService.getPostEngagement(candidate.id)
        if (engagement) {
          candidate.score = engagement.score
          candidate.comments = engagement.numberOfComments
        }
      } catch { /* ignore */ }
    }

    // Sort by engagement: highest score wins, ties broken by comments
    hubCandidates.sort((a, b) => b.score - a.score || b.comments - a.comments)
    const bestHub = hubCandidates[0]!
    console.log(`[AutoClean] Hub dedup: keeping t3_${bestHub.id} (score=${bestHub.score}, comments=${bestHub.comments}) as the primary hub for "${showTitle}"`)

    // Update tracked show to point to the best hub if it changed
    if (bestHub.id !== currentHubId) {
      console.log(`[AutoClean] Hub score-swap: t3_${bestHub.id} (${bestHub.score}▲ ${bestHub.comments}💬) beats current t3_${currentHubId}`)
      try {
        const fresh = await this.storage.get(`tracked:${tracked.id}`)
        if (fresh) {
          const trackedShow = JSON.parse(fresh) as TrackedShow
          // Move old hub to history
          if (trackedShow.hubPostId) {
            if (!trackedShow.hubPostHistory) trackedShow.hubPostHistory = []
            trackedShow.hubPostHistory.push(trackedShow.hubPostId)
          }
          trackedShow.hubPostId = `t3_${bestHub.id}`
          await this.saveTrackedShow(trackedShow)
          hubPostId = `t3_${bestHub.id}`
        }
      } catch { /* ignore */ }
    }

    // Delete all non-best hubs
    for (const candidate of hubCandidates) {
      if (candidate.id === bestHub.id) continue // Keep the best one

      const ENGAGEMENT_THRESHOLD = 5
      if (candidate.score > ENGAGEMENT_THRESHOLD || candidate.comments > ENGAGEMENT_THRESHOLD) {
        console.log(`[AutoClean] SKIP: hub t3_${candidate.id} has engagement (${candidate.score}▲ ${candidate.comments}💬) — not auto-deleted`)
        continue
      }

      try {
        await this.redditPostService.deletePost(candidate.id)
        deleted++
        console.log(`[AutoClean] Deleted duplicate hub t3_${candidate.id}: "${candidate.title}" (${candidate.score}▲ ${candidate.comments}💬)`)
      } catch {
        // Best-effort
      }
    }

    if (deleted > 0)
      console.log(`[AutoClean] Removed ${deleted} duplicate hub post(s) for "${showTitle}"`)
    else
      console.log(`[AutoClean-Hub] No duplicate hubs found for "${showTitle}"`)
  }

  /**
   * Create (once) or update (repeatedly) a show's Discussion Hub post.
   *
   * The hub is a single Reddit post that lists every episode of the tracked
   * season with its air date and thread link/status. It's created on the first
   * tick where episodes exist (stored on the TrackedShow via hubPostId), then
   * edited in place whenever episode statuses change. A body hash guards
   * against redundant edits on ticks with no changes.
   */
  private async syncHubPost(trackedShow: TrackedShow): Promise<void> {
    // Per-process lock: prevents two concurrent processScheduleTick calls
    // (track handler background + scheduler cron) from racing on hub creation
    // within the SAME process.
    const existingLock = ScheduleService.hubLocks.get(trackedShow.id)
    if (existingLock) {
      console.log(
        `[Schedule] Hub sync already in progress for "${trackedShow.show.title}" — waiting for lock`,
      )
      await existingLock
      return
    }
    const promise = this._syncHubPostInner(trackedShow)
    ScheduleService.hubLocks.set(trackedShow.id, promise)
    promise.finally(() => ScheduleService.hubLocks.delete(trackedShow.id))
    return promise
  }

  private async _syncHubPostInner(trackedShow: TrackedShow): Promise<void> {
    if (!this.redditPostService) return

    // Re-read the tracked show from storage before creating: post creation and
    // persisting hubPostId are not atomic, so a concurrent/previous tick may
    // have already created the hub. Using the fresh copy prevents duplicates.
    try {
      const raw = await this.storage.get(`tracked:${trackedShow.id}`)
      if (raw) {
        const fresh = JSON.parse(raw) as TrackedShow
        if (fresh.hubPostId) {
          trackedShow.hubPostId = fresh.hubPostId
          trackedShow.hubBodyHash = fresh.hubBodyHash
        }
      }
    } catch {
      // ignore — proceed with the in-memory copy
    }

    try {
      const episodes = await this.episodeRepo.getByShowId(trackedShow.show.id)
      let seasonEps = episodes
        .filter(ep => ep.seasonNumber === trackedShow.season)
        .sort((a, b) => a.episodeNumber - b.episodeNumber)
      if (seasonEps.length === 0 && episodes.length > 0) {
        seasonEps = episodes.sort((a, b) => a.episodeNumber - b.episodeNumber)
      }
      if (seasonEps.length === 0) return

      const posts = await this.postRepo.getByTrackedShowId(trackedShow.id)
      // Multiple records can exist per episode (legacy duplicate-creation bug) —
      // the hub must show the most recent record's status, not a stale one.
      const latestPostByEpisode = indexLatestPosts(posts)
      const rows: EpisodeWithStatus[] = seasonEps.map(ep => {
        const post = latestPostByEpisode.get(ep.id)
        return {
          episodeId: ep.id,
          episodeNumber: ep.episodeNumber,
          seasonNumber: ep.seasonNumber,
          title: ep.title,
          airDate: ep.airDate,
          airTime: ep.airTime,
          airDateTimeUtc: ep.airDateTimeUtc,
          summary: ep.summary,
          isAired: ep.isAired,
          postStatus: (post?.status ?? null) as ScheduledPostStatusForUI | null,
          redditPostId: post?.redditPostId,
          scheduledAt: post?.scheduledAt,
          errorMessage: post?.errorMessage,
          delayed: post?.delayed === true,
          trackedShowId: trackedShow.id,
          postId: post?.id,
        }
      })

      const body = this.discussionFormatter.formatHubBody(
        rows,
        trackedShow.show,
        {
          timezone: await this.getSubredditTimezone(trackedShow.subreddit),
          spoilerSynopsis: trackedShow.spoilerSynopsis === true,
          isComplete: trackedShow.isComplete === true,
          titleSeason: trackedShow.titleSeason ?? null,
        },
      )
      // The show title can occasionally be missing on a freshly-synced tracked
      // record (e.g. a provider detail response that lacked a title) — fall back
      // to the show ID so the hub title never becomes "undefined | ...".
      const rawTitle = trackedShow.show.title?.trim()
      const rawId = trackedShow.show.id
      const showTitle =
        decodeHtmlEntities(rawTitle) || (rawId && !rawId.includes('undefined') ? rawId : 'Show')
      // Include the season number in the hub title unless the show title already
      // contains one (e.g. "5th Season", "Season 2", trailing "2").
      // Only append season when it's > 1 (Season 1 is the default and
      // redundant) or when manually overridden via titleSeason.
      const displaySeason = trackedShow.titleSeason ?? trackedShow.season
      const titleAlreadyHasSeason = !!detectSeasonFromTitle(showTitle)
      const hasExplicitSeason = trackedShow.titleSeason != null
      const seasonLabel =
        displaySeason && !titleAlreadyHasSeason && (hasExplicitSeason || displaySeason > 1)
          ? ` Season ${displaySeason}`
          : ''
      const title = `${showTitle}${seasonLabel} | Episode Discussion Hub`
      const hash = simpleHash(body)

      // No change since the last sync — skip the Reddit call entirely.
      if (trackedShow.hubPostId && trackedShow.hubBodyHash === hash) return

      let hubPostId = trackedShow.hubPostId
      if (!hubPostId) {
        // Before creating, re-read storage one more time: a concurrent tick
        // (e.g. the background block after tracking + the scheduler cron)
        // may have created the hub between our initial re-read and now.
        try {
          const latest = await this.storage.get(`tracked:${trackedShow.id}`)
          if (latest) {
            const fresh = JSON.parse(latest) as TrackedShow
            if (fresh.hubPostId) {
              hubPostId = fresh.hubPostId
              trackedShow.hubPostId = fresh.hubPostId
              trackedShow.hubBodyHash = fresh.hubBodyHash
              // Body may have changed — update if hash differs.
              if (trackedShow.hubBodyHash !== hash) {
                await this.redditPostService.editPost(hubPostId, body)
                trackedShow.hubBodyHash = hash
                await this.saveTrackedShow(trackedShow)
              }
              console.log(`[Schedule] Hub already exists (concurrent create): "${title}" -> ${hubPostId}`)
              return
            }
          }
        } catch {
          // ignore — proceed with creation
        }

        // Storage-based atomic claim for hub creation: prevents two separate
        // server processes from both creating a hub for the same show.
        const hubDedupKey = `hub:dedup:${trackedShow.subreddit}:${trackedShow.id}`
        const hubDedupClaimed = await this.storage.setIfNotExists(
          hubDedupKey,
          `${process.pid}:${Date.now()}`,
        )
        if (!hubDedupClaimed) {
          // Another process won the race — re-read storage to get their hub
          try {
            const raceHub = await this.storage.get(`tracked:${trackedShow.id}`)
            if (raceHub) {
              const fresh = JSON.parse(raceHub) as TrackedShow
              if (fresh.hubPostId) {
                trackedShow.hubPostId = fresh.hubPostId
                trackedShow.hubBodyHash = fresh.hubBodyHash
                console.log(`[Schedule] Hub claim lost — using concurrent hub: "${fresh.hubPostId}"`)
                return
              }
            }
          } catch { /* ignore */ }
          // Fallback: still proceed with creation (better to have 2 hubs than 0)
        }

        hubPostId = await this.redditPostService.createDiscussionPost(
          trackedShow.subreddit,
          title,
          body,
        )
        // Post-creation dedup: a concurrent tick (background block vs.
        // scheduler cron) may have raced us and already saved a hubPostId.
        // Re-read storage — if a different hub exists, delete ours.
        try {
          const afterCreate = await this.storage.get(`tracked:${trackedShow.id}`)
          if (afterCreate) {
            const race = JSON.parse(afterCreate) as TrackedShow
            if (race.hubPostId && race.hubPostId !== hubPostId) {
              console.log(
                `[Schedule] Duplicate hub detected — removing our ` +
                `"${hubPostId}" in favour of "${race.hubPostId}"`,
              )
              try {
                await this.redditPostService.deletePost(hubPostId)
              } catch {
                // Best-effort: if delete fails, both hubs remain but
                // the tracked record points to the other one.
              }
              hubPostId = race.hubPostId
              trackedShow.hubPostId = race.hubPostId
              trackedShow.hubBodyHash = race.hubBodyHash
              if (trackedShow.hubBodyHash !== hash) {
                await this.redditPostService.editPost(hubPostId, body)
                trackedShow.hubBodyHash = hash
                await this.saveTrackedShow(trackedShow)
              }
              return
            }
          }
        } catch {
          // ignore — proceed with the hub we just created
        }
        // Track the previous hub in history so auto-clean can delete it
        // even if a mod removed it from the sub.
        const oldHubId = trackedShow.hubPostId
        if (oldHubId && oldHubId !== hubPostId) {
          if (!trackedShow.hubPostHistory) trackedShow.hubPostHistory = []
          if (!trackedShow.hubPostHistory.includes(oldHubId)) {
            trackedShow.hubPostHistory.push(oldHubId)
          }
        }
        console.log(`[Schedule] Hub created: "${title}" -> ${hubPostId}`)
      } else {
        try {
          await this.redditPostService.editPost(hubPostId, body)
          console.log(`[Schedule] Hub updated: "${title}" -> ${hubPostId}`)
        } catch (editErr) {
          const errMsg = editErr instanceof Error ? editErr.message : String(editErr)
          console.log(`[Schedule] Hub edit failed for ${hubPostId}: ${errMsg} — will recreate`)
          // Add old hub to history so auto-clean can delete it
          if (!trackedShow.hubPostHistory) trackedShow.hubPostHistory = []
          if (!trackedShow.hubPostHistory.includes(hubPostId)) {
            trackedShow.hubPostHistory.push(hubPostId)
          }
          // Reset so the next tick creates a fresh hub
          trackedShow.hubPostId = undefined as unknown as string
          trackedShow.hubBodyHash = undefined as unknown as string
          await this.saveTrackedShow(trackedShow)
          return
        }
      }
      trackedShow.hubPostId = hubPostId
      trackedShow.hubBodyHash = hash
      await this.saveTrackedShow(trackedShow)

      // The hub is the subreddit's anchor post: ALWAYS sticky (the only one)
      // and always locked so there are no comments under it — it's a pure
      // navigation index. Runs on every create/edit (best-effort).
      await this.ensureHubPinned(hubPostId)

      // Flair: the per-show flair wins, otherwise the subreddit default.
      // Applied to the hub so it matches every episode thread (best-effort —
      // a flair failure never fails the hub sync).
      try {
        const settings = await this.settingsService.getSettings(
          trackedShow.subreddit,
        )
        const hubFlairId =
          trackedShow.flairTemplateId || settings.postFlairTemplateId
        if (hubFlairId) {
          await this.redditPostService.assignPostFlair(hubPostId, hubFlairId)
          console.log(
            `[Schedule] Hub flair "${hubFlairId}" applied to ${hubPostId}`,
          )
        } else {
          console.log(
            `[Schedule] No flair configured for hub ${hubPostId} ` +
              `(tracked=${trackedShow.flairTemplateId ?? 'none'}, ` +
              `subreddit=${settings.postFlairTemplateId ?? 'none'})`,
          )
        }
      } catch (err) {
        console.error(
          `[Schedule] Hub flair failed: ${err instanceof Error ? err.message : String(err)}`,
        )
      }
    } catch (err) {
      console.error(
        `[Schedule] Hub sync failed for trackedShow=${trackedShow.id}: ` +
          (err instanceof Error ? err.message : String(err)),
      )
    }
  }

  /** Best-effort: make the hub post sticky and locked. Never fails the sync. */
  private async ensureHubPinned(hubPostId: string): Promise<void> {
    if (!this.redditPostService) return
    try {
      await this.redditPostService.setStickyPost(hubPostId)
    } catch (err) {
      console.error(
        `[Schedule] Hub stickying failed: ${err instanceof Error ? err.message : String(err)}`,
      )
    }
    try {
      await this.redditPostService.lockPost(hubPostId)
    } catch (err) {
      console.error(
        `[Schedule] Hub locking failed: ${err instanceof Error ? err.message : String(err)}`,
      )
    }
  }

  /** Persist a TrackedShow back to storage (used after hub fields change). */
  private async saveTrackedShow(trackedShow: TrackedShow): Promise<void> {
    try {
      await this.storage.set(
        `tracked:${trackedShow.id}`,
        JSON.stringify(trackedShow),
      )
    } catch (err) {
      console.error(
        `[Schedule] Failed to persist tracked show ${trackedShow.id}:`,
        err,
      )
    }
  }

  /** Resolve the per-show lead time for a post by loading its TrackedShow. */
  private async getLeadTimeForPost(
    post: ScheduledPost,
  ): Promise<number | null> {
    const tracked = await this.loadTrackedShow(post.trackedShowId)
    return tracked?.postLeadTimeMinutes ?? null
  }

  /**
   * Build the "Previous Episode" link for a discussion post: look up the
   * preceding episode of the same season and return its thread URL if it has
   * already been posted. Returns undefined for episode 1 or when there is no
   * previous thread yet.
   */
  private async getPreviousPostUrl(
    trackedShow: TrackedShow | null,
    episode: Episode | null,
  ): Promise<string | undefined> {
    if (!trackedShow || !episode || episode.episodeNumber <= 1) return undefined
    try {
      const episodes = await this.episodeRepo.getByShowId(episode.showId)
      const previous = episodes.find(
        ep =>
          ep.seasonNumber === episode.seasonNumber &&
          ep.episodeNumber === episode.episodeNumber - 1,
      )
      if (!previous) return undefined
      const posts = await this.postRepo.getByTrackedShowId(trackedShow.id)
      const previousPost = indexLatestPosts(posts).get(previous.id)
      if (previousPost?.redditPostId) {
        return `https://reddit.com/comments/${cleanPostId(previousPost.redditPostId)}`
      }
    } catch {
      // best-effort — a missing previous link should never fail the post
    }
    return undefined
  }

  /** Load a TrackedShow from storage by id. */
  private async loadTrackedShow(
    trackedShowId: string,
  ): Promise<TrackedShow | null> {
    try {
      const raw = await this.storage.get(`tracked:${trackedShowId}`)
      if (!raw) return null
      return JSON.parse(raw) as TrackedShow
    } catch {
      return null
    }
  }

  /** Best-effort: resolve a Show from the episode that owns it. */
  private async loadShowByEpisode(
    episode: Episode | null,
  ): Promise<Show | null> {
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

  /** Delete all pending/scheduled/failed/retrying posts for a tracked show.
   *  Pending and scheduled posts are deleted (not just cancelled) so they
   *  never linger as orphans in the dashboard "Upcoming" count after
   *  untracking or deleting a show.  Failed/retrying posts never reached
   *  Reddit, so deleting them removes them from the "Failed" count. */
  async cancelPendingPosts(trackedShowId: string): Promise<number> {
    const posts = await this.postRepo.getByTrackedShowId(trackedShowId)
    let affected = 0

    for (const post of posts) {
      if (
        post.status === 'pending' ||
        post.status === 'scheduled' ||
        post.status === 'failed' ||
        post.status === 'retrying'
      ) {
        // Delete the record entirely so it never shows up as an orphan
        // in any dashboard count.
        await this.postRepo.delete(post.id).catch(() => {})
        affected++
      }
    }

    return affected
  }

  /** Get a summary of upcoming scheduled posts. */
  async getUpcomingSchedule(limit: number = 20): Promise<ScheduledPost[]> {
    const scheduled = await this.postRepo.getByStatus('scheduled')
    scheduled.sort(
      (a, b) =>
        new Date(a.scheduledAt).getTime() - new Date(b.scheduledAt).getTime(),
    )
    return scheduled.slice(0, limit)
  }
}

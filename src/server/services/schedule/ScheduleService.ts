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
import {EpisodeRepository} from '../../repositories/EpisodeRepository.ts'
import {
  indexLatestPosts,
  PostRepository,
} from '../../repositories/PostRepository.ts'
import {ShowRepository} from '../../repositories/ShowRepository.ts'
import {enrichShowLinksFromAniList} from '../../utils/anilistLinkEnrichment.ts'
import {extractExternalIdFromShowId} from '../../utils/showUtils.ts'
import {EpisodeWorker} from '../../workers/EpisodeWorker.ts'
import {metadataCache} from '../cache/MetadataCache.ts'
import {ImageUploadService} from '../ImageUploadService.ts'
import type {RedditPostService} from '../reddit/RedditPostService.ts'
import {SettingsService} from '../SettingsService.ts'
import type {StorageService} from '../storage/StorageService.ts'
import {decideEpisodeSticky, isStickyDue} from './stickyLifecycle.ts'

const MAX_POSTS_PER_TICK = 5

/** A post stuck in 'posting' longer than this (e.g. a scheduler process
 *  crashed mid-submit) is presumed orphaned and reset so it can be retried. */
const POSTING_STUCK_MS = 5 * 60_000

/** Storage hash indexing posts currently pinned to Community Highlights:
 *  field = postId, value = JSON {until, subreddit}. Lets the unpin pass read
 *  only the handful of live threads instead of scanning every posted record. */
const STICKY_ACTIVE_KEY = 'sticky:active'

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
        if (post.lateDiscovery) {
          // Late discovery catch-up: the episode aired inside the
          // late-discovery window and was only just found, so its thread is
          // posted now instead of being cancelled. It is never pinned — its
          // air instant has already passed.
          const airedAt = post.scheduledAt
          const nowIso = new Date().toISOString()
          post.scheduledAt = nowIso
          await this.postRepo.updateStatus(post.id, 'scheduled', {
            scheduledAt: nowIso,
          })
          console.log(
            `[ScheduleService] LATE DISCOVERY: id="${post.id}" aired="${airedAt}" — posting immediately`,
          )
          scheduled++
          continue
        }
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

    // Step 4b: Reconcile the Community Highlights lifecycle — unpin (and
    // revert the Event flair on) threads whose episode has finished airing, so
    // only currently-live episodes stay pinned. Best-effort; bounded by the
    // small "sticky:active" index rather than a full posted-post scan.
    if (this.redditPostService) {
      await this.refreshEpisodeHighlights()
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
          // Embed the episode's artwork (falling back to the show poster) as
          // RichText — new Reddit ignores markdown images in self-posts, so
          // the image must be uploaded to Reddit's CDN first.
          const artworkUrl = await this.resolveArtworkUrl(episode, show)
          // Per-show "Extra picture in every thread" (optional, best-effort).
          const extraImageUrls = await this.resolveExtraImageUrls(trackedShow)
          const redditPostId =
            await this.redditPostService.createDiscussionPost(
              post.subreddit,
              title,
              body,
              artworkUrl,
              settings?.markPostsAsSpoiler === true,
              extraImageUrls,
            )
          console.log(
            `[ScheduleService] POSTED SUCCESS: id="${post.id}" ` +
              `redditPostId="${redditPostId}" ` +
              `artwork=${artworkUrl ? 'yes' : 'none'} ` +
              `extraImages=${extraImageUrls.length} ${instance}`,
          )

          post.redditPostId = redditPostId
          post.postedAt = new Date().toISOString()

          // Highlights lifecycle state captured by the best-effort block below,
          // then persisted with the record.
          let stickyActive = false
          let stickyUntil: string | undefined

          // Post-creation steps: sticky comment, flair, and Community
          // Highlights pin. These are best-effort: if they fail, the post is
          // still considered posted but we log the error.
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

            // Decide the pin state for this thread. Backfill (already-aired)
            // threads are never pinned.
            const trackedForFlair = await this.loadTrackedShow(
              post.trackedShowId,
            )
            const autoStickyPosts = settings?.autoStickyPosts !== false
            const sticky = decideEpisodeSticky({
              episode,
              trackedShow: trackedForFlair ?? undefined,
              autoStickyPosts,
            })

            // Flair: the per-show flair, then the subreddit default — applied
            // to every episode thread, live or not. Moderators own their own
            // flair taxonomy, so the app no longer applies a dedicated
            // "Event" flair while an episode airs.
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

            // Pin the thread to a Community Highlight slot (slot 1 by default)
            // so the newest episode takes the top spot, replacing the previous
            // episode's pin. Reddit also expires the highlight at the window
            // end (highlightUntil); the lifecycle pass
            // (refreshEpisodeHighlights) remains the authoritative cleanup.
            if (sticky.pin && sticky.untilMs) {
              await this.redditPostService.setStickyPost(
                redditPostId,
                sticky.position,
                new Date(sticky.untilMs),
              )
              stickyActive = true
              stickyUntil = new Date(sticky.untilMs).toISOString()
              console.log(
                `[Schedule] Pinned post ${redditPostId} to Community Highlights ` +
                  `(slot ${sticky.position}) until ${stickyUntil}`,
              )
            } else {
              console.log(
                `[Schedule] Not pinning post ${redditPostId} ` +
                  `(${autoStickyPosts ? 'episode air window already passed / air time unknown' : 'auto-sticky disabled'})`,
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
            fresh.stickyActive = stickyActive
            // Legacy posts may still carry the retired "Event" flair flag;
            // new posts always start clean.
            fresh.eventFlairActive = false
            if (stickyUntil) fresh.stickyUntil = stickyUntil
            else delete fresh.stickyUntil
            await this.postRepo.save(fresh)
          }

          // Index the pinned thread so the lifecycle pass can find it later
          // without scanning every posted record. Stale entries (deleted or
          // cancelled posts) are pruned when the pass runs.
          if (stickyActive && stickyUntil) {
            try {
              await this.storage.hset(
                STICKY_ACTIVE_KEY,
                post.id,
                JSON.stringify({
                  until: stickyUntil,
                  subreddit: post.subreddit,
                }),
              )
            } catch (err) {
              console.error(
                `[Schedule] Failed to index pinned post ${post.id}:`,
                err,
              )
            }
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
  async repostPost(
    postId: string,
  ): Promise<{success: boolean; message?: string}> {
    const post = await this.postRepo.getById(postId)
    if (!post) return {success: false, message: 'Post not found'}
    if (!this.redditPostService) {
      return {success: false, message: 'Reddit posting is not available'}
    }
    if (!['posted', 'cancelled', 'failed'].includes(post.status)) {
      return {
        success: false,
        message: `Cannot re-post — status is "${post.status}" (use Post Now instead)`,
      }
    }

    console.log(
      `[Repost] Starting repost for postId=${postId} status=${post.status} episodeId=${post.episodeId} trackedShowId=${post.trackedShowId} redditPostId=${post.redditPostId}`,
    )

    // Clean up duplicate records for the same episode.
    // When a post is cancelled, the EpisodeWorker may create a new record
    // for the same episode — we end up with 2+ records. Delete extras.
    const allPosts = await this.postRepo.getByTrackedShowId(post.trackedShowId)
    const sameEpisode = allPosts.filter(p => p.episodeId === post.episodeId)
    console.log(
      `[Repost] Found ${sameEpisode.length} total record(s) for episode ${post.episodeId}: ${sameEpisode.map(p => `{id=${p.id} status=${p.status} redditPostId=${p.redditPostId}}`).join(', ')}`,
    )
    for (const other of sameEpisode) {
      if (other.id !== post.id) {
        console.log(
          `[Repost] Cleaning up duplicate record ${other.id} (status=${other.status}) for episode ${post.episodeId}`,
        )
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
    console.log(
      `[Repost] Reset post ${postId} to scheduled, calling postNow...`,
    )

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
  async reconcileShowPosts(
    trackedShowId: string,
    dryRun = false,
  ): Promise<{
    fixed: number
    cleaned: number
    errors: string[]
    issues: string[]
  }> {
    if (!this.redditPostService)
      return {
        fixed: 0,
        cleaned: 0,
        errors: ['Reddit posting not available'],
        issues: [],
      }

    const posts = await this.postRepo.getByTrackedShowId(trackedShowId)
    const allErrors: string[] = []
    const issues: string[] = []
    let fixed = 0
    let cleaned = 0

    console.log(
      `[Reconcile] ${dryRun ? 'DRY RUN' : 'EXECUTING'} for ${trackedShowId} (${posts.length} posts)`,
    )

    // Phase 1: Fix cancelled/failed posts that are actually live on Reddit
    for (const post of posts) {
      if (!['cancelled', 'failed'].includes(post.status)) continue
      if (!post.redditPostId) continue

      try {
        // If we can read the post content, it's still live on Reddit
        await this.redditPostService.getPostContent(post.redditPostId)
        // Post is live — fix storage
        issues.push(
          `Post ${post.redditPostId} (${post.title ?? 'untitled'}) is live on Reddit but marked as "${post.status}" — will fix to "posted"`,
        )
        if (!dryRun) {
          const oldStatus = post.status
          await this.postRepo.updateStatus(post.id, 'posted', {
            postedAt: post.postedAt ?? new Date().toISOString(),
          })
          console.log(
            `[Reconcile] Fixed post ${post.redditPostId}: status ${oldStatus} -> posted`,
          )
        }
        fixed++
      } catch {
        // Post was removed or inaccessible — confirm cancelled status
        if (post.status !== 'cancelled') {
          issues.push(
            `Post ${post.redditPostId} (${post.title ?? 'untitled'}) is no longer on Reddit — will mark as "cancelled"`,
          )
          if (!dryRun) {
            await this.postRepo.updateStatus(post.id, 'cancelled')
            console.log(
              `[Reconcile] Confirmed post ${post.redditPostId} is removed — status -> cancelled`,
            )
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
    for (const [_episodeId, epPosts] of episodePostMap) {
      if (epPosts.length <= 1) continue
      // Multiple posts for same episode — find which ones are live
      const livePosts: typeof posts = []
      const deadPosts: typeof posts = []
      for (const p of epPosts) {
        if (!p.redditPostId) {
          deadPosts.push(p)
          continue
        }
        try {
          await this.redditPostService.getPostContent(p.redditPostId)
          livePosts.push(p)
        } catch {
          deadPosts.push(p)
        }
      }
      // If there's more than one live post, keep the newest and delete the rest
      if (livePosts.length > 1) {
        livePosts.sort(
          (a, b) =>
            new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime(),
        )
        const keep = livePosts[0]!
        const extras = livePosts.slice(1)
        for (const extra of extras) {
          issues.push(
            `Duplicate live post ${extra.redditPostId} (${extra.title ?? 'untitled'}) — keeping ${keep.redditPostId}`,
          )
          if (!dryRun) {
            console.log(
              `[Reconcile] Removing duplicate live post ${extra.redditPostId} (keeping ${keep.redditPostId})`,
            )
            await this.postRepo.delete(extra.id)
          }
          cleaned++
        }
      }
      // Delete dead posts that have no live Reddit post
      for (const dead of deadPosts) {
        if (dead.status === 'posted' && dead.redditPostId) {
          // Was marked posted but Reddit says it's gone
          issues.push(
            `Post ${dead.redditPostId} (${dead.title ?? 'untitled'}) is gone from Reddit — will mark as "cancelled"`,
          )
          if (!dryRun) {
            await this.postRepo.updateStatus(dead.id, 'cancelled')
            console.log(
              `[Reconcile] Post ${dead.redditPostId} is gone from Reddit — status -> cancelled`,
            )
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
          issues.push(
            `Hub post ${currentHub} was removed by a mod — will recreate on next sync`,
          )
          if (!dryRun) {
            console.log(
              `[Reconcile] Current hub ${currentHub} is removed — will recreate on next sync`,
            )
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
          issues.push(
            `Old hub ${histId} no longer exists — removing from history`,
          )
          cleaned++
        }
      }
      if (
        !dryRun &&
        (cleanHistory.length !== history.length || historyChanged)
      ) {
        tracked.hubPostHistory = cleanHistory
        await this.storage.set(
          `tracked:${trackedShowId}`,
          JSON.stringify(tracked),
        )
      }
    }

    console.log(
      `[Reconcile] Done for ${trackedShowId}: fixed=${fixed} cleaned=${cleaned} issues=${issues.length}`,
    )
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
      await this.storage.set(`show:${show.id}`, JSON.stringify(show))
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
            (detected
              ? ` (from title)`
              : ` (from season=${trackedShow.season})`),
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
      const changed = await enrichShowLinksFromAniList(
        trackedShow,
        this.storage,
      )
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
          const allAired =
            seasonEps.length > 0 && seasonEps.every(ep => ep.isAired)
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
          const repairSettings = await this.settingsService.getSettings(
            fresh.subreddit,
          )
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

          // Re-embed the episode artwork so the repair stays a rich-text edit:
          // a plain markdown edit would strip the embedded figure and render
          // the artwork as a bare link (and break `**Label:**>!spoiler!<`
          // bolding in the markdown round-trip).
          const artworkUrl = await this.resolveArtworkUrl(episode, fresh.show)
          const images = artworkUrl
            ? [{url: artworkUrl, caption: 'Episode Artwork'}]
            : undefined
          await this.redditPostService.editPost(
            post.redditPostId,
            rebuilt,
            undefined,
            images,
          )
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
    void promise.finally(() => ScheduleService.hubLocks.delete(trackedShow.id))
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
          trackedShow.hubPinned = fresh.hubPinned
        }
      }
    } catch {
      // ignore — proceed with the in-memory copy
    }

    // Community Highlights: moderators who want to keep their own pinned posts
    // can turn hub auto-sticky off. When disabled, release an existing hub pin
    // exactly once (tracked via hubPinned) instead of calling Reddit every
    // tick. Runs before the body-hash early return below so the release still
    // happens when the hub body hasn't changed.
    let autoStickyHub = true
    try {
      const hubSettings = await this.settingsService.getSettings(
        trackedShow.subreddit,
      )
      autoStickyHub = hubSettings.autoStickyHub !== false
    } catch {
      // default to enabled
    }
    if (!autoStickyHub && trackedShow.hubPostId && trackedShow.hubPinned) {
      try {
        await this.redditPostService.unstickyPost(trackedShow.hubPostId)
        console.log(
          `[Schedule] Hub auto-sticky disabled — unpinned hub ${trackedShow.hubPostId}`,
        )
      } catch (err) {
        console.error(
          `[Schedule] Hub unpin failed: ${err instanceof Error ? err.message : String(err)}`,
        )
      }
      trackedShow.hubPinned = false
      await this.saveTrackedShow(trackedShow)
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
        decodeHtmlEntities(rawTitle) ||
        (rawId && !rawId.includes('undefined') ? rawId : 'Show')
      // Include the season number in the hub title unless the show title already
      // contains one (e.g. "5th Season", "Season 2", trailing "2").
      // Only append season when it's > 1 (Season 1 is the default and
      // redundant) or when manually overridden via titleSeason.
      const displaySeason = trackedShow.titleSeason ?? trackedShow.season
      const titleAlreadyHasSeason = !!detectSeasonFromTitle(showTitle)
      const hasExplicitSeason = trackedShow.titleSeason != null
      const seasonLabel =
        displaySeason &&
        !titleAlreadyHasSeason &&
        (hasExplicitSeason || displaySeason > 1)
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
              console.log(
                `[Schedule] Hub already exists (concurrent create): "${title}" -> ${hubPostId}`,
              )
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
                console.log(
                  `[Schedule] Hub claim lost — using concurrent hub: "${fresh.hubPostId}"`,
                )
                return
              }
            }
          } catch {
            /* ignore */
          }
          // Fallback: still proceed with creation (better to have 2 hubs than 0)
        }

        const hubSettings = await this.settingsService.getSettings(
          trackedShow.subreddit,
        )
        hubPostId = await this.redditPostService.createDiscussionPost(
          trackedShow.subreddit,
          title,
          body,
          undefined,
          hubSettings.markPostsAsSpoiler === true,
        )
        // Post-creation dedup: a concurrent tick (background block vs.
        // scheduler cron) may have raced us and already saved a hubPostId.
        // Re-read storage — if a different hub exists, delete ours.
        try {
          const afterCreate = await this.storage.get(
            `tracked:${trackedShow.id}`,
          )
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
          const errMsg =
            editErr instanceof Error ? editErr.message : String(editErr)
          console.log(
            `[Schedule] Hub edit failed for ${hubPostId}: ${errMsg} — will recreate`,
          )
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

      // The hub is the subreddit's anchor post: pinned (unless auto-sticky is
      // disabled) and always locked so there are no comments under it — it's a
      // pure navigation index. Runs on every create/edit (best-effort).
      await this.ensureHubPinned(hubPostId, trackedShow, autoStickyHub)

      // Flair: the per-show flair, then the subreddit default (best-effort —
      // a flair failure never fails the hub sync). Moderators own their own
      // flair taxonomy, so the app no longer applies a dedicated
      // "Megathread" flair.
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

  /** Best-effort: pin (unless disabled) and lock the hub. Never fails the sync. */
  private async ensureHubPinned(
    hubPostId: string,
    trackedShow?: TrackedShow,
    autoStickyHub = true,
  ): Promise<void> {
    if (!this.redditPostService) return
    if (autoStickyHub) {
      // While a live episode is pinned, the hub yields slot 1 so the newest
      // episode keeps the top Community Highlight.
      const position: 1 | 2 =
        trackedShow && (await this.subredditHasLivePin(trackedShow.subreddit))
          ? 2
          : 1
      try {
        await this.redditPostService.setStickyPost(hubPostId, position)
        if (trackedShow && !trackedShow.hubPinned) {
          trackedShow.hubPinned = true
          await this.saveTrackedShow(trackedShow)
        }
      } catch (err) {
        console.error(
          `[Schedule] Hub stickying failed: ${err instanceof Error ? err.message : String(err)}`,
        )
      }
    }
    try {
      await this.redditPostService.lockPost(hubPostId)
    } catch (err) {
      console.error(
        `[Schedule] Hub locking failed: ${err instanceof Error ? err.message : String(err)}`,
      )
    }
  }

  /**
   * Re-resolve the artwork image for a post a moderator is editing.
   *
   * An edit that drops the embedded `Episode Artwork` figure orphans its
   * media — Reddit then deletes the upload and the post renders a "probably
   * deleted" placeholder ("Episode Artwork says it was deleted" report).
   * When the live body no longer carries the artwork markdown, this resolves
   * a fresh Reddit-hosted URL from the episode (falling back to the show
   * poster) so `handleEditPost` re-embeds it. Never throws.
   */
  async resolveArtworkForPost(post: {
    episodeId: string
    trackedShowId: string
  }): Promise<string | undefined> {
    try {
      const episode = await this.episodeRepo.getById(post.episodeId)
      if (!episode) return undefined
      const tracked = await this.loadTrackedShow(post.trackedShowId)
      return await this.resolveArtworkUrl(episode, tracked?.show ?? null)
    } catch {
      return undefined
    }
  }

  /**
   * Pick the best available artwork for an episode and upload it to Reddit's
   * CDN so the RichText builder can embed it (new Reddit ignores markdown
   * images in self-posts). Falls back from episode artwork to the show poster.
   * Returns undefined when nothing usable is available or the upload does not
   * produce a Reddit-hosted URL (embedding an external URL can fail submit).
   * Never throws — a post without artwork is better than no post.
   */
  private async resolveArtworkUrl(
    episode: Episode,
    show: Show | null,
  ): Promise<string | undefined> {
    const candidate =
      episode.originalImageUrl ||
      episode.imageUrl ||
      show?.originalImageUrl ||
      show?.imageUrl
    if (!candidate) return undefined
    try {
      const uploaded = await new ImageUploadService(
        this.storage,
      ).uploadIfExternal(candidate)
      if (!uploaded) return undefined
      // Only Reddit-hosted media is safe to embed as RichText.
      if (
        !uploaded.includes('redd.it') &&
        !uploaded.includes('redditmedia.com') &&
        !uploaded.startsWith('data:') &&
        !uploaded.startsWith('/')
      ) {
        console.warn(
          `[Schedule] Artwork for episode ${episode.id} is not Reddit-hosted ` +
            `after upload (${uploaded.slice(0, 60)}) — omitting image`,
        )
        return undefined
      }
      return uploaded
    } catch (err) {
      console.error(
        `[Schedule] Artwork upload failed for episode ${episode.id}:`,
        err,
      )
      return undefined
    }
  }

  /**
   * Upload the show's configured extra picture (per-show "Extra picture in
   * every thread" setting) to Reddit's CDN for RichText embedding.
   * Returns [] when unset or when the upload fails — an extra picture is
   * always optional and must never block a thread from posting.
   */
  private async resolveExtraImageUrls(
    trackedShow: TrackedShow | null,
  ): Promise<string[]> {
    const candidate = trackedShow?.extraImageUrl?.trim()
    if (!trackedShow || !candidate) return []
    try {
      const uploaded = await new ImageUploadService(
        this.storage,
      ).uploadIfExternal(candidate)
      if (
        !uploaded ||
        (!uploaded.includes('redd.it') &&
          !uploaded.includes('redditmedia.com') &&
          !uploaded.startsWith('data:') &&
          !uploaded.startsWith('/'))
      ) {
        console.warn(
          `[Schedule] Extra image for tracked show ${trackedShow.id} is not ` +
            `Reddit-hosted after upload — omitting it`,
        )
        return []
      }
      return [uploaded]
    } catch (err) {
      console.error(
        `[Schedule] Extra image upload failed for tracked show ${trackedShow.id}:`,
        err,
      )
      return []
    }
  }

  /** True when this subreddit currently has a live episode pinned. */
  private async subredditHasLivePin(subreddit: string): Promise<boolean> {
    try {
      const entries = await this.storage.hgetall(STICKY_ACTIVE_KEY)
      const now = Date.now()
      for (const value of Object.values(entries)) {
        try {
          const parsed = JSON.parse(value) as {
            until?: string
            subreddit?: string
          }
          if (parsed.subreddit !== subreddit) continue
          const until = parsed.until ? new Date(parsed.until).getTime() : NaN
          if (Number.isNaN(until) || until > now) return true
        } catch {
          // ignore malformed index entry
        }
      }
    } catch {
      // index unreadable — treat as no live pin
    }
    return false
  }

  /**
   * Reconcile the Community Highlights lifecycle for pinned episode threads.
   *
   * Reads only the small `sticky:active` index (not every posted record). For
   * each entry whose `until` has passed, the thread is unpinned and — when it
   * carried the Event flair — reverted to the show's regular flair, so only
   * the currently-live episode stays pinned. Best-effort; never throws.
   */
  private async refreshEpisodeHighlights(): Promise<void> {
    if (!this.redditPostService) return
    let entries: Record<string, string>
    try {
      entries = await this.storage.hgetall(STICKY_ACTIVE_KEY)
    } catch (err) {
      console.error('[Schedule] Highlights index read failed:', err)
      return
    }
    const fields = Object.keys(entries)
    if (fields.length === 0) return

    const now = Date.now()
    const due = fields.filter(id => {
      try {
        const parsed = JSON.parse(entries[id]!) as {until?: string}
        return isStickyDue(parsed.until, now)
      } catch {
        return true // malformed → clean it up
      }
    })
    if (due.length === 0) return

    for (const id of due) {
      const post = await this.postRepo.getById(id)
      if (post?.redditPostId) {
        try {
          await this.redditPostService.unstickyPost(post.redditPostId)
        } catch (err) {
          console.error(
            `[Schedule] Highlights unpin failed for ${post.redditPostId}: ` +
              (err instanceof Error ? err.message : String(err)),
          )
        }
        // Revert the Event flair to the show's regular flair (or clear it).
        if (post.eventFlairActive) {
          try {
            const tracked = await this.loadTrackedShow(post.trackedShowId)
            const settings = await this.settingsService.getSettings(
              post.subreddit,
            )
            const regularFlairId =
              tracked?.flairTemplateId || settings.postFlairTemplateId
            if (regularFlairId) {
              await this.redditPostService.assignPostFlair(
                post.redditPostId,
                regularFlairId,
              )
            } else {
              await this.redditPostService.removePostFlair(
                post.subreddit,
                post.redditPostId,
              )
            }
          } catch (err) {
            console.error(
              `[Schedule] Highlights flair revert failed for ${post.redditPostId}: ` +
                (err instanceof Error ? err.message : String(err)),
            )
          }
        }
      }
      if (post) {
        post.stickyActive = false
        post.eventFlairActive = false
        delete post.stickyUntil
        await this.postRepo.save(post)
      }
      await this.storage.hdel(STICKY_ACTIVE_KEY, [id])
    }

    console.log(
      `[Schedule] Highlights: unpinned ${due.length} finished episode thread(s)`,
    )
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

/**
 * API v1 handler for engagement statistics.
 * GET /api/v1/stats/episode-stats?trackedId=...&season=...
 */
import type {IncomingMessage, ServerResponse} from 'node:http'
import type {EpisodeStats, SeasonStats} from '../../../shared/api.ts'
import {
  indexLatestPosts,
  PostRepository,
} from '../../repositories/PostRepository.ts'
import {RedditPostService} from '../../services/reddit/RedditPostService.ts'
import {StorageService} from '../../services/storage/StorageService.ts'
import {writeJson} from '../../utils/httpUtils.ts'

const storage = new StorageService()

/** In-memory cache: trackedShowId → {seasonNumber → {fetchedAt, stats}}.
 *  Stats are cached for 5 minutes to avoid hammering the Reddit API on
 *  repeated page loads. */
const statsCache = new Map<string, {fetchedAt: number; data: SeasonStats}>()

const CACHE_TTL_MS = 5 * 60 * 1000 // 5 minutes

export async function handleGetEpisodeStats(
  reqMsg: IncomingMessage,
  rspMsg: ServerResponse,
): Promise<void> {
  try {
    const url = new URL(
      reqMsg.url ?? '',
      `http://${reqMsg.headers.host ?? 'localhost'}`,
    )
    const trackedId = url.searchParams.get('trackedId')
    const seasonParam = url.searchParams.get('season')

    if (!trackedId) {
      writeJson(400, {error: 'trackedId is required', status: 400}, rspMsg)
      return
    }

    const season = seasonParam ? Number(seasonParam) : undefined

    // Check cache
    const cacheKey = `${trackedId}:${season ?? 'all'}`
    const cached = statsCache.get(cacheKey)
    if (cached && Date.now() - cached.fetchedAt < CACHE_TTL_MS) {
      writeJson(200, {success: true, data: cached.data}, rspMsg)
      return
    }

    // Get tracked show
    const raw = await storage.get(`tracked:${trackedId}`)
    if (!raw) {
      writeJson(404, {error: 'Tracked show not found', status: 404}, rspMsg)
      return
    }

    const postRepo = new PostRepository(storage)
    const allPosts = await postRepo.getByTrackedShowId(trackedId)
    const latestByEpisode = indexLatestPosts(allPosts)

    // Filter to posted episodes only, optionally by season
    const postedEpisodes = [...latestByEpisode.values()].filter(p => {
      if (p.status !== 'posted' || !p.redditPostId) return false
      if (season !== undefined && p.seasonNumber !== season) return false
      return true
    })

    // Sort by season/episode
    postedEpisodes.sort((a, b) => {
      const sa = a.seasonNumber ?? 0
      const sb = b.seasonNumber ?? 0
      if (sa !== sb) return sa - sb
      return (a.episodeNumber ?? 0) - (b.episodeNumber ?? 0)
    })

    if (postedEpisodes.length === 0) {
      const emptyStats: SeasonStats = {
        seasonNumber: season ?? 0,
        episodesAired: 0,
        totalEpisodes: 0,
        totalScore: 0,
        totalComments: 0,
        averageScore: 0,
        averageComments: 0,
        episodes: [],
      }
      writeJson(200, {success: true, data: emptyStats}, rspMsg)
      return
    }

    // Fetch engagement from Reddit with a small delay between calls
    const redditPostService = new RedditPostService()
    const stats: EpisodeStats[] = []

    for (const post of postedEpisodes) {
      const engagement = await redditPostService.getPostEngagement(
        post.redditPostId!,
      )
      if (engagement) {
        stats.push({
          episodeId: post.episodeId,
          seasonNumber: post.seasonNumber ?? 0,
          episodeNumber: post.episodeNumber ?? 0,
          title: post.title,
          score: engagement.score,
          numberOfComments: engagement.numberOfComments,
          fetchedAt: new Date().toISOString(),
          redditPostId: post.redditPostId!,
        })
      }
      // Small delay to avoid rate limiting (100ms between calls)
      if (postedEpisodes.indexOf(post) < postedEpisodes.length - 1) {
        await new Promise(resolve => setTimeout(resolve, 100))
      }
    }

    // Aggregate stats
    const totalScore = stats.reduce((sum, s) => sum + s.score, 0)
    const totalComments = stats.reduce((sum, s) => sum + s.numberOfComments, 0)
    const averageScore =
      stats.length > 0 ? Math.round(totalScore / stats.length) : 0
    const averageComments =
      stats.length > 0 ? Math.round(totalComments / stats.length) : 0

    let mostEngagingEpisode: SeasonStats['mostEngagingEpisode']
    let mostDiscussedEpisode: SeasonStats['mostDiscussedEpisode']

    if (stats.length > 0) {
      const topByScore = stats.reduce((best, s) =>
        s.score > best.score ? s : best,
      )
      mostEngagingEpisode = {
        episodeNumber: topByScore.episodeNumber,
        title: topByScore.title,
        score: topByScore.score,
      }

      const topByComments = stats.reduce((best, s) =>
        s.numberOfComments > best.numberOfComments ? s : best,
      )
      mostDiscussedEpisode = {
        episodeNumber: topByComments.episodeNumber,
        title: topByComments.title,
        numberOfComments: topByComments.numberOfComments,
      }
    }

    // Determine the season number from the results
    const resultSeason =
      season ?? (stats.length > 0 ? stats[0]!.seasonNumber : 0)

    // Count total episodes in this season (posted + scheduled + pending)
    const totalInSeason = allPosts.filter(p => {
      if (season !== undefined && p.seasonNumber !== season) return false
      return ['posted', 'scheduled', 'pending'].includes(p.status)
    }).length

    const seasonStats: SeasonStats = {
      seasonNumber: resultSeason,
      episodesAired: stats.length,
      totalEpisodes: totalInSeason,
      totalScore,
      totalComments,
      averageScore,
      averageComments,
      mostEngagingEpisode,
      mostDiscussedEpisode,
      episodes: stats,
    }

    // Cache the result
    statsCache.set(cacheKey, {fetchedAt: Date.now(), data: seasonStats})

    writeJson(200, {success: true, data: seasonStats}, rspMsg)
  } catch (err) {
    const msg = `Stats fetch failed: ${err instanceof Error ? err.message : String(err)}`
    console.error(msg)
    writeJson(500, {error: msg, status: 500}, rspMsg)
  }
}

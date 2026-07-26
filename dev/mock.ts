/**
 * Mock API client for browser-based UI development.
 * Returns realistic fake data so you can build the entire UI without Reddit.
 */
import type {SearchShowsResult} from '../src/shared/api.ts'

const mockShows: SearchShowsResult[] = [
  {
    id: 'tvmaze-1',
    title: 'Swallowed Star',
    year: 2020,
    imageUrl: 'https://static.tvmaze.com/uploads/images/original_untouched/411/1028235.jpg',
    summary: 'In a world overrun by monsters, Luo Feng must fight to survive and become stronger.',
    network: 'Tencent Video',
    status: 'Running',
    genres: ['Action', 'Sci-Fi', 'Animation'],
    type: 'anime',
  },
  {
    id: 'tvmaze-2',
    title: 'Battle Through the Heavens',
    year: 2018,
    imageUrl: 'https://static.tvmaze.com/uploads/images/original_untouched/411/1028236.jpg',
    summary: 'Xiao Yan loses his talent and is cast out, but rises again with newfound power.',
    network: 'Tencent Video',
    status: 'Running',
    genres: ['Action', 'Fantasy', 'Animation'],
    type: 'anime',
  },
  {
    id: 'tvmaze-3',
    title: 'A Will Eternal',
    year: 2019,
    imageUrl: 'https://static.tvmaze.com/uploads/images/original_untouched/411/1028237.jpg',
    summary: 'Bai Xiaochun seeks immortality through unorthodox methods.',
    network: 'Bilibili',
    status: 'Ended',
    genres: ['Action', 'Comedy', 'Fantasy'],
    type: 'anime',
  },
  {
    id: 'tmdb-123',
    title: 'One Piece',
    year: 1999,
    imageUrl: 'https://static.tvmaze.com/uploads/images/original_untouched/284/711586.jpg',
    summary: 'Monkey D. Luffy sets out on a journey to find the legendary One Piece treasure.',
    network: 'Fuji TV',
    status: 'Running',
    genres: ['Action', 'Adventure', 'Comedy'],
    type: 'anime',
  },
  {
    id: 'tvmaze-4',
    title: 'Soul Land',
    year: 2018,
    imageUrl: '',
    summary: 'Tang San reincarnates into a world of spirit masters and seeks revenge.',
    network: 'Tencent Video',
    status: 'Running',
    genres: ['Action', 'Fantasy', 'Animation'],
    type: 'anime',
  },
  {
    id: 'anilist-1',
    title: 'Demon Slayer: Kimetsu no Yaiba',
    year: 2019,
    imageUrl: 'https://static.tvmaze.com/uploads/images/original_untouched/284/711586.jpg',
    summary: 'Tanjiro Kamado becomes a demon slayer after his family is slaughtered.',
    network: 'Crunchyroll',
    status: 'Running',
    genres: ['Action', 'Dark Fantasy', 'Historical'],
    type: 'anime',
  },
  {
    id: 'tvmaze-5',
    title: 'The First Order',
    year: 2022,
    imageUrl: '',
    summary: 'In a post-apocalyptic world, Ren Xiaosu fights to build his own army.',
    network: 'Tencent Video',
    status: 'Running',
    genres: ['Action', 'Sci-Fi', 'Post-Apocalyptic'],
    type: 'donghua',
  },
  {
    id: 'tmdb-456',
    title: 'Attack on Titan',
    year: 2013,
    imageUrl: 'https://static.tvmaze.com/uploads/images/original_untouched/284/711586.jpg',
    summary: 'Humanity fights for survival against giant humanoid Titans.',
    network: 'NHK',
    status: 'Ended',
    genres: ['Action', 'Drama', 'Fantasy'],
    type: 'anime',
  },
]

export const mockApiClient = {
  async searchShows(query: string): Promise<SearchShowsResult[]> {
    if (!query.trim()) {
      return mockShows.slice(0, 4)
    }

    try {
      // Try the real TVMaze API first
      const rsp = await fetch(`https://api.tvmaze.com/search/shows?q=${encodeURIComponent(query)}`)
      if (rsp.ok) {
        const data = await rsp.json()
        return data.slice(0, 10).map((item: {show: {id: number; name: string; premiered?: string; image?: {medium?: string}; summary?: string; network?: {name?: string}; status?: string; genres?: string[]; type?: string}}) => ({
          id: `tvmaze-${item.show.id}`,
          title: item.show.name,
          year: item.show.premiered ? parseInt(item.show.premiered.slice(0, 4)) : 0,
          imageUrl: item.show.image?.medium,
          summary: item.show.summary?.replace(/<[^>]*>/g, '') ?? '',
          network: item.show.network?.name ?? '',
          status: item.show.status ?? '',
          genres: item.show.genres ?? [],
          type: item.show.type ?? 'tv',
        }))
      }
    } catch {
      // Fallback to mock data if API fails
    }

    // Fallback: filter mock data
    const q = query.toLowerCase()
    return mockShows.filter(
      (s) =>
        s.title.toLowerCase().includes(q) ||
        s.genres?.some((g) => g.toLowerCase().includes(q)),
    ).slice(0, 10)
  },

  async getSchedule(): Promise<unknown[]> {
    await delay(300)
    return [
      {
        id: '1',
        title: 'Swallowed Star S1E193',
        showTitle: 'Swallowed Star',
        seasonNumber: 1,
        episodeNumber: 193,
        scheduledAt: new Date(Date.now() + 3600000 * 2).toISOString(),
        status: 'scheduled',
      },
      {
        id: '2',
        title: 'Battle Through the Heavens S1E215',
        showTitle: 'Battle Through the Heavens',
        seasonNumber: 1,
        episodeNumber: 215,
        scheduledAt: new Date(Date.now() + 3600000 * 24).toISOString(),
        status: 'scheduled',
      },
      {
        id: '3',
        title: 'One Piece S1E1100',
        showTitle: 'One Piece',
        seasonNumber: 1,
        episodeNumber: 1100,
        scheduledAt: new Date(Date.now() + 3600000 * 48).toISOString(),
        status: 'pending',
      },
      {
        id: '4',
        title: "Demon Slayer S3E11",
        showTitle: 'Demon Slayer',
        seasonNumber: 3,
        episodeNumber: 11,
        scheduledAt: new Date().toISOString(),
        status: 'posted',
      },
    ]
  },

  async getSettings(): Promise<Record<string, unknown>> {
    await delay(200)
    return {
      defaultPostLeadTimeMinutes: 60,
      maxPostsPerTick: 5,
      scheduleCheckIntervalMinutes: 15,
      schedulingEnabled: true,
      defaultTitleTemplate: '[Episode Discussion] {title} S{season}E{episode}',
      stickyCommentEnabled: false,
    }
  },

  async saveSettings(_settings: Record<string, unknown>): Promise<void> {
    await delay(300)
    console.log('Settings saved (mock):', _settings)
  },
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}
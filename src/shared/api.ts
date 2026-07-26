/** Generic error detail for all responses. */
export type ErrorRsp = {error: string; status: number}

/** Search shows request query parameter. */
export type SearchShowsReq = {q: string}

/** A single show result from the search endpoint. */
export type SearchShowsResult = {
  id: string
  title: string
  year: number
  imageUrl?: string
  summary?: string
  network?: string
  status?: string
  genres?: string[]
  type?: string
}

/** Search shows response. */
export type SearchShowsRsp = {success: true; data: SearchShowsResult[]} | ErrorRsp

/** Track a show request body. */
export type TrackShowReq = {
  show: SearchShowsResult
  subreddit: string
  postLeadTimeMinutes?: number
}

/** Track a show response. */
export type TrackShowRsp =
  | {success: true; id: string}
  | ErrorRsp

/** List tracked shows response. */
export type TrackedShowItem = {
  id: string
  showId: string
  title: string
  year: number
  imageUrl?: string
  network?: string
  isActive: boolean
}

export type ListTrackedShowsRsp =
  | {success: true; data: TrackedShowItem[]}
  | ErrorRsp

/** Untrack a show response. */
export type UntrackShowRsp = {success: true} | ErrorRsp

/** Upcoming schedule item. */
export type ScheduleItem = {
  id: string
  title: string
  showTitle: string
  seasonNumber: number
  episodeNumber: number
  scheduledAt: string
  status: string
}

/** Get schedule response. */
export type GetScheduleRsp =
  | {success: true; data: ScheduleItem[]}
  | ErrorRsp

/** Settings payload. */
export type AppSettingsPayload = {
  defaultPostLeadTimeMinutes: number
  maxPostsPerTick: number
  scheduleCheckIntervalMinutes: number
  schedulingEnabled: boolean
  defaultTitleTemplate: string
  stickyCommentEnabled: boolean
  postFlairText?: string
  postFlairTemplateId?: string
}

/** Get settings response. */
export type GetSettingsRsp =
  | {success: true; data: AppSettingsPayload}
  | ErrorRsp

/** Update settings request. */
export type UpdateSettingsReq = {
  subreddit: string
  settings: Partial<AppSettingsPayload>
}

/** Update settings response. */
export type UpdateSettingsRsp =
  | {success: true; data: AppSettingsPayload}
  | ErrorRsp

export type Endpoint = (typeof Endpoint)[keyof typeof Endpoint]
export const Endpoint = {
  SearchShows: 'api/v1/shows/search',
  TrackShow: 'api/v1/shows/track',
  ListTracked: 'api/v1/shows/tracked',
  UntrackShow: 'api/v1/shows/untrack',
  GetSchedule: 'api/v1/schedule',
  Settings: 'api/v1/settings',
  DevPanel: 'api/v1/dev',
  OnAppInstall: 'internal/on/app/install',
  OnMenuNewPost: 'internal/on/menu/new-post',
} as const

export const EndpointMethod = {
  [Endpoint.SearchShows]: 'GET',
  [Endpoint.TrackShow]: 'POST',
  [Endpoint.ListTracked]: 'GET',
  [Endpoint.UntrackShow]: 'POST',
  [Endpoint.GetSchedule]: 'GET',
  [Endpoint.Settings]: 'GET',
  [Endpoint.DevPanel]: 'GET',
  [Endpoint.OnAppInstall]: 'POST',
  [Endpoint.OnMenuNewPost]: 'POST',
} as const satisfies {[endpoint: string]: 'GET' | 'POST'}

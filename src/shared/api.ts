/** Generic error detail for all responses. */
export type ErrorRsp = {error: string; status: number}

/** The current counter state for this post. */
export type GetCounterRsp = {count: number}

/** Increment the post counter by a signed amount. */
export type IncCounterReq = {amount: number}
export type IncCounterRsp = {count: number}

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

export type Endpoint = (typeof Endpoint)[keyof typeof Endpoint]
export const Endpoint = {
  GetCounter: 'api/counter',
  IncCounter: 'api/counter/inc',
  SearchShows: 'api/v1/shows/search',
  OnAppInstall: 'internal/on/app/install',
  OnMenuNewPost: 'internal/on/menu/new-post',
} as const

export const EndpointMethod = {
  [Endpoint.GetCounter]: 'GET',
  [Endpoint.IncCounter]: 'POST',
  [Endpoint.SearchShows]: 'GET',
  [Endpoint.OnAppInstall]: 'POST',
  [Endpoint.OnMenuNewPost]: 'POST',
} as const satisfies {[endpoint: string]: 'GET' | 'POST'}

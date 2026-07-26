/**
 * Hook providing access to a singleton API client instance.
 * In the Vite dev environment, this can be replaced with a mock.
 */
import {ApiClient} from '../services/apiClient.ts'

let client: ApiClient | null = null
let injectMock: object | null = null

export function setMockApiClient(mock: object): void {
  injectMock = mock
  client = null
}

export function useApiClient(): ApiClient {
  if (!client) {
    client = injectMock
      ? (injectMock as unknown as ApiClient)
      : new ApiClient()
  }
  return client
}
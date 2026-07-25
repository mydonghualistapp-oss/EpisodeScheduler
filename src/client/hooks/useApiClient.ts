/**
 * Hook providing access to a singleton API client instance.
 */
import {ApiClient} from '../services/apiClient.ts'

let client: ApiClient | null = null

export function useApiClient(): ApiClient {
  if (!client) {
    client = new ApiClient()
  }
  return client
}
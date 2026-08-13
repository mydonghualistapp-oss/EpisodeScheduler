/**
 * Empty mock module for Devvit dependencies that aren't available in the browser.
 * This is used by Vite during browser-based development of the UI.
 */
export const redis = {
  get: async () => null,
  set: async () => {},
  del: async () => {},
  mGet: async () => [],
  hSet: async () => {},
  hGet: async () => undefined,
  hGetAll: async () => ({}),
  hKeys: async () => [],
  hDel: async () => {},
}

export const context = {postId: null, appSlug: 'episodescheduler'}
export const reddit = {
  submitCustomPost: async () => ({id: 'mock-post-id'}),
}

/**
 * Webview navigation helper.
 *
 * Devvit webviews run in sandboxed iframes without allow-popups, so
 * window.open / <a target="_blank"> are blocked. Devvit's built-in
 * emitEffect bridge sends an EFFECT_NAVIGATE_TO_URL message to the
 * native container, which handles the navigation directly.
 */
import {EffectType} from '@devvit/protos/json/devvit/ui/effects/v1alpha/effect.js'
import {emitEffect} from '@devvit/shared-types/client/emit-effect.js'

/**
 * Request the Reddit native container to navigate to a Reddit post.
 * @param postId - Reddit post ID (with or without 't3_' prefix)
 */
export function navigateToRedditPost(postId: string): void {
  const cleanId = postId.startsWith('t3_') ? postId.slice(3) : postId
  const url = `https://reddit.com/comments/${cleanId}`
  emitEffect({
    type: EffectType.EFFECT_NAVIGATE_TO_URL,
    navigateToUrl: {url},
  })
}
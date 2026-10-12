/**
 * Webhook notification service.
 * Sends notifications to external webhooks (Discord, Slack, etc.)
 * when significant events occur (post failures, show tracking, etc.).
 *
 * Webhook URLs are stored in AppSettings.webhookUrls as an array
 * of {url, events[], enabled} objects.
 */

import type {AppSettings} from '../../../shared/models/AppSettings.ts'

export interface WebhookConfig {
  /** The webhook URL (Discord, Slack, etc.). */
  url: string
  /** Which events trigger this webhook. */
  events: WebhookEvent[]
  /** Whether this webhook is enabled. */
  enabled: boolean
  /** Human-readable name for the webhook. */
  name?: string
}

export type WebhookEvent =
  | 'post_failed'
  | 'post_succeeded'
  | 'show_tracked'
  | 'show_untracked'
  | 'show_completed'
  | 'sync_completed'
  | 'reddit_outage'

/** Build a Discord-compatible embed payload. */
function buildDiscordEmbed(opts: {
  title: string
  description: string
  color: number
  fields?: {name: string; value: string; inline?: boolean}[]
}): string {
  return JSON.stringify({
    embeds: [
      {
        title: opts.title,
        description: opts.description,
        color: opts.color,
        fields: opts.fields,
        timestamp: new Date().toISOString(),
      },
    ],
  })
}

/** Send a webhook notification. Best-effort — never throws. */
export async function sendWebhook(
  url: string,
  payload: string,
): Promise<boolean> {
  try {
    const resp = await fetch(url, {
      method: 'POST',
      headers: {'Content-Type': 'application/json'},
      body: payload,
      signal: AbortSignal.timeout(10_000),
    })
    if (!resp.ok) {
      console.warn(`[webhook] Failed to send to ${url}: ${resp.status}`)
      return false
    }
    return true
  } catch (err) {
    console.warn(
      `[webhook] Error sending to ${url}:`,
      err instanceof Error ? err.message : String(err),
    )
    return false
  }
}

/**
 * Send a notification to all configured webhooks for a given event.
 */
export async function notifyWebhooks(
  settings: AppSettings | null,
  event: WebhookEvent,
  buildPayload: () => {
    title: string
    description: string
    color: number
    fields?: {name: string; value: string; inline?: boolean}[]
  },
): Promise<void> {
  const webhooks = (settings as any)?.webhookUrls as WebhookConfig[] | undefined
  if (!webhooks || webhooks.length === 0) return

  const matching = webhooks.filter(w => w.enabled && w.events.includes(event))
  if (matching.length === 0) return

  const payload = buildDiscordEmbed(buildPayload())
  await Promise.allSettled(matching.map(w => sendWebhook(w.url, payload)))
}

/**
 * Shared HTTP utilities for request parsing and response writing.
 *
 * - readJson: parse JSON request body with a size limit to prevent OOM
 * - writeJson: write a JSON response with proper headers
 * - generateRequestId: unique correlation ID for log tracing
 */
import type {IncomingMessage, ServerResponse} from 'node:http'
import type {PartialJsonValue} from '@devvit/web/shared'

/** Maximum allowed request body size in bytes (1 MB). */
const MAX_BODY_BYTES = 1_048_576

/**
 * Parse a JSON request body from an IncomingMessage.
 *
 * Enforces a body size limit to prevent OOM from oversized payloads.
 * Parses incrementally and aborts early if the limit is exceeded.
 */
export async function readJson<T>(reqMsg: IncomingMessage): Promise<T> {
  const chunks: Uint8Array[] = []
  let totalBytes = 0
  for await (const chunk of reqMsg) {
    const buf = chunk as Uint8Array
    totalBytes += buf.byteLength
    if (totalBytes > MAX_BODY_BYTES) {
      throw new Error(
        `Request body exceeds ${MAX_BODY_BYTES} byte limit (${totalBytes} bytes received)`,
      )
    }
    chunks.push(buf)
  }
  const raw = Buffer.concat(chunks).toString('utf-8')
  return JSON.parse(raw) as T
}

/**
 * Write a JSON response to an outgoing ServerResponse.
 */
export function writeJson<T extends PartialJsonValue>(
  status: number,
  json: Readonly<T>,
  rsp: ServerResponse,
): void {
  const body = JSON.stringify(json)
  const len = Buffer.byteLength(body)
  rsp.writeHead(status, {
    'Content-Length': len,
    'Content-Type': 'application/json',
  })
  rsp.end(body)
}

/**
 * Generate a short unique request ID for log correlation.
 * Format: timestamp-4hex (e.g. "m1k2s3-a7f2")
 */
export function generateRequestId(): string {
  const ts = Date.now().toString(36)
  const rand = Math.random().toString(36).slice(2, 6)
  return `${ts}-${rand}`
}

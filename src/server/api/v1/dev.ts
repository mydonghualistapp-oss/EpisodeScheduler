/**
 * API handler for the Developer Panel diagnostics endpoint.
 * Prefix: /api/v1/dev
 *
 * GET /api/v1/dev — Get current telemetry data
 */
import type {IncomingMessage, ServerResponse} from 'node:http'
import type {PartialJsonValue} from '@devvit/web/shared'
import {devTelemetry} from '../../services/telemetry/DevTelemetry.ts'

export async function handleDevPanel(
  _reqMsg: IncomingMessage,
  rspMsg: ServerResponse,
): Promise<void> {
  const data = devTelemetry.getData()
  const body = JSON.stringify(data)
  rspMsg.writeHead(200, {
    'Content-Length': Buffer.byteLength(body),
    'Content-Type': 'application/json',
  })
  rspMsg.end(body)
}
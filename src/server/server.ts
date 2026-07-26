import {once} from 'node:events'
import type {IncomingMessage, ServerResponse} from 'node:http'
import {context, reddit} from '@devvit/web/server'
import type {PartialJsonValue, TriggerResponse, UiResponse} from '@devvit/web/shared'
import {Endpoint, EndpointMethod, type ErrorRsp} from '../shared/api.ts'
import {handleSearchShows, handleTrackShow, handleListTracked, handleUntrackShow} from './api/v1/shows.ts'
import {handleGetSchedule} from './api/v1/schedule.ts'
import {handleGetSettings, handleUpdateSettings} from './api/v1/settings.ts'
import {handleDevPanel} from './api/v1/dev.ts'

type AnyRsp = UiResponse | TriggerResponse | ErrorRsp

export async function onReq(
  reqMsg: IncomingMessage,
  rspMsg: ServerResponse,
): Promise<void> {
  try {
    await route(reqMsg, rspMsg)
  } catch (err) {
    const msg = `server error; ${err instanceof Error ? err.stack : err}`
    console.error(msg)
    writeJson<ErrorRsp>(500, {error: msg, status: 500}, rspMsg)
  }
}

async function route(
  reqMsg: IncomingMessage,
  rspMsg: ServerResponse,
): Promise<void> {
  const endpoint = reqMsg.url?.slice(1) as Endpoint
  const method = EndpointMethod[endpoint]

  // Custom API endpoints that handle their own response writing
  if (endpoint === Endpoint.SearchShows) {
    await handleSearchShows(reqMsg, rspMsg)
    return
  }
  if (endpoint === Endpoint.TrackShow) {
    await handleTrackShow(reqMsg, rspMsg)
    return
  }
  if (endpoint === Endpoint.ListTracked) {
    await handleListTracked(reqMsg, rspMsg)
    return
  }
  if (endpoint === Endpoint.UntrackShow) {
    await handleUntrackShow(reqMsg, rspMsg)
    return
  }
  if (endpoint === Endpoint.GetSchedule) {
    await handleGetSchedule(reqMsg, rspMsg)
    return
  }
  if (endpoint === Endpoint.Settings) {
    // Route based on method: GET = fetch, POST = update
    if (method === 'GET') {
      await handleGetSettings(reqMsg, rspMsg)
    } else {
      await handleUpdateSettings(reqMsg, rspMsg)
    }
    return
  }
  if (endpoint === Endpoint.DevPanel) {
    await handleDevPanel(reqMsg, rspMsg)
    return
  }

  let rsp: AnyRsp
  if (method !== reqMsg.method) {
    rsp = {error: 'not found', status: 404}
  } else {
    switch (endpoint) {
      case Endpoint.OnMenuNewPost:
        rsp = await routeMenuNewPost()
        break
      case Endpoint.OnAppInstall:
        rsp = await routeAppInstall()
        break
      default:
        endpoint satisfies never
        rsp = {error: 'not found', status: 404}
        break
    }
  }

  writeJson<PartialJsonValue>('status' in rsp ? rsp.status : 200, rsp, rspMsg)
}

async function routeMenuNewPost(): Promise<UiResponse> {
  const post = await reddit.submitCustomPost({title: context.appSlug})
  return {
    showToast: {text: `Post ${post.id} created.`, appearance: 'success'},
    navigateTo: post.url,
  }
}

async function routeAppInstall(): Promise<TriggerResponse> {
  await reddit.submitCustomPost({title: context.appSlug})
  return {}
}

async function readJson<T>(reqMsg: IncomingMessage): Promise<T> {
  const chunks: Uint8Array[] = []
  reqMsg.on('data', chunk => chunks.push(chunk))
  await once(reqMsg, 'end')
  return JSON.parse(`${Buffer.concat(chunks)}`)
}

function writeJson<T extends PartialJsonValue>(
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
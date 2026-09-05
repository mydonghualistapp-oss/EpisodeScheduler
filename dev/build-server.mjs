/**
 * Builds the server bundle using esbuild's programmatic API.
 * Injects API credentials via `define` — no shell quoting issues.
 * Supports --watch=forever for devvit playtest's watch mode.
 *
 * Credential injection for local playtesting:
 *   - Reads .env file if env vars are not already set in the process
 *   - Injects via esbuild define so process.env works in the bundled code
 *   - Devvit runtime uses Global Settings & Secrets (settings.get())
 *     instead of these build-time defines
 */

import {existsSync, readFileSync} from 'node:fs'
import * as esbuild from 'esbuild'

function loadDotEnv() {
  const envPath = '.env'
  if (!existsSync(envPath)) return

  const content = readFileSync(envPath, 'utf-8')
  for (const line of content.split('\n')) {
    const trimmed = line.trim()
    if (!trimmed || trimmed.startsWith('#') || trimmed.startsWith('export '))
      continue
    const eqIdx = trimmed.indexOf('=')
    if (eqIdx === -1) continue
    const key = trimmed.slice(0, eqIdx).trim()
    const val = trimmed
      .slice(eqIdx + 1)
      .trim()
      .replace(/^["']|["']$/g, '')
    if (key && val && !process.env[key]) process.env[key] = val
  }
}

loadDotEnv()

// ── AnimeSchedule ────────────────────────────────────────────
const asToken = process.env.ANIMESCHEDULE_API_TOKEN
if (!asToken) {
  console.warn(
    '[build-server] ANIMESCHEDULE_API_TOKEN not set — AnimeSchedule unavailable.',
  )
} else {
  console.log(
    '[build-server] ANIMESCHEDULE_API_TOKEN loaded (' +
      asToken.length +
      ' chars)',
  )
}

// ── SIMKL ────────────────────────────────────────────────────
const simklClientId = process.env.SIMKL_CLIENT_ID
const simklApiToken = process.env.SIMKL_API_TOKEN
if (!simklClientId) {
  console.warn('[build-server] SIMKL_CLIENT_ID not set — SIMKL unavailable.')
} else {
  console.log(
    '[build-server] SIMKL_CLIENT_ID loaded (' +
      simklClientId.length +
      ' chars)',
  )
}
if (!simklApiToken) {
  console.warn(
    '[build-server] SIMKL_API_TOKEN not set — SIMKL API token unavailable (some endpoints may still work).',
  )
} else {
  console.log(
    '[build-server] SIMKL_API_TOKEN loaded (' +
      simklApiToken.length +
      ' chars)',
  )
}

// ── AniList (optional token — public API works without one) ──
const anilistToken = process.env.ANILIST_API_TOKEN
if (anilistToken) {
  console.log(
    '[build-server] ANILIST_API_TOKEN loaded (' +
      anilistToken.length +
      ' chars)',
  )
}

// ── TVDB (requires API key for artwork) ────────────────────
const tvdbApiKey = process.env.TVDB_API_KEY || process.env.THE_TVDB_API_KEY
if (tvdbApiKey) {
  console.log(
    '[build-server] TVDB_API_KEY loaded (' +
      tvdbApiKey.length +
      ' chars)',
  )
} else {
  console.warn(
    '[build-server] TVDB_API_KEY not set — TVDB provider unavailable.',
  )
}

const options = {
  bundle: true,
  logLevel: 'warning',
  sourcemap: 'linked',
  target: 'es2023',
  format: 'cjs',
  outdir: 'dist/server',
  platform: 'node',
  entryPoints: ['src/server/index.ts'],
  define: {
    'process.env.ANIMESCHEDULE_API_TOKEN': asToken
      ? `"${asToken}"`
      : 'undefined',
    'process.env.SIMKL_CLIENT_ID': simklClientId
      ? `"${simklClientId}"`
      : 'undefined',
    'process.env.SIMKL_API_TOKEN': simklApiToken
      ? `"${simklApiToken}"`
      : 'undefined',
    'process.env.ANILIST_API_TOKEN': anilistToken
      ? `"${anilistToken}"`
      : 'undefined',
    'process.env.TVDB_API_KEY': tvdbApiKey
      ? `"${tvdbApiKey}"`
      : 'undefined',
  },
}

async function main() {
  const isWatch = process.argv.includes('--watch=forever')
  if (isWatch) {
    const ctx = await esbuild.context(options)
    await ctx.watch()
    console.log('[build-server] Watching...')
  } else {
    await esbuild.build(options)
  }
}

main().catch(err => {
  console.error(err)
  process.exit(1)
})

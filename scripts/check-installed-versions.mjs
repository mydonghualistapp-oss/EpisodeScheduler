#!/usr/bin/env node
/**
 * Report which communities are running an outdated version of the app.
 *
 * Reddit does NOT auto-update installed communities when a new version is
 * approved — each subreddit stays on the version it was installed with until
 * someone moves it (Devvit FAQ: "Publishing a new version doesn't automatically
 * update every subreddit"). Run this after `npm run publish` to see which
 * communities still need the blue Update button.
 *
 * Usage:
 *   node scripts/check-installed-versions.mjs             # configured + discovered communities
 *   node scripts/check-installed-versions.mjs kdramas     # also check extra subreddits
 *
 * Sources of communities:
 *   - scripts/installed-communities.json — every subreddit where another mod
 *     installed the app (the Devvit API cannot discover these for you).
 *   - `devvit list installs` — installs made from this account, found
 *     automatically.
 *
 * Exit status: 0 when a report was produced (even if communities are behind),
 * 1 when the report could not be produced (not logged in, CLI failure).
 */
import {spawn} from 'node:child_process'
import {existsSync, readFileSync} from 'node:fs'
import {dirname, resolve as resolvePath} from 'node:path'
import {fileURLToPath} from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const repoRoot = resolvePath(here, '..')
const configPath = resolvePath(here, 'installed-communities.json')
const devvitEntry = resolvePath(repoRoot, 'node_modules/devvit/bin/devvit.js')
const APP_DIRECTORY_URL = 'https://developers.reddit.com/apps'
const CALL_TIMEOUT_MS = 180_000

const USAGE = `Usage: node scripts/check-installed-versions.mjs [subreddit ...]

Prints one row per community with the app version it has installed and whether
that version matches the latest published version.

Communities come from scripts/installed-communities.json plus any subreddit
given as an argument; installs made from this account are added automatically.`

/**
 * Run one Devvit CLI command and resolve with its stdout.
 *
 * The CLI's JS entry is launched directly with the current Node binary (no
 * shell, no npx overhead); npx is only a fallback for a broken install.
 */
function devvit(args) {
  return new Promise((done, fail) => {
    const isWindows = process.platform === 'win32'
    const useLocalEntry = existsSync(devvitEntry)
    const command = useLocalEntry
      ? process.execPath
      : isWindows
        ? 'npx.cmd'
        : 'npx'
    const argv = useLocalEntry ? [devvitEntry, ...args] : ['devvit', ...args]
    const child = spawn(command, argv, {
      cwd: repoRoot,
      // A wide table avoids oclif wrapping install cells when stdout is piped.
      env: {...process.env, COLUMNS: '240'},
      shell: !useLocalEntry && isWindows,
      stdio: ['ignore', 'pipe', 'pipe'],
    })

    let stdout = ''
    let stderr = ''
    let settled = false
    const timer = setTimeout(() => {
      if (settled) return
      settled = true
      child.kill()
      fail(
        new Error(
          `devvit ${args.join(' ')} timed out after ${CALL_TIMEOUT_MS / 1000}s`,
        ),
      )
    }, CALL_TIMEOUT_MS)

    child.stdout.setEncoding('utf8')
    child.stderr.setEncoding('utf8')
    child.stdout.on('data', chunk => {
      stdout += chunk
    })
    child.stderr.on('data', chunk => {
      stderr += chunk
    })
    child.on('error', err => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      fail(err)
    })
    child.on('close', code => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      if (code === 0) {
        done(stdout)
        return
      }
      const detail = `${stdout}${stderr}`.trim()
      fail(
        new Error(
          `devvit ${args.join(' ')} exited with code ${code}\n${detail}`,
        ),
      )
    })
  })
}

/** First line of an error message, for compact warnings. */
function reason(err) {
  return String(err instanceof Error ? err.message : err).split('\n')[0]
}

/** Compare two dotted versions segment by segment (missing segments = 0). */
function compareVersions(a, b) {
  const left = a.split('.').map(part => Number.parseInt(part, 10) || 0)
  const right = b.split('.').map(part => Number.parseInt(part, 10) || 0)
  const length = Math.max(left.length, right.length)
  for (let i = 0; i < length; i++) {
    const diff = (left[i] ?? 0) - (right[i] ?? 0)
    if (diff !== 0) return diff
  }
  return 0
}

/** "Episode Scheduler!" and "episode-scheduler" normalize to the same value. */
function normalizeName(name) {
  return name.toLowerCase().replace(/[^a-z0-9]/g, '')
}

/**
 * Read the latest published version, display name, and install count from
 * `devvit view <slug>`. Falls back to the faster version-only query when the
 * full view fails.
 */
async function readAppMetadata(slug) {
  try {
    const out = await devvit(['view', slug])
    return {
      version: /^Version:\s*(\S+)\s*$/m.exec(out)?.[1] ?? null,
      name: /^App name:\s*(.+?)\s*$/m.exec(out)?.[1] ?? null,
      installCount: Number(/^(\d+) installs,/m.exec(out)?.[1] ?? 0) || null,
    }
  } catch (err) {
    console.warn(`Warning: full app view failed (${reason(err)})`)
    const out = await devvit(['view', slug, 'version'])
    const version = out
      .split(/\r?\n/)
      .map(line => line.trim())
      .filter(line => /^\d+(\.\d+)+$/.test(line))
      .pop()
    return {version: version ?? null, name: null, installCount: null}
  }
}

/**
 * Parse `devvit list installs` (no argument) into app blocks.
 *
 * The table has two columns: the app name (only printed on the first row of
 * each block) and one "<subreddit> (v<version>)" entry per line. Splitting on
 * the header's column offset keeps app names containing spaces intact.
 */
function parseOwnInstalls(output) {
  const lines = output.split(/\r?\n/)
  const headerIndex = lines.findIndex(line =>
    line.includes('Installed Subreddits'),
  )
  if (headerIndex === -1) return []
  const columnStart = lines[headerIndex].indexOf('Installed Subreddits')

  const rows = []
  let currentApp = null
  // Skip the header line and its dashes.
  for (const line of lines.slice(headerIndex + 2)) {
    if (!line.trim()) {
      currentApp = null
      continue
    }
    const appCell = line.slice(0, columnStart).trim()
    if (appCell) currentApp = appCell
    const entry = /(\S+)\s+\(v([\d.]+)\)\s*$/.exec(line.slice(columnStart))
    if (currentApp && entry) {
      rows.push({app: currentApp, subreddit: entry[1], version: entry[2]})
    }
  }
  return rows
}

/** Parse `devvit list installs <subreddit>` rows into {app, version}. */
function parseSubredditInstalls(output) {
  const lines = output.split(/\r?\n/)
  const headerIndex = lines.findIndex(line =>
    line.includes('Apps Installed In Subreddit'),
  )
  const rows = []
  // Skip the header line and its dashes when present.
  for (const line of lines.slice(headerIndex === -1 ? 0 : headerIndex + 2)) {
    const entry = /^\s*(.+?)\s+\(v([\d.]+)\)\s*$/.exec(line)
    if (entry) rows.push({app: entry[1].trim(), version: entry[2]})
  }
  return rows
}

/** True when a table row refers to this app (by slug or display name). */
function isOurApp(rowName, slug, displayName) {
  const row = normalizeName(rowName)
  return row === normalizeName(slug) || row === normalizeName(displayName ?? '')
}

/** Communities listed in scripts/installed-communities.json (may be absent). */
function readConfigCommunities() {
  if (!existsSync(configPath)) return []
  const parsed = JSON.parse(readFileSync(configPath, 'utf8'))
  return Array.isArray(parsed.communities) ? parsed.communities : []
}

async function main() {
  const args = process.argv.slice(2)
  if (args.includes('-h') || args.includes('--help')) {
    console.log(USAGE)
    return 0
  }

  const devvitJson = JSON.parse(
    readFileSync(resolvePath(repoRoot, 'devvit.json'), 'utf8'),
  )
  const slug = devvitJson.name
  if (!slug) throw new Error('devvit.json is missing its "name" field')

  const targets = []
  const seen = new Set()
  const addTarget = name => {
    if (!/^[a-z0-9_-]+$/i.test(name)) {
      console.warn(`Warning: skipping invalid subreddit name "${name}"`)
      return
    }
    const key = name.toLowerCase()
    if (seen.has(key)) return
    seen.add(key)
    targets.push(name)
  }
  for (const name of readConfigCommunities()) addTarget(name)
  for (const name of args) addTarget(name)

  console.log(`Latest published version of ${slug}: reading...`)
  const meta = await readAppMetadata(slug)
  if (!meta.version) {
    throw new Error(
      'could not read a published version — has `npm run publish` succeeded?',
    )
  }

  // Installs made from this account carry both the subreddit and its version.
  let ownInstalls = []
  try {
    ownInstalls = parseOwnInstalls(await devvit(['list', 'installs']))
  } catch (err) {
    console.warn(`Warning: could not list your installs (${reason(err)})`)
  }
  const versionByCommunity = new Map()
  for (const install of ownInstalls) {
    if (!isOurApp(install.app, slug, meta.name)) continue
    addTarget(install.subreddit)
    versionByCommunity.set(install.subreddit.toLowerCase(), install.version)
  }

  // Communities installed by other mods are invisible to the bulk listing, so
  // ask about each one individually.
  const pending = targets.filter(
    name => !versionByCommunity.has(name.toLowerCase()),
  )
  if (pending.length > 0) {
    console.log(
      `Checking ${pending.length} communit${pending.length === 1 ? 'y' : 'ies'}: ${pending.join(', ')}...`,
    )
  }
  const checked = await Promise.all(
    pending.map(async name => {
      try {
        const rows = parseSubredditInstalls(
          await devvit(['list', 'installs', name.toLowerCase()]),
        )
        const ours = rows.find(row => isOurApp(row.app, slug, meta.name))
        return {name, version: ours?.version ?? null}
      } catch (err) {
        console.warn(`Warning: r/${name}: ${reason(err)}`)
        return {name, version: null}
      }
    }),
  )
  for (const entry of checked) {
    versionByCommunity.set(entry.name.toLowerCase(), entry.version)
  }

  const report = targets.map(name => {
    const version = versionByCommunity.get(name.toLowerCase()) ?? null
    let status
    if (version === null) {
      status = 'no data'
    } else {
      const diff = compareVersions(version, meta.version)
      status =
        diff === 0
          ? 'up to date'
          : diff < 0
            ? 'OUTDATED'
            : 'ahead (local build)'
    }
    return {name, version, status, outdated: status === 'OUTDATED'}
  })

  const nameWidth = Math.max(
    'COMMUNITY'.length,
    ...report.map(r => r.name.length),
  )
  const versionWidth = Math.max(
    'INSTALLED'.length,
    ...report.map(r => (r.version ?? '-').length),
  )
  const heading = `${meta.name ?? slug} — installed version report`
  console.log(`\n${heading}`)
  console.log(`Latest published version: ${meta.version}`)
  if (meta.installCount !== null) {
    console.log(`Reddit reports ${meta.installCount} installs in total`)
  }
  console.log('')
  console.log(
    `${'COMMUNITY'.padEnd(nameWidth)}  ${'INSTALLED'.padEnd(versionWidth)}  STATUS`,
  )
  console.log(
    `${'-'.repeat(nameWidth)}  ${'-'.repeat(versionWidth)}  ----------------------`,
  )
  for (const row of report) {
    console.log(
      `${row.name.padEnd(nameWidth)}  ${(row.version ?? '-').padEnd(versionWidth)}  ${row.status}`,
    )
  }

  const byStatus = status => report.filter(row => row.status === status)
  const upToDate = byStatus('up to date').length
  const ahead = byStatus('ahead (local build)').length
  const outdated = report.filter(row => row.outdated)
  const noData = byStatus('no data').length
  console.log(
    `\nSummary: ${upToDate} up to date, ${ahead} ahead of the latest publish, ${outdated.length} outdated, ${noData} with no data`,
  )

  if (outdated.length > 0) {
    console.log(
      `\nOutdated communities keep the old version until they are updated. Either`,
    )
    console.log(`use the Update button in the App Directory, or run:\n`)
    for (const row of outdated) {
      console.log(`  npx devvit install r/${row.name} ${slug}@${meta.version}`)
    }
  }
  if (noData > 0) {
    console.log(
      `\n${noData} communit${noData === 1 ? 'y has' : 'ies have'} no data: the app may not be installed there, or the`,
    )
    console.log(
      'listing is not visible to this account. Check every install in the',
    )
    console.log(`App Directory: ${APP_DIRECTORY_URL}`)
  }
  const visible = report.length - noData
  if (meta.installCount !== null && meta.installCount > visible) {
    console.log(
      `\nReddit reports ${meta.installCount} installs but only ${visible} are visible from`,
    )
    console.log(
      'this account — update the rest from the App Directory (Installed in',
    )
    console.log('communities).')
  }

  return 0
}

try {
  process.exitCode = await main()
} catch (err) {
  console.error(`check-installed-versions failed: ${reason(err)}`)
  process.exitCode = 1
}

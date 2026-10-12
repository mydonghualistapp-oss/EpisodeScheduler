#!/usr/bin/env node
/**
 * Split pages/index.ts into separate files.
 * Each `export class XxxPage` becomes its own file.
 */
import {readFileSync, writeFileSync} from 'node:fs'
import {dirname, resolve} from 'node:path'
import {fileURLToPath} from 'node:url'

const __dirname = dirname(fileURLToPath(import.meta.url))
const src = resolve(__dirname, '../src/client/pages/index.ts')
const content = readFileSync(src, 'utf-8')
const lines = content.split('\n')

// Find class boundaries
const classes = []
for (let i = 0; i < lines.length; i++) {
  const m = lines[i].match(/^export class (\w+)/)
  if (m) {
    classes.push({name: m[1], startLine: i})
  }
}
// Set end lines
for (let j = 0; j < classes.length; j++) {
  classes[j].endLine =
    j + 1 < classes.length ? classes[j + 1].startLine - 1 : lines.length - 1
}

console.log(`Found ${classes.length} classes:`)
for (const c of classes) {
  console.log(
    `  ${c.name}: lines ${c.startLine + 1}-${c.endLine + 1} (${c.endLine - c.startLine + 1} lines)`,
  )
}

// Common imports used across pages
const sharedImports = `import {confirmDialog, showAppToast} from '../components/ConfirmDialog.ts'
import {useApiClient} from '../hooks/useApiClient.ts'
import type {ApiClient} from '../services/apiClient.ts'`

// Map class name -> needed imports (determined by scanning usage)
const classImports = {
  DashboardPage: [
    sharedImports,
    `import {ShowSearch} from '../components/ShowSearch.ts'`,
    `import {EpisodeDashboard} from '../components/EpisodeDashboard.ts'`,
    `import {ShowDetailPage} from './ShowDetailPage.ts'`,
  ],
  ShowDetailPage: [
    sharedImports,
    `import type {SearchShowsResult} from '../../shared/api.ts'`,
    `import {TEST_SUBREDDIT} from '../../shared/api.ts'`,
    `import {detectSeasonFromTitle} from '../../shared/utils/seasonDetection.ts'`,
    `import {EditPostDialog, renderRedditMarkdown} from '../components/EditPostDialog.ts'`,
    `import {openEpisodeActionsSheet} from '../components/EpisodeActionsSheet.ts'`,
    `import {Icons} from '../components/Icons.ts'`,
    `import type {TrackConfig} from '../components/TrackConfigDialog.ts'`,
    `import {TrackConfigDialog} from '../components/TrackConfigDialog.ts'`,
    `import {navigateToRedditPost, navigateToUrl} from '../utils/navigation.ts'`,
  ],
  CountdownPage: [
    `import {useApiClient} from '../hooks/useApiClient.ts'`,
    `import {navigateToRedditPost, navigateToUrl} from '../utils/navigation.ts'`,
  ],
  SearchPage: [
    sharedImports,
    `import {TEST_SUBREDDIT} from '../../shared/api.ts'`,
    `import {detectSeasonFromTitle} from '../../shared/utils/seasonDetection.ts'`,
    `import {TrackConfigDialog} from '../components/TrackConfigDialog.ts'`,
  ],
  PostSettingsPage: [
    `import {useApiClient} from '../hooks/useApiClient.ts'`,
    `import {TimezoneSelectorUtils} from '../utils/TimezoneSelectorUtils.ts'`,
  ],
  PostsPage: [sharedImports],
  TemplatesPage: [`import {useApiClient} from '../hooks/useApiClient.ts'`],
  GeneralSettingsPage: [
    `import {useApiClient} from '../hooks/useApiClient.ts'`,
  ],
  LogsPage: [`import {useApiClient} from '../hooks/useApiClient.ts'`],
}

// Extract and write each class to its own file
for (const cls of classes) {
  const classBody = lines
    .slice(cls.startLine, cls.endLine + 1)
    .join('\n')
    .trim()
  const imports = (classImports[cls.name] || [sharedImports]).join('\n')
  const fileContent = `${imports}\n\n${classBody}\n`

  const filePath = resolve(dirname(src), `${cls.name}.ts`)
  writeFileSync(filePath, fileContent)
  console.log(`Wrote ${cls.name}.ts (${cls.endLine - cls.startLine + 1} lines)`)
}

// Write barrel file
const barrelLines = [
  `/** Barrel re-export of all page components. */`,
  ...classes.map(c => `export {${c.name}} from './${c.name}.ts'`),
  '',
]
writeFileSync(src, barrelLines.join('\n'))
console.log(`\nWrote index.ts as barrel file (${barrelLines.length} lines)`)

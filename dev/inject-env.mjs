/**
 * Reads .env and prints esbuild --define flags for ANIMESCHEDULE_API_TOKEN.
 * This runs on YOUR machine during build, injecting the value into the bundle.
 * The token never leaves the build output as a plaintext source string.
 */
import {existsSync, readFileSync} from 'node:fs'

if (!process.env.ANIMESCHEDULE_API_TOKEN) {
  const envPath = '.env'
  if (existsSync(envPath)) {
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
      if (key && val) process.env[key] = val
    }
  }
}

const token = process.env.ANIMESCHEDULE_API_TOKEN
if (token) {
  console.log(`--define:process.env.ANIMESCHEDULE_API_TOKEN="${token}"`)
} else {
  // If there's no token, still output a valid define so esbuild doesn't error
  console.log('--define:process.env.ANIMESCHEDULE_API_TOKEN=undefined')
}

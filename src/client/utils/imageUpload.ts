/**
 * File-picker → base64 data URL conversion for the picture fields
 * (Edit Post dialog, per-show "Extra picture in every thread").
 *
 * The webview POSTs the data URL to the app server, which passes it to
 * Devvit's Media Upload API (`media.upload` accepts data URLs directly —
 * developers.reddit.com/docs/capabilities/server/media-uploads).
 *
 * The webview→server endpoint payload cap is 4 MB and base64 inflates ~33%,
 * so anything above ~3.5M chars is re-encoded: canvas downscale to at most
 * 1280px on the longest side, JPEG q0.85. GIFs are never re-encoded (the
 * canvas would strip the animation) — oversized GIFs are rejected instead.
 *
 * Images are decoded with `createImageBitmap` rather than an <img src=blob:>
 * element: the webview CSP only allows img-src from self/Devvit/Reddit CDN,
 * which would block blob: previews from loading.
 */

/** 4 MB endpoint cap minus headroom for the JSON envelope (base64 +33%). */
const MAX_DATA_URL_CHARS = 3_500_000

/** Matches the Devvit Forms image-field limit (20 MB). */
const MAX_FILE_BYTES = 20 * 1024 * 1024

/** Longest edge after re-encoding oversized stills. */
const DOWNSCALE_LONGEST_SIDE = 1280

/**
 * Read an image file as a base64 data URL, shrinking it first when the
 * payload would exceed the endpoint limit.
 *
 * @throws {Error} with a moderator-facing message for non-images, oversized
 *                 files, or decode failures.
 */
export async function fileToDataUrl(file: File): Promise<string> {
  if (!file.type.startsWith('image/')) {
    throw new Error('Please choose an image file (JPEG, PNG, WEBP or GIF).')
  }
  if (file.size > MAX_FILE_BYTES) {
    throw new Error('That file is over 20 MB — please pick a smaller image.')
  }

  const raw = await readAsDataURL(file)
  if (raw.length <= MAX_DATA_URL_CHARS) return raw

  // Re-encoding would strip GIF animation — reject instead of corrupting it.
  if (file.type === 'image/gif') {
    throw new Error(
      'This GIF is too large to upload directly — please pick a smaller GIF or a still image.',
    )
  }

  const shrunk = await downscaleToDataUrl(file)
  if (shrunk.length > MAX_DATA_URL_CHARS) {
    throw new Error(
      'The image is still too large after compression — please pick a smaller image.',
    )
  }
  return shrunk
}

function readAsDataURL(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result ?? ''))
    reader.onerror = () =>
      reject(new Error('Could not read the selected file.'))
    reader.readAsDataURL(file)
  })
}

async function downscaleToDataUrl(file: File): Promise<string> {
  const bitmap = await createImageBitmap(file).catch(() => {
    throw new Error(
      'Could not decode the selected image — it may be corrupted.',
    )
  })
  try {
    const scale = Math.min(
      1,
      DOWNSCALE_LONGEST_SIDE / Math.max(bitmap.width, bitmap.height),
    )
    const width = Math.max(1, Math.round(bitmap.width * scale))
    const height = Math.max(1, Math.round(bitmap.height * scale))
    const canvas = document.createElement('canvas')
    canvas.width = width
    canvas.height = height
    const ctx = canvas.getContext('2d')
    if (!ctx) {
      throw new Error('Image compression is not supported in this browser.')
    }
    // JPEG has no alpha channel — composite onto white so transparent PNGs
    // don't come out on a black background.
    ctx.fillStyle = '#ffffff'
    ctx.fillRect(0, 0, width, height)
    ctx.drawImage(bitmap, 0, 0, width, height)
    return canvas.toDataURL('image/jpeg', 0.85)
  } finally {
    bitmap.close()
  }
}

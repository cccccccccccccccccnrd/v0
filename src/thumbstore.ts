// User request 2026-12-08 ("largest per video on the server, go ahead"): keep a copy of every archived video's thumbnail,
// in the largest size YouTube still serves, because thumbnails disappear with their videos. A slow background job, newest
// finds first; files under DATA_DIR/thumbnails/<first two characters of the id>/<id>.<type>, one table row per video.
// 2026-12-11: for some videos YouTube serves the uploader's original PNG (or WebP) under the .jpg name. Those were refused
// as "not a JPEG" and, after three tries, recorded as having no thumbnail (1,916 videos); they are now kept as .png/.webp,
// and every video recorded without a thumbnail is tried once more.
import { mkdir, rename, statfs, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { log, VIDEO_ID, type Config } from './config.ts'
import { retryDelay } from './network.ts'
import type { Store } from './store.ts'

/** Largest first. maxresdefault (1280×720) exists for about 57 % of archived videos, sddefault (640×480) for about 78 %. */
export const SIZES = ['maxresdefault', 'sddefault', 'hqdefault', 'mqdefault', 'default'] as const
const MAX_IMAGE = 8 * 1024 * 1024

export class NotAThumbnail extends Error {}
export class ThumbHttpError extends Error { status: number; constructor(status: number) { super(`thumbnail HTTP ${status}`); this.status = status } }

export type ImageType = 'jpg' | 'png' | 'webp' | 'gif'
export const thumbFile = (dir: string, id: string, type: ImageType = 'jpg') => join(dir, id.slice(0, 2), `${id}.${type}`)
/** The image format from its first bytes, or null when it is none of the formats YouTube serves thumbnails in. */
export function imageType(b: Uint8Array): ImageType | null {
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'jpg'
  if (b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) return 'png'
  if (String.fromCharCode(...b.subarray(0, 4)) === 'RIFF' && String.fromCharCode(...b.subarray(8, 12)) === 'WEBP') return 'webp'
  if (String.fromCharCode(...b.subarray(0, 4)) === 'GIF8') return 'gif'
  return null
}

/** The largest thumbnail that exists, or null when none does (video deleted or private). Throws on anything worth retrying. */
export async function fetchLargest(id: string, deps: { fetch: typeof fetch }, pace: () => Promise<void>, timeout = 20_000) {
  if (!VIDEO_ID.test(id)) return null
  for (const size of SIZES) {
    await pace()
    const response = await deps.fetch(`https://i.ytimg.com/vi/${id}/${size}.jpg`, { signal: AbortSignal.timeout(timeout), redirect: 'error' })
    if (response.status === 404 || response.status === 410) { await response.body?.cancel(); continue }
    if (!response.ok) { await response.body?.cancel(); throw new ThumbHttpError(response.status) }
    const image = new Uint8Array(await response.arrayBuffer())
    const type = image.length < 100 || image.length > MAX_IMAGE ? null : imageType(image)
    if (!type) throw new NotAThumbnail(`thumbnail ${size} is not an image (${image.length} bytes)`)
    return { size, image, type }
  }
  return null
}

export interface ThumbStoreDeps { fetch: typeof fetch; freeBytes: (dir: string) => Promise<number> }
const freeBytes = async (dir: string) => { const s = await statfs(dir); return s.bavail * s.bsize }

export async function runThumbStore(store: Store, cfg: Pick<Config, 'thumbStoreInterval' | 'thumbStoreMinFreeGb' | 'timeout' | 'dataDir'>,
  signal: AbortSignal, deps: ThumbStoreDeps = { fetch, freeBytes }) {
  if (!cfg.thumbStoreInterval) return
  const dir = join(cfg.dataDir, 'thumbnails'), floor = cfg.thumbStoreMinFreeGb * 2 ** 30
  const wait = (ms: number) => sleep(ms, undefined, { signal }).catch(() => {})
  const pace = () => wait(cfg.thumbStoreInterval)
  await mkdir(dir, { recursive: true })
  if (!store.meta('thumb_files_retry_png')) {
    log('thumb_store_retry_empty', { videos: store.clearEmptyThumbFiles() })
    store.setMeta('thumb_files_retry_png', String(Date.now()))
  }
  log('thumb_store_start', { dir, pending: store.thumbFilesPendingCount() })
  let failures = 0, badReplies = 0, done = 0, full = false
  while (!signal.aborted) {
    // Stop well before the disk fills: wait an hour while free space is under the floor.
    const free = await deps.freeBytes(dir)
    if (free < floor) {
      if (!full) log('thumb_store_disk_floor', { freeGb: +(free / 2 ** 30).toFixed(1), floorGb: cfg.thumbStoreMinFreeGb })
      full = true; await wait(3_600_000); continue
    }
    full = false
    const ids = store.thumbFilesPending(50)
    if (!ids.length) { await wait(600_000); continue }
    for (const id of ids) {
      if (signal.aborted) return
      const paused = Number(store.meta('pause_until') || 0) - Date.now()
      if (paused > 0) { await wait(Math.min(paused, 60_000)); break }
      try {
        const got = await fetchLargest(id, deps, pace, cfg.timeout)
        if (signal.aborted) return
        if (got) {
          const file = thumbFile(dir, id, got.type)
          await mkdir(join(dir, id.slice(0, 2)), { recursive: true })
          await writeFile(file + '.part', got.image)
          await rename(file + '.part', file)
        }
        store.saveThumbFile(id, got?.size ?? '', got?.image.length ?? 0, got?.type)
        store.metric(got ? 'thumb_files_saved' : 'thumb_files_missing')
        failures = badReplies = 0
        if (++done % 1000 === 0) log('thumb_store_progress', { done, pending: store.thumbFilesPendingCount() })
      } catch (error) {
        if (signal.aborted) return
        store.metric('thumb_files_failed')
        // A block or rate limit on the image host stops only this job, for an hour; the crawler does not use that host.
        const blocked = error instanceof ThumbHttpError && [403, 429].includes(error.status)
        log('thumb_store_failed', { id, error: String(error).slice(0, 200), failures, blocked })
        if (blocked) { await wait(3_600_000); break }
        // A video whose image keeps answering with a server error or a non-JPEG is recorded as having no thumbnail after
        // three tries, so it cannot hold up the rest. Network errors only back off (the batch restarts at the same video).
        if ((error instanceof ThumbHttpError || error instanceof NotAThumbnail) && ++badReplies >= 3) {
          store.saveThumbFile(id, '', 0); store.metric('thumb_files_skipped'); badReplies = 0; continue
        }
        await wait(retryDelay(failures++))
        break
      }
    }
  }
}

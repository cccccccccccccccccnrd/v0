// User request 2026-12-08: store the largest thumbnail of every archived video on the server.
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, existsSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { openStore } from '../src/store.ts'
import { fetchLargest, runThumbStore, thumbFile, SIZES } from '../src/thumbstore.ts'
import { cfg, id, video, NOW } from './helpers.ts'

const jpeg = (n: number) => { const b = new Uint8Array(n).fill(7); b[0] = 0xff; b[1] = 0xd8; return b }
const noPace = async () => {}
// Serves the given sizes for every video; everything else is 404.
const host = (sizes: Record<string, number>, seen: string[] = []) => (async (url: string) => {
  seen.push(url)
  const size = url.split('/').pop()!.replace('.jpg', '')
  return sizes[size] ? new Response(jpeg(sizes[size]), { status: 200 }) : new Response(null, { status: 404 })
}) as unknown as typeof fetch

test('the largest existing size wins, smaller ones are tried in order, none when all are missing', async () => {
  assert.deepEqual(SIZES, ['maxresdefault', 'sddefault', 'hqdefault', 'mqdefault', 'default'])
  const seen: string[] = []
  const got = await fetchLargest(id(1), { fetch: host({ hqdefault: 300, default: 120 }, seen) }, noPace)
  assert.equal(got?.size, 'hqdefault'); assert.equal(got?.image.length, 300)
  assert.deepEqual(seen.map((u) => u.split('/').pop()), ['maxresdefault.jpg', 'sddefault.jpg', 'hqdefault.jpg'])
  assert.equal((await fetchLargest(id(1), { fetch: host({ maxresdefault: 900 }) }, noPace))?.size, 'maxresdefault')
  assert.equal(await fetchLargest(id(1), { fetch: host({}) }, noPace), null)
  assert.equal(await fetchLargest('not an id', { fetch: host({ default: 200 }) }, noPace), null)
  await assert.rejects(fetchLargest(id(1), { fetch: (async () => new Response(null, { status: 429 })) as unknown as typeof fetch }, noPace), /429/)
  await assert.rejects(fetchLargest(id(1), { fetch: (async () => new Response('<html>', { status: 200 })) as unknown as typeof fetch }, noPace), /not a JPEG/)
})

test('the job stores files newest first, records each video once, and waits under the disk floor', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'yt0-thumbs-'))
  try {
    const store = openStore(':memory:', cfg)
    store.save(video(1), '', NOW); store.save(video(2), '', NOW + 1); store.save(video(3), '', NOW + 2)
    assert.deepEqual(store.thumbFilesPending(), [id(3), id(2), id(1)])
    // Video 2 has no thumbnail at all any more.
    const sizes = (url: string) => url.includes(id(2)) ? {} : url.includes(id(3)) ? { sddefault: 500 } : { maxresdefault: 800 }
    const controller = new AbortController()
    const fetcher = (async (url: string) => {
      const s = sizes(url) as Record<string, number>, name = url.split('/').pop()!.replace('.jpg', '')
      return s[name] ? new Response(jpeg(s[name]), { status: 200 }) : new Response(null, { status: 404 })
    }) as unknown as typeof fetch
    let checks = 0
    const freeBytes = async () => { if (++checks > 1) controller.abort(); return 100 * 2 ** 30 }
    await runThumbStore(store, { ...cfg, dataDir: dir, thumbStoreInterval: 1, thumbStoreMinFreeGb: 15 }, controller.signal, { fetch: fetcher, freeBytes })
    const root = join(dir, 'thumbnails')
    assert.equal(readFileSync(thumbFile(root, id(3))).length, 500)
    assert.equal(readFileSync(thumbFile(root, id(1))).length, 800)
    assert.equal(existsSync(thumbFile(root, id(2))), false)
    assert.equal(thumbFile(root, id(1)), join(root, id(1).slice(0, 2), id(1) + '.jpg'))
    assert.deepEqual(store.thumbFilesPending(), [])
    assert.deepEqual(store.thumbFileStats().map((r) => [r.size, r.videos, r.bytes]), [['maxresdefault', 1, 800], ['sddefault', 1, 500], ['', 1, 0]])

    // Under the floor nothing is fetched.
    store.save(video(4), '', NOW + 3)
    const low = new AbortController(); let asked = 0
    const lowFetch = (async () => { asked++; return new Response(null, { status: 404 }) }) as unknown as typeof fetch
    await runThumbStore(store, { ...cfg, dataDir: dir, thumbStoreInterval: 1, thumbStoreMinFreeGb: 15 }, low.signal,
      { fetch: lowFetch, freeBytes: async () => { low.abort(); return 14 * 2 ** 30 } })
    assert.equal(asked, 0)
    assert.deepEqual(store.thumbFilesPending(), [id(4)])
    store.close()
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

test('off with THUMB_STORE_INTERVAL_MS=0; defaults 5 a second and a 15 GB floor', async () => {
  assert.equal(cfg.thumbStoreInterval, 200)
  assert.equal(cfg.thumbStoreMinFreeGb, 15)
  let asked = 0
  const store = openStore(':memory:', cfg)
  await runThumbStore(store, { ...cfg, thumbStoreInterval: 0 }, new AbortController().signal,
    { fetch: (async () => { asked++; return new Response(null) }) as unknown as typeof fetch, freeBytes: async () => 0 })
  assert.equal(asked, 0)
  store.close()
})

// Run separately from the dashboard/collector: neither ONNX nor the index
// belongs in the web server's memory budget or on its event loop.
// CPU setup: npm ci --prefix visual --ignore-scripts
// node visual/serve.mjs MODEL_DIR GRID.siglip 3671
// Set VISUAL_SEARCH_PORT=3671 on the app to enable the same-origin proxy.
// MODEL_DIR holds the paired tokenizer.json and text_model_int8.onnx; neither
// these assets nor the index should be served as static files.
import { readFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { readPhrase } from '../src/visual-query.ts'
import { textEncoder } from './encoder.mjs'
import { searchIndex } from './index.mjs'

// Cosine is not a probability. These conservative cutoffs trim the distant
// tail of this specific Base/16-256 export, not a guarantee of relevance.
export function closeMatches(hits) {
  if (!hits.length || hits[0].score < 0.12) return []
  const floor = Math.max(0.11, hits[0].score - 0.04)
  return hits.filter(hit => hit.score >= floor)
}

export function visualServer(encode, nearest) {
  const cache = new Map(), pending = new Map()
  let tail = Promise.resolve()
  const server = createServer(async (req, res) => {
    function send(code, value) {
      res.writeHead(code, { 'content-type': 'application/json', 'cache-control': 'no-store' })
      res.end(JSON.stringify(value))
    }
    try {
      if (req.method !== 'POST' || req.url !== '/search') return send(404, {})
      const phrase = await readPhrase(req)
      if (!phrase) return send(400, {})
      if (cache.has(phrase)) return send(200, cache.get(phrase))
      // Single inference lane, coalesced identical requests and bounded backlog.
      if (!pending.has(phrase)) {
        if (pending.size >= 4) return send(429, {})
        const work = tail.then(async () => {
          const hits = closeMatches(nearest(await encode(phrase)))
          if (cache.size >= 64) cache.delete(cache.keys().next().value)
          cache.set(phrase, hits)
          return hits
        }).finally(() => pending.delete(phrase))
        pending.set(phrase, work)
        tail = work.catch(() => {})
      }
      send(200, await pending.get(phrase))
    } catch { send(503, {}) }
  })
  server.requestTimeout = 10_000
  return server
}

if (import.meta.main) {
  const [models, index, port = '3671'] = process.argv.slice(2)
  if (!index) throw Error('Expected model directory, grid index and optional port')
  const nearest = searchIndex(readFileSync(index))
  const encode = await textEncoder(models)
  visualServer(encode, nearest).listen(Number(port), '127.0.0.1', () => console.log('Visual search ready on loopback port', port))
}

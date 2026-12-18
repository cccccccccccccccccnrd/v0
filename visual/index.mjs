// Offline: node visual/index.mjs GRID.json.gz IMAGE_IDS.json IMAGE.f32 NEW_INDEX
// The grid and nightly vector cache have different orders. Always join by ID.
import { readFileSync, writeFileSync } from 'node:fs'
import { gunzipSync } from 'node:zlib'

const dim = 768, idBytes = 11, magic = 'SIG2B256'
const validId = id => typeof id === 'string' && /^[\w-]{11}$/.test(id)

export function pack(ids, sourceIds, floats) {
  if (!ids.length || floats.length !== sourceIds.length * dim) throw Error('Invalid vector dimensions')
  const rows = new Map(sourceIds.map((id, i) => [id, i]))
  if (rows.size !== sourceIds.length || new Set(ids).size !== ids.length) throw Error('Duplicate video ID')
  const start = magic.length + ids.length * idBytes
  const bytes = Buffer.alloc(start + ids.length * dim)
  bytes.write(magic)
  const vectors = new Int8Array(bytes.buffer, bytes.byteOffset + start, ids.length * dim)
  for (let i = 0; i < ids.length; i++) {
    const id = ids[i], row = rows.get(id)
    if (!validId(id) || row === undefined) throw Error('Missing or invalid grid ID at cell ' + i)
    bytes.write(id, magic.length + i * idBytes, idBytes, 'ascii')
    // Per-row symmetric quantization. Cosine cancels the scale factor.
    const offset = row * dim
    let peak = 0
    for (let j = 0; j < dim; j++) peak = Math.max(peak, Math.abs(floats[offset + j]))
    if (!Number.isFinite(peak) || !peak) throw Error('Invalid vector at cell ' + i)
    for (let j = 0; j < dim; j++) vectors[i * dim + j] = Math.round(floats[offset + j] * 127 / peak)
  }
  return bytes
}

export function searchIndex(bytes) {
  const count = (bytes.length - magic.length) / (dim + idBytes)
  if (bytes.toString('ascii', 0, magic.length) !== magic || !Number.isInteger(count) || count < 1) throw Error('Invalid SigLIP index')
  const start = magic.length + count * idBytes
  const vectors = new Int8Array(bytes.buffer, bytes.byteOffset + start, count * dim)
  const inv = new Float32Array(count)
  const idAt = i => bytes.toString('ascii', magic.length + i * idBytes, magic.length + (i + 1) * idBytes)
  for (let i = 0; i < count; i++) {
    let square = 0
    for (let j = i * dim; j < (i + 1) * dim; j++) square += vectors[j] * vectors[j]
    if (!square || !validId(idAt(i))) throw Error('Invalid index row')
    inv[i] = 1 / Math.sqrt(square)
  }
  return function nearest(query, limit = 160) {
    const norm = Math.hypot(...query)
    if (query.length !== dim || !norm || !Number.isFinite(norm)) throw Error('Invalid text embedding')
    const best = []
    let cutoff = -Infinity
    for (let i = 0; i < count; i++) {
      let dot = 0
      const offset = i * dim
      for (let j = 0; j < dim; j++) dot += vectors[offset + j] * query[j]
      const score = dot * inv[i] / norm
      if (score <= cutoff) continue
      let k = best.length
      while (k && score > best[k - 1].score) k--
      best.splice(k, 0, { id: idAt(i), score })
      if (best.length > limit) best.pop()
      if (best.length === limit) cutoff = best[limit - 1].score
    }
    return best
  }
}

if (import.meta.main) {
  const [grid, ids, vectors, output] = process.argv.slice(2)
  if (!output) throw Error('Expected grid, image IDs, image vectors and new output path')
  const { ids: cells } = JSON.parse(gunzipSync(readFileSync(grid)))
  const data = readFileSync(vectors)
  if (data.length % 4) throw Error('Truncated float file')
  const bytes = pack(cells, JSON.parse(readFileSync(ids)), new Float32Array(data.buffer, data.byteOffset, data.length / 4))
  writeFileSync(output, bytes, { flag: 'wx', mode: 0o600 })
  console.log(cells.length, 'thumbnails,', bytes.length, 'bytes')
}

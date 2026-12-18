// Camera coordinates are in cells. A level z has z image pixels per cell.
// Tile levels control sharpness, never the camera scale.
export function renderer(canvas, manifest, invalidate, warn) {
  const { width, height, tile, max } = manifest
  const ctx = canvas.getContext('2d')
  const cache = new Map(), pending = new Set(), failures = new Set()
  const version = encodeURIComponent(manifest.createdAt)
  const key = (z, i, j) => `${z}/${i}_${j}`
  const shade = document.createElement('canvas'), lights = document.createElement('canvas')
  shade.width = width; shade.height = height
  lights.width = width * 3; lights.height = height * 3
  let filtered = false, sparse = false

  function filter(hits, strengths = new Map()) {
    filtered = hits !== null
    if (!filtered) return
    const m = shade.getContext('2d')
    const data = m.createImageData(width, height)
    for (let i = 3; i < data.data.length; i += 4) data.data[i] = 209
    // Exact text hits stay fully lit. Visual brightness is relative to this
    // query's best thumbnails, not a probability.
    for (const i of hits) data.data[4 * i + 3] = Math.round(160 * (1 - (strengths.get(i) ?? 1)))
    m.putImageData(data, 0, 0)
    // Keep sparse matches visible below one screen pixel per cell.
    sparse = hits.length > 0 && hits.length < 5000
    if (sparse) {
      const c = lights.getContext('2d')
      c.clearRect(0, 0, lights.width, lights.height)
      c.fillStyle = '#cad6ff'; c.shadowColor = '#576aff'; c.shadowBlur = 6
      for (const i of hits) {
        c.globalAlpha = strengths.get(i) ?? 1
        c.fillRect(i % width * 3 - 1, Math.floor(i / width) * 3 - 1, 5, 5)
      }
      c.globalAlpha = 1
    }
  }

  async function load(id) {
    pending.add(id)
    const image = new Image()
    image.decoding = 'async'
    image.src = `/atlas/${id}.jpg?v=${version}`
    try {
      // A completed transfer isn't necessarily decoded. Keep the parent visible
      // until drawImage can use the new pixels without a synchronous decode.
      await image.decode()
      cache.set(id, image)
    } catch {
      failures.add(id)
      if (failures.size === 1) warn('Some tiles could not load. Reload to retry.')
    } finally {
      pending.delete(id); invalidate()
    }
  }

  function hasChildren(z, x, y) {
    for (let b = 0; b < 2; b++) for (let a = 0; a < 2; a++) {
      if (cache.has(key(z * 2, x * 2 + a, y * 2 + b))) return true
    }
    return false
  }

  function draw(view) {
    const { w, h, x, y, p, py = p, dpr } = view
    const left = w / 2 - x * p, top = h / 2 - y * py
    const X = col => Math.round((left + col * p) * dpr), Y = row => Math.round((top + row * py) * dpr)
    const target = Math.min(max, Math.max(1, 2 ** Math.ceil(Math.log2(Math.max(p, py) * dpr * .85))))
    const span = tile / target
    const x0 = Math.max(0, Math.floor(-left / p / span)), x1 = Math.ceil(Math.min(width, (w - left) / p) / span)
    const y0 = Math.max(0, Math.floor(-top / py / span)), y1 = Math.ceil(Math.min(height, (h - top) / py) / span)
    const missing = []
    ctx.clearRect(0, 0, canvas.width, canvas.height)

    // Draw each visible rectangle exactly once. If its tile isn't ready, crop
    // the same region from the nearest cached ancestor instead of painting
    // the entire pyramid underneath the current level every frame.
    for (let j = y0; j < y1; j++) for (let i = x0; i < x1; i++) {
      const col = i * span, row = j * span
      const id = key(target, i, j)
      if (!cache.has(id) && !pending.has(id) && !failures.has(id)) {
        const distance = (col + span / 2 - x) ** 2 + (row + span / 2 - y) ** 2
        missing.push({ id, distance })
      }
      // Zooming out across a resolution boundary should not flash back to
      // the overview. Reuse any visible, sharper quadrants until their parent
      // finishes decoding. No extra downloads for this fallback.
      if (target < max && !cache.has(id) && hasChildren(target, i, j)) {
        const half = span / 2
        for (let b = 0; b < 2; b++) for (let a = 0; a < 2; a++) {
          paint(col + a * half, row + b * half, half, target * 2)
        }
      } else paint(col, row, span, target)
    }

    function paint(col, row, size, level) {
      const right = Math.min(width, col + size), bottom = Math.min(height, row + size)
      if (col >= right || row >= bottom || X(right) <= 0 || Y(bottom) <= 0 || X(col) >= canvas.width || Y(row) >= canvas.height) return
      for (let z = level; z >= 1; z /= 2) {
        const u = Math.floor(col * z / tile), v = Math.floor(row * z / tile)
        const source = key(z, u, v), image = cache.get(source)
        if (!image) {
          if (z === 1 && !pending.has(source) && !failures.has(source)) load(source)
          continue
        }
        cache.delete(source); cache.set(source, image)
        const a = X(col), b = Y(row)
        ctx.drawImage(image, col * z - u * tile, row * z - v * tile, (right - col) * z, (bottom - row) * z,
          a, b, X(right) - a, Y(bottom) - b)
        break
      }
    }
    // Rebuild this short queue from the current camera, so a fast gesture
    // doesn't leave a long trail of obsolete requests ahead of the pointer.
    missing.sort((a, b) => a.distance - b.distance)
    for (const { id } of missing) {
      if (pending.size >= 6) break
      if (!pending.has(id)) load(id)
    }
    const limit = Math.max(36, (Math.ceil(canvas.width / tile) + 2) * (Math.ceil(canvas.height / tile) + 2) * 2)
    for (const id of cache.keys()) {
      if (cache.size <= limit) break
      if (!id.startsWith('1/')) cache.delete(id)
    }
    if (filtered) {
      ctx.imageSmoothingEnabled = false
      ctx.drawImage(shade, X(0), Y(0), X(width) - X(0), Y(height) - Y(0))
      ctx.imageSmoothingEnabled = true
      if (sparse && p < 3) {
        ctx.globalAlpha = Math.min(.85, (3 - p) * .45)
        ctx.drawImage(lights, X(0), Y(0), X(width) - X(0), Y(height) - Y(0))
        ctx.globalAlpha = 1
      }
    }
  }
  return { draw, filter }
}

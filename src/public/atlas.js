import { renderer } from './atlas-tiles.js'

// The archive grows between bakes. Join by ID, never by position in the current
// snapshot. A missing video leaves its own cell unselectable, not a shifted map.
export function atlasIndex({ ids, width, height, count, tile, max }, docs) {
  if (!Array.isArray(ids) || !Number.isSafeInteger(width) || !Number.isSafeInteger(height) ||
      width < 1 || height < 1 || count !== ids.length || Math.ceil(count / width) !== height ||
      tile !== 1024 || max !== 128) throw Error('Invalid Atlas dimensions')
  const cells = new Int32Array(docs.length).fill(-1)
  const videos = new Int32Array(count).fill(-1)
  const byId = new Map(docs.map(d => [d.id, d.i]))
  let total = 0
  ids.forEach((id, c) => {
    const i = byId.get(id)
    if (i === undefined) return
    if (cells[i] !== -1) throw Error('Duplicate Atlas ID')
    cells[i] = c; videos[c] = i; total++
  })
  if (!total) throw Error('No matching Atlas videos')
  return { cells, videos, total }
}

const clamp = (v, min, max) => Math.min(max, Math.max(min, v))
// The packed grid isn't quite square. Show the complete grid in a square
// overview, easing back to native square thumbnails by 2× overview scale.
export function overviewScale(w, h, cols, rows) {
  const side = Math.max(1, Math.min(w, h) - 2 * 12)
  const min = side / cols
  return { min, rowScale: p => p + (side / rows - min) * Math.max(0, 2 - p / min) ** 2 }
}

// Wheel deltas accumulate in log scale. Approach the latest destination once
// per display frame, independent of how often the device sends events.
export function zoomFrame(view, dest, elapsed, rowScale) {
  const dt = clamp(elapsed, 0, 32)
  const gap = Math.log(dest.p / view.p)
  if (Math.abs(gap) < .0004) { Object.assign(view, dest); return true }
  const step = clamp(gap * -Math.expm1(-dt / 40), -.004 * dt, .004 * dt)
  // Linear motion in inverse scale keeps the point under the cursor fixed.
  const fraction = Math.expm1(-step) / Math.expm1(-gap)
  const next = view.p * Math.exp(step)
  const rowFraction = rowScale
    ? (1 / rowScale(view.p) - 1 / rowScale(next)) / (1 / rowScale(view.p) - 1 / rowScale(dest.p))
    : fraction
  view.x += (dest.x - view.x) * fraction
  view.y += (dest.y - view.y) * rowFraction
  view.p = next
  return false
}

export function createAtlas(canvas, index, docs, events) {
  const { cells, videos, total } = atlasIndex(index, docs)
  const { width, height, count, createdAt, tile, max } = index
  const info = document.getElementById('atlas-info')
  const minus = document.getElementById('atlas-minus'), plus = document.getElementById('atlas-plus')
  const tiles = renderer(canvas, { width, height, tile, max, createdAt }, events.invalidate, message => { info.textContent = message })
  const view = { x: width / 2, y: height / 2, w: 0, h: 0, p: 0, dpr: 1 }
  // CSS animates just the two outlines, without repainting the tile canvas.
  function ring() {
    const node = document.createElement('div')
    node.className = 'atlas-ring'
    node.hidden = true
    canvas.after(node)
    return node
  }
  const selection = ring(), preview = ring()
  preview.classList.add('atlas-hover')
  function placeRing(node, cell) {
    if (!(cell >= 0)) { node.hidden = true; return }
    const { w, h, p, py, x, y } = view
    const cx = w / 2 + (cell % width + .5 - x) * p
    const cy = h / 2 + (Math.floor(cell / width) + .5 - y) * py
    const size = Math.max(7, p), height = Math.max(7, py)
    node.hidden = cx < -size / 2 || cy < -height / 2 || cx > w + size / 2 || cy > h + height / 2
    if (node.hidden) return
    node.style.width = size + 'px'
    node.style.height = height + 'px'
    node.style.transform = `translate(${cx - size / 2}px, ${cy - height / 2}px)`
  }
  const pointers = new Map()
  const fitButton = document.getElementById('fit')
  let minZoom, fillZoom, rowScale, target, down, moved, box, hover = -1
  let glide = null
  const ctx = canvas.getContext('2d')
  const redraw = () => { if (!canvas.hidden) events.invalidate() }
  const reduced = matchMedia('(prefers-reduced-motion: reduce)')
  const atHome = ({ x, y, p }) => p <= minZoom + .0001 && x === width / 2 && y === height / 2
  function move(x, y, p, motion = 'direct') {
    p = clamp(p, minZoom, 256)
    // Leave just a 32 CSS-pixel grip on the map, independent of zoom.
    const dx = Math.max(0, view.w / 2 - 32) / p
    const dy = Math.max(0, view.h / 2 - 32) / rowScale(p)
    const cx = clamp(x, -dx, width + dx)
    // The last row may be incomplete. Keep a real tile in the bottom-right corner.
    const lastRow = count % width
    const bottom = lastRow && cx > lastRow + dx ? height - 1 : height
    const dest = { x: cx, y: clamp(y, -dy, bottom + dy), p }
    if (motion === 'direct' || reduced.matches) {
      target = null; Object.assign(view, dest)
    } else if (motion === 'zoom') {
      // Preserve the clock across wheel events, even when several arrive
      // between frames. Restarting an ease here made the view lag then jump.
      target = { dest, last: target?.last ?? performance.now() }
    } else {
      target = { dest, from: { ...view }, start: performance.now() }
    }
    redraw()
  }
  function resize() {
    if (canvas.hidden || !canvas.clientWidth || !canvas.clientHeight) return
    clearHover()
    const dpr = Math.min(devicePixelRatio, 2)
    // An observer notification also arrives on tab entry. It must not interrupt
    // the flight from a list selection to its cell or reset a shared camera.
    if (canvas.clientWidth === view.w && canvas.clientHeight === view.h && dpr === view.dpr) return
    const position = target?.dest ?? view
    const fit = !position.p || Math.abs(position.p - minZoom) < .001
    const fill = Math.abs(position.p - fillZoom) < .001
    view.w = canvas.clientWidth; view.h = canvas.clientHeight; view.dpr = dpr
    canvas.width = Math.round(view.w * view.dpr); canvas.height = Math.round(view.h * view.dpr)
    const overview = overviewScale(view.w, view.h, width, height)
    minZoom = overview.min; rowScale = overview.rowScale
    fillZoom = Math.max(view.w / width, view.h / height)
    move(position.x, position.y, fit ? minZoom : fill ? fillZoom : position.p)
  }
  new ResizeObserver(resize).observe(canvas)
  const world = (x, y) => [view.x + (x - view.w / 2) / view.p, view.y + (y - view.h / 2) / rowScale(view.p)]
  function hit(x, y) {
    const [col, row] = world(x, y).map(Math.floor)
    if (col < 0 || col >= width || row < 0 || row >= height) return -1
    return videos[row * width + col] ?? -1
  }
  function zoom(factor, x = view.w / 2, y = view.h / 2) {
    clearHover()
    const base = target?.last !== undefined ? target.dest : view
    const p = clamp(base.p * factor, minZoom, 256)
    if (base.p === p) return
    const diff = 1 / base.p - 1 / p
    const diffY = 1 / rowScale(base.p) - 1 / rowScale(p)
    move(base.x + (x - view.w / 2) * diff, base.y + (y - view.h / 2) * diffY, p, 'zoom')
  }
  function fit() {
    clearHover()
    move(width / 2, height / 2, atHome(view) ? fillZoom : minZoom, 'fly')
  }
  function focus(i, { keepZoom = false } = {}) {
    const c = cells[i]
    if (!(c >= 0)) return
    clearHover()
    move(c % width + .5, Math.floor(c / width) + .5, keepZoom ? view.p : Math.max(72, view.p), 'fly')
  }
  function draw(selected, hot) {
    if (canvas.hidden || !view.p) return
    if (target?.last !== undefined) {
      const now = performance.now()
      const done = zoomFrame(view, target.dest, now - target.last, rowScale)
      target.last = now
      if (done) target = null
      else redraw()
    } else if (target) {
      const { dest, from, start } = target
      const t = clamp((performance.now() - start) / 320, 0, 1), f = t * t * (3 - 2 * t)
      view.p = from.p * (dest.p / from.p) ** f
      // Interpolating inverse scale keeps the pointer anchored on wheel zoom.
      const k = from.p === dest.p ? f : (1 / from.p - 1 / view.p) / (1 / from.p - 1 / dest.p)
      view.x = from.x + k * (dest.x - from.x); view.y = from.y + k * (dest.y - from.y)
      if (t < 1) redraw(); else { Object.assign(view, dest); target = null }
    }
    if (view.p <= minZoom) glide = null
    if (glide) {
      const now = performance.now()
      const dt = Math.min(40, now - glide.last) / 1000
      glide.last = now
      const startX = view.x, startY = view.y
      const x = startX + glide.vx * dt / view.p
      const y = startY + glide.vy * dt / rowScale(view.p)
      // Stop at the last cells, without pulling a manually panned view back.
      view.x = clamp(x, Math.min(0, view.x), Math.max(width, view.x))
      view.y = clamp(y, Math.min(0, view.y), Math.max(height, view.y))
      // Carry the zoom destination along instead of waiting for zoom to settle.
      if (target) {
        target.dest.x += view.x - startX
        target.dest.y += view.y - startY
      }
      updateHover(glide.pos)
      if (view.x !== startX || view.y !== startY || !dt) redraw()
      else glide = null
    }
    view.py = rowScale(view.p)
    tiles.draw(view)
    const over = hover >= 0 ? hover : hot
    placeRing(selection, cells[selected])
    placeRing(preview, over === selected ? -1 : cells[over])
    const whole = atHome(view), minimum = view.p <= minZoom + .0001
    if (minus.disabled !== minimum) minus.disabled = minimum
    if (fitButton.textContent !== (whole ? 'Fill' : 'Fit')) {
      fitButton.textContent = whole ? 'Fill' : 'Fit'
      fitButton.title = whole ? 'Fill the screen (F)' : 'Fit the whole Atlas (F)'
    }
    if (plus.disabled !== (view.p >= 256)) plus.disabled = view.p >= 256
    if (box) {
      const [x, y, w, h] = box.map(v => v * view.dpr)
      ctx.fillStyle = 'rgba(80,90,255,.2)'; ctx.fillRect(x, y, w, h)
      ctx.strokeStyle = '#fff'; ctx.lineWidth = view.dpr; ctx.strokeRect(x, y, w, h)
    }
  }
  function filter(matched) {
    const hits = []
    for (let c = 0; c < count; c++) if (matched[videos[c]]) hits.push(c)
    tiles.filter(hits.length === count ? null : hits)
  }
  function updateHover(pos) {
    const i = hit(...pos)
    if (i === hover) return
    hover = i; events.preview(i); redraw()
  }
  // The middle stays still for picking. Ease into faster motion near the
  // edge, measured in CSS pixels per second regardless of zoom or refresh.
  function steer(pos) {
    const [x, y] = pos
    const panel = document.getElementById('panel').getBoundingClientRect()
    const right = panel.right && y >= panel.top && y <= panel.bottom && x < panel.left
      ? panel.left : view.w
    const speed = (at, span) => {
      const band = span * .36
      const depth = clamp(1 - Math.min(at, span - at) / band, 0, 1)
      return Math.sign(at - span / 2) * depth * 2700
    }
    const vx = speed(x, right), vy = speed(y, view.h)
    glide = vx || vy ? { pos, vx, vy, last: glide?.last ?? performance.now() } : null
    if (glide) redraw()
  }
  function clearHover() {
    glide = null
    if (hover >= 0) { hover = -1; events.preview(-1); redraw() }
  }
  function point(e) {
    const rect = canvas.getBoundingClientRect()
    return [e.clientX - rect.left, e.clientY - rect.top]
  }
  function gesture() {
    const [a, b] = pointers.values()
    if (!b) return [...a, 1]
    return [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2, Math.max(1, Math.hypot(a[0] - b[0], a[1] - b[1]))]
  }
  canvas.onpointerdown = e => {
    if (e.button !== 0) return
    canvas.setPointerCapture(e.pointerId); clearHover(); target = null
    pointers.set(e.pointerId, point(e)); moved = pointers.size > 1
    down = point(e)
    box = e.pointerType !== 'touch' && (events.boxing() || e.shiftKey) ? [...down, 0, 0] : null
  }
  canvas.onpointermove = e => {
    const pos = point(e)
    if (!pointers.has(e.pointerId)) {
      if (e.pointerType !== 'mouse' || pointers.size || (target && target.last === undefined)) return
      if (view.p > minZoom && !e.buttons && !e.shiftKey && !events.boxing()) steer(pos)
      else glide = null
      updateHover(pos)
      return
    }
    const dx = pos[0] - down[0], dy = pos[1] - down[1]
    if (!moved && Math.hypot(dx, dy) < 4) return
    moved = true
    if (box) { box = [...down, dx, dy]; redraw(); return }
    const [x, y, d] = gesture(), [a, b] = world(x, y)
    pointers.set(e.pointerId, pos)
    const [u, v, s] = gesture(), p = clamp(view.p * s / d, minZoom, 256)
    move(a - (u - view.w / 2) / p, b - (v - view.h / 2) / rowScale(p), p)
  }
  canvas.onpointerup = e => {
    if (!pointers.delete(e.pointerId)) return
    if (!moved) {
      events.select(hit(...point(e)))
    } else if (box) {
      const [a, b] = world(...down), [u, v] = world(...point(e))
      const area = new Uint8Array(docs.length)
      for (let y = Math.max(0, Math.floor(Math.min(b, v))); y < Math.min(height, Math.max(b, v)); y++) {
        for (let x = Math.max(0, Math.floor(Math.min(a, u))); x < Math.min(width, Math.max(a, u)); x++) {
          const i = videos[y * width + x]
          if (i >= 0) area[i] = 1
        }
      }
      events.area(area)
    }
    box = null; redraw()
  }
  canvas.onpointercancel = e => { pointers.delete(e.pointerId); moved = true; box = null; redraw() }
  canvas.onpointerleave = clearHover
  window.addEventListener('blur', clearHover)
  canvas.addEventListener('wheel', e => {
    e.preventDefault()
    const delta = e.deltaY * (e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? view.h : 1)
    const distance = clamp(-delta * (e.ctrlKey ? .01 : .0019), -.3, .3)
    zoom(Math.exp(distance), ...point(e))
  }, { passive: false })
  canvas.ondblclick = fit
  minus.onclick = () => zoom(1 / 1.5); plus.onclick = () => zoom(1.5)
  info.textContent = `${total.toLocaleString('en-US')} thumbnails`
  info.title = `Atlas · ${createdAt.slice(0, 10)} · ${width} × ${height} · Scroll or pinch to zoom · Move toward an edge to pan`
  function open(selected, params) {
    resize()
    const coords = ['cx', 'cy', 'px'].map(key => params?.has(key) ? Number(params.get(key)) : NaN)
    if (params?.get('whole') === '1') move(width / 2, height / 2, minZoom)
    else if (coords.every(Number.isFinite) && coords[2] > 0) move(...coords)
    else if (selected >= 0) focus(selected)
    else move(width / 2, height / 2, minZoom)
  }
  function position() {
    const camera = target?.dest ?? view
    if (atHome(camera)) return null
    const { x, y, p } = camera
    return [x.toFixed(3), y.toFixed(3), p.toFixed(4)].map(Number).join(',')
  }
  function leave() {
    clearHover(); pointers.clear(); box = target = null
    selection.hidden = preview.hidden = true
  }
  return { has: i => cells[i] >= 0, total, open, leave, draw, filter, focus, zoom, fit, position }
}

import {
  buildDocsInSlices, decodeEntities, kmeans, clusterLabels, lookKmeans, lookLabel, pca2, neighbours, matcher, parseQuery, visualPhrase, rankMatches, galaxy, scatter, countBy,
  uniqueLabels, topicCentroids, nearestTopic, lookCentroids, nearestLook, projectPca, nearestPlaced,
  DURATION_ORDER, formatDuration, formatDate, DAY, defaults, viewPath, viewParams
} from './core.js'

const $ = (id) => document.getElementById(id)
const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text !== undefined) e.textContent = text; return e }

let mosaic = null, mapIds = null, archiveLoad = null, requestedMode = null
const state = {
  started: false, loaded: false, mapFailed: false,
  docs: [], idf: null, topics: null, labels: [], pcs: [],
  ...defaults(), resultLimit: 80, expanded: new Set(),
  query: '', match: null, matched: null, area: null, box: null, boxMode: false, spaceHeld: false,
  pos: null, from: null, to: null, anim: 0, groups: [], axes: null,
  view: { s: 1, x: 0, y: 0 }, shown: Infinity, drawOrder: new Uint32Array(0), baked: null, fitS: 0, thumbW: 0, thumbOrder: [], hover: -1, selected: -1, near: [], hot: -1, order: [],
  listDirty: true, listIds: new Uint32Array(0), listNodes: new Map()
}

const CATS = {
  topic: { label: 'Title topic', key: (d) => d.idx.length ? state.labels[state.topics.assign[d.i]] ?? 'No shared title words' : 'No title words', token: 'topic' },
  script: { label: 'Writing system', key: (d) => d.script, token: 'lang' },
  year: { label: 'Upload year', key: (d) => d.year, token: 'year', sort: true },
  duration: { label: 'Duration', key: (d) => d.duration, token: 'dur', order: DURATION_ORDER },
  channel: { label: 'Channel', key: (d) => d.channel || '(unknown)', token: 'channel' },
  term: { label: 'Search term', key: (d) => d.term || '(none)', token: 'term' },
  status: { label: 'Status', key: (d) => d.verified ? 'verified' : 'unverified', token: 'status' },
  // User request 2026-11-20: groups by the colour and layout of the small thumbnail (server fingerprint), not by what is pictured.
  // User request 2026-11-20: clusters computed offline on the user's Mac (/api/map); absent until a map file is deployed.
  meaning: { label: 'Meaning cluster', key: (d) => mapName(d, 'text', 'names1', 'l1'), token: 'meaning' },
  meaningSub: { label: 'Meaning sub-cluster', key: (d) => mapName(d, 'text', 'names2', 'l2'), token: 'sub' },
  visual: { label: 'Thumbnail content', key: (d) => mapName(d, 'image', 'names1', 'l1'), token: 'visual' },
  titleKind: { label: 'Title kind', key: (d) => ({ title: 'normal title' })[state.map?.features?.[d.id]?.[0]] || state.map?.features?.[d.id]?.[0] || 'unknown', token: 'kind' },
  // Thumbnail 404 when the offline run downloaded it: the video was most likely deleted or made private by then.
  gone: { label: 'Still on YouTube', key: (d) => !state.map?.features?.[d.id] ? 'unknown' : state.map.features[d.id][2] ? `gone by ${state.map.thumbsCheckedAt || 'last check'}` : 'yes, at last check', token: 'gone' },
  // Near-duplicate thumbnails (dHash plus SigLIP similarity, computed offline): templates within a channel, or shared across channels.
  reuse: { label: 'Thumbnail reuse', key: (d) => { const f = state.map?.features?.[d.id]; return !f || f.length < 5 ? 'unknown' : !f[3] ? 'unique' : f[4] > 1 ? 'shared across channels' : 'channel template' }, token: 'reuse' },
  repost: { label: 'Repost marker', key: (d) => state.map?.features?.[d.id]?.[1] || 'none', token: 'repost' },
  look: { label: 'Thumbnail look', key: (d) => state.lookAssign?.[d.i] >= 0 ? state.lookLabels[state.lookAssign[d.i]] : 'No thumbnail data', token: 'look' }
}
const NUMS = {
  ageNow: { label: 'Video age (log days)', of: (d) => Number.isFinite(d.upload) ? Math.log10(Math.max(7, (Date.now() - d.upload) / DAY)) : NaN, fmt: (v) => ageLabel(10 ** v) },
  upload: { label: 'Upload date', of: (d) => d.upload, fmt: formatDate },
  found: { label: 'Found date', of: (d) => d.found || NaN, fmt: formatDate },
  duration: { label: 'Duration (log)', of: (d) => d.seconds ? Math.log10(d.seconds) : NaN, fmt: (v) => formatDuration(Math.round(10 ** v)) },
  age: { label: 'Age when found (log days)', of: (d) => Number.isFinite(d.upload) && d.found ? Math.log10(Math.max(1, (d.found - d.upload) / DAY)) : NaN, fmt: (v) => `${Math.round(10 ** v)} d` },
  titleLen: { label: 'Title length', of: (d) => [...d.title].length, fmt: (v) => `${Math.round(v)} chars` },
  pc1: { label: 'Title space PC1', of: (d) => state.pcs[d.i][0], fmt: (v) => v.toFixed(2) },
  pc2: { label: 'Title space PC2', of: (d) => state.pcs[d.i][1], fmt: (v) => v.toFixed(2) },
  channelSize: { label: 'Channel size (videos here)', of: (d) => Math.log2(d.channelSize), fmt: (v) => String(Math.round(2 ** v)) },
  lonely: { label: 'Loneliness (meaning)', of: (d) => d.m?.text >= 0 ? state.map.maps.text.outlier[d.m.text] : NaN, fmt: (v) => v.toFixed(2) },
  termSize: { label: 'Search-term yield (videos)', of: (d) => Math.log2(d.termSize), fmt: (v) => String(Math.round(2 ** v)) }
}

const ageLabel = (days) => days < 60 ? `${Math.round(days)} d` : days < 730 ? `${Math.round(days / 30.4)} mo` : `${(days / 365.25).toFixed(days < 3650 ? 1 : 0)} y`

// ---------- data ----------
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
let requests = 0, retries = 0
async function fetchPage(cursor) {
  for (;;) {
    // The public proxy allows 5 requests/second (burst 20): pace after the burst and back off on 429.
    if (requests++ >= 15) await wait(220)
    const response = await fetch('/api/videos?limit=500' + (cursor ? '&cursor=' + encodeURIComponent(cursor) : ''), { signal: AbortSignal.timeout(20_000) })
    if (response.status === 429 && retries++ < 20) { await wait(Math.max(1000, Number(response.headers.get('retry-after')) * 1000 || 0)); continue }
    if (!response.ok) throw new Error('Archive request failed')
    return response.json()
  }
}
// User request 2026-11-22: a loading pill, hidden until the archive size is known.
// Download progress uses compressed sizes from x-gz-length. Preparation steps
// are weighted by their share of processing time.
const progress = { count: 0, files: {}, stage: 'download', prep: 0, pages: 0 }
const kCount = (n) => n >= 1e6 ? `${(n / 1e6).toFixed(1)}M` : n >= 1000 ? `${Math.round(n / 1000)}k` : String(n)
const megabytes = (b) => (b / 1e6).toFixed(1)
function showProgress() {
  if (!progress.count) return
  const videos = `${kCount(progress.count)} videos`
  let parts
  // Use one progress range across download and preparation, not two trips from 0 to 99%.
  if (progress.stage === 'prep') parts = [`Preparing ${videos}`, `${Math.min(99, 60 + Math.floor(40 * progress.prep))}%`]
  else if (progress.stage === 'newer') parts = ['Loading newer videos', videos]
  else if (progress.stage === 'pages') parts = [`Loading ${kCount(progress.pages)} of ${videos}`]
  else {
    // Percent only once both files have answered, so it never jumps back when the second size becomes known.
    const files = Object.values(progress.files)
    const total = files.reduce((s, f) => s + f.wire, 0), got = files.reduce((s, f) => s + f.wire * Math.min(1, f.loaded / f.total), 0)
    parts = files.length >= 2 && total
      ? [`Loading ${Math.min(99, Math.floor(60 * got / total))}%`, `${megabytes(got)} of ${megabytes(total)} MB`, videos]
      : ['Loading', videos]
  }
  const pill = $('loading')
  if (pill.childElementCount !== parts.length) pill.replaceChildren(...parts.map(() => el('span')))
  parts.forEach((value, i) => {
    if (pill.children[i].textContent !== value) pill.children[i].textContent = value
  })
  pill.hidden = false
}
// Reads a JSON response while counting bytes against the server's x-json-length header.
async function readJson(response, key) {
  const total = Number(response.headers.get('x-json-length')) || 0
  if (!total || !response.body) return response.json()
  // The body arrives unzipped, so the received share is counted in unzipped bytes and shown as the same share of the gzip size.
  const file = progress.files[key] = { loaded: 0, total, wire: Number(response.headers.get('x-gz-length')) || total }
  // Don't retain the chunks, a Blob and a second copy as text at the same time.
  const counted = response.body.pipeThrough(new TransformStream({
    transform(chunk, controller) {
      file.loaded += chunk.length
      showProgress()
      controller.enqueue(chunk)
    }
  }))
  return new Response(counted).json()
}
// Lets the pill repaint between the synchronous preparation steps.
const nextFrame = () => new Promise((r) => requestAnimationFrame(() => setTimeout(r, 0)))
async function prepStep(fraction, fn) { fn(); progress.stage = 'prep'; progress.prep = fraction; showProgress(); await nextFrame() }
// Fallback when no snapshot has been baked yet: every page of the archive.
async function loadAll(first) {
  const rows = []
  let cursor = null
  do {
    const data = await (rows.length ? fetchPage(cursor) : first)
    rows.push(...data.videos)
    cursor = data.cursor
    if (!progress.count) progress.count = rows.length
    progress.stage = 'pages'; progress.pages = rows.length
    showProgress()
  } while (cursor)
  return rows
}
// User request 2026-11-21: the server bakes rows plus clusters once an hour (bake.ts); one gzip download instead of 60+ pages.
async function loadSnapshot(signal) {
  const response = await fetch('/api/snapshot', { signal: AbortSignal.any([signal, AbortSignal.timeout(180_000)]) })
  // Only an absent bake warrants pagination. A timeout must not silently
  // restart a large transfer as hundreds of smaller archive requests.
  if (response.status === 404) return null
  if (!response.ok) throw Error('Snapshot request failed')
  progress.count = Number(response.headers.get('x-archive-videos')) || progress.count
  const snap = await readJson(response, 'snapshot')
  if (snap?.version !== 1 || !Array.isArray(snap.videos)) throw Error('Invalid snapshot')
  return snap
}
// Videos found after the snapshot was baked: /api/videos pages newest first, so stop at the snapshot's newest row.
async function loadSince(top, first) {
  const older = (v) => v.foundAt < top.time || (v.foundAt === top.time && v.videoId <= top.id)
  const rows = []
  let data = await first
  for (;;) {
    const cut = data.videos.findIndex(older)
    rows.push(...(cut < 0 ? data.videos : data.videos.slice(0, cut)))
    if (cut >= 0 || !data.cursor) return rows
    data = await fetchPage(data.cursor)
  }
}

const LOOK_K = 16
function computeLooks() {
  if (state.baked) {
    const { snap } = state.baked
    state.lookAssign = fromBaked(snap.look.assign)
    state.lookLabels = snap.look.labels
    placeFresh(state.lookAssign, lookCentroids(state.docs, state.lookAssign, snap.look.labels.length), nearestLook)
    return
  }
  const { assign, centroids } = lookKmeans(state.docs, LOOK_K)
  state.lookAssign = assign
  state.lookLabels = uniqueLabels(centroids.map(lookLabel))
}
// Baked per-video arrays follow the snapshot's row order; docs are the newer videos first, then the snapshot's (src maps back).
function fromBaked(values) {
  const { src } = state.baked
  const out = new Int32Array(state.docs.length)
  for (let i = 0; i < out.length; i++) out[i] = src[i] >= 0 ? values[src[i]] : -1
  return out
}
function placeFresh(assign, centroids, nearestOf) {
  const { src } = state.baked
  for (const d of state.docs) if (src[d.i] < 0) assign[d.i] = nearestOf(d, centroids)
}

function mapName(d, which, names, level) {
  const m = state.map?.maps?.[which], r = d.m?.[which]
  return m && r >= 0 ? m[names][m[level][r]] || 'Unnamed' : 'Not embedded yet'
}
async function loadMap(signal) {
  try {
    const response = await fetch('/api/map', { signal: AbortSignal.any([signal, AbortSignal.timeout(180_000)]) })
    if (!response.ok) return null
    const map = await readJson(response, 'map')
    return map?.version === 1 && map.maps?.text ? map : null
  } catch { return null }
}
function attachMap() {
  const map = state.map
  for (const d of state.docs) d.m = {}
  if (!map) return
  const byId = new Map(state.docs.map((d) => [d.id, d]))
  for (const [which, m] of Object.entries(map.maps)) {
    m.docOf = new Int32Array(m.ids.length).fill(-1)
    m.ids.forEach((id, r) => { const d = byId.get(id); if (d) { d.m[which] = r; m.docOf[r] = d.i } })
  }
}

function computeTopics() {
  const baked = state.baked?.snap.topics?.[state.k]
  if (baked) {
    const assign = fromBaked(baked.assign)
    placeFresh(assign, topicCentroids(state.docs, assign, baked.labels.length), nearestTopic)
    state.topics = { assign }
    state.labels = baked.labels
    return
  }
  const { assign, k } = kmeans(state.docs, state.k)
  state.topics = { assign }
  // Duplicate labels get a number so every topic stays addressable.
  state.labels = uniqueLabels(clusterLabels(state.docs, assign, k, state.idf))
}
function computePcs() {
  if (!state.baked) { state.pcs = pca2(state.docs); return }
  const { snap, src } = state.baked
  state.pcs = state.docs.map((d) => src[d.i] >= 0 ? [snap.pca.pcs[src[d.i] * 2], snap.pca.pcs[src[d.i] * 2 + 1]] : projectPca(d, snap.pca))
}

// ---------- layout ----------
function layout(animate = true) {
  if (!state.loaded || state.mode === 'list' || state.mode === 'atlas') return
  const docs = state.docs
  // Only the point layouts use the fingerprint canvas and shuffled draw order.
  if (!atlas) {
    state.drawOrder = shuffledOrder(docs.length)
    buildAtlas()
  }
  if (state.mode === 'scatter' && !state.pcs.length) computePcs()
  let next
  if (['meaning', 'visual'].includes(state.mode) && state.map) {
    const m = state.map.maps[state.mode === 'visual' ? 'image' : 'text'] || state.map.maps.text
    const which = m === state.map.maps.text ? 'text' : 'image'
    next = new Float64Array(docs.length * 2)
    const placed = new Uint8Array(docs.length)
    for (const d of docs) { const r = d.m[which]; if (r >= 0) { next[d.i * 2] = m.xy[r * 2]; next[d.i * 2 + 1] = m.xy[r * 2 + 1]; placed[d.i] = 1 } }
    // Thumbnail map: videos without a thumbnail vector (missing or newer) go in a block under the map, not among look-alikes.
    const missing = which === 'image' ? docs.filter((d) => !placed[d.i]) : []
    missing.forEach((d, k) => { next[d.i * 2] = 200 + (k % 200) * 3; next[d.i * 2 + 1] = 1060 + Math.floor(k / 200) * 3; placed[d.i] = 1 })
    // Videos newer than the map file sit next to their most similar placed title, slightly offset.
    // One inverted-index pass (nearestPlaced) instead of a full similarity scan per video (2026-11-21: ~2,300 such videos took seconds).
    const fresh = docs.filter((d) => !placed[d.i])
    nearestPlaced(docs, placed, fresh).forEach((hit, k) => {
      const d = fresh[k], a = (d.i * 2.399) % (Math.PI * 2)
      next[d.i * 2] = (hit >= 0 ? next[hit * 2] : 0) + 6 * Math.cos(a); next[d.i * 2 + 1] = (hit >= 0 ? next[hit * 2 + 1] : 0) + 6 * Math.sin(a)
    })
    // Labels: top clusters, plus sub-clusters once zoomed in (see drawGroupLabels).
    state.groups = []
    for (const [level, names] of [['l1', 'names1'], ['l2', 'names2']]) {
      const acc = new Map()
      for (let r = 0; r < m.ids.length; r++) { const c = m[level][r]; const a = acc.get(c) || { x: 0, y: 0, xx: 0, yy: 0, n: 0 }; const x = m.xy[r * 2], y = m.xy[r * 2 + 1]; a.x += x; a.y += y; a.xx += x * x; a.yy += y * y; a.n++; acc.set(c, a) }
      for (const [c, a] of acc) { const x = a.x / a.n, y = a.y / a.n; state.groups.push({ x, y, r: Math.sqrt(Math.max(1, a.xx / a.n - x * x + a.yy / a.n - y * y)) * 0.8, key: m[names][c] || 'Unnamed', n: a.n, level }) }
    }
    if (missing.length) state.groups.push({ x: 500, y: 1060, r: 80, key: 'Not embedded yet', n: missing.length, level: 'l1' })
    state.axes = null
  } else if (state.mode === 'galaxy') {
    const group = CATS[state.group].key
    const g = galaxy(docs, group, () => '', (d) => d.upload || 0)
    next = g.pos; state.groups = g.groups; state.axes = null
  } else {
    const s = scatter(docs, NUMS[state.x].of, NUMS[state.y].of)
    next = s.pos; state.groups = []; state.axes = { x: s.x, y: s.y }
  }
  state.from = state.pos && animate ? Float64Array.from(state.pos) : Float64Array.from(next)
  state.to = next
  state.pos = Float64Array.from(state.from)
  state.anim = animate ? performance.now() : -Infinity
  fit()
  requestDraw()
}

function fit() {
  if (state.mode === 'atlas') { mosaic?.fit(); return }
  const p = state.to
  if (!p || !p.length) return
  let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity
  for (let i = 0; i < p.length; i += 2) { x0 = Math.min(x0, p[i]); x1 = Math.max(x1, p[i]); y0 = Math.min(y0, p[i + 1]); y1 = Math.max(y1, p[i + 1]) }
  const { width, height } = size()
  const pad = state.mode === 'scatter' ? 50 : 30
  const left = leftInset(width), right = state.mode === 'scatter' ? 90 : 0
  const w = width - left - right - pad * 2, h = height - pad * 2 - (state.mode === 'scatter' ? 30 : 0)
  if (state.mode === 'scatter') {
    // Axes use independent x/y scales so both dimensions fill the view.
    state.view = { s: w / ((x1 - x0) || 1), sY: h / ((y1 - y0) || 1), x: left + pad - x0 * (w / ((x1 - x0) || 1)), y: pad - y0 * (h / ((y1 - y0) || 1)) }
  } else {
    const s = Math.min(w / ((x1 - x0) || 1), h / ((y1 - y0) || 1))
    state.view = { s, sY: s, x: left + pad + (w - (x1 - x0) * s) / 2 - x0 * s, y: pad + (h - (y1 - y0) * s) / 2 - y0 * s }
  }
  // Zoom is measured relative to this whole-archive view.
  state.fitS = state.view.s
  requestDraw()
}

// ---------- color ----------

const leftInset = (width) => window.matchMedia('(max-width: 800px)').matches ? 0 : Math.min(280, width * 0.35)

// ---------- drawing ----------
const canvas = $('space'), ctx = canvas.getContext('2d')
let pending = false
function size() { return { width: canvas.clientWidth, height: canvas.clientHeight } }
function requestDraw() { if (!pending) { pending = true; requestAnimationFrame(draw) } }
const sx = (x) => x * state.view.s + state.view.x
const sy = (y) => y * (state.view.sY ?? state.view.s) + state.view.y

function draw() {
  pending = false
  if (state.mode === 'atlas') { mosaic?.draw(state.selected, state.hot); return }
  const now = performance.now()
  const { width, height } = size(), dpr = window.devicePixelRatio || 1
  if (canvas.width !== Math.round(width * dpr) || canvas.height !== Math.round(height * dpr)) { canvas.width = Math.round(width * dpr); canvas.height = Math.round(height * dpr) }
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
  // Transparent canvas: the CSS sky gradient shows through.
  ctx.clearRect(0, 0, width, height)
  if (!state.docs.length || !state.pos || state.mode === 'list') return
  const t = Math.min(1, (now - state.anim) / 700), e = t < 0.5 ? 4 * t * t * t : 1 - (-2 * t + 2) ** 3 / 2
  for (let i = 0; i < state.pos.length; i++) state.pos[i] = state.from[i] + (state.to[i] - state.from[i]) * e
  if (t < 1) requestDraw()

  if (state.mode === 'galaxy' && t === 1) {
    ctx.strokeStyle = 'rgba(170,170,210,0.13)'; ctx.lineWidth = 1
    for (const g of state.groups) { ctx.beginPath(); ctx.arc(sx(g.x), sy(g.y), g.r * state.view.s, 0, Math.PI * 2); ctx.stroke() }
  }
  if (state.axes) drawAxes(width, height)

  // Every video is its thumbnail (user request 2026-11-20). Matches are drawn on top; the rest are faint.
  const tw = thumbWidth(), th = tw * 9 / 16
  let off = [], on = []
  const m = tw
  // Drawn in a fixed shuffled order, not archive order (user report 2026-12-06): where archive order followed the layout,
  // each thumbnail covered most of the one drawn before it, and that part of a cluster showed only thin slivers.
  for (const i of state.drawOrder) {
    const d = state.docs[i]
    if (i >= state.shown) continue
    // Without a thumbnail fingerprint (none yet, or gone from YouTube) a video is hidden at every zoom for now (user request 2026-11-21).
    if (!d.lookRaw) continue
    const x = sx(state.pos[d.i * 2]), y = sy(state.pos[d.i * 2 + 1])
    if (x < -m || y < -m || x > width + m || y > height + m) continue
    ;(!state.matched || state.matched[d.i] ? on : off).push(d.i)
  }
  // Only thumbnails not fully covered by ones drawn above them (user report 2026-12-08: zooming lagged badly).
  const grid = coverGrid(width, height, tw, th)
  on = uncovered(on, grid, tw, th); off = uncovered(off, grid, tw, th)
  ctx.globalAlpha = 0.12
  drawThumbs(off, tw, th, false)
  ctx.globalAlpha = 1
  drawThumbs(on, tw, th, tw >= REAL_FROM)
  pumpThumbs()
  state.thumbW = tw
  state.thumbOrder = on
  // 2px surface ring on highlighted marks, then rings for focus (a frame around thumbnails).
  const ring = (i, color, w, extra = 3) => {
    ctx.strokeStyle = color; ctx.lineWidth = w; ctx.beginPath()
    const x = sx(state.pos[i * 2]), y = sy(state.pos[i * 2 + 1]), rw = tw
    ctx.rect(x - rw / 2 - extra, y - rw * 9 / 32 - extra, rw + extra * 2, rw * 9 / 16 + extra * 2)
    ctx.stroke()
  }
  for (const [d] of state.near) ring(d.i, 'rgba(200,202,225,0.7)', 1, 2)
  if (state.selected >= 0) ring(state.selected, '#ffffff', 2, 4)
  if (state.hot >= 0) ring(state.hot, '#ffffff', 2, 4)

  if ((state.mode === 'galaxy' || ['meaning', 'visual'].includes(state.mode)) && t === 1) drawGroupLabels(width)
  if (state.box) {
    const { x0, y0, x1, y1 } = state.box
    // Square corners and no fill (user request 2026-11-21): just the outline.
    ctx.beginPath(); ctx.rect(Math.round(Math.min(x0, x1)) + 0.5, Math.round(Math.min(y0, y1)) + 0.5, Math.round(Math.abs(x1 - x0)), Math.round(Math.abs(y1 - y0)))
    // Marching ants: the dashes crawl around the border while the selection is drawn.
    ctx.strokeStyle = 'rgba(255,255,255,0.4)'; ctx.lineWidth = 1; ctx.setLineDash([4, 3]); ctx.lineDashOffset = -(now / 60) % 7
    ctx.stroke(); ctx.setLineDash([]); ctx.lineDashOffset = 0
    requestDraw()
  }
}

// User requests 2026-11-20: every video is drawn as its thumbnail, without frame or rounded corners, and the size
// grows with the zoom like the dots used to, but more slowly, so zooming in still spreads them apart.
// Small sizes draw the 4×4 colour fingerprint from /api/videos ("look") out of one atlas (in pages since 2026-12-08); larger sizes load the real image
// for at most MAX_THUMBS matches on screen.
// User requests 2026-11-21: real thumbnails load earlier: at any size, once at most MAX_THUMBS matches are on screen.
// User request 2026-12-05: the page loaded thousands of real thumbnails drawn only a few pixels wide (while the archive
// was still arriving, the first rows fit under the old 3,000 cap), and zoomed in it loaded none, because clusters overlap so
// densely that 20,000 sit "on screen" at 40 px. Now real images load from REAL_FROM px wide, only for thumbnails that are
// on top in their own thumbnail-sized spot of the screen, and for at most MAX_THUMBS of those, nearest the middle first.
const MAX_THUMBS = 1500, REAL_FROM = 24, CELL = 4
// User request 2026-11-22: the 2026-11-21 "grow into free space" sizing jumped around when zoomed in close (it took the
// median gap of whatever was on screen). Removed. Second request the same day ("the thumbnails dont stay big. i want that at
// some zoom level thumbnails stop scaling"): thumbnails now grow with the zoom (linear, like the map itself) from 9 px at the
// whole-archive view and stop at THUMB_MAX px wide, reached at about 13× zoom; zooming further only spreads them apart.
const THUMB_MAX = 120
function thumbWidth() {
  const ratio = state.fitS ? state.view.s / state.fitS : 1
  return Math.max(7, Math.min(THUMB_MAX, 9 * ratio))
}

// User request 2026-12-05 (first view took seconds to draw): zoomed out, below FLAT_BELOW px wide, each video is one flat
// colour, the average of its fingerprint, rounded to 4 bits per channel. Videos are grouped by colour and each group is
// filled as one path, instead of one atlas copy per video.
const FLAT_BELOW = 14
let flatBin = null
const flatStyle = Array.from({ length: 4096 }, (_, b) => `rgb(${(b >> 8) * 17},${((b >> 4) & 15) * 17},${(b & 15) * 17})`)
// Colour groups are filled in a fixed shuffled order: in ascending order the reddest, brightest groups came last and
// covered everything in the dense clusters, so the map looked almost white.
const flatOrder = (() => { const o = Array.from({ length: 4096 }, (_, b) => b); let s = 7; for (let k = o.length - 1; k > 0; k--) { s = s * 16807 % 2147483647; const j = s % (k + 1); [o[k], o[j]] = [o[j], o[k]] } return o })()
function shuffledOrder(n) {
  const o = new Uint32Array(n); for (let k = 0; k < n; k++) o[k] = k
  let s = 11; for (let k = n - 1; k > 0; k--) { s = s * 16807 % 2147483647; const j = s % (k + 1), t = o[k]; o[k] = o[j]; o[j] = t }
  return o
}
// User report 2026-12-08 ("zooming in laggs very intensly"): in the dense middle of the map 70,000 to 245,000 thumbnails
// sit on screen at once, stacked on top of each other, and every one was drawn each frame, most of them completely
// hidden. Measured in headless Chrome, zooming in, nearly all the time went into drawImage. Now a coarse grid (cells a
// third of a thumbnail) records where the screen is already covered, walking from the topmost thumbnail down: a
// thumbnail marks the cells lying wholly inside it, and is skipped when every cell it touches is already marked, so only
// thumbnails that are fully hidden are dropped. Matches are checked first, as they are drawn on top.
function coverGrid(width, height, tw, th) {
  const cw = Math.max(1, tw / 3), ch = Math.max(1, th / 3), cols = Math.ceil(width / cw), rows = Math.ceil(height / ch)
  return { cw, ch, cols, rows, cells: new Uint8Array(cols * rows) }
}
function uncovered(ids, grid, tw, th) {
  const { cw, ch, cols, rows, cells } = grid, keep = []
  for (let k = ids.length - 1; k >= 0; k--) {
    const i = ids[k], l = sx(state.pos[i * 2]) - tw / 2, t = sy(state.pos[i * 2 + 1]) - th / 2
    // Cells the thumbnail touches (clipped to the screen; anything off screen counts as covered).
    const x0 = Math.max(0, Math.floor(l / cw)), x1 = Math.min(cols - 1, Math.ceil((l + tw) / cw) - 1)
    const y0 = Math.max(0, Math.floor(t / ch)), y1 = Math.min(rows - 1, Math.ceil((t + th) / ch) - 1)
    let seen = false
    for (let y = y0; y <= y1 && !seen; y++) for (let x = x0, r = y * cols; x <= x1; x++) if (!cells[r + x]) { seen = true; break }
    if (!seen) continue
    keep.push(i)
    // Cells wholly inside the thumbnail are now covered.
    const fx0 = Math.max(0, Math.ceil(l / cw)), fx1 = Math.min(cols - 1, Math.floor((l + tw) / cw) - 1)
    const fy0 = Math.max(0, Math.ceil(t / ch)), fy1 = Math.min(rows - 1, Math.floor((t + th) / ch) - 1)
    for (let y = fy0; y <= fy1; y++) cells.fill(1, y * cols + fx0, y * cols + fx1 + 1)
  }
  return keep.reverse()
}
function drawFlat(ids, tw, th) {
  const start = new Uint32Array(4097)
  for (const i of ids) start[flatBin[i] + 1]++
  for (let b = 1; b <= 4096; b++) start[b] += start[b - 1]
  const at = start.slice(0, 4096), order = new Int32Array(ids.length)
  for (const i of ids) order[at[flatBin[i]]++] = i
  for (const b of flatOrder) {
    if (start[b] === start[b + 1]) continue
    ctx.fillStyle = flatStyle[b]; ctx.beginPath()
    for (let k = start[b]; k < start[b + 1]; k++) { const i = order[k]; ctx.rect(sx(state.pos[i * 2]) - tw / 2, sy(state.pos[i * 2 + 1]) - th / 2, tw, th) }
    ctx.fill()
  }
}

// User report 2026-12-08 (zooming lagged): at 225k videos the atlas of 6×6 cells had grown to 1536×5886 px (36 MB), and
// above about 32 MB Chrome no longer keeps a canvas used as an image source on the GPU: measured in the page, 40,000
// fingerprint draws took 1.9 s from it and 45 ms from a smaller copy. Splitting it into pages did not help, because the
// shuffled draw order switches between pages on almost every draw (3 pages interleaved: 1.3 s for 40,000 draws).
// So cells are now 4×4, just the fingerprint, and drawn from half a pixel inside the cell, so smoothing never reaches a
// neighbour: 1024×3520 px (14 MB) for 225k videos, one canvas up to PER_PAGE videos; past that a second page.
const ATLAS_COLS = 256, ATLAS_ROWS = 1536, PER_PAGE = ATLAS_COLS * ATLAS_ROWS
let atlas = null // pages: one canvas per PER_PAGE videos, at most 1024×6144 px (25 MB) each
function buildAtlas() {
  const cols = ATLAS_COLS, pages = [], data = []
  for (let start = 0; start < Math.max(1, state.docs.length); start += PER_PAGE) {
    const c = document.createElement('canvas'), rows = Math.ceil(Math.min(PER_PAGE, state.docs.length - start) / cols)
    c.width = cols * CELL; c.height = Math.max(1, rows * CELL)
    const g = c.getContext('2d'); pages.push(c); data.push({ g, img: g.createImageData(c.width, c.height) })
  }
  flatBin = new Uint16Array(state.docs.length)
  for (const d of state.docs) {
    const j = d.i % PER_PAGE, px = data[(d.i / PER_PAGE) | 0].img.data, width = cols * CELL
    const ox = (j % cols) * CELL, oy = Math.floor(j / cols) * CELL
    const bin = typeof d.lookRaw === 'string' && d.lookRaw.length === 64 ? atob(d.lookRaw.replaceAll('-', '+').replaceAll('_', '/')) : null
    let r = 40, gr = 42, b = 52
    if (bin) { r = gr = b = 0; for (let c = 0; c < 16; c++) { r += bin.charCodeAt(c * 3); gr += bin.charCodeAt(c * 3 + 1); b += bin.charCodeAt(c * 3 + 2) } r /= 16; gr /= 16; b /= 16 }
    flatBin[d.i] = (Math.round(r / 17) << 8) | (Math.round(gr / 17) << 4) | Math.round(b / 17)
    for (let y = 0; y < CELL; y++) for (let x = 0; x < CELL; x++) {
      const c = y * 4 + x, p = ((oy + y) * width + ox + x) * 4
      if (bin) { px[p] = bin.charCodeAt(c * 3); px[p + 1] = bin.charCodeAt(c * 3 + 1); px[p + 2] = bin.charCodeAt(c * 3 + 2) }
      else { px[p] = 40; px[p + 1] = 42; px[p + 2] = 52 }
      px[p + 3] = 255
    }
  }
  for (const { g, img } of data) g.putImageData(img, 0, 0)
  atlas = pages
}
// Real thumbnails (user request 2026-12-05): the smallest image that stays sharp, default.jpg (120×90) up to 120 device
// pixels wide, mqdefault.jpg (320×180) above. Downloads go through a queue: at most MAX_LOADING at once, nearest the
// middle of the screen first; each frame lists what it still wants, and downloads no longer wanted are dropped or stopped.
const MAX_LOADING = 12, MAX_CACHED = 6000
// Keys are numbers, video index × 2 + 1 for the small size (no strings built per thumbnail per frame).
const thumbs = new Map() // key → finished Image (loaded or failed), oldest first
const loading = new Map() // key → Image still downloading
let wanted = [] // this frame: { key, src, d }
let shownReal = 0 // this frame: visible thumbnails already drawn as real images
const thumbKey = (i, small) => i * 2 + (small ? 1 : 0)
function loadedThumb(key) { const img = thumbs.get(key); return img && img.naturalWidth ? img : null }
function pumpThumbs() {
  wanted.sort((a, b) => a.d - b.d)
  wanted.length = Math.min(wanted.length, Math.max(0, MAX_THUMBS - shownReal))
  const keep = new Set(wanted.map((w) => w.key))
  for (const [key, img] of loading) if (!keep.has(key)) { img.onload = img.onerror = null; img.src = ''; loading.delete(key) }
  for (const w of wanted) {
    if (loading.size >= MAX_LOADING) break
    if (loading.has(w.key) || thumbs.has(w.key)) continue
    const img = new Image(); img.decoding = 'async'
    img.onload = img.onerror = () => {
      loading.delete(w.key)
      if (thumbs.size >= MAX_CACHED) thumbs.delete(thumbs.keys().next().value)
      thumbs.set(w.key, img)
      requestDraw()
    }
    img.src = w.src
    loading.set(w.key, img)
  }
  wanted = []; shownReal = 0
}
function drawThumbs(ids, tw, th, real) {
  if (!real && tw < FLAT_BELOW && flatBin) { drawFlat(ids, tw, th); return }
  const cols = 256, small = tw * (window.devicePixelRatio || 1) <= 120
  const { width, height } = size(), cx = width / 2, cy = height / 2
  ctx.imageSmoothingEnabled = true
  // Visible: the topmost (last drawn) thumbnail whose centre falls in each tw × th spot. Only those ask for a download.
  const top = new Set()
  if (real) {
    const spots = new Set()
    for (let k = ids.length - 1; k >= 0; k--) {
      const i = ids[k], spot = Math.floor(sx(state.pos[i * 2]) / tw) * 100003 + Math.floor(sy(state.pos[i * 2 + 1]) / th)
      if (!spots.has(spot)) { spots.add(spot); top.add(i) }
    }
  }
  for (const i of ids) {
    const x = sx(state.pos[i * 2]), y = sy(state.pos[i * 2 + 1]), l = x - tw / 2, t = y - th / 2
    let img = null
    if (real) {
      const key = thumbKey(i, small)
      img = loadedThumb(key)
      if (img && top.has(i)) shownReal++
      if (!img) {
        if (top.has(i) && !thumbs.has(key)) wanted.push({ key, src: `https://i.ytimg.com/vi/${state.docs[i].id}/${small ? 'default' : 'mqdefault'}.jpg`, d: (x - cx) ** 2 + (y - cy) ** 2 })
        img = loadedThumb(thumbKey(i, !small)) // the other size, if already here, until this one arrives
      }
    }
    // default.jpg is 4:3 with black bars: draw only its 16:9 middle.
    if (img) {
      if (img.naturalHeight / img.naturalWidth > 0.7) ctx.drawImage(img, 0, img.naturalHeight * 0.125, img.naturalWidth, img.naturalHeight * 0.75, l, t, tw, th)
      else ctx.drawImage(img, l, t, tw, th)
    } else if (atlas) { const j = i % PER_PAGE; ctx.drawImage(atlas[(i / PER_PAGE) | 0], (j % cols) * CELL + 0.5, Math.floor(j / cols) * CELL + 0.5, 3, 3, l, t, tw, th) }
  }
}

function drawGroupLabels(width) {
  ctx.font = '12px Arial, Helvetica, sans-serif'
  ctx.textAlign = 'center'
  ctx.textBaseline = 'bottom'
  const placed = []
  for (const g of state.groups) {
    const rad = g.r * state.view.s
    if (rad < 18) continue
    // Map modes: top-cluster names until they get large, then the sub-cluster names take over.
    if (g.level === 'l1' && rad > 160) continue
    if (g.level === 'l2' && rad < 45) continue
    const x = sx(g.x), y = g.level ? sy(g.y) : sy(g.y) - rad - 3
    let text = String(g.key)
    const max = Math.max(60, rad * 2.4)
    while (text.length > 3 && ctx.measureText(text + '…').width > max) text = text.slice(0, -1)
    if (text !== String(g.key)) text += '…'
    const label = `${text} ${g.n}`
    const w = ctx.measureText(label).width
    // User requests 2026-11-21: 6 px padding left/right, solid black, fully rounded (100 px radius, a pill).
    const box = [x - w / 2 - 6, y - 16, x + w / 2 + 6, y + 2]
    if (placed.some((b) => !(box[2] < b[0] || box[0] > b[2] || box[3] < b[1] || box[1] > b[3]))) continue
    placed.push(box)
    ctx.fillStyle = '#000000'; ctx.beginPath(); ctx.roundRect(box[0], box[1], box[2] - box[0], box[3] - box[1], 100); ctx.fill()
    ctx.fillStyle = '#d2d3dc'; ctx.fillText(label, x, y)
  }
}

function drawAxes(width, height) {
  ctx.strokeStyle = 'rgba(170,170,210,0.15)'; ctx.fillStyle = '#91939f'; ctx.lineWidth = 1
  ctx.font = '11px Arial, Helvetica, sans-serif'
  const [x0, x1] = state.axes.x, [y0, y1] = state.axes.y
  const X = NUMS[state.x], Y = NUMS[state.y]
  ctx.textAlign = 'center'; ctx.textBaseline = 'top'
  // Grid steps halve as you zoom in (user request 2026-11-21): the finest step that keeps lines at least ~110 px (x) / 70 px (y) apart.
  const fine = (px0, px1, minGap, coarse) => {
    const span = Math.abs(px1 - px0) || 1
    let step = coarse
    while (step / 2 * span >= minGap && step > 1e-4) step /= 2
    return step
  }
  const visible = (px0, px1, lo, hi, step) => {
    const a = (lo - px0) / (px1 - px0), b = (hi - px0) / (px1 - px0)
    const from = Math.max(0, Math.floor(Math.min(a, b) / step) * step), to = Math.min(1, Math.max(a, b))
    const out = []
    for (let k = Math.round(from / step); k * step <= to + 1e-9; k++) out.push(k * step)
    return out
  }
  const xs = fine(sx(0), sx(100), 110, width < 600 ? 0.5 : 0.25)
  for (const f of visible(sx(0), sx(100), 0, width, xs)) {
    const x = sx(f * 100)
    ctx.beginPath(); ctx.moveTo(x, 0); ctx.lineTo(x, height); ctx.stroke()
    ctx.fillText(X.fmt(x0 + f * (x1 - x0)), x, height - 30)
  }
  ctx.textAlign = 'left'; ctx.textBaseline = 'middle'
  const ys = fine(sy(100), sy(0), 70, 0.25)
  for (const f of visible(sy(100), sy(0), 0, height, ys)) {
    const y = sy(100 - f * 100)
    ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(width, y); ctx.stroke()
    ctx.fillText(Y.fmt(y0 + f * (y1 - y0)), width - 84, y - 7)
  }
  ctx.fillStyle = '#d2d3dc'; ctx.textAlign = 'center'; ctx.textBaseline = 'bottom'
  ctx.fillText(`${X.label} →`, (width + leftInset(width)) / 2, height - 4)
  ctx.save(); ctx.translate(width - 8, height / 2); ctx.rotate(-Math.PI / 2); ctx.fillText(`${Y.label} →`, 0, 0); ctx.restore()
  ctx.fillStyle = '#91939f'; ctx.textAlign = 'left'; ctx.textBaseline = 'top'
  ctx.fillText('unknown values sit left / below the axes', sx(-12), sy(108))
}

// ---------- interaction ----------
function nearest(px, py, radius = 10) {
  if (!state.pos) return -1
  // With thumbnails, the topmost thumbnail under the pointer wins.
  if (state.thumbW) {
    for (let k = state.thumbOrder.length - 1; k >= 0; k--) {
      const i = state.thumbOrder[k], tw = state.thumbW, th = tw * 9 / 16
      if (Math.abs(sx(state.pos[i * 2]) - px) <= tw / 2 && Math.abs(sy(state.pos[i * 2 + 1]) - py) <= th / 2) return i
    }
  }
  let best = -1, dist = radius * radius
  for (let i = 0; i < state.docs.length; i++) {
    if (i >= state.shown) break
    if ((state.matched && !state.matched[i]) || !state.docs[i].lookRaw) continue
    const dx = sx(state.pos[i * 2]) - px, dy = sy(state.pos[i * 2 + 1]) - py, d2 = dx * dx + dy * dy
    if (d2 < dist) { dist = d2; best = i }
  }
  return best
}

let drag = null
canvas.addEventListener('pointerdown', (e) => {
  drag = { x: e.clientX, y: e.clientY, vx: state.view.x, vy: state.view.y, moved: false, box: (boxTool() || e.shiftKey) && e.pointerType !== 'touch' }
  canvas.setPointerCapture(e.pointerId)
})
canvas.addEventListener('pointermove', (e) => {
  const rect = canvas.getBoundingClientRect(), px = e.clientX - rect.left, py = e.clientY - rect.top
  if (drag) {
    const dx = e.clientX - drag.x, dy = e.clientY - drag.y
    if (Math.abs(dx) + Math.abs(dy) > 3) { drag.moved = true; if (!drag.box) canvas.classList.add('dragging') }
    if (drag.box) {
      if (drag.moved) { state.box = { x0: drag.x - rect.left, y0: drag.y - rect.top, x1: px, y1: py }; showTooltip(-1); requestDraw() }
      return
    }
    state.view.x = drag.vx + dx; state.view.y = drag.vy + dy
    state.hover = -1; showTooltip(-1)
    requestDraw(); return
  }
  const i = nearest(px, py)
  if (i !== state.hover) { state.hover = i; requestDraw() }
  showTooltip(i, px, py)
})
canvas.addEventListener('pointerup', (e) => {
  const rect = canvas.getBoundingClientRect()
  if (!state.loaded) { drag = state.box = null; canvas.classList.remove('dragging'); return }
  if (drag && !drag.moved) select(nearest(e.clientX - rect.left, e.clientY - rect.top, 14))
  else if (drag?.box && state.box) selectArea(state.box)
  state.box = null
  drag = null; canvas.classList.remove('dragging')
})
canvas.addEventListener('pointerleave', () => { state.hover = -1; showTooltip(-1); requestDraw() })
canvas.addEventListener('wheel', (e) => {
  e.preventDefault()
  const rect = canvas.getBoundingClientRect(), px = e.clientX - rect.left, py = e.clientY - rect.top
  const f = Math.exp(-e.deltaY * 0.0015)
  state.view.x = px - (px - state.view.x) * f; state.view.y = py - (py - state.view.y) * f; state.view.s *= f; state.view.sY = (state.view.sY ?? state.view.s / f) * f
  requestDraw()
}, { passive: false })
canvas.addEventListener('dblclick', fit)
window.addEventListener('resize', () => { if (state.mode !== 'atlas') fit() })
// Space pans the thumbnail map without clicking. On the point layouts it
// still swaps the drag tool. Shift-drag always selects an area.
const boxTool = () => state.mode === 'atlas' ? state.boxMode && !state.spaceHeld : state.boxMode !== state.spaceHeld
function showTool() {
  canvas.classList.toggle('boxing', boxTool()); canvas.classList.toggle('panning', !boxTool())
  $('atlas').classList.toggle('boxing', boxTool())
  mosaic?.setSpacePan(state.mode === 'atlas' && state.spaceHeld)
}
function setSpaceHeld(on) { state.spaceHeld = on; showTool() }
window.addEventListener('keyup', (e) => { if (e.code === 'Space' && state.spaceHeld) { e.preventDefault(); setSpaceHeld(false) } })
window.addEventListener('blur', () => setSpaceHeld(false))
window.addEventListener('keydown', (e) => {
  if (!state.started) return
  const typing = ['INPUT', 'SELECT', 'TEXTAREA'].includes(document.activeElement?.tagName)
  if (e.code === 'Space' && !typing) { e.preventDefault(); if (!state.spaceHeld) setSpaceHeld(true); return }
  if (e.key === '/' && !typing) { e.preventDefault(); if (state.mode === 'atlas') toggleAtlasControls(false); $('q').focus({ preventScroll: true }) }
  if (e.key === 'Escape') { if (typing) document.activeElement.blur(); clearAll() }
  if (typing || e.metaKey || e.ctrlKey || e.altKey) return
  // Use plain Tab over the map, but keep focus navigation inside the panels.
  if (state.mode === 'atlas' && e.key === 'Tab' && !e.shiftKey && document.activeElement?.matches('body, #atlas, #atlas-ui')) {
    e.preventDefault()
    if (!e.repeat) toggleAtlasControls()
    return
  }
  if (state.mode === 'atlas' && e.key.toLowerCase() === 'h' && !e.repeat) toggleAtlasControls()
  if (e.key === 'f' || e.key === 'F') fit()
  if (e.key === 's' || e.key === 'S') setBoxMode(!state.boxMode)
  if (e.key === 'r' || e.key === 'R') randomVideo()
  if (e.key === '+' || e.key === '=') zoom(1.4)
  if (e.key === '-' || e.key === '_') zoom(1 / 1.4)
  if (e.key === 'ArrowRight' || e.key === 'j' || e.key === 'J') { e.preventDefault(); step(1) }
  if (e.key === 'ArrowLeft' || e.key === 'k' || e.key === 'K') { e.preventDefault(); step(-1) }
  if (state.mode === 'list' && (e.key === 'ArrowDown' || e.key === 'ArrowUp')) { e.preventDefault(); step(e.key === 'ArrowDown' ? 1 : -1) }
})

// ---------- actions ----------
function zoom(f) {
  if (state.mode === 'atlas') { mosaic?.zoom(f); return }
  const { width, height } = size(), px = (width + leftInset(width)) / 2, py = height / 2
  state.view.x = px - (px - state.view.x) * f; state.view.y = py - (py - state.view.y) * f
  state.view.s *= f; state.view.sY = (state.view.sY ?? state.view.s / f) * f
  requestDraw()
}
function randomVideo() {
  if (!state.loaded) {
    if (state.mode === 'atlas' && mapIds && !$('q').value && !state.area) {
      const i = Math.floor(Math.random() * mapIds.length)
      select(i); center(i)
    } else ensureArchive().then(() => { if (state.loaded) randomVideo() })
    return
  }
  const list = current()
  if (!list.length) return
  const d = list[Math.floor(Math.random() * list.length)]
  select(d.i); center(d.i)
}
// Prev/next walk the current matches in the same order as the Matches list.
function step(dir) {
  if (!state.loaded) { ensureArchive().then(() => { if (state.loaded) step(dir) }); return }
  const order = state.order
  if (!order.length) return
  const at = order.indexOf(state.selected)
  const next = at < 0 ? (dir > 0 ? 0 : order.length - 1) : (at + dir + order.length) % order.length
  // Random can land hundreds of thousands of cells down the catalogue. Never
  // materialise that many result rows when stepping to the adjacent match.
  if (next >= state.resultLimit && state.mode !== 'list' && state.mode !== 'atlas') { state.resultLimit = Math.ceil((next + 1) / 200) * 200; renderResults() }
  select(order[next]); center(order[next])
}
function clearAll() {
  $('q').value = ''
  state.area = null
  select(-1); runQuery()
}
// Area selection: the dots inside a dragged rectangle become a filter on top of the search, so the Matches list,
// facets and Prev/Next walk only them (user request 2026-11-18). It keeps the same videos when the layout changes.
function selectArea({ x0, y0, x1, y1 }) {
  const [l, r, t, b] = [Math.min(x0, x1), Math.max(x0, x1), Math.min(y0, y1), Math.max(y0, y1)]
  const area = new Uint8Array(state.docs.length)
  let n = 0
  for (let i = 0; i < state.docs.length; i++) {
    // A new area replaces the old one, so only the search decides which dots can be picked.
    if (state.match && !state.match(state.docs[i])) continue
    const x = sx(state.pos[i * 2]), y = sy(state.pos[i * 2 + 1])
    if (x >= l && x <= r && y >= t && y <= b) { area[i] = 1; n++ }
  }
  if (!n) return
  state.area = area
  runQuery()
  select(state.order[0])
}
function clearArea() { state.area = null; runQuery() }
function setBoxMode(on) {
  state.boxMode = on
  showTool()
}
function flash(button, text) {
  const original = button.textContent
  button.textContent = text; button.classList.add('done')
  setTimeout(() => { button.textContent = original; button.classList.remove('done') }, 1400)
}
async function copyLink() {
  const camera = state.mode === 'atlas' && mosaic ? {
    position: mosaic.position(), video: mapIds ? mapIds[state.selected] : state.docs[state.selected]?.id
  } : null
  const url = new URL(viewPath(state, camera, location.pathname === '/'), location.origin)
  try { await navigator.clipboard.writeText(url.href); flash($('copy'), 'Copied') }
  catch { window.prompt('Copy this link', url.href) }
}
function resetView() {
  Object.assign(state, defaults())
  if (!mosaic) state.mode = 'galaxy'
  state.expanded.clear(); state.resultLimit = 80; state.area = null
  $('q').value = ''
  for (const key of ['group', 'x', 'y', 'sort', 'show']) $(key).value = state[key]
  $('k').value = String(state.k)
  if (state.loaded) computeTopics()
  requestedMode = null
  select(-1)
  setMode(state.mode)
  if (!mosaic) runQuery()
}

// Approximate ages (hints with only YouTube's relative label) are always worded as approximate.
const uploadedText = (d) => Number.isFinite(d.upload) || !d.approx ? formatDate(d.upload) : `about ${d.approx.label} (as of ${formatDate(d.approx.at)})`
function describe(d) { return `${d.channel || 'unknown channel'} · ${formatDuration(d.seconds)} · uploaded ${uploadedText(d)}` }

function showTooltip(i, px, py) {
  const tip = $('tooltip')
  if (i < 0) { tip.hidden = true; return }
  const d = state.docs[i]
  const img = el('img'); img.alt = ''; img.src = `https://i.ytimg.com/vi/${d.id}/hqdefault.jpg` // 480 px, black bars cropped by object-fit
  tip.replaceChildren(img, el('div', '', d.title || 'Untitled'), el('div', 'meta', describe(d)),
    el('div', 'meta', `${CATS.topic.key(d)} · ${d.script} · ${d.verified ? 'verified' : 'unverified'}`))
  const width = $('stage').clientWidth, height = $('stage').clientHeight
  const x = px + 374 > width && px > 374 ? px - 374 : Math.min(px + 14, width - 372)
  tip.style.left = Math.max(0, x) + 'px'
  tip.style.top = Math.max(0, Math.min(py + 14, height - 300)) + 'px'
  tip.hidden = false
}

// Similar by meaning (offline kNN) when the video is on the map; otherwise the in-browser title match.
function mapNeighbours(d) {
  const m = state.map?.maps?.text, r = d.m?.text
  if (!m || !(r >= 0)) return null
  const out = []
  for (let k = 0; k < 8; k++) { const j = m.docOf[m.nb[r * 8 + k]]; if (j >= 0) out.push([state.docs[j], m.nbSim[r * 8 + k]]) }
  return out
}

function select(i) {
  if (state.mode === 'atlas') {
    if (i >= 0) $('panel-body').scrollTop = 0
    else if (state.selected >= 0) showAtlasPanel(false)
  }
  state.selected = i
  if (!state.loaded) {
    requestDraw()
    const detail = $('detail')
    detail.replaceChildren()
    detail.hidden = i < 0
    if (i >= 0) {
      // The public row is enough to open the video while related results load.
      showAtlasPanel(true)
      mapVideo(i).then(d => {
        if (!state.loaded && i === state.selected && d) detail.replaceChildren(...videoHeader(d, true))
      })
      ensureArchive()
    }
    return
  }
  state.near = i >= 0 ? mapNeighbours(state.docs[i]) || neighbours(state.docs, state.docs[i]) : []
  for (const li of $('results').children) li.classList.toggle('current', Number(li.dataset.i) === i)
  for (const [j, node] of state.listNodes) node.classList.toggle('current', j === i)
  renderDetail(); requestDraw()
}

function center(i) {
  if (state.mode === 'atlas') { mosaic.focus(i); return }
  if (state.mode === 'list') { scrollListTo(i); return }
  const { width, height } = size()
  state.view.x = (width + leftInset(width)) / 2 - state.pos[i * 2] * state.view.s
  state.view.y = height / 2 - state.pos[i * 2 + 1] * (state.view.sY ?? state.view.s)
  requestDraw()
}

const quote = (v) => /[\s"]/.test(v) ? `"${String(v).replaceAll('"', '')}"` : String(v)
function addFilter(token, value) {
  const q = $('q')
  q.value = (q.value.trim() + ' ' + `${token}:${quote(value)}`).trim()
  runQuery()
}

// The hover card uses the same image and title, without focusable links.
function videoHeader(d, linked = false) {
  const tag = linked ? 'a' : 'div'
  const media = el(tag), title = el(tag, 'video-title', d.title || 'Untitled')
  const img = el('img'); img.alt = ''; img.src = `https://i.ytimg.com/vi/${d.id}/hqdefault.jpg`
  media.append(img)
  if (linked) for (const link of [media, title]) {
    link.href = `https://www.youtube.com/watch?v=${d.id}`
    link.target = '_blank'; link.rel = 'noopener noreferrer'
  }
  return [media, title]
}

function renderDetail() {
  const box = $('detail')
  if (state.selected < 0) { box.hidden = true; box.replaceChildren(); return }
  const d = state.docs[state.selected]
  const dl = el('dl')
  for (const [k, v] of [['Channel', d.channel || '–'], ['Duration', formatDuration(d.seconds)], ['Uploaded', uploadedText(d)], ['Found', formatDate(d.found)],
    ['Topic', CATS.topic.key(d)], ...(state.map ? [['Meaning', `${CATS.meaning.key(d)} › ${CATS.meaningSub.key(d)}`], ...(state.map.maps.image ? [['Thumbnail content', CATS.visual.key(d)]] : []), ['Title kind', CATS.titleKind.key(d)]] : []), ['Thumbnail look', CATS.look.key(d)], ['Writing', d.script], ['Search term', d.term || '–'], ['Status', d.verified ? 'verified zero' : d.fromOldCrawler ? 'unverified (found by the 2024–25 crawler)' : 'unverified (looked like zero once)']]) dl.append(el('dt', '', k), el('dd', '', v))
  const actions = el('div', 'actions')
  const visual = state.mode === 'atlas' && state.map?.maps.image ? [['Same content', 'visual']] : []
  for (const [label, key] of [...visual, ['Same channel', 'channel'], ['Same topic', 'topic'], ...(state.map ? [['Same meaning', 'meaningSub']] : []), ['Same look', 'look'], ['Same term', 'term']]) {
    const b = el('button', '', label); b.type = 'button'
    b.addEventListener('click', () => addFilter(CATS[key].token, CATS[key].key(d)))
    actions.append(b)
  }
  if (state.mode !== 'atlas' && mosaic?.has(d.i)) {
    const b = el('button', '', 'Show in Map'); b.type = 'button'
    b.addEventListener('click', () => setMode('atlas', d.i))
    actions.append(b)
  }
  const close = el('button', '', 'Close'); close.type = 'button'; close.addEventListener('click', () => select(-1)); actions.append(close)
  const near = el('ol')
  for (const [n, s] of state.near) {
    if (state.mode === 'atlas' && !mosaic.has(n.i)) continue
    const li = el('li', '', `${n.title || 'Untitled'} (${Math.round(s * 100)}%)`); li.tabIndex = 0
    li.addEventListener('click', () => { select(n.i); center(n.i) })
    li.addEventListener('keydown', (e) => { if (e.key === 'Enter') { select(n.i); center(n.i) } })
    near.append(li)
  }
  const nav = el('div', 'nav'), at = state.order.indexOf(d.i), n = state.order.length
  const prev = el('button', '', 'Prev'); prev.type = 'button'; prev.title = 'Previous match (← or K)'; prev.addEventListener('click', () => step(-1))
  const next = el('button', '', 'Next'); next.type = 'button'; next.title = 'Next match (→ or J)'; next.addEventListener('click', () => step(1))
  prev.disabled = next.disabled = !n || (n === 1 && at === 0)
  nav.append(prev, el('span', 'count', at >= 0 ? `${(at + 1).toLocaleString('en-US')} of ${n.toLocaleString('en-US')}` : `not in ${n.toLocaleString('en-US')} matches`), next)
  box.replaceChildren(nav, ...videoHeader(d, true), dl, actions, el('h2', '', state.near.length ? (d.m?.text >= 0 ? 'Similar by meaning' : 'Similar titles') : 'No similar titles'), near)
  box.hidden = false
}

// ---------- search, results, facets ----------
let visual = { phrase: '', hits: new Map() }
function searchImages(phrase) {
  if (phrase === visual.phrase) return
  visual.controller?.abort()
  const request = visual = { phrase, hits: new Map(), pending: !!phrase, controller: new AbortController() }
  if (!phrase) return
  fetch('/api/visual', {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(phrase),
    signal: AbortSignal.any([request.controller.signal, AbortSignal.timeout(8000)])
  }).then(async response => {
    if (!response.ok) throw Error('Visual search unavailable')
    const { hits } = await response.json()
    // Preserve score order. Even the weakest returned match should stand out
    // against the rest of the map; scores are not percentages.
    const best = hits[0]?.score, range = best - hits.at(-1)?.score
    for (const { id, score } of hits) request.hits.set(id, range ? 1 - 0.65 * (best - score) / range : 1)
  }).catch(() => { request.failed = true }).finally(() => {
    request.pending = false
    if (visual === request && visualPhrase($('q').value) === phrase) runQuery()
  })
}
function visualStatus(count) {
  const status = $('visual-status')
  status.hidden = !visual.phrase
  if (status.hidden) return
  status.textContent = visual.failed ? 'Visual search unavailable · text only'
    : visual.pending ? 'Searching thumbnails…'
    : count === null ? 'Applying filters…'
    : `${count} visual match${count === 1 ? '' : 'es'}${state.loaded ? '' : ' · loading text results…'}`
}
// Show image hits even before the archive arrives. Never show unfiltered
// candidates for queries whose constraints require the document metadata.
function previewImageSearch() {
  const filtered = parseQuery(state.query).some(p => p.key || p.negate)
  const strengths = new Map()
  if (state.mode === 'atlas' && mapIds) {
    if (!filtered && visual.hits.size) {
      const mask = new Uint8Array(mapIds.length)
      for (let i = 0; i < mapIds.length; i++) {
        const strength = visual.hits.get(mapIds[i])
        if (!strength || (state.area && !state.area[i])) continue
        strengths.set(i, strength); mask[i] = 1
      }
      mosaic.filter(mask, strengths)
    } else mosaic.filter(state.area)
    requestDraw()
  }
  visualStatus(filtered ? null : strengths.size)
}
function runQuery() {
  state.query = $('q').value
  if (state.visualEnabled) searchImages(visualPhrase(state.query))
  if (!state.loaded) {
    previewImageSearch()
    saveView()
    if (state.query || state.area || state.mode !== 'atlas') ensureArchive()
    return
  }
  state.resultLimit = 80
  const groups = { topic: CATS.topic.key, look: CATS.look.key, meaning: CATS.meaning.key, sub: CATS.meaningSub.key, visual: CATS.visual.key, kind: CATS.titleKind.key, repost: CATS.repost.key, gone: CATS.gone.key, reuse: CATS.reuse.key }
  state.textMatch = matcher(state.query, groups)
  state.match = visual.hits.size ? matcher(state.query, groups, visual.hits) : state.textMatch
  const inAtlas = state.mode === 'atlas'
  state.matched = state.match || state.area || inAtlas ? Uint8Array.from(state.docs, d =>
    (!inAtlas || mosaic.has(d.i)) && (!state.match || state.match(d)) && (!state.area || state.area[d.i]) ? 1 : 0) : null
  const strengths = new Map()
  if (visual.hits.size) {
    for (const d of state.docs) {
      if (!state.matched[d.i] || !visual.hits.has(d.id)) continue
      strengths.set(d.i, state.textMatch(d) ? 1 : visual.hits.get(d.id))
    }
  }
  visualStatus(strengths.size)
  if (inAtlas) mosaic.filter(state.matched, strengths)
  state.listDirty = true
  renderResults(); renderList(); renderFacets(); renderDetail(); saveView(); requestDraw()
}

function current() { return state.matched ? state.docs.filter((d) => state.matched[d.i]) : state.docs }

function renderResults() {
  const list = current()
  const channels = new Set(list.map((d) => d.channelId || d.channel)).size
  const verified = list.filter((d) => d.verified).length
  const scope = state.mode === 'atlas' ? mosaic.total.toLocaleString('en-US') + ' on the map' : state.docs.length.toLocaleString('en-US') + ' videos'
  $('summary').textContent = `${list.length.toLocaleString('en-US')} of ${scope} · ${channels.toLocaleString('en-US')} channels · ${verified.toLocaleString('en-US')} verified`
  const chip = $('area')
  chip.hidden = !state.area
  if (state.area) {
    const clear = el('button', '', 'Clear area'); clear.type = 'button'; clear.title = 'Show all matches again (Esc clears everything)'; clear.addEventListener('click', clearArea)
    chip.replaceChildren(el('span', '', 'Area selection'), clear)
  }
  const ol = $('results')
  const all = rankMatches(list, state.query, visual.hits, state.textMatch)
  if (state.mode !== 'list') state.order = all.map((d) => d.i)
  const sorted = all.slice(0, state.resultLimit)
  const frag = document.createDocumentFragment()
  for (const d of sorted) {
    const li = el('li', d.i === state.selected ? 'current' : ''); li.tabIndex = 0; li.dataset.i = d.i
    const img = el('img'); img.alt = ''; img.loading = 'lazy'; img.src = `https://i.ytimg.com/vi/${d.id}/mqdefault.jpg`
    const text = el('div'); text.append(el('div', 't', d.title || 'Untitled'), el('div', 'meta', describe(d)))
    if (visual.hits.has(d.id)) text.append(el('div', 'visual-hit', state.textMatch(d) ? 'Text + visual' : 'Visual match'))
    li.append(img, text)
    li.addEventListener('mouseenter', () => { state.hot = d.i; requestDraw() })
    li.addEventListener('mouseleave', () => { state.hot = -1; requestDraw() })
    li.addEventListener('click', () => { select(d.i); center(d.i) })
    li.addEventListener('keydown', (e) => { if (e.key === 'Enter') { select(d.i); center(d.i) } })
    frag.append(li)
  }
  if (list.length > sorted.length) {
    const li = el('li', 'more'), b = el('button', 'more-button', `Show ${Math.min(200, list.length - sorted.length).toLocaleString('en-US')} more of ${(list.length - sorted.length).toLocaleString('en-US')} remaining`)
    b.type = 'button'; b.addEventListener('click', () => { state.resultLimit += 200; renderResults() })
    li.append(b); frag.append(li)
  }
  ol.replaceChildren(frag)
}

function renderFacets() {
  const list = current()
  const frag = document.createDocumentFragment()
  const visual = state.mode === 'atlas' && state.map?.maps.image ? ['visual'] : []
  for (const key of [...visual, ...(state.map ? ['meaning', 'gone', 'reuse', 'titleKind', 'repost'] : []), 'topic', 'look', 'script', 'year', 'duration', 'channel', 'term', 'status']) {
    const cat = CATS[key]
    let rows = countBy(list, cat.key)
    if (cat.sort) rows.sort((a, b) => String(b[0]).localeCompare(String(a[0])))
    if (cat.order) rows.sort((a, b) => cat.order.indexOf(a[0]) - cat.order.indexOf(b[0]))
    const open = state.expanded.has(key)
    const shown = open ? rows.slice(0, 500) : rows.slice(0, 10)
    const max = Math.max(1, ...shown.map(([, n]) => n))
    const section = el('section', 'facet')
    section.append(el('h2', '', `${cat.label} · ${rows.length}`))
    for (const [value, n] of shown) {
      const b = el('button'); b.type = 'button'; b.title = `Filter: ${cat.token}:${value}`
      const bar = el('span', 'bar'), fill = el('i'); fill.style.width = (n / max * 100) + '%'; bar.append(fill)
      b.append(el('span', '', String(value)), bar, el('span', '', n.toLocaleString('en-US')))
      b.addEventListener('click', () => addFilter(cat.token, value))
      section.append(b)
    }
    if (rows.length > 10) {
      const hidden = rows.length - shown.length
      const b = el('button', 'more-button', open ? (hidden > 0 ? `Show fewer · ${hidden.toLocaleString('en-US')} not listed` : 'Show fewer') : `+ ${(rows.length - 10).toLocaleString('en-US')} more`)
      b.type = 'button'; b.setAttribute('aria-expanded', String(open))
      b.addEventListener('click', () => { if (open) state.expanded.delete(key); else state.expanded.add(key); renderFacets() })
      section.append(b)
    }
    frag.append(section)
  }
  $('facets').replaceChildren(frag)
}

// ---------- list view ----------
// User request 2026-12-06: a List view, first in the row: every matching video as one tight row (thumbnail, title, upload
// date, channel). Filtered by the search box and the Show menu, sorted by the Sort menu or the column headings. Only the
// rows on screen (plus a few) exist in the page, so 200k+ rows scroll smoothly and load only the thumbnails in view.
// Approximate uploads (only a relative age known) sort by the middle of their range; missing values always go last.
const uploadKey = (d) => Number.isFinite(d.upload) ? d.upload : d.approx ? (d.approx.lo + d.approx.hi) / 2 : NaN
// Age when found (user request 2026-12-08): found time minus upload time; an approximate upload uses the middle of its range.
const ageKey = (d) => d.found ? d.found - uploadKey(d) : NaN
const titleKey = (d) => d.title.toLowerCase(), channelKey = (d) => (d.channel || '').toLowerCase()
const meaningKey = (d) => state.map && d.m?.text >= 0 ? CATS.meaning.key(d).toLowerCase() : ''
const SORTS = {
  newest: { label: 'Newest upload', key: uploadKey, dir: -1, col: 'upload' },
  oldest: { label: 'Oldest upload', key: uploadKey, dir: 1, col: 'upload' },
  found: { label: 'Recently found', key: (d) => d.found || NaN, dir: -1, col: 'found' },
  foundOld: { label: 'First found', key: (d) => d.found || NaN, dir: 1, col: 'found' },
  ageOld: { label: 'Oldest when found', key: ageKey, dir: -1, col: 'age' },
  ageYoung: { label: 'Youngest when found', key: ageKey, dir: 1, col: 'age' },
  title: { label: 'Title A–Z', key: titleKey, dir: 1, col: 'title' },
  titleZ: { label: 'Title Z–A', key: titleKey, dir: -1, col: 'title' },
  channel: { label: 'Channel A–Z', key: channelKey, dir: 1, col: 'channel' },
  channelZ: { label: 'Channel Z–A', key: channelKey, dir: -1, col: 'channel' },
  // Meaning cluster column (user request 2026-12-11); videos not on the map yet sort last.
  meaning: { label: 'Meaning cluster A–Z', key: meaningKey, dir: 1, col: 'meaning' },
  meaningZ: { label: 'Meaning cluster Z–A', key: meaningKey, dir: -1, col: 'meaning' },
  longest: { label: 'Longest', key: (d) => d.seconds || NaN, dir: -1, col: 'duration' },
  shortest: { label: 'Shortest', key: (d) => d.seconds || NaN, dir: 1, col: 'duration' }
}
const SHOWS = { all: 'All videos', verified: 'Verified only', unverified: 'Unverified hints only' }
const ROW = 40
const missing = (v) => v === '' || v === undefined || Number.isNaN(v)
function listIds(docs, matched, sortName, show) {
  const s = SORTS[sortName] || SORTS.newest, ids = [], key = new Array(docs.length)
  for (const d of docs) {
    if (matched && !matched[d.i]) continue
    if ((show === 'verified' && !d.verified) || (show === 'unverified' && d.verified)) continue
    ids.push(d.i); key[d.i] = s.key(d)
  }
  ids.sort((a, b) => {
    const x = key[a], y = key[b], mx = missing(x), my = missing(y)
    if (mx || my) return mx && my ? a - b : mx ? 1 : -1
    return x < y ? -s.dir : x > y ? s.dir : a - b
  })
  return Uint32Array.from(ids)
}
const listDate = (d) => Number.isFinite(d.upload) ? formatDate(d.upload) : d.approx ? '≈ ' + d.year.replace(' (approx.)', '') : '–'
function listRow(d) {
  const row = el('div', 'lrow'); row.setAttribute('role', 'listitem'); row.tabIndex = 0
  const img = el('img'); img.alt = ''; img.decoding = 'async'; img.src = `https://i.ytimg.com/vi/${d.id}/default.jpg`
  const t = el('div', 't'); t.title = d.title
  // The title shortens with "…" on its own, so the hint tag after it (user request 2026-12-08) always stays in view.
  t.append(el('span', 'tt', d.title || 'Untitled'))
  if (visual.hits.has(d.id)) t.append(el('span', 'tag', 'visual'))
  // Hints are only "looked like zero once": always marked, never shown as verified.
  if (!d.verified) { const tag = el('span', 'tag', 'hint'); tag.title = 'Unverified: looked like zero views once'; t.append(tag) }
  const u = el('div', 'u', listDate(d)); u.title = 'Uploaded ' + uploadedText(d)
  // The channel filters the list when clicked, like the facets on the right.
  // User request 2026-12-08: writing system, channel size and search term columns removed again.
  const pick = (cls, text, title, token, value) => {
    if (!value) return el('div', cls, text)
    const b = el('button', cls, text); b.type = 'button'; b.title = title; b.tabIndex = -1
    b.addEventListener('click', (e) => { e.stopPropagation(); addFilter(token, value) })
    return b
  }
  const len = el('div', 'n', d.seconds ? formatDuration(d.seconds) : '–')
  const channel = pick('c', d.channel || 'unknown channel', `Show only ${d.channel}`, 'channel', d.channel)
  // When the video entered the archive (user request 2026-12-08); the exact time in UTC on hover.
  const a = ageKey(d), age = el('div', 'n', Number.isFinite(a) ? (Number.isFinite(d.upload) ? '' : '≈ ') + ageLabel(Math.max(0, a) / DAY) : '–')
  age.title = 'Age when found'
  // Order (user request 2026-12-08): uploaded, age, then length just before the channel. Found column removed again (user
  // request 2026-12-12); sorting by when a video was found stays in the Sort menu.
  // Meaning cluster last (user request 2026-12-11); clicking it filters the list to that cluster.
  const onMap = state.map && d.m?.text >= 0, cluster = onMap ? CATS.meaning.key(d) : ''
  const meaning = pick('c m', onMap ? cluster : '–', `Show only ${cluster}`, 'meaning', cluster)
  row.append(img, t, u, age, len, channel, meaning)
  row.addEventListener('click', () => select(d.i))
  row.addEventListener('keydown', (e) => { if (e.key === 'Enter') select(d.i) })
  return row
}
function renderList() {
  if (state.mode !== 'list' || !state.loaded) return
  if (state.listDirty) {
    state.listDirty = false
    state.listIds = listIds(state.docs, state.matched, state.sort, state.show)
    state.order = Array.from(state.listIds)
    const n = state.listIds.length, rows = $('list-rows')
    rows.replaceChildren(); state.listNodes.clear()
    if (!n) rows.append(el('p', 'list-empty', 'No videos match. Clear the search or choose All videos.'))
    rows.style.height = n * ROW + 'px'
    $('list-body').scrollTop = 0
    $('list-count').textContent = `${n.toLocaleString('en-US')} videos`
    const s = SORTS[state.sort]
    for (const b of document.querySelectorAll('#list-head [data-sort]')) { b.classList.toggle('on', s.col === b.dataset.sort); b.classList.toggle('asc', s.dir > 0) }
  }
  drawListRows()
}
// User request 2026-12-11: the right panel can be resized by its left edge, dragged by its grip to float anywhere (then resized
// on any edge), and docked again by double-clicking the grip or dropping it at the right edge of the window. Kept in localStorage.
const PANEL_KEY = 'yt0.panel', PANEL_W = 460, PANEL_MIN_W = 280, PANEL_MIN_H = 200
const phone = () => matchMedia('(max-width: 800px)').matches
function readStored(key) { try { return JSON.parse(localStorage.getItem(key) || 'null') } catch { return null } }
function writeStored(key, value) { try { value == null ? localStorage.removeItem(key) : localStorage.setItem(key, JSON.stringify(value)) } catch {} }
let syncPanel
function setupPanel() {
  const panel = $('panel'), body = document.body, grip = $('panel-grip')
  for (const side of ['w', 'e', 's', 'se']) { const h = el('div', 'ph ph-' + side); h.dataset.side = side; panel.append(h) }
  const defaultWidth = () => state.mode === 'atlas' ? 340 : PANEL_W
  let key, p
  syncPanel = () => {
    const next = state.mode === 'atlas' ? 'yt0.atlasPanel' : PANEL_KEY
    if (key === next) return
    key = next
    p = { floating: false, w: defaultWidth(), x: 0, y: 0, h: 0, ...readStored(key) }
    apply(false)
  }
  const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v))
  function apply(save) {
    const W = innerWidth, H = innerHeight
    p.w = clamp(Math.round(p.w), PANEL_MIN_W, Math.max(PANEL_MIN_W, W - (p.floating ? 40 : 320)))
    body.style.setProperty('--panel-w', p.w + 'px')
    if (p.floating) {
      p.h = clamp(Math.round(p.h || H - 40), PANEL_MIN_H, H - 20)
      // Always keep the grip reachable on screen.
      p.x = clamp(Math.round(p.x), 40 - p.w, W - 40); p.y = clamp(Math.round(p.y), 0, H - 30)
      for (const [k, v] of [['--px', p.x], ['--py', p.y], ['--pw', p.w], ['--ph', p.h]]) panel.style.setProperty(k, v + 'px')
    }
    panel.classList.toggle('floating', p.floating); body.classList.toggle('panel-floating', p.floating)
    requestDraw(); if (state.mode === 'list') drawListRows()
    if (save) writeStored(key, p)
  }
  function track(e, onMove, onEnd) {
    e.preventDefault(); try { e.target.setPointerCapture(e.pointerId) } catch {} body.classList.add('panel-busy')
    const move = (m) => onMove(m.clientX - e.clientX, m.clientY - e.clientY, m)
    const up = (u) => { e.target.removeEventListener('pointermove', move); e.target.removeEventListener('pointerup', up); e.target.removeEventListener('pointercancel', up); body.classList.remove('panel-busy'); onEnd?.(u); apply(true) }
    e.target.addEventListener('pointermove', move); e.target.addEventListener('pointerup', up); e.target.addEventListener('pointercancel', up)
  }
  grip.addEventListener('pointerdown', (e) => {
    if (phone() || e.button !== 0) return
    const r = panel.getBoundingClientRect(), start = { ...p }
    let moved = false
    panel.classList.add('moving')
    const DOCK_ZONE = 24
    track(e, (dx, dy, m) => {
      if (!moved && Math.hypot(dx, dy) < 6) return
      // A white line on the window's right edge while letting go there would dock the panel (user request 2026-12-12).
      body.classList.toggle('dock-hint', m.clientX >= innerWidth - DOCK_ZONE)
      moved = true
      // Undocking keeps the panel where it was, a little lower so the drag is visible.
      if (!start.floating) Object.assign(start, { floating: true, x: r.left, y: r.top + 12, h: r.height - 24 })
      Object.assign(p, start, { x: start.x + dx, y: start.y + dy }); apply(false)
    }, (u) => {
      panel.classList.remove('moving'); body.classList.remove('dock-hint')
      // Dropped with the pointer at the window's right edge: dock again.
      if (moved && u.clientX >= innerWidth - DOCK_ZONE) p.floating = false
    })
  })
  grip.addEventListener('dblclick', () => { if (!phone()) { p.floating = false; apply(true) } })
  panel.addEventListener('pointerdown', (e) => {
    const side = e.target.dataset?.side
    if (!side || !e.target.classList.contains('ph') || phone() || e.button !== 0) return
    const start = { ...p }, r = panel.getBoundingClientRect()
    if (!start.floating) start.x = r.left
    panel.classList.add('sizing-' + side)
    track(e, (dx, dy) => {
      if (side === 'w') { const w = clamp(start.w - dx, PANEL_MIN_W, innerWidth - (p.floating ? 40 : 320)); p.w = w; if (p.floating) p.x = start.x + start.w - w }
      if (side === 'e' || side === 'se') p.w = start.w + dx
      if (side === 's' || side === 'se') p.h = Math.max(PANEL_MIN_H, start.h + dy)
      apply(false)
    }, () => panel.classList.remove('sizing-' + side))
  })
  // Double-clicking the left edge goes back to the default width.
  panel.addEventListener('dblclick', (e) => { if (e.target.classList?.contains('ph-w')) { p.w = defaultWidth(); apply(true) } })
  window.addEventListener('resize', () => apply(false))
  syncPanel()
}
// User request 2026-12-11: dividers in the list header, which resize the column on their left. Widths in localStorage; the
// last visible column takes the rest of the row; double-click a divider to go back to the automatic widths.
const COLS_KEY = 'yt0.listCols', COL_DEFAULT = { title: 260, upload: 92, age: 62, duration: 66, channel: 120, meaning: 160 }, COL_MIN = { title: 80 }
function setupListColumns() {
  const list = $('list'), head = $('list-head'), cells = [...head.children]
  const key = (c) => c.dataset.sort || c.querySelector('[data-sort]')?.dataset.sort || 'thumb'
  let widths = readStored(COLS_KEY)
  const grips = cells.slice(1, -1).map((c) => { const g = el('div', 'col-grip'); g.title = 'Drag to resize · double-click for automatic widths'; g.dataset.col = key(c); head.append(g); return g })
  const visible = () => cells.filter((c) => getComputedStyle(c).display !== 'none')
  function template() {
    const vis = visible()
    list.classList.toggle('sized', !!widths)
    if (widths) list.style.setProperty('--cols', vis.map((c, i) => key(c) === 'thumb' ? '64px' : i === vis.length - 1 ? 'minmax(60px, 1fr)' : (widths[key(c)] ?? COL_DEFAULT[key(c)]) + 'px').join(' '))
    // Each divider sits in the middle of the gap after its column; hidden columns have none.
    const left = head.getBoundingClientRect().left, gap = parseFloat(getComputedStyle(head).columnGap) || 0
    for (const g of grips) {
      const c = cells.find((x) => key(x) === g.dataset.col), i = vis.indexOf(c)
      g.hidden = i < 0 || i === vis.length - 1
      if (!g.hidden) g.style.left = (vis[i + 1].getBoundingClientRect().left - left - gap / 2) + 'px'
    }
  }
  head.addEventListener('pointerdown', (e) => {
    const g = e.target.closest?.('.col-grip')
    if (!g || e.button !== 0) return
    e.preventDefault(); e.stopPropagation(); try { g.setPointerCapture(e.pointerId) } catch {} g.classList.add('on'); document.body.classList.add('panel-busy')
    const vis = visible(), col = g.dataset.col
    // The first drag fixes every visible column at its current width.
    // (Read from the grid's resolved tracks: the headings themselves are only as wide as their text.)
    if (!widths) { const tracks = getComputedStyle(head).gridTemplateColumns.split(' ').map(parseFloat); widths = {}; vis.forEach((c, i) => { if (key(c) !== 'thumb' && tracks[i] > 0) widths[key(c)] = Math.round(tracks[i]) }) }
    const start = widths[col] ?? COL_DEFAULT[col]
    const gap = parseFloat(getComputedStyle(head).columnGap) || 0, cs = getComputedStyle(head)
    const room = head.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight) - gap * (vis.length - 1) - 60
    const others = vis.slice(0, -1).reduce((s, c) => s + (key(c) === 'thumb' ? 64 : key(c) === col ? 0 : (widths[key(c)] ?? COL_DEFAULT[key(c)])), 0)
    const move = (m) => { widths[col] = Math.round(Math.max(COL_MIN[col] ?? 40, Math.min(room - others, start + m.clientX - e.clientX))); template() }
    const up = () => { g.removeEventListener('pointermove', move); g.removeEventListener('pointerup', up); g.removeEventListener('pointercancel', up); g.classList.remove('on'); document.body.classList.remove('panel-busy'); writeStored(COLS_KEY, widths) }
    g.addEventListener('pointermove', move); g.addEventListener('pointerup', up); g.addEventListener('pointercancel', up)
    template()
  })
  // A click on a divider must not sort the column under it.
  head.addEventListener('click', (e) => { if (e.target.closest?.('.col-grip')) e.stopPropagation() }, true)
  head.addEventListener('dblclick', (e) => { if (e.target.closest?.('.col-grip')) { widths = null; writeStored(COLS_KEY, null); list.style.removeProperty('--cols'); template() } })
  new ResizeObserver(() => template()).observe(list)
  template()
}
function drawListRows() {
  const body = $('list-body'), rows = $('list-rows'), ids = state.listIds
  const from = Math.max(0, Math.floor(body.scrollTop / ROW) - 8), to = Math.min(ids.length, Math.ceil((body.scrollTop + body.clientHeight) / ROW) + 8)
  const keep = new Map()
  for (let k = from; k < to; k++) {
    const i = ids[k], node = state.listNodes.get(i) || listRow(state.docs[i])
    node.style.transform = `translateY(${k * ROW}px)`
    node.classList.toggle('current', i === state.selected)
    keep.set(i, node)
  }
  for (const [i, node] of state.listNodes) if (!keep.has(i)) node.remove()
  for (const node of keep.values()) if (!node.isConnected) rows.append(node)
  state.listNodes = keep
}
function scrollListTo(i) {
  const k = state.listIds.indexOf(i), body = $('list-body')
  if (k < 0) return
  if (k * ROW < body.scrollTop || (k + 1) * ROW > body.scrollTop + body.clientHeight) body.scrollTop = k * ROW - body.clientHeight / 2 + ROW / 2
  drawListRows()
}

// ---------- controls & URL state ----------
function fill(select, options, value) {
  select.replaceChildren(...Object.entries(options).map(([k, v]) => { const o = el('option', '', v.label ?? v); o.value = k; return o }))
  select.value = value
}
function saveView() {
  const url = viewPath(state, null, location.pathname === '/')
  if (url !== location.pathname + location.search + location.hash) history.replaceState(null, '', url)
}
function readView(p) {
  // Meaning and Visual are hidden for now (user request 2026-12-06), so old links to them open the default view.
  if (MODES.includes(p.get('mode'))) state.mode = p.get('mode')
  if (SORTS[p.get('sort')]) state.sort = p.get('sort')
  if (SHOWS[p.get('show')]) state.show = p.get('show')
  if (CATS[p.get('group')]) state.group = p.get('group')
  for (const key of ['x', 'y']) if (NUMS[p.get(key)]) state[key] = p.get(key)
  const k = Number(p.get('k')); if ([8, 16, 24, 32, 48, 64].includes(k)) state.k = k
  if (p.get('q')) $('q').value = p.get('q')
}
const MAP_MODES = ['meaning', 'visual']
const MODES = ['list', 'scatter', 'galaxy', 'atlas']
const MAP_GROUPS = ['meaning', 'meaningSub', 'visual', 'titleKind', 'gone', 'reuse', 'repost']
// Share a pending hover lookup with a click. Keep only a small recent cache;
// once the archive is ready, previews come from its local ID join.
const mapRows = new Map()
function mapVideo(i) {
  const id = mapIds[i]
  if (!mapRows.has(id)) {
    if (mapRows.size >= 64) mapRows.delete(mapRows.keys().next().value)
    const row = fetch('/api/videos?id=' + encodeURIComponent(id), { signal: AbortSignal.timeout(10_000) })
      .then(r => r.ok ? r.json() : null)
      .then(data => {
        const video = data?.videos?.[0]
        if (video?.videoId !== id) { mapRows.delete(id); return null }
        return { id, title: decodeEntities(video.title) }
      }).catch(() => { mapRows.delete(id); return null })
    mapRows.set(id, row)
  }
  return mapRows.get(id)
}
let previewTimer
function previewAtlas(i) {
  const preview = $('atlas-preview')
  clearTimeout(previewTimer)
  previewTimer = null
  preview.hidden = true
  preview.replaceChildren()
  if (i < 0 || document.body.matches('.atlas-expanded, .atlas-clean')) return
  // Only request a thumbnail after the pointer settles on one cell.
  const timer = previewTimer = setTimeout(async () => {
    const d = state.loaded ? state.docs[i] : await mapVideo(i)
    if (!d || timer !== previewTimer) return
    preview.replaceChildren(...videoHeader(d))
    preview.hidden = false
  }, 130)
}
function showAtlasPanel(open) {
  previewAtlas(-1)
  document.body.classList.toggle('atlas-expanded', open)
  const button = $('atlas-panel')
  button.setAttribute('aria-expanded', String(open))
  button.title = open ? 'Collapse panel' : 'Show matches'
  button.setAttribute('aria-label', button.title)
}
function toggleAtlasControls(hide = !document.body.classList.contains('atlas-clean')) {
  const toggle = $('atlas-ui'), label = hide ? 'Show controls' : 'Hide controls'
  if (hide) {
    previewAtlas(-1)
    if (document.activeElement?.closest('#left, #panel')) toggle.focus({ preventScroll: true })
  }
  $('left').inert = $('panel').inert = hide
  document.body.classList.toggle('atlas-clean', hide)
  toggle.title = label + ' (Tab or H)'
  toggle.setAttribute('aria-label', label)
  toggle.setAttribute('aria-expanded', String(!hide))
}
function pressModes() {
  document.body.classList.toggle('scatter', state.mode === 'scatter')
  document.body.classList.toggle('mapmode', MAP_MODES.includes(state.mode))
  document.body.classList.toggle('listmode', state.mode === 'list')
  document.body.classList.toggle('atlasmode', state.mode === 'atlas')
  showTool()
  syncPanel?.()
  toggleAtlasControls(false)
  if (state.mode !== 'atlas') showAtlasPanel(false)
  $('fit').textContent = 'Fit'
  $('atlas').hidden = state.mode !== 'atlas'
  $('list').hidden = state.mode !== 'list'
  for (const m of [...MODES, ...MAP_MODES]) $('mode-' + m).setAttribute('aria-pressed', String(state.mode === m))
  // User request 2026-12-06: Meaning and Visual hidden for now (the code and /api/map stay; Group by still offers the clusters).
  $('mode-meaning').hidden = $('mode-visual').hidden = true
}
function setMode(mode, focus = -1) {
  const previous = state.mode
  if (mode === 'atlas' && !mosaic) return
  mosaic?.leave()
  state.hover = state.hot = -1; showTooltip(-1)
  state.mode = mode
  pressModes()
  if (mode === 'atlas') {
    if (!mosaic.has(state.selected)) select(-1)
    mosaic.open(focus)
  }
  if (previous === 'atlas' || mode === 'atlas') {
    runQuery()
    if (mode === 'atlas') $('panel-body').scrollTop = 0
  }
  else if (state.loaded && (previous === 'list' || mode === 'list')) { state.listDirty = true; renderResults(); renderList(); renderDetail() }
  layout(); saveView()
}

function wire() {
  fill($('group'), CATS, state.group)
  fill($('x'), NUMS, state.x)
  fill($('y'), NUMS, state.y)
  fill($('k'), Object.fromEntries([8, 16, 24, 32, 48, 64].map((n) => [n, `${n} clusters`])), String(state.k))
  $('atlas-ui').addEventListener('click', () => toggleAtlasControls())
  $('atlas-panel').addEventListener('click', () => {
    const open = !document.body.classList.contains('atlas-expanded')
    showAtlasPanel(open)
    if (open) ensureArchive()
  })
  $('brand').querySelector('a').addEventListener('click', e => {
    if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return
    e.preventDefault()
    resetView()
  })
  for (const m of MAP_MODES) $('mode-' + m).addEventListener('click', () => setMode(m))
  fill($('sort'), SORTS, state.sort)
  fill($('show'), SHOWS, state.show)
  $('sort').addEventListener('change', (e) => { state.sort = e.target.value; state.listDirty = true; renderList(); saveView() })
  $('show').addEventListener('change', (e) => { state.show = e.target.value; state.listDirty = true; renderList(); saveView() })
  // Column headings sort too: a second click on the same column reverses it.
  for (const b of document.querySelectorAll('#list-head [data-sort]')) b.addEventListener('click', () => {
    const col = b.dataset.sort, cur = SORTS[state.sort]
    state.sort = Object.keys(SORTS).find((k) => SORTS[k].col === col && (cur.col !== col || k !== state.sort))
    $('sort').value = state.sort; state.listDirty = true; renderList(); saveView()
  })
  let scrolling = false
  $('list-body').addEventListener('scroll', () => { if (!scrolling) { scrolling = true; requestAnimationFrame(() => { scrolling = false; drawListRows() }) } })
  window.addEventListener('resize', () => { if (state.mode === 'list') drawListRows() })
  setupPanel(); setupListColumns()
  $('fit').addEventListener('click', fit)
  setBoxMode(state.boxMode)
  $('random').addEventListener('click', randomVideo)
  $('copy').addEventListener('click', copyLink)
  $('reset').addEventListener('click', resetView)
  $('group').addEventListener('change', (e) => { state.group = e.target.value; layout(); saveView() })
  $('x').addEventListener('change', (e) => { state.x = e.target.value; layout(); saveView() })
  $('y').addEventListener('change', (e) => { state.y = e.target.value; layout(); saveView() })
  $('k').addEventListener('change', (e) => {
    state.k = Number(e.target.value)
    if (!state.loaded) return
    computeTopics()
    runQuery(); renderDetail(); layout(); saveView()
  })
  let timer
  $('q').addEventListener('input', () => {
    clearTimeout(timer)
    if (!$('q').value) runQuery()
    else timer = setTimeout(runQuery, state.visualEnabled ? 280 : 120)
  })
  // Clear button, shown whenever there is text (user request 2026-12-12; the browser's own only appeared on hover).
  $('q-clear').addEventListener('click', (e) => { e.preventDefault(); const q = $('q'); q.value = ''; q.dispatchEvent(new Event('input')); q.focus() })
}

async function startMap() {
  const [{ createAtlas }, response] = await Promise.all([
    import('./atlas.js'), fetch('/api/atlas', { signal: AbortSignal.timeout(30_000) })
  ])
  if (response.status === 404) return
  if (!response.ok) throw Error('Thumbnail map request failed')
  const index = await response.json()
  mosaic = createAtlas($('atlas'), index, null, {
    invalidate: requestDraw, boxing: boxTool, preview: previewAtlas,
    select(i) {
      if (i < 0 || (i === state.selected && document.body.matches('.atlas-expanded:not(.atlas-clean)'))) {
        select(-1)
        return
      }
      toggleAtlasControls(false)
      showAtlasPanel(true)
      select(i)
    },
    area(mask) {
      if (!mask.some((v, i) => v && (!state.match || state.match(state.docs[i])))) return
      state.area = mask
      runQuery()
      if (state.loaded) select(state.order[0])
    }
  })
  mapIds = index.ids
  state.visualEnabled = response.headers.get('x-visual-search') === '1'
  if (state.visualEnabled) {
    $('q').placeholder = 'Search text or thumbnails'
    $('q').title = 'Words also search thumbnail images on this server. Use title: for titles only.'
  }
}

function showRetry(message, retry) {
  const button = el('button', '', 'Retry')
  button.onclick = retry
  $('loading').replaceChildren(message + ' ', button)
  $('loading').hidden = false
}

// All archive consumers share one load. The map can still draw, pan, zoom
// and preview single videos while this runs or if the download fails.
function ensureArchive() {
  if (state.loaded) return Promise.resolve()
  if (archiveLoad) return archiveLoad
  const pill = $('loading')
  pill.textContent = 'Loading archive…'
  pill.hidden = false
  const controller = new AbortController()
  archiveLoad = prepareArchive(controller.signal).catch(error => {
    controller.abort()
    console.error(error)
    // Keep the failed attempt latched: typing or switching views must not
    // restart the download. Only an explicit retry can start another one.
    showRetry('Could not load the archive.', () => {
      Object.assign(progress, { count: 0, files: {}, stage: 'download', prep: 0, pages: 0 })
      archiveLoad = null
      ensureArchive()
    })
  })
  return archiveLoad
}

async function prepareArchive(signal) {
  const [snap, map, page] = await Promise.all([loadSnapshot(signal), loadMap(signal), fetchPage(null)])
  let rows, src = null
  if (snap) {
    progress.stage = 'newer'; showProgress()
    const fresh = snap.top ? await loadSince(snap.top, page) : page.videos
    const freshIds = new Set(fresh.map((v) => v.videoId))
    rows = [...fresh]; src = fresh.map(() => -1)
    snap.videos.forEach((v, j) => { if (!freshIds.has(v.videoId)) { rows.push(v); src.push(j) } })
    src = Int32Array.from(src)
  } else rows = await loadAll(page)
  state.map = map
  if (MAP_MODES.includes(state.mode) && !map) state.mode = defaults().mode
  if (!map && MAP_GROUPS.includes(state.group)) {
    state.group = 'topic'
    $('group').value = state.group
  }
  progress.count = rows.length; progress.stage = 'prep'; progress.prep = 0; showProgress()
  await nextFrame()
  const { docs, idf } = await buildDocsInSlices(rows, async f => {
    progress.prep = 0.8 * f; showProgress(); await nextFrame()
  })
  state.docs = docs; state.idf = idf
  // Keep the baked assignments, not a second archive of full video records.
  if (snap) state.baked = { snap: { topics: snap.topics, look: snap.look, pca: snap.pca }, src }
  await prepStep(0.85, attachMap)
  await prepStep(0.9, computeTopics)
  await prepStep(0.95, computeLooks)
  if (mosaic) {
    Object.assign(state, mosaic.attach(docs, state.selected, state.area))
    mapIds = null
    mapRows.clear()
  }
  state.loaded = true
  if (requestedMode && requestedMode !== state.mode) {
    mosaic?.leave()
    state.mode = requestedMode
    pressModes()
  }
  requestedMode = null
  if (state.selected >= 0) select(state.selected)
  runQuery()
  if (state.area && state.selected < 0 && state.order.length) select(state.order[0])
  $('loading').hidden = true
  document.body.classList.remove('loading')
  if (state.mode === 'atlas' || state.mode === 'list') return
  // User request 2026-11-21: videos appear in batches per frame instead of all at once. 500 per frame took over 400
  // frames at 206k videos, so since 2026-12-05 a batch is a 45th of the archive (at least 500): about 0.75 s.
  state.shown = 0
  layout(false)
  const batch = Math.max(500, Math.ceil(state.docs.length / 45))
  const reveal = () => { state.shown = Math.min(state.docs.length, state.shown + batch); requestDraw(); if (state.shown < state.docs.length) requestAnimationFrame(reveal) }
  requestAnimationFrame(reveal)
}

async function main() {
  const initial = viewParams(location)
  readView(initial)
  pressModes()
  // Keep the map visible when another layout is requested. Only the latest
  // choice takes effect when the archive is ready.
  for (const mode of MODES) $('mode-' + mode).addEventListener('click', () => {
    if (!state.started) {
      state.mode = mode
      pressModes()
      if (state.mapFailed && mode !== 'atlas') finishStartup(initial)
      return
    }
    if (state.loaded) {
      if (state.mode !== mode) setMode(mode)
      return
    }
    if (mode === 'atlas' && mosaic) {
      requestedMode = null
      if (state.mode !== mode) setMode(mode)
      else pressModes()
      return
    }
    requestedMode = mode
    for (const key of MODES) $('mode-' + key).setAttribute('aria-pressed', String(mode === key))
    ensureArchive()
  })
  await openDashboard(initial)
}

async function openDashboard(initial) {
  state.mapFailed = false
  $('loading').textContent = 'Loading map…'
  $('loading').hidden = state.mode !== 'atlas'
  try { await startMap() }
  catch (error) {
    console.warn('Thumbnail map unavailable:', error)
    if (state.mode === 'atlas') {
      state.mapFailed = true
      showRetry('Could not load the map.', () => openDashboard(initial))
      return
    }
  }
  finishStartup(initial)
}

function finishStartup(initial) {
  $('loading').hidden = true
  $('mode-atlas').hidden = !mosaic
  if (!mosaic && state.mode === 'atlas') state.mode = 'galaxy'
  pressModes()
  wire()
  state.started = true
  if (state.mode !== 'atlas') { ensureArchive(); return }

  const id = initial.get('v')
  const i = id ? mapIds.indexOf(id) : -1
  mosaic.open(i, initial)
  document.body.classList.remove('loading')
  // Shared queries and selections need metadata, but never block the first draw.
  if (i >= 0) select(i)
  if ($('q').value) runQuery()
}
main()

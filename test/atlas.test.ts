import { test } from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { gzipSync } from 'node:zlib'
import { createApp } from '../src/server.ts'
import { memory, temp } from './helpers.ts'

const grid = { count: 3, width: 2, height: 2, tile: 1024, max: 128, ids: ['third', 'missing', 'first'] }

test('Atlas joins by video ID even when archive order changes, grows or omits a cell', async () => {
  const { atlasIndex } = await import(new URL('../src/public/atlas.js', import.meta.url).href)
  const docs = ['new', 'first', 'third'].map((id, i) => ({ id, i }))
  const { cells, videos, total } = atlasIndex(grid, docs)
  assert.deepEqual([...cells], [-1, 2, 0])
  assert.deepEqual([...videos], [2, -1, 1])
  assert.equal(total, 2)
  assert.throws(() => atlasIndex({ ...grid, height: 1 }, docs), /dimensions/)
  assert.throws(() => atlasIndex({ ...grid, ids: ['first', 'first', 'third'] }, docs), /Duplicate/)
  assert.throws(() => atlasIndex(grid, []), /No matching/)
})

test('Atlas opens in a centered square with 12px clearance and returns to native crops on zoom', async () => {
  const { overviewScale } = await import(new URL('../src/public/atlas.js', import.meta.url).href)
  for (const [w, h] of [[1440, 900], [390, 844], [900, 900]]) {
    const { fit, min, rowScale } = overviewScale(w, h, 585, 525)
    const side = Math.min(w, h) - 24
    assert.equal(min, fit / 4)
    for (const p of [min, fit / 2, fit]) {
      assert.ok(Math.abs(p * 585 - side * p / fit) < 1e-8)
      assert.ok(Math.abs(rowScale(p) * 525 - p * 585) < 1e-8)
    }
    assert.equal(rowScale(fit * 2), fit * 2)
  }
})

test('layout URLs omit defaults, remember searches and keep old bookmarks readable', async () => {
  const { defaults, viewPath, viewParams } = await import(new URL('../src/public/core.js', import.meta.url).href)
  const parse = (path: string) => viewParams(new URL(path, 'https://example.test'))
  for (const [mode, path] of Object.entries({ list: '/lists', galaxy: '/clusters', scatter: '/axes', atlas: '/map' })) {
    assert.equal(viewPath({ ...defaults(), mode }), path)
    assert.equal(parse(path).get('mode'), mode)
  }
  assert.equal(viewPath(defaults(), null, true), '/')
  assert.equal(parse('/').get('mode'), 'atlas')
  assert.equal(parse('/#group/topic').get('mode'), 'galaxy')
  assert.equal(parse('/map#group/topic').get('mode'), 'galaxy')
  assert.equal(parse('/map#mode=list').get('mode'), 'list')
  assert.equal(parse('/#search/jazz').get('mode'), 'atlas')
  const old = parse('/#mode=atlas&group=meaning&x=upload&y=ageNow&k=16&q=a+b&cx=10&cy=20&px=30')
  assert.equal(old.get('mode'), 'atlas')
  assert.equal(old.get('q'), 'a b')
  assert.equal(old.get('cx'), '10')
  const state = { ...defaults(), mode: 'atlas', group: 'topic', query: 'minecraft', selected: 0 }
  assert.equal(viewPath(state), '/map#search/minecraft')
  state.query = 'a+b / &= #ä'
  const shared = parse(viewPath(state, { position: '-65,150,3', video: 'example' }))
  assert.equal(shared.get('q'), state.query)
  assert.equal(shared.get('cx'), '-65')
  assert.equal(shared.get('v'), 'example')
  assert.equal(parse(viewPath(state, { video: 'example' })).get('whole'), '1')
  assert.equal(viewPath({ ...defaults(), mode: 'list', sort: 'title' }), '/lists#sort/title')
  assert.equal(parse('/axes#x/duration').get('x'), 'duration')
})

test('Space and pointer movement pan without a click; scroll and pinch zoom at the cursor', async t => {
  const { createAtlas } = await import(new URL('../src/public/atlas.js', import.meta.url).href)
  const globals = {
    document: { getElementById: () => ({}), createElement: () => ({ classList: { add() {} } }) },
    ResizeObserver: class { observe() {} }, devicePixelRatio: 1, matchMedia: () => ({ matches: true })
  }
  Object.assign(globalThis, globals)
  t.after(() => { for (const key of Object.keys(globals)) Reflect.deleteProperty(globalThis, key) })
  const canvas = Object.assign(new EventTarget(), {
    clientWidth: 800, clientHeight: 600, getContext: () => ({}), after() {},
    classList: { toggle() {} }, onpointermove: (_e: object) => {}, onpointerleave: () => {},
    getBoundingClientRect: () => ({ left: 10, top: 20 })
  })
  const previews: number[] = []
  const map = createAtlas(canvas, { ...grid, createdAt: '2026-12-16' }, null, {
    invalidate() {}, preview(i: number) { previews.push(i) }
  })
  map.open(-1, new URLSearchParams('cx=1&cy=1&px=100'))
  function send(type: string, data: object) {
    const event = Object.assign(new Event(type, { cancelable: true }), { clientX: 460, clientY: 295 }, data)
    assert.equal(canvas.dispatchEvent(event), false, 'prevent browser scrolling or zooming')
  }
  send('wheel', { deltaX: 25, deltaY: -Math.log(1.25) / .0019, deltaMode: 0 })
  assert.equal(map.position(), '1.1,0.95,125')
  send('wheel', { deltaY: Math.log(1.25) / .0019, deltaMode: 0 })
  assert.equal(map.position(), '1,1,100')
  const mouse = (clientX: number, clientY: number) => canvas.onpointermove({ pointerType: 'mouse', pointerId: 1, clientX, clientY })
  mouse(460, 295)
  map.setSpacePan(true)
  mouse(435, 345)
  assert.deepEqual(previews, [1, -1])
  assert.equal(map.position(), '1.25,0.5,100')
  canvas.onpointerleave()
  mouse(390, 320)
  map.setSpacePan(false)
  mouse(400, 320)
  assert.equal(map.position(), '1.25,0.5,100')
  assert.equal(previews.length, 3)
  send('wheel', { ctrlKey: true, deltaY: -100 * Math.log(1.25), deltaMode: 0 })
  assert.equal(map.position(), '1.35,0.45,125')
  send('gesturestart', { scale: 1 })
  send('gesturechange', { scale: 1.2 })
  send('gesturechange', { scale: 1.6 })
  assert.equal(map.position(), '1.5,0.375,200')
  // During map-only startup selection and area masks refer to cells. Attaching
  // a differently ordered archive must not move the camera or shift missing IDs.
  const mask = Uint8Array.of(1, 1, 0)
  const joined = map.attach([{ id: 'first', i: 0 }, { id: 'third', i: 1 }], 2, mask)
  assert.equal(joined.selected, 0)
  assert.deepEqual([...joined.area], [0, 1])
  assert.equal(map.total, 2)
  assert.equal(map.position(), '1.5,0.375,200')
})

test('zoom follows continuous input at different refresh rates and keeps the pointer anchored', async () => {
  const { zoomFrame } = await import(new URL('../src/public/atlas.js', import.meta.url).href)
  const position = (p: number) => ({ p, x: 228 - 130 / p, y: 145 + 70 / p })
  for (const interval of [8, 16, 32]) {
    const view = position(5)
    let dest = view
    // A stream of events keeps moving the goal rather than resetting a timer.
    for (let time = interval; time <= 800; time += interval) {
      dest = position(5 * Math.exp(time * .002))
      const previous = view.p
      zoomFrame(view, dest, interval)
      assert.ok(view.p > previous && view.p < dest.p)
      assert.ok(view.p / previous <= Math.exp(.004 * interval))
      assert.ok(Math.abs((228 - view.x) * view.p - 130) < 1e-8)
      assert.ok(Math.abs((145 - view.y) * view.p + 70) < 1e-8)
    }
    assert.ok(view.p > dest.p * .9, 'the camera should not fall behind a steady gesture')
    for (let time = 0; time < 400; time += interval) zoomFrame(view, dest, interval)
    assert.deepEqual(view, dest)
    zoomFrame(view, position(2), 500)
    assert.ok(view.p > dest.p * .85 && view.p < dest.p, 'no abrupt jump after a missed frame')
  }
})

test('zoom paints a visible region only once, including while its sharper tile loads', async t => {
  const { renderer } = await import(new URL('../src/public/atlas-tiles.js', import.meta.url).href)
  const pending: (() => void)[] = []
  class Tile {
    ready = new Promise<void>(resolve => pending.push(() => { this.complete = true; this.onload?.(); resolve() }))
    naturalWidth = 1024
    naturalHeight = 1024
    complete = false
    onload?: () => void
    decode() { return this.ready }
  }
  Object.assign(globalThis, { Image: Tile, document: { createElement: () => ({}) } })
  t.after(() => { Reflect.deleteProperty(globalThis, 'Image'); Reflect.deleteProperty(globalThis, 'document') })
  let area = 0
  const ctx = {
    clearRect() { area = 0 },
    drawImage(_image: Tile, ...args: number[]) {
      const [x, y, w, h] = args.slice(-4)
      area += (Math.min(800, x + w) - Math.max(0, x)) * (Math.min(600, y + h) - Math.max(0, y))
    }
  }
  const canvas = { width: 800, height: 600, getContext: () => ctx }
  const instance = renderer(canvas, { width: 1024, height: 1024, tile: 1024, max: 128 }, () => {}, assert.fail)
  const draw = (p: number) => instance.draw({ p, w: 800, h: 600, x: 512, y: 512, dpr: 1 })
  draw(1)
  pending.shift()!(); await new Promise(resolve => setImmediate(resolve))
  draw(2)
  assert.equal(area, 800 * 600, 'overview fills missing tiles')
  pending.shift()!(); await new Promise(resolve => setImmediate(resolve))
  draw(2)
  assert.equal(area, 800 * 600, 'one decoded child replaces its parent region')
  pending.splice(0).forEach(f => f()); await new Promise(resolve => setImmediate(resolve))
  draw(2)
  assert.equal(area, 800 * 600, 'decoded tiles need no backdrop')
})

test('the Atlas build is optional; the dashboard serves only the grid index and numbered tile images', async t => {
  const dir = temp(t), snapshot = join(dir, 'snapshot.json.gz')
  writeFileSync(snapshot, gzipSync('{}'))
  writeFileSync(join(dir, 'index.json.gz'), gzipSync(JSON.stringify(grid)))
  writeFileSync(join(dir, 'records.json.gz'), gzipSync('private catalogue'))
  mkdirSync(join(dir, '128'))
  const image = Buffer.from([255, 216, 255, 217])
  writeFileSync(join(dir, '128', '0_0.jpg'), image)
  for (const enabled of [false, true]) {
    const { server } = createApp(memory(t), '', snapshot, enabled ? dir : '')
    server.listen(0, '127.0.0.1')
    await once(server, 'listening')
    t.after(() => { server.close() })
    const address = server.address()
    assert.ok(address && typeof address === 'object')
    const base = `http://127.0.0.1:${address.port}`
    const home = await fetch(base + '/?from=link', { redirect: 'manual' })
    assert.equal(home.status, enabled ? 302 : 200)
    if (enabled) assert.equal(home.headers.get('location'), '/map?from=link')
    const legacy = await fetch(base + '/atlas', { redirect: 'manual' })
    assert.equal(legacy.status, enabled ? 308 : 404)
    if (enabled) assert.equal(legacy.headers.get('location'), '/map')
    const page = await fetch(base + '/map')
    assert.equal(page.status, enabled ? 200 : 404)
    if (enabled) assert.match(await page.text(), /id="mode-atlas"/)
    const snap = await fetch(base + '/api/snapshot')
    assert.equal(snap.headers.get('x-atlas'), enabled ? '1' : null)
    const index = await fetch(base + '/api/atlas')
    const tile = await fetch(base + '/atlas/128/0_0.jpg?v=2026')
    assert.equal(index.status, enabled ? 200 : 404)
    assert.equal(tile.status, enabled ? 200 : 404)
    if (enabled) {
      assert.deepEqual(await index.json(), grid)
      assert.equal(tile.headers.get('content-type'), 'image/jpeg')
      assert.deepEqual(Buffer.from(await tile.arrayBuffer()), image)
      for (const path of ['/atlas.js', '/atlas-tiles.js']) assert.equal((await fetch(base + path)).status, 200)
    }
    for (const path of ['/atlas/records.json.gz', '/atlas/128/1_1.jpg', '/atlas/manifest.json', '/atlas/128/0_0.png']) {
      assert.equal((await fetch(base + path)).status, 404)
    }
  }
})

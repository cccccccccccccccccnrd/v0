// User request 2026-12-06: Axes view broken; new List view with sorting and filtering; Meaning and Visual hidden.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { readFileSync } from 'node:fs'
// @ts-ignore plain browser module without type declarations
import { scatter } from '../src/public/core.js'

const js = readFileSync(new URL('../src/public/app.js', import.meta.url), 'utf8')
const html = readFileSync(new URL('../src/public/index.html', import.meta.url), 'utf8')

test('the Axes layout works for archives far above 125k videos', () => {
  const docs = Array.from({ length: 300_000 }, (_, i) => ({ i, v: i % 997 === 0 ? NaN : i }))
  const s = scatter(docs, (d: any) => d.v, (d: any) => d.v)
  assert.deepEqual(s.x, [1, 299_999])
  assert.ok([...s.pos].every(Number.isFinite))
})

// The list's sorting and filtering code, taken from the page script (it has no DOM dependencies).
const src = js.slice(js.indexOf('const uploadKey'), js.indexOf('const listDate'))
const { listIds } = new Function(src + '; return { listIds }')()
const d = (i: number, o: any) => ({ i, title: '', channel: '', verified: true, upload: NaN, approx: null, found: 0, seconds: 0, script: '', term: '', channelSize: 0, ...o })
const docs = [
  d(0, { title: 'beta', channel: 'Zed', upload: 300, found: 5, seconds: 61, script: 'Latin', term: 'cat', channelSize: 4 }),
  d(1, { title: 'Alpha', channel: 'amy', upload: 100, verified: false, found: 9, seconds: 3600, script: 'Cyrillic', term: 'channel:UCx', channelSize: 12 }),
  d(2, { title: 'gamma', channel: '', approx: { lo: 150, hi: 250 }, found: 1 }),
  d(3, { title: '', channel: 'bob', found: 3 })
]

test('the list sorts by upload with approximate dates in range order and unknown dates last', () => {
  assert.deepEqual([...listIds(docs, null, 'newest', 'all')], [0, 2, 1, 3])
  assert.deepEqual([...listIds(docs, null, 'oldest', 'all')], [1, 2, 0, 3])
})

test('the list sorts by title and channel, case-insensitive, empty values last', () => {
  assert.deepEqual([...listIds(docs, null, 'title', 'all')], [1, 0, 2, 3])
  assert.deepEqual([...listIds(docs, null, 'titleZ', 'all')], [2, 0, 1, 3])
  assert.deepEqual([...listIds(docs, null, 'channel', 'all')], [1, 3, 0, 2])
  assert.deepEqual([...listIds(docs, null, 'found', 'all')], [1, 0, 3, 2])
})

test('the list follows the search matches and the Show menu', () => {
  const matched = Uint8Array.from([1, 1, 0, 1])
  assert.deepEqual([...listIds(docs, matched, 'newest', 'all')], [0, 1, 3])
  assert.deepEqual([...listIds(docs, matched, 'newest', 'verified')], [0, 3])
  assert.deepEqual([...listIds(docs, null, 'newest', 'unverified')], [1])
})

test('List is the first view; Meaning and Visual are hidden; hints are marked in the list', () => {
  const row = html.slice(html.indexOf('aria-label="Layout"'), html.indexOf('</div>', html.indexOf('aria-label="Layout"')))
  assert.ok(row.indexOf('mode-list') < row.indexOf('mode-scatter') && row.indexOf('mode-scatter') < row.indexOf('mode-galaxy'))
  assert.match(js, /\$\('mode-meaning'\)\.hidden = \$\('mode-visual'\)\.hidden = true/)
  assert.match(js, /if \(!d\.verified\) \{ const tag = el\('span', 'tag', 'hint'\)/)
})

test('the list sorts by length; writing system, channel size and search term columns removed (user request 2026-12-08)', () => {
  assert.deepEqual([...listIds(docs, null, 'longest', 'all')], [1, 0, 2, 3])
  assert.deepEqual([...listIds(docs, null, 'shortest', 'all')], [0, 1, 2, 3])
  // Age when found = found − upload (approximate uploads by the middle of the range): −295, −91, −199, unknown last.
  assert.deepEqual([...listIds(docs, null, 'ageOld', 'all')], [1, 2, 0, 3])
  assert.deepEqual([...listIds(docs, null, 'ageYoung', 'all')], [0, 2, 1, 3])
  for (const col of ['upload', 'duration', 'channel']) assert.match(html, new RegExp(`data-sort="${col}"`))
  // Meaning cluster added as the last column (user request 2026-12-11).
  // Found column removed again (user request 2026-12-12); its sorts stay in the Sort menu.
  assert.match(js, /row\.append\(img, t, u, age, len, channel, meaning\)/)
  assert.doesNotMatch(html, /data-sort="found"/)
  assert.match(html, /data-sort="upload"[^]*data-sort="age"[^]*data-sort="duration"[^]*data-sort="channel"[^]*data-sort="meaning"/)
  for (const col of ['script', 'size', 'term']) assert.doesNotMatch(html, new RegExp(`data-sort="${col}"`))
  const sorts = js.slice(js.indexOf('const SORTS = {'), js.indexOf('const SHOWS'))
  for (const name of ['script', 'bigChannel', 'term']) assert.doesNotMatch(sorts, new RegExp(`^  ${name}: `, 'm'))
})

// User report 2026-12-08: zooming into the map lagged badly. Two causes, measured in headless Chrome: every thumbnail on
// screen was drawn each frame, though most were completely hidden under others, and the fingerprint atlas had grown past
// the size Chrome keeps on the GPU.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { readFileSync } from 'node:fs'

const js = readFileSync(new URL('../src/public/app.js', import.meta.url), 'utf8')
const fn = (name: string) => js.slice(js.indexOf(`function ${name}(`), js.indexOf('\n}\n', js.indexOf(`function ${name}(`)) + 2)

// coverGrid and uncovered, run against a stub of the page's state (positions in screen pixels, no zoom).
function cull(pos: number[], ids: number[], width: number, height: number, tw: number, th: number) {
  const make = new Function('state', 'sx', 'sy', `${fn('coverGrid')}\n${fn('uncovered')}\nreturn { coverGrid, uncovered }`)
  const { coverGrid, uncovered } = make({ pos }, (x: number) => x, (y: number) => y)
  return uncovered(ids, coverGrid(width, height, tw, th), tw, th) as number[]
}

// Rasterise: for each pixel, the topmost (last drawn) thumbnail covering it.
function visible(pos: number[], ids: number[], width: number, height: number, tw: number, th: number) {
  const seen = new Set<number>()
  for (let y = 0.25; y < height; y += 0.5) for (let x = 0.25; x < width; x += 0.5) {
    for (let k = ids.length - 1; k >= 0; k--) {
      const i = ids[k], l = pos[i * 2] - tw / 2, t = pos[i * 2 + 1] - th / 2
      if (x >= l && x < l + tw && y >= t && y < t + th) { seen.add(i); break }
    }
  }
  return seen
}

test('culling keeps every thumbnail that shows anywhere on screen, in drawing order, and drops many hidden ones', () => {
  let s = 5
  const rnd = () => (s = s * 16807 % 2147483647) / 2147483647
  for (const [n, tw] of [[600, 14], [400, 23.4], [1500, 9], [250, 36.5]]) {
    const width = 160, height = 100, th = tw * 9 / 16, pos: number[] = []
    // Dense blob in the middle plus some partly off screen.
    for (let i = 0; i < n; i++) pos.push(width / 2 + (rnd() - 0.5) * width * (i % 7 ? 0.6 : 1.4), height / 2 + (rnd() - 0.5) * height * (i % 7 ? 0.6 : 1.4))
    const ids = Array.from({ length: n }, (_, i) => i)
    const kept = cull(pos, ids, width, height, tw, th), keptSet = new Set(kept)
    for (const i of visible(pos, ids, width, height, tw, th)) assert.ok(keptSet.has(i), `visible thumbnail ${i} dropped (tw ${tw})`)
    for (let k = 1; k < kept.length; k++) assert.ok(kept[k] > kept[k - 1], 'drawing order kept')
    assert.ok(kept.length < n * 0.8, `only ${n - kept.length} of ${n} dropped (tw ${tw})`)
  }
})

test('the map draws only uncovered thumbnails, matches checked first', () => {
  assert.match(js, /on = uncovered\(on, grid, tw, th\); off = uncovered\(off, grid, tw, th\)/)
})

test('the fingerprint atlas is one canvas of 4×4 cells, small enough for the GPU', () => {
  assert.match(js, /REAL_FROM = 24, CELL = 4\b/)
  const PER_PAGE = 256 * Number(js.match(/ATLAS_ROWS = (\d+)/)![1])
  // A full page stays under about 32 MB (above that Chrome re-uploads it on every draw).
  assert.ok(PER_PAGE * 16 * 4 <= 26 * 2 ** 20, `page of ${PER_PAGE} videos is too big`)
  assert.ok(PER_PAGE >= 300_000, 'today\'s archive fits on one page')
  // Drawn from half a pixel inside the cell, so smoothing never reaches a neighbour.
  assert.match(js, /\(j % cols\) \* CELL \+ 0\.5, Math\.floor\(j \/ cols\) \* CELL \+ 0\.5, 3, 3,/)
})

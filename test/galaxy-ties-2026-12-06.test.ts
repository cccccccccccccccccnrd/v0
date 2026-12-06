// User report 2026-12-06: in parts of a cluster the thumbnails looked much smaller than elsewhere. Videos were drawn in
// archive order, which there followed the layout, so each thumbnail covered most of the one before it.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { readFileSync } from 'node:fs'

const js = readFileSync(new URL('../src/public/app.js', import.meta.url), 'utf8')

test('thumbnails are drawn in a fixed shuffled order, not archive order', () => {
  assert.match(js, /for \(const i of state\.drawOrder\)/)
  assert.match(js, /state\.drawOrder = shuffledOrder\(docs\.length\)/)
  // The shuffle itself: a permutation, the same on every load, and far from archive order.
  const src = js.slice(js.indexOf('function shuffledOrder'), js.indexOf('function drawFlat'))
  const shuffledOrder = new Function(src + '; return shuffledOrder')()
  const o = shuffledOrder(5000)
  assert.equal(new Set(o).size, 5000)
  assert.deepEqual([...shuffledOrder(5000)], [...o])
  let near = 0
  for (let k = 1; k < o.length; k++) if (Math.abs(o[k] - o[k - 1]) < 50) near++
  assert.ok(near < 150, `neighbours drawn one after another: ${near}`)
})

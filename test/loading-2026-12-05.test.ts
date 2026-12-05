import assert from 'node:assert/strict'
import { test } from 'node:test'
import { readFileSync } from 'node:fs'
// @ts-ignore plain browser module without type declarations
import * as coreModule from '../src/public/core.js'
const core: any = coreModule

const row = (n: number, title: string) => ({
  videoId: String(n).padStart(11, 'a'), title, author: { name: 'C' + (n % 7), id: 'UC' + String(n % 7).padStart(22, 'x') },
  seconds: 30 * n, uploadDate: n % 5 ? `20${10 + (n % 10)}-03-01` : '', uploadAge: n % 5 ? undefined : { label: '3 years ago', checkedAt: 1_790_000_000_000 },
  meta: { q: ['rain', 'ocean', 'city'][n % 3] }, foundAt: 1_790_000_000_000 + n, verification: n % 4 ? 'verified' : 'hint' })

test('the page builds its video list in slices with the same result as in one go, reporting progress up to 1', async () => {
  const rows = Array.from({ length: 2_345 }, (_, i) => row(i + 1, `heavy rain ${i % 50} ocean night ${i % 13} 東京`))
  const whole = core.buildDocs(rows)
  const ticks: number[] = []
  const sliced = await core.buildDocsInSlices(rows, async (f: number) => { ticks.push(f) }, 500)
  assert.equal(sliced.docs.length, whole.docs.length)
  assert.deepEqual([...sliced.idf], [...whole.idf])
  for (let i = 0; i < rows.length; i++) {
    const a = sliced.docs[i], b = whole.docs[i]
    assert.deepEqual({ ...a, idx: [...a.idx], val: [...a.val], look: null }, { ...b, idx: [...b.idx], val: [...b.val], look: null })
  }
  assert.ok(ticks.length > 5)
  for (let k = 1; k < ticks.length; k++) assert.ok(ticks[k] >= ticks[k - 1])
  assert.equal(ticks.at(-1), 1)
})

test('the loading pill counts in k and megabytes, and zoomed out draws one flat colour per video', () => {
  const app = readFileSync(new URL('../src/public/app.js', import.meta.url), 'utf8')
  assert.match(app, /const kCount = \(n\) =>/)
  assert.match(app, /x-gz-length/)
  assert.match(app, /Loading \$\{Math\.min\(99/)
  assert.match(app, /Preparing \$\{videos\}/)
  assert.match(app, /const FLAT_BELOW = 14/)
  assert.match(app, /if \(!real && tw < FLAT_BELOW && flatBin\) \{ drawFlat\(ids, tw, th\); return \}/)
  const kCount = eval(app.match(/const kCount = (\(n\) => [^\n]+)/)![1])
  assert.equal(kCount(206_330), '206k'); assert.equal(kCount(999), '999'); assert.equal(kCount(1_500), '2k'); assert.equal(kCount(1_250_000), '1.3M')
})

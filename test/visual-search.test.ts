import { test } from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { gzipSync } from 'node:zlib'
import { createApp } from '../src/server.ts'
import { id, memory, temp } from './helpers.ts'

const { pack, searchIndex } = await import(new URL('../visual/index.mjs', import.meta.url).href)
const { visualServer, closeMatches } = await import(new URL('../visual/serve.mjs', import.meta.url).href)
const { tokenizer } = await import(new URL('../visual/encoder.mjs', import.meta.url).href)
const { visualPhrase, matcher, rankMatches } = await import(new URL('../src/public/core.js', import.meta.url).href)

test('only positive words search images; filters and exclusions gate both streams', () => {
  const query = '"Blue sky" mountains year:2012 -cloud -channel:studio'
  assert.equal(visualPhrase(query), 'blue sky mountains')
  for (const q of ['', 'year:2012 -cat', 'title:guitar', 'visual:"City street"', '123', 'x'.repeat(161)]) {
    assert.equal(visualPhrase(q), '')
  }
  const doc = { title: 'Untitled', id: 'a', channel: 'Home', term: 'raw', year: '2012' }
  const images = new Map([['a', 1]])
  const hit = matcher(query, {}, images)
  assert.ok(hit(doc))
  assert.ok(hit({ ...doc, id: 'b', title: 'Mountains and a blue sky' }))
  assert.ok(!hit({ ...doc, id: 'b', title: 'Blue sky' }))
  assert.ok(!hit({ ...doc, year: '2021' }))
  assert.ok(!hit({ ...doc, title: 'cloud' }))
  assert.ok(!hit({ ...doc, channel: 'the studio' }))
  assert.ok(!matcher('title:mountains', {}, images)(doc))
})

test('interleave ranked images and title matches, without duplicates', () => {
  const rows = ['cat', 'untitled', 'cat at home', 'untitled', 'cat'].map((title, i) => ({
    id: String(i), title, term: '', channel: '', found: 5 - i
  }))
  const images = new Map([['1', 0.3], ['3', 1], ['2', 0.8]])
  const ranked = rankMatches(rows, 'cat', images, matcher('cat', {}))
  assert.deepEqual(ranked.map((d: { id: string }) => d.id), ['0', '3', '2', '4', '1'])
})

test('thumbnail vectors join by ID, rank by cosine and reject incomplete builds', () => {
  const floats = new Float32Array(768 * 3)
  floats[0] = 1; floats[768] = -2; floats[1536] = 3; floats[1537] = 4
  const grid = [id(3), id(1), id(2)]
  const bytes = pack(grid, [id(1), id(2), id(3)], floats)
  const search = searchIndex(bytes)
  const hits = search(floats.subarray(0, 768))
  assert.deepEqual(hits.map((h: { id: string }) => h.id), [id(1), id(3), id(2)])
  assert.ok(Math.abs(hits[1].score - 0.6) < 0.005)
  assert.deepEqual(closeMatches(hits), [hits[0]])
  assert.deepEqual(closeMatches([{ score: 0.03 }]), [])
  assert.throws(() => pack(grid, [id(1), id(2), id(4)], floats), /Missing/)
  assert.throws(() => pack(grid, grid, new Float32Array(768 * 3)), /Invalid vector/)
  assert.throws(() => searchIndex(bytes.subarray(1)), /Invalid/)
})

test('text tokens respect merge rank, spaces, EOS and right padding', () => {
  const encode = tokenizer({
    model: { vocab: { a: 4, b: 5, ab: 6, '▁': 7, '▁a': 8 }, merges: [['a', 'b'], ['▁', 'a']] },
    added_tokens: ['<pad>', '<eos>', '<unk>'].map((content, id) => ({ content, id }))
  })
  assert.deepEqual([...encode('a ab').slice(0, 5)], [4n, 7n, 6n, 1n, 0n])
  assert.equal(encode('b'.repeat(90))[63], 1n)
})

test('map highlights are graded, while text-only hits remain fully lit', async t => {
  const { renderer } = await import(new URL('../src/public/atlas-tiles.js', import.meta.url).href)
  const data = new Uint8ClampedArray(16)
  const ctx = {
    createImageData: () => ({ data }), putImageData() {}, clearRect() {}, fillRect() {}
  }
  Object.assign(globalThis, { document: { createElement: () => ({ getContext: () => ctx }) } })
  t.after(() => { Reflect.deleteProperty(globalThis, 'document') })
  const tiles = renderer({ getContext: () => ctx }, { width: 4, height: 1 }, () => {}, assert.fail)
  tiles.filter([0, 1, 2], new Map([[0, 1], [1, 0.35]]))
  assert.deepEqual([data[3], data[7], data[11], data[15]], [0, 104, 0, 209])
})

test('optional visual endpoint validates phrases, shares inference and fails independently of the map', async t => {
  const dir = temp(t)
  writeFileSync(join(dir, 'index.json.gz'), gzipSync('{}'))
  let calls = 0
  const model = visualServer(async (phrase: string) => {
    calls++
    assert.equal(phrase, 'blue sky')
    await new Promise(resolve => setTimeout(resolve, 20))
    return phrase
  }, () => [{ id: id(1), score: 0.15 }])
  model.listen(0, '127.0.0.1')
  await once(model, 'listening')
  t.after(() => { if (model.listening) model.close() })
  const { server } = createApp(memory(t), '', '', dir, model.address().port)
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => { server.close() })
  const address = server.address()
  assert.ok(address && typeof address === 'object')
  const base = 'http://127.0.0.1:' + address.port
  const ask = (phrase: unknown) => fetch(base + '/api/visual', {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(phrase)
  })
  assert.equal((await fetch(base + '/api/atlas')).headers.get('x-visual-search'), '1')
  for (const bad of ['', 'a'.repeat(161), {}, '123']) assert.equal((await ask(bad)).status, 400)
  const results = await Promise.all([ask('Blue sky'), ask('  blue   sky ')])
  for (const response of results) {
    assert.equal(response.headers.get('cache-control'), 'no-store')
    assert.deepEqual(await response.json(), { hits: [{ id: id(1), score: 0.15 }] })
  }
  assert.equal(calls, 1)
  await new Promise<void>(resolve => model.close(resolve))
  assert.equal((await ask('rain')).status, 503)
  assert.equal((await fetch(base + '/map')).status, 200)
})

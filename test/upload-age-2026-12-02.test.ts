// User request 2026-12-02: undated hints keep YouTube's relative age label; old ones are backfilled from channel pages.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { searchNodes } from '../src/page.ts'
import { candidate, withLabels } from '../src/provider.ts'
import { enqueueCandidates } from '../src/crawler.ts'
import { runAgeBackfill } from '../src/ages.ts'
import { CrawlError } from '../src/network.ts'
import { DAY } from '../src/config.ts'
// @ts-ignore plain browser module without type declarations
import { approxUpload, approxYear, buildDocs } from '../src/public/core.js'
import { id, memory, NOW, channel, searchResponse, htmlJSON } from './helpers.ts'

const other = 'UC' + 'b'.repeat(22)

test('cards keep the relative label their minimum age came from', () => {
  const card = searchNodes(htmlJSON('ytInitialData', searchResponse(1))).map(candidate).find(Boolean)
  assert.equal(card?.ageLabel, '2 years ago')
  const labelled = withLabels({ id: id(2), hint: 'unknown' }, ['No views', '3 years ago'])
  assert.equal(labelled.hint, 'zero')
  assert.equal(labelled.ageLabel, '3 years ago')
  assert.ok((labelled.minAgeDays ?? 0) >= 365)
})

test('an undated hint stores its age label; a dated one does not', (t) => {
  const store = memory(t)
  enqueueCandidates(store, [
    { id: id(1), hint: 'zero', channelId: channel, minAgeDays: 730, ageLabel: '3 years ago', title: 'Undated' },
    { id: id(2), hint: 'zero', channelId: channel, publishedAt: NOW - 800 * DAY, ageLabel: '2 years ago', title: 'Dated' }
  ], 'q', '', NOW)
  const rows = new Map(store.page(10).map((v) => [v.videoId, v]))
  assert.deepEqual(rows.get(id(1))?.uploadAge, { label: '3 years ago', checkedAt: NOW })
  assert.equal(rows.get(id(1))?.uploadDate, '')
  assert.equal(rows.get(id(2))?.uploadAge, undefined)
})

test('the backfill fills only undated hints of the channel it read, once per channel', async (t) => {
  const store = memory(t)
  // Old-style hints: no date, no label.
  enqueueCandidates(store, [
    { id: id(1), hint: 'zero', channelId: channel, minAgeDays: 730, title: 'A' },
    { id: id(2), hint: 'zero', channelId: channel, minAgeDays: 730, title: 'B' },
    { id: id(3), hint: 'zero', channelId: other, minAgeDays: 730, title: 'C' }
  ], 'q', '', NOW)
  assert.deepEqual(store.undatedHintChannels().sort(), [channel, other])
  const reads: string[] = []
  const provider = {
    async catalogue(ch: string) {
      reads.push(ch)
      if (ch === other) throw new CrawlError('YouTube HTTP 404', 404, 0, 'catalogue')
      // id(3) belongs to another channel and must not be touched through this one.
      return [{ id: id(1), hint: 'zero' as const, minAgeDays: 1095, ageLabel: '4 years ago' }, { id: id(3), hint: 'zero' as const, minAgeDays: 365, ageLabel: '2 years ago' }]
    }
  }
  await runAgeBackfill(store, provider, { ageInterval: 1 }, new AbortController().signal)
  const rows = new Map(store.page(10).map((v) => [v.videoId, v]))
  assert.equal(rows.get(id(1))?.uploadAge?.label, '4 years ago')
  assert.equal(rows.get(id(2))?.uploadAge, undefined, 'not listed on the page any more')
  assert.equal(rows.get(id(3))?.uploadAge, undefined)
  assert.equal(reads.filter((c) => c === channel).length, 1)
  assert.equal(reads.filter((c) => c === other).length, 1, 'a missing channel is skipped without retries')
  assert.deepEqual(store.undatedHintChannels(), [])
})

test('the page shows relative ages as approximate year ranges, never as exact dates', () => {
  const at = Date.parse('2026-12-02T00:00:00Z')
  const r = approxUpload({ label: '3 years ago', checkedAt: at })!
  assert.equal(approxYear(r), '2022–23 (approx.)')
  assert.equal(r.label, '3 years ago')
  assert.equal(approxUpload({ label: '2y ago', checkedAt: at })?.label, '2 years ago')
  assert.equal(approxUpload({ label: 'yesterday', checkedAt: at }), null)
  const { docs } = buildDocs([
    { videoId: id(1), title: 'x', uploadDate: '', uploadAge: { label: '3 years ago', checkedAt: at } },
    { videoId: id(2), title: 'y', uploadDate: '2020-05-01T00:00:00Z', uploadAge: { label: '3 years ago', checkedAt: at } },
    { videoId: id(3), title: 'z', uploadDate: '' }
  ])
  assert.deepEqual(docs.map((d: any) => d.year), ['2022–23 (approx.)', '2020', 'Unknown'])
  assert.ok(Number.isNaN(docs[0].upload), 'no exact upload time is invented')
})

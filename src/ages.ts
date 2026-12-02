// User request 2026-12-02: hints saved before relative ages were kept show "Unknown" upload dates. This slow job re-reads
// each such channel's /videos page once (through the shared, paced fetcher) and stores the age label for the hints it lists.
import { setTimeout as sleep } from 'node:timers/promises'
import { log, type Config } from './config.ts'
import { CrawlError, retryDelay } from './network.ts'
import type { Provider } from './provider.ts'
import type { Store } from './store.ts'

export async function runAgeBackfill(store: Store, provider: Pick<Provider, 'catalogue'>, cfg: Pick<Config, 'ageInterval'>, signal: AbortSignal) {
  if (!cfg.ageInterval || !provider.catalogue) return
  const wait = (ms: number) => sleep(ms, undefined, { signal }).catch(() => {})
  const channels = store.undatedHintChannels()
  log('age_backfill_start', { channels: channels.length })
  let failures = 0, done = 0, filled = 0
  for (let i = 0; i < channels.length && !signal.aborted;) {
    await wait(cfg.ageInterval)
    if (signal.aborted) return
    const paused = Math.max(Number(store.meta('pause_until') || 0), Number(store.meta('pause_catalogue_until') || 0)) - Date.now()
    if (paused > 0) { await wait(Math.min(paused, 600_000)); continue }
    const channel = channels[i]
    try {
      filled += store.fillHintAges(channel, await provider.catalogue(channel))
      store.metric('age_backfill_channels')
      done++; i++; failures = 0
      if (done % 500 === 0) log('age_backfill_progress', { done, of: channels.length, filled })
    } catch (error) {
      if (signal.aborted) return
      // Blocks and rate limits pause the catalogue scope for every job, as the workers do.
      if (error instanceof CrawlError && [403, 429].includes(error.status)) store.pause(Math.max(Date.now() + 3_600_000, error.retryAt), error.message, 'catalogue')
      // A missing channel is skipped at once; one whose page stays unreadable is marked done after three tries.
      const gone = error instanceof CrawlError && [404, 410].includes(error.status)
      if (gone || ++failures >= 3) { store.fillHintAges(channel, []); i++; failures = 0; store.metric('age_backfill_skipped') }
      else await wait(retryDelay(failures))
    }
  }
  log('age_backfill_done', { done, filled })
}

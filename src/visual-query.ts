import type { IncomingMessage } from 'node:http'

// The only data sent to the optional local model is a short plain-text phrase.
// Do not put queries in URLs, access logs, or shared HTTP caches.
export async function readPhrase(req: IncomingMessage): Promise<string | null> {
  if (req.headers['content-type']?.split(';')[0] !== 'application/json') return null
  const length = Number(req.headers['content-length'])
  if (!Number.isInteger(length) || length < 1 || length > 1024) return null
  const chunks: Buffer[] = []
  for await (const chunk of req) chunks.push(chunk)
  let value
  try { value = JSON.parse(Buffer.concat(chunks).toString('utf8')) } catch { return null }
  if (typeof value !== 'string' || value.length > 160) return null
  const phrase = value.trim().replace(/\s+/gu, ' ').toLowerCase()
  return phrase && /\p{L}/u.test(phrase) ? phrase : null
}

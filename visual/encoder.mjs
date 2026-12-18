import { createRequire } from 'node:module'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

// Same Gemma BPE, 64 positions, EOS and right padding as the offline SigLIP 2
// cluster namer. This tokenizer is specific to the paired Base/16-256 export.
export function tokenizer({ model, added_tokens }) {
  const special = new Map(added_tokens.map(t => [t.content, t.id]))
  const vocab = model.vocab
  const ranks = new Map(model.merges.map((pair, i) => [Array.isArray(pair) ? pair.join(' ') : pair, i]))
  return text => {
    const pieces = []
    for (const c of text.replaceAll(' ', '▁')) {
      if (Object.hasOwn(vocab, c)) pieces.push(c)
      else for (const b of Buffer.from(c)) pieces.push('<0x' + b.toString(16).toUpperCase().padStart(2, '0') + '>')
    }
    for (;;) {
      let rank = Infinity, at = -1
      for (let i = 0; i + 1 < pieces.length; i++) {
        const r = ranks.get(pieces[i] + ' ' + pieces[i + 1])
        if (r < rank) { rank = r; at = i }
      }
      if (at < 0) break
      pieces.splice(at, 2, pieces[at] + pieces[at + 1])
    }
    const ids = new BigInt64Array(64).fill(BigInt(special.get('<pad>')))
    const length = Math.min(63, pieces.length)
    for (let i = 0; i < length; i++) ids[i] = BigInt(vocab[pieces[i]] ?? special.get('<unk>'))
    ids[length] = BigInt(special.get('<eos>'))
    return ids
  }
}

export async function textEncoder(dir) {
  const ort = createRequire(import.meta.url)('onnxruntime-node')
  const encode = tokenizer(JSON.parse(readFileSync(join(dir, 'tokenizer.json'))))
  const session = await ort.InferenceSession.create(join(dir, 'text_model_int8.onnx'), {
    intraOpNumThreads: 2, interOpNumThreads: 1, executionProviders: ['cpu']
  })
  return async phrase => {
    const tokens = encode('this is a photo of ' + phrase.toLowerCase() + '.')
    const result = await session.run({ input_ids: new ort.Tensor('int64', tokens, [1, 64]) }, ['pooler_output'])
    return result.pooler_output.data
  }
}

// Lines keep their terminator. Text is handled as a "binary string" (one character per byte), so that
// cutting and joining lines never changes a byte, whatever the encoding is.

export function splitLines(text: string): string[] {
  const out: string[] = []
  let from = 0
  for (;;) {
    const at = text.indexOf('\n', from)
    if (at < 0) break
    out.push(text.slice(from, at + 1))
    from = at + 1
  }
  if (from < text.length) out.push(text.slice(from))
  return out
}

const strict = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true })
/** Decodes a binary string as UTF-8, or returns null when the bytes are not valid UTF-8. */
export function utf8(binary: string): string | null {
  if (!/[\x80-\xff]/.test(binary)) return binary
  try { return strict.decode(Buffer.from(binary, 'latin1')) } catch { return null }
}
export const readable = (binary: string) => utf8(binary) ?? binary

/**
 * Matches two sequences of integers in order. match[i] is the index in b that a[i] is paired with, or -1.
 * The result only has to be a valid common subsequence: nothing that git-skim claims depends on it being the best one.
 */
export function matchInts(a: Int32Array, b: Int32Array): Int32Array {
  const match = new Int32Array(a.length).fill(-1)
  const work: [number, number, number, number][] = [[0, a.length, 0, b.length]]
  while (work.length) {
    let [a0, a1, b0, b1] = work.pop()!
    while (a0 < a1 && b0 < b1 && a[a0] === b[b0]) match[a0++] = b0++
    while (a0 < a1 && b0 < b1 && a[a1 - 1] === b[b1 - 1]) match[--a1] = --b1
    if (a0 >= a1 || b0 >= b1) continue
    const anchors = uniqueAnchors(a, a0, a1, b, b0, b1)
    if (anchors.length) {
      let pa = a0, pb = b0
      for (const [x, y] of anchors) {
        if (x > pa && y > pb) work.push([pa, x, pb, y])
        match[x] = y
        pa = x + 1; pb = y + 1
      }
      if (pa < a1 && pb < b1) work.push([pa, a1, pb, b1])
      continue
    }
    myers(a, a0, a1, b, b0, b1, match)
  }
  return match
}

/** Values that occur exactly once on both sides, thinned to a longest increasing chain. */
function uniqueAnchors(a: Int32Array, a0: number, a1: number, b: Int32Array, b0: number, b1: number): [number, number][] {
  const seen = new Map<number, [number, number, number]>() // value -> count in a, count in b, index in b
  for (let i = a0; i < a1; i++) { const e = seen.get(a[i]); if (e) e[0]++; else seen.set(a[i], [1, 0, -1]) }
  for (let j = b0; j < b1; j++) { const e = seen.get(b[j]); if (e) { e[1]++; e[2] = j } }
  const pairs: [number, number][] = []
  for (let i = a0; i < a1; i++) { const e = seen.get(a[i])!; if (e[0] === 1 && e[1] === 1) pairs.push([i, e[2]]) }
  if (pairs.length < 2) return pairs
  const tails: number[] = [], prev = new Int32Array(pairs.length).fill(-1)
  pairs.forEach(([, y], k) => {
    let lo = 0, hi = tails.length
    while (lo < hi) { const mid = (lo + hi) >> 1; if (pairs[tails[mid]][1] < y) lo = mid + 1; else hi = mid }
    if (lo > 0) prev[k] = tails[lo - 1]
    tails[lo] = k
  })
  const chain: [number, number][] = []
  for (let k = tails[tails.length - 1]; k >= 0; k = prev[k]) chain.push(pairs[k])
  return chain.reverse()
}

const MAX_D = 1500

/** Myers' greedy algorithm, given up after MAX_D edits: the region then simply stays unmatched. */
function myers(a: Int32Array, a0: number, a1: number, b: Int32Array, b0: number, b1: number, match: Int32Array) {
  const n = a1 - a0, m = b1 - b0, max = Math.min(n + m, MAX_D)
  const v = new Int32Array(2 * max + 3), trace: Int32Array[] = []
  const at = max + 1
  for (let d = 0; d <= max; d++) {
    trace.push(v.slice(at - d - 1, at + d + 2))
    for (let k = -d; k <= d; k += 2) {
      let x = k === -d || (k !== d && v[at + k - 1] < v[at + k + 1]) ? v[at + k + 1] : v[at + k - 1] + 1
      let y = x - k
      while (x < n && y < m && a[a0 + x] === b[b0 + y]) { x++; y++ }
      v[at + k] = x
      if (x >= n && y >= m) {
        for (let dd = d; dd >= 0; dd--) {
          const t = trace[dd], mid = dd + 1, kk = x - y
          const down = kk === -dd || (kk !== dd && t[mid + kk - 1] < t[mid + kk + 1])
          const px = dd === 0 ? 0 : down ? t[mid + kk + 1] : t[mid + kk - 1]
          const py = dd === 0 ? 0 : px - (down ? kk + 1 : kk - 1)
          const sx = dd === 0 ? 0 : down ? px : px + 1
          while (x > sx && y > (dd === 0 ? 0 : x - 1 - kk) && a[a0 + x - 1] === b[b0 + y - 1] && x > sx) { x--; y--; match[a0 + x] = b0 + y }
          x = px; y = py
        }
        return
      }
    }
  }
}

export class Interner {
  private ids = new Map<string, number>()
  id(s: string): number {
    let n = this.ids.get(s)
    if (n === undefined) this.ids.set(s, n = this.ids.size)
    return n
  }
  all(list: string[]): Int32Array {
    const out = new Int32Array(list.length)
    for (let i = 0; i < list.length; i++) out[i] = this.id(list[i])
    return out
  }
}

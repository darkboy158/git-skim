// Finds definitions that were cut out in one place and pasted in another, and decides whether they still mean
// the same there. The text must be equal byte for byte; whatever is not equal goes to the reader.
import { Interner, matchInts } from './lines.ts'
import type { Claim } from './format.ts'
import type { FileChange, Piece } from './model.ts'
import { extension } from './lex/index.ts'
import { isDirective, isPunct, isWord, type Token } from './lex/token.ts'
import { canonical, goTarget, isGlobal, usedWords, type Outline, type Unit } from './units.ts'
import { printablePath } from './chars.ts'

interface Moved { from: FileChange; to: FileChange; a: Unit; b: Unit; match: Int32Array | null }

export interface World {
  /** every path of the new tree */
  paths: Set<string>
}

/** Slides pure insertions and deletions so that they cover whole definitions; the number of lines stays the same. */
export function slideHunks(f: FileChange) {
  f.hunks.forEach((h, i) => {
    const added = h.o0 === h.o1
    if (!added && h.n0 !== h.n1) return
    const L = added ? f.newLines : f.oldLines, units = (added ? f.newOutline : f.oldOutline)?.units
    if (!units) return
    const s = added ? h.n0 : h.o0, e = added ? h.n1 : h.o1
    const before = f.hunks[i - 1], after = f.hunks[i + 1]
    const low = before ? (added ? before.n1 : before.o1) + 1 : 0, high = after ? (added ? after.n0 : after.o0) - 1 : L.length
    const whole = (k: number) => units.reduce((n, u) => n + (u.l0 >= s + k && u.l1 <= e + k ? u.l1 - u.l0 : 0), 0)
    let best = 0, score = whole(0)
    for (let k = -1; s + k >= low && L[s + k] === L[e + k]; k--) if (whole(k) > score) { score = whole(k); best = k }
    for (let k = 1; e + k <= high && L[s + k - 1] === L[e + k - 1]; k++) if (whole(k) > score) { score = whole(k); best = k }
    h.o0 += best; h.o1 += best; h.n0 += best; h.n1 += best
  })
}

const FILE_WORDS = new Set(['require', 'module', 'exports', '__dirname', '__filename', 'eval', '__file__', '__name__', '__package__', '__spec__', '__path__', '__all__', 'globals'])

/** Comments that switch something on or off from here to a later line. */
const regions = (toks: Token[], end: number) => toks.slice(0, end).filter(t => t.kind === 'c' && isDirective(t.text) && !/next-line|ts-ignore|ts-expect-error|noqa|type:|-line\b|nolint|__PURE__|prettier-ignore\b(?!-)|^#!|go:|\+build|coding|line \d/.test(t.text)).map(t => t.text.trim()).join('\n')

export function findMoves(files: FileChange[], world: World) {
  const oldClaims = new Map<FileChange, Claim[]>(files.map(f => [f, []])), newClaims = new Map<FileChange, Claim[]>(files.map(f => [f, []]))
  const gone: { f: FileChange; u: Unit }[] = [], come: { f: FileChange; u: Unit }[] = []
  for (const f of files) {
    if (f.whole) continue
    for (const u of f.oldOutline?.units ?? []) if (f.hunks.some(h => u.l0 >= h.o0 && u.l1 <= h.o1)) gone.push({ f, u })
    for (const u of f.newOutline?.units ?? []) if (f.hunks.some(h => u.l0 >= h.n0 && u.l1 <= h.n1)) come.push({ f, u })
  }
  const text = (lines: string[], u: Unit) => lines.slice(u.l0, u.l1).join('')
  const group = <T>(list: T[], key: (x: T) => string) => { const m = new Map<string, T[]>(); for (const x of list) { const k = key(x), g = m.get(k); if (g) g.push(x); else m.set(k, [x]) } return m }
  const family = (f: FileChange) => f.lang!.family === 'ts' ? 'js' : f.lang!.family

  let pairs: Moved[] = []
  const used = new Set<Unit>()
  const byText = group(come, x => family(x.f) + text(x.f.newLines, x.u))
  for (const [k, g] of group(gone, x => family(x.f) + text(x.f.oldLines, x.u))) {
    const c = byText.get(k)
    if (g.length !== 1 || c?.length !== 1 || g[0].u.key !== c[0].u.key) continue
    pairs.push({ from: g[0].f, to: c[0].f, a: g[0].u, b: c[0].u, match: null })
    used.add(g[0].u).add(c[0].u)
  }
  // The same definition under the same name, with edits: equal lines count as moved, the others go to the reader.
  const byKey = group(come.filter(x => !used.has(x.u)), x => family(x.f) + x.u.key)
  for (const [k, g] of group(gone.filter(x => !used.has(x.u)), x => family(x.f) + x.u.key)) {
    const c = byKey.get(k)
    if (g.length !== 1 || c?.length !== 1) continue
    const { f: from, u: a } = g[0], { f: to, u: b } = c[0]
    if (from === to && from.hunks.some(h => a.l0 >= h.o0 && a.l1 <= h.o1 && b.l0 >= h.n0 && b.l1 <= h.n1)) continue // it did not move, it was edited
    const names = new Interner()
    const x = from.oldLines.slice(a.l0, a.l1), y = to.newLines.slice(b.l0, b.l1)
    const match = matchInts(names.all(x), names.all(y))
    const real = [...match].filter((j, i) => j >= 0 && /\w/.test(x[i])).length, total = x.filter(l => /\w/.test(l)).length
    if (real < 3 || real * 2 < total) continue
    pairs.push({ from, to, a, b, match })
  }

  // Drop pairs until every one that is left can be explained with the others in place.
  const refused: { from: FileChange; to: FileChange; a: Unit; b: Unit; why: string }[] = []
  for (;;) {
    const where = new Map<string, string>()
    for (const p of pairs) for (const n of p.a.names) where.set(canonical(p.from.lang!.family, p.from.oldPath) + '#' + n, canonical(p.to.lang!.family, p.to.newPath) + '#' + n)
    const files2 = new Map(files.filter(f => f.lang && f.oldPath !== f.newPath).map(f => [canonical(f.lang!.family, f.oldPath), canonical(f.lang!.family, f.newPath)]))
    const follow = (from: string) => { const at = from.lastIndexOf('#'); return where.get(from) ?? (files2.has(from.slice(0, at)) ? files2.get(from.slice(0, at)) + from.slice(at) : from) }
    const ok = pairs.filter(p => { const why = whyNot(p, files, world, follow); if (why) refused.push({ ...p, why }); return !why })
    if (ok.length === pairs.length) break
    pairs = ok
  }

  const place = (f: FileChange, path: string, u: Unit) => `${printablePath(path)}:${u.l0 + 1}`
  for (const p of pairs) {
    const to = place(p.to, p.to.newPath, p.b), from = place(p.from, p.from.oldPath, p.a)
    const out: Piece[] = [], into: Piece[] = []
    const none = { n0: 0, n1: 0 }, nil = { o0: 0, o1: 0 }
    if (!p.match) {
      out.push({ o0: p.a.l0, o1: p.a.l1, ...none, label: 'move', why: `moved to ${to}`, other: to })
      into.push({ ...nil, n0: p.b.l0, n1: p.b.l1, label: 'move', why: `moved from ${from}`, other: from })
    } else {
      const x = p.from.oldLines
      let i = 0, j = 0
      const n = p.a.l1 - p.a.l0, m = p.b.l1 - p.b.l0
      while (i < n || j < m) {
        const i0 = i, j0 = j
        while (i < n && p.match[i] === j) { i++; j++ }
        if (i > i0) {
          out.push({ o0: p.a.l0 + i0, o1: p.a.l0 + i, ...none, label: 'move', why: `moved to ${to}, with edits`, other: to })
          into.push({ ...nil, n0: p.b.l0 + j0, n1: p.b.l0 + j, label: 'move', why: `moved from ${from}, with edits`, other: from })
          continue
        }
        while (i < n && p.match[i] < 0) i++
        const stop = i < n ? p.match[i] : m
        j = stop
        if (i > i0) out.push({ o0: p.a.l0 + i0, o1: p.a.l0 + i, ...none, label: 'eyes', gone: 'move', why: `edited in a block that moved to ${to}`, other: to })
        into.push({ ...nil, n0: p.b.l0 + j0, n1: p.b.l0 + j, label: 'eyes', why: `edited in a block that moved from ${from}`, other: from, between: { from: 'move', lines: x.slice(p.a.l0 + i0, p.a.l0 + i) } })
      }
    }
    oldClaims.get(p.from)!.push({ l0: p.a.l0, l1: p.a.l1, pieces: out })
    newClaims.get(p.to)!.push({ l0: p.b.l0, l1: p.b.l1, pieces: into })
  }
  return { oldClaims, newClaims, refused }
}

const manifestDir = (path: string, paths: Set<string>, name: string) => { for (let d = path; ;) { const at = d.lastIndexOf('/'); d = at < 0 ? '' : d.slice(0, at); if (paths.has((d ? d + '/' : '') + name)) return d; if (!d) return '' } }
const dir = (p: string) => p.includes('/') ? p.slice(0, p.lastIndexOf('/')) : ''

function whyNot(p: Moved, files: FileChange[], world: World, follow: (from: string) => string): string | null {
  const { from: F, to: G, a, b } = p
  const f = F.lang!.family, across = F !== G
  const A = F.oldOutline!, B = G.newOutline!, at = F.oldTokens!, bt = G.newTokens!
  if (a.hazard || b.hazard) return a.hazard ?? b.hazard
  if (A.header !== B.header) return 'the two files are set up differently'
  if (regions(at, a.t0) !== regions(bt, b.t0)) return 'another instruction comment is in force there'
  if (extension(F.oldPath) !== extension(G.newPath)) return 'the file type differs'
  const same = f === 'go' ? A.units.filter(u => u.key === a.key).length === 1 && B.units.filter(u => u.key === b.key).length === 1 : a.names.every(n => A.names.get(n)?.count === 1 && B.names.get(n)?.count === 1)
  if (!same) return 'the name is defined more than once'
  if (f === 'go' && across && (dir(F.oldPath) !== dir(G.newPath) || goTarget(F.oldPath) !== goTarget(G.newPath))) return 'it is in another package now'

  // The words of the block; for an edited block only those on the lines that are the same.
  const kept = new Set<number>()
  if (p.match) p.match.forEach((j, i) => { if (j >= 0) kept.add(a.l0 + i) })
  const words = new Set<string>()
  for (let i = a.t0; i < a.t1; i++) if (!p.match || kept.has(at[i].line)) for (const w of usedWords(f, at, i, i + 1)) words.add(w)
  for (const n of a.names) words.delete(n)

  if (across) {
    for (let i = a.t0; i < a.t1; i++) {
      const t = at[i]
      if (t.kind === 'w' && (FILE_WORDS.has(t.text) || (t.text === 'import' && f !== 'python'))) return `it uses \`${t.text}\`, which depends on the file`
      if (t.kind === 's' && dir(F.oldPath) !== dir(G.newPath) && /^['"`]\.\.?\//.test(t.text)) return 'it holds a relative path'
      if (f === 'python' && isWord(t, 'global')) return 'it uses a `global` statement'
      if (f === 'python' && isWord(t, 'from') && isPunct(at[i + 1], '.', '...')) return 'it holds a relative import'
    }
    if ((A.star || B.star) && [...words].some(w => !isGlobal(f, w))) return 'a star import can change what a name means'
  }
  for (const w of words) {
    const x = A.names.get(w), y = B.names.get(w)
    if (!x && !y) continue
    // In Go, a name of the package is known in all of its files.
    if (f === 'go' && (!x || !y) && (x ?? y)!.from.startsWith(canonical(f, G.newPath) + '#')) continue
    if (!x || !y) return `\`${w}\` is not the same thing there`
    if (x.count > 1 || y.count > 1) { if (across) return `\`${w}\` has more than one meaning`; continue }
    if (follow(x.from) !== y.from && x.from !== y.from) return `\`${w}\` is not the same thing there`
    if (!across) continue
    // A name of the old file that the new file imports: the export must be that very thing.
    const own = x.from.startsWith(canonical(f, F.oldPath) + '#'), foreign = !y.from.startsWith(canonical(f, G.newPath) + '#')
    if (f !== 'go' && f !== 'python' && own && foreign && F.newOutline?.exports.get(w) !== w && !files.some(k => k.newOutline && y.from.startsWith(canonical(k.lang!.family, k.newPath) + '#') && k.newOutline.exports.get(w) === w)) return `\`${w}\` may be another thing there`
    if (/^package (?!node:)/.test(x.from) && f !== 'go' && manifestDir(F.oldPath, world.paths, 'package.json') !== manifestDir(G.newPath, world.paths, 'package.json')) return 'it is in another npm package now'
    if (f === 'python' && dir(F.oldPath) !== dir(G.newPath)) {
      const top = x.from.split('#')[0].split('/')[0]
      for (const d of [dir(F.oldPath), dir(G.newPath)]) if (d && (world.paths.has(`${d}/${top}.py`) || world.paths.has(`${d}/${top}/__init__.py`))) return `\`${w}\` may come from another file there`
    }
  }
  // Order: what runs while the file is loaded must find its names, before and after.
  const early = usedWords(f, bt, b.t0, b.eagerTo)
  for (const w of early) {
    const y = B.names.get(w)
    if (!y || b.names.includes(w)) continue
    if (y.count > 1) return `\`${w}\` has more than one meaning`
    if (y.line >= b.l0) return `\`${w}\` is defined below it`
  }
  if (!b.hoisted) {
    const first = Math.min(...a.names.map(n => B.eager.find(e => e.word === n && (e.line < b.l0 || e.line >= b.l1))?.line ?? Infinity))
    if (first < b.l1) return 'it is used above its new place while the file is loaded'
    if (across && F.newOutline?.eager.some(e => a.names.includes(e.word))) return 'the old file uses it while it is loaded'
  }
  if (across && f !== 'go') {
    const here = canonical(f, G.newPath) + '#'
    for (const n of a.names) {
      // The old file must not fall back to something else with this name, and the new one must not have used another.
      if (F.newOutline && F.newTokens && usedWords(f, F.newTokens, 0, F.newTokens.length).has(n)) { const y = F.newOutline.names.get(n); if (!y || y.count > 1 || y.from !== here + n) return `the old file still uses the name \`${n}\` for something else` }
      if (G.oldOutline && G.oldTokens && usedWords(f, G.oldTokens, 0, G.oldTokens.length).has(n)) { const y = G.oldOutline.names.get(n); if (!y || y.count > 1 || follow(y.from) !== here + n) return `the new file already used the name \`${n}\` for something else` }
    }
  }
  return null
}

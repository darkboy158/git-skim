// Cuts the changed lines of a file into pieces and proves which of them are layout only.
import type { Hunk } from './diff.ts'
import { suspicious } from './chars.ts'
import { Interner, matchInts, readable } from './lines.ts'
import { isDirective, type Token } from './lex/token.ts'
import { tokens } from './lex/index.ts'
import type { FileChange, Piece } from './model.ts'

/** What a move has already claimed, in one file, in one direction. */
export interface Claim { l0: number; l1: number; pieces: Piece[] }

interface Side { lines: string[]; toks: Token[]; start: Int32Array; inside: Uint8Array; ids: Int32Array }

function side(lines: string[], toks: Token[], names: Interner): Side {
  const start = new Int32Array(lines.length + 1), inside = new Uint8Array(lines.length + 1)
  let k = 0
  for (let l = 0; l <= lines.length; l++) { while (k < toks.length && toks[k].line < l) k++; start[l] = k }
  // inside[l] = 1 when a token that began on an earlier line is still open at the start of line l
  for (const t of toks) for (let l = t.line + 1; l <= t.end; l++) inside[l] = 1
  return { lines, toks, start, inside, ids: names.all(toks.map(t => t.key)) }
}

export function cutPieces(f: FileChange, oldClaims: Claim[], newClaims: Claim[]): Piece[] {
  const names = new Interner()
  const A = f.oldTokens && side(f.oldLines, f.oldTokens, names), B = f.newTokens && side(f.newLines, f.newTokens, names)
  const out: Piece[] = []
  for (const h of f.hunks) out.push(...cutHunk(f, h, A, B, oldClaims, newClaims))
  return out
}

function cutHunk(f: FileChange, h: Hunk, A: Side | null, B: Side | null, oldClaims: Claim[], newClaims: Claim[]): Piece[] {
  const oc = oldClaims.filter(c => c.l0 >= h.o0 && c.l1 <= h.o1), nc = newClaims.filter(c => c.l0 >= h.n0 && c.l1 <= h.n1)
  if (!A || !B) return [{ ...h, label: 'eyes', why: '' }]
  const free = (from: number, to: number, claims: Claim[]) => { const l: number[] = []; for (let i = from; i < to; i++) if (!claims.some(c => i >= c.l0 && i < c.l1)) l.push(i); return l }
  const ol = free(h.o0, h.o1, oc), nl = free(h.n0, h.n1, nc)
  const segments = align(ol, nl, A, B)
  const pieces: Piece[] = []
  let co = h.o0, cn = h.n0
  const claimsUpTo = (o: number, n: number) => {
    for (;;) {
      const a = oc.find(c => c.l0 === co && c.l0 < o), b = nc.find(c => c.l0 === cn && c.l0 < n)
      if (a) { for (const p of a.pieces) pieces.push({ ...p, n0: cn, n1: cn }); co = a.l1 }
      else if (b) { for (const p of b.pieces) pieces.push({ ...p, o0: co, o1: co }); cn = b.l1 }
      else return
    }
  }
  for (const s of segments) {
    const oRuns = runs(ol.slice(s.i0, s.i1)), nRuns = runs(nl.slice(s.j0, s.j1))
    claimsUpTo(oRuns[0]?.[0] ?? co, nRuns[0]?.[0] ?? cn)
    if (oRuns.length <= 1 && nRuns.length <= 1) {
      const [o0, o1] = oRuns[0] ?? [co, co], [n0, n1] = nRuns[0] ?? [cn, cn]
      claimsUpTo(o0, n0)
      pieces.push({ o0, o1, n0, n1, label: s.same ? 'format' : 'eyes', why: '', blank: s.blank })
      co = o1; cn = n1
      continue
    }
    // Moved blocks stand between these lines. Equal code in several parts is not claimed, but blank lines stay blank lines.
    const label = s.blank ? 'format' : 'eyes', blank = s.blank
    for (const [a, b] of oRuns) { claimsUpTo(a, cn); pieces.push({ o0: a, o1: b, n0: cn, n1: cn, label, why: '', blank }); co = b }
    for (const [a, b] of nRuns) { claimsUpTo(co, a); pieces.push({ o0: co, o1: co, n0: a, n1: b, label, why: '', blank }); cn = b }
  }
  claimsUpTo(h.o1, h.n1)
  return pieces
}
function runs(list: number[]): [number, number][] {
  const out: [number, number][] = []
  for (const l of list) { const r = out[out.length - 1]; if (r && r[1] === l) r[1]++; else out.push([l, l + 1]) }
  return out
}

interface Segment { i0: number; i1: number; j0: number; j1: number; same: boolean; blank: boolean }

/** Pairs up two lists of lines by their tokens and cuts them wherever both sides agree on a line border. */
function align(ol: number[], nl: number[], A: Side, B: Side): Segment[] {
  const spread = (list: number[], s: Side) => {
    const toks: number[] = [], from: number[] = [], border: boolean[] = []
    list.forEach((l, i) => {
      from.push(toks.length)
      border.push(!s.inside[l])
      for (let k = s.start[l]; k < s.start[l + 1]; k++) toks.push(k)
      if (i === list.length - 1) { from.push(toks.length); border.push(!s.inside[l + 1]) }
    })
    if (!list.length) { from.push(0); border.push(true) }
    return { toks, from, border }
  }
  const a = spread(ol, A), b = spread(nl, B)
  const match = matchTokens(a, b, A, B)
  const countA = new Int32Array(ol.length + 1), countB = new Int32Array(nl.length + 1)
  const hitB = new Uint8Array(b.toks.length)
  for (const y of match) if (y >= 0) hitB[y] = 1
  const running = (from: number[], hit: (k: number) => boolean, out: Int32Array) => { let m = 0, k = 0; for (let i = 0; i < from.length; i++) { while (k < from[i]) if (hit(k++)) m++; out[i] = m } }
  running(a.from, k => match[k] >= 0, countA)
  running(b.from, k => hitB[k] === 1, countB)
  const out: Segment[] = []
  const add = (i0: number, i1: number, j0: number, j1: number) => {
    if (i0 === i1 && j0 === j1) return
    const ta = a.toks.slice(a.from[i0], a.from[i1]), tb = b.toks.slice(b.from[j0], b.from[j1])
    const clean = a.border[i0] && a.border[i1] && b.border[j0] && b.border[j1]
    const same = clean && ta.length === tb.length && ta.every((t, k) => A.ids[t] === B.ids[tb[k]])
    const blank = same && !ta.length
    // A line without tokens must also look empty. (Python keeps no token for a lone line break.)
    const empty = !blank || (ol.slice(i0, i1).every(l => !/\S/.test(A.lines[l])) && nl.slice(j0, j1).every(l => !/\S/.test(B.lines[l])))
    out.push({ i0, i1, j0, j1, same: same && empty, blank: blank && empty })
  }
  let i = 0, j = 0
  while (i <= ol.length && j <= nl.length) {
    // the next pair of borders with the same number of matched tokens before them
    let x = i + 1, y = j + 1
    // lines without any matched token: walk to the last border with the count of (i, j)
    let ix = i, jy = j
    while (ix < ol.length && countA[ix + 1] === countA[i]) ix++
    while (jy < nl.length && countB[jy + 1] === countB[j]) jy++
    while (ix > i && !a.border[ix]) ix--
    while (jy > j && !b.border[jy]) jy--
    if (ix > i || jy > j) { splitLoose(i, ix, j, jy); i = ix; j = jy; if (i === ol.length && j === nl.length) break }
    x = i + 1; y = j + 1
    for (;;) {
      if (x > ol.length || y > nl.length) { x = ol.length; y = nl.length; break }
      if (!a.border[x] || countA[x] < countB[y]) { x++; continue }
      if (!b.border[y] || countB[y] < countA[x]) { y++; continue }
      break
    }
    add(i, x, j, y)
    i = x; j = y
    if (i === ol.length && j === nl.length) break
  }
  return out

  /** Lines without a counterpart. Blank lines at either end are cut off, because they may be layout. */
  function splitLoose(i0: number, i1: number, j0: number, j1: number) {
    const emptyA = (l: number) => a.from[l] === a.from[l + 1] && a.border[l] && a.border[l + 1]
    const emptyB = (l: number) => b.from[l] === b.from[l + 1] && b.border[l] && b.border[l + 1]
    let p = i0, q = j0, r = i1, s = j1
    while (p < r && emptyA(p)) p++
    while (q < s && emptyB(q)) q++
    while (r > p && emptyA(r - 1)) r--
    while (s > q && emptyB(s - 1)) s--
    add(i0, p, j0, q); add(p, r, q, s); add(r, i1, s, j1)
  }
}

/** Whole lines with equal tokens are paired first; what is left between them is paired token by token. */
function matchTokens(a: { toks: number[]; from: number[] }, b: { toks: number[]; from: number[] }, A: Side, B: Side): Int32Array {
  const ids = new Interner()
  const lines = (s: { toks: number[]; from: number[] }, S: Side) => {
    const at: number[] = [], key: number[] = []
    for (let l = 0; l + 1 < s.from.length; l++) { if (s.from[l] === s.from[l + 1]) continue; at.push(l); key.push(ids.id(s.toks.slice(s.from[l], s.from[l + 1]).map(k => S.ids[k]).join(' '))) }
    return { at, key: Int32Array.from(key) }
  }
  const la = lines(a, A), lb = lines(b, B), lm = matchInts(la.key, lb.key)
  const match = new Int32Array(a.toks.length).fill(-1)
  const gap = (a0: number, a1: number, b0: number, b1: number) => {
    if (a0 >= a1 || b0 >= b1) return
    const m = matchInts(Int32Array.from(a.toks.slice(a0, a1), k => A.ids[k]), Int32Array.from(b.toks.slice(b0, b1), k => B.ids[k]))
    m.forEach((y, x) => { if (y >= 0) match[a0 + x] = b0 + y })
  }
  let pa = 0, pb = 0
  lm.forEach((y, x) => {
    if (y < 0) return
    const a0 = a.from[la.at[x]], b0 = b.from[lb.at[y]], n = a.from[la.at[x] + 1] - a0
    gap(pa, a0, pb, b0)
    for (let k = 0; k < n; k++) match[a0 + k] = b0 + k
    pa = a0 + n; pb = b0 + n
  })
  gap(pa, a.toks.length, pb, b.toks.length)
  return match
}

/** Decides the label of blank lines, and takes back every "layout" label that is not beyond doubt. */
export function settleFormat(f: FileChange) {
  const p = f.pieces
  const doubt = (x: Piece, why: string) => { x.label = 'eyes'; x.why = why }
  // Instruction comments act on the lines around them.
  const near = (toks: Token[] | null, count: number) => { const s = new Uint8Array(count + 2); for (const t of toks ?? []) if (t.kind === 'c' && isDirective(t.text)) for (let l = Math.max(0, t.line - 1); l <= t.end + 1; l++) s[l] = 1; return s }
  const no = near(f.oldTokens, f.oldLines.length), nn = near(f.newTokens, f.newLines.length)
  for (const x of p) {
    if (x.label !== 'format') continue
    let hit = false
    for (let l = x.o0; l < x.o1; l++) hit ||= no[l] === 1
    for (let l = x.n0; l < x.n1; l++) hit ||= nn[l] === 1
    if (hit) { doubt(x, 'layout next to a comment that instructs a tool'); continue }
    for (let l = x.n0; l < x.n1 && x.label === 'format'; l++) { const s = suspicious(readable(f.newLines[l])); if (s) doubt(x, `it contains ${s}`) }
  }
  p.forEach((x, i) => {
    if (!x.blank || x.label !== 'format') return
    const touching = [p[i - 1], p[i + 1]].filter((y): y is Piece => !!y && (y.o1 === x.o0 || x.o1 === y.o0) && (y.n1 === x.n0 || x.n1 === y.n0))
    if (touching.some(y => y.label === 'eyes' && !y.other)) doubt(x, '')
    else if (touching.some(y => y.label === 'move' || y.other)) { x.label = 'move'; x.why = 'blank lines around a moved block' }
  })
  // The proof: the whole old file with only the new layout must read as the same code as the old file, and the whole
  // new file with only the old layout must read as the same code as the new file. A line that has a real edit takes
  // part with its words unchanged and its indentation replaced; without that, Python would see broken blocks.
  const back = relayout(f)
  const layout = p.filter(x => x.label === 'format' || x.blank && x.label === 'move' || back.has(x))
  if (layout.some(x => !back.has(x))) {
    // When all of it together does not hold, look for the parts that do. Each question reads the file twice.
    let left = 60
    const holds = (set: Piece[]): Piece[] => {
      if (!set.length || left-- <= 0) return []
      if (provenLayout(f, new Set(set), back)) return set
      if (set.length === 1) return []
      const mid = set.length >> 1
      return [...holds(set.slice(0, mid)), ...holds(set.slice(mid))]
    }
    let good = holds(layout)
    if (good.length < layout.length && !provenLayout(f, new Set(good), back)) good = []
    const fine = new Set(good)
    for (const x of layout) if (!fine.has(x)) { if (back.has(x)) delete x.between; else doubt(x, f.lang?.family === 'python' ? 'the indentation changes what it belongs to' : 'layout, but not proven for the file as a whole') }
  } else for (const x of back.keys()) delete x.between
  if (!p.some(x => x.label === 'format')) for (const x of back.keys()) delete x.between
  for (const x of p) if (x.between?.from === 'format') x.why ||= 'edited in a part that is otherwise only formatted'
  for (const x of p) if (x.label === 'format') x.why = x.blank ? 'blank lines' : describe(f, x)
}

/**
 * Gives edited lines their old words in the new layout (kept in `between`), and the new words in the old layout (returned).
 * This is only a proposal: the proof decides whether it is kept.
 */
function relayout(f: FileChange): Map<Piece, string[]> {
  const out = new Map<Piece, string[]>(), p = f.pieces
  if (!f.lang || !p.some(x => x.label === 'format' && !x.blank)) return out
  const inside = (toks: Token[]) => { const s = new Set<number>(); for (const t of toks) for (let l = t.line + 1; l <= t.end; l++) s.add(l); return s }
  const io = inside(f.oldTokens ?? []), inn = inside(f.newTokens ?? [])
  const cut = (l: string) => { const m = /^([ \t]*)([^]*?)([ \t]*\r?\n?)$/.exec(l)!; return { lead: m[1], body: m[2], tail: /\r?\n$/.exec(m[3])?.[0] ?? '' } }
  for (let i = 0; i < p.length;) {
    // One run of pieces that touch each other.
    let j = i + 1
    while (j < p.length && p[j].o0 === p[j - 1].o1 && p[j].n0 === p[j - 1].n1) j++
    const run = p.slice(i, j)
    i = j
    if (!run.some(x => x.label === 'format' && !x.blank)) continue
    const toNew = new Map<string, string>(), toOld = new Map<string, string>()
    for (const x of run) if (x.o1 - x.o0 === x.n1 - x.n0) for (let k = 0; k < x.o1 - x.o0; k++) {
      if (io.has(x.o0 + k) || inn.has(x.n0 + k)) continue
      const a = cut(f.oldLines[x.o0 + k]), b = cut(f.newLines[x.n0 + k])
      if (a.body && b.body) { if (!toNew.has(a.lead)) toNew.set(a.lead, b.lead); if (!toOld.has(b.lead)) toOld.set(b.lead, a.lead) }
    }
    for (const x of run) {
      if (x.label !== 'eyes' || x.other || x.between) continue
      const even = x.o1 - x.o0 === x.n1 - x.n0
      const dress = (lines: string[], like: string[], map: Map<string, string>, from: number, closed: Set<number>) => lines.map((l, k) => {
        if (closed.has(from + k)) return l // inside a string or a comment, blanks are text
        const c = cut(l), d = even ? cut(like[k]) : null
        return c.body ? (d?.body ? d.lead : map.get(c.lead) ?? c.lead) + c.body + (d && c.tail && d.tail ? d.tail : c.tail) : l
      })
      const a = f.oldLines.slice(x.o0, x.o1), b = f.newLines.slice(x.n0, x.n1)
      const between = dress(a, b, toNew, x.o0, io), reverse = dress(b, a, toOld, x.n0, inn)
      if (between.join('') === a.join('') && reverse.join('') === b.join('')) continue
      x.between = { from: 'format', lines: between }
      out.set(x, reverse)
    }
  }
  return out
}

function provenLayout(f: FileChange, set: Set<Piece>, back: Map<Piece, string[]>): boolean {
  if (!f.lang || !f.oldTokens || !f.newTokens) return false
  return sameKeys(f, build(f, x => !set.has(x) ? 'old' : back.has(x) ? x.between!.lines : 'new'), f.oldTokens) &&
    sameKeys(f, build(f, x => !set.has(x) ? 'new' : back.get(x) ?? 'old'), f.newTokens)
}
const sameKeys = (f: FileChange, lines: string[], want: Token[]) => {
  const t = tokens(f.lang!, readable(lines.join('')))
  return !!t && t.length === want.length && t.every((x, i) => x.key === want[i].key)
}
/** The file with the old lines, the new lines or other lines in the place of each piece. */
export function build(f: FileChange, pick: (p: Piece) => 'old' | 'new' | string[]): string[] {
  const out: string[] = []
  let o = 0
  for (const p of f.pieces) {
    for (; o < p.o0; o++) out.push(f.oldLines[o])
    const what = pick(p)
    if (what === 'new') for (let i = p.n0; i < p.n1; i++) out.push(f.newLines[i])
    else if (what === 'old') for (let i = p.o0; i < p.o1; i++) out.push(f.oldLines[i])
    else out.push(...what)
    o = p.o1
  }
  for (; o < f.oldLines.length; o++) out.push(f.oldLines[o])
  return out
}

function describe(f: FileChange, x: Piece): string {
  const a = f.oldLines.slice(x.o0, x.o1), b = f.newLines.slice(x.n0, x.n1)
  const bare = (l: string) => l.replace(/\s+/g, '')
  if (a.map(l => l.replace(/\r\n$/, '\n')).join('') === b.map(l => l.replace(/\r\n$/, '\n')).join('')) return 'line endings'
  if (a.length === b.length && a.every((l, i) => l.trim() === b[i].trim())) return 'indentation'
  if (bare(a.join('')) === bare(b.join(''))) return a.length === b.length ? 'spacing' : 'line breaks'
  return 'quotes or a last comma'
}

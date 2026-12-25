// A name that was replaced by another name in many places. It is only called mechanical when it is a proven
// rename of one top-level definition: every changed name was bound to it, the old name is gone, the new one is fresh.
import type { FileChange, Piece } from './model.ts'
import { isPunct, isWord, type Token } from './lex/token.ts'
import { canonical, outline, type Outline } from './units.ts'
import { language, tokens } from './lex/index.ts'
import { readable, utf8 } from './lines.ts'
import { suspicious } from './chars.ts'

const FAMILIES = new Set(['js', 'ts', 'python'])
const bare = (k: string) => k.startsWith('\n') ? k.slice(1) : k

/** The names that differ between two runs of tokens, or null when anything else differs. */
function namePairs(a: Token[], b: Token[]): Map<string, string> | null {
  if (a.length !== b.length || !a.length) return null
  const out = new Map<string, string>()
  for (let i = 0; i < a.length; i++) {
    if (bare(a[i].key) === bare(b[i].key)) continue
    if (a[i].kind !== 'w' || b[i].kind !== 'w') return null
    const [x, y] = [a[i].text, b[i].text]
    if (out.has(x) && out.get(x) !== y) return null
    out.set(x, y)
  }
  return out.size ? out : null
}

const WORD = /[\w$\x80-\xff]+/y
/** Whether two lines are equal, letter by letter, once the old names are read as the new ones. A name in a path may stay. */
function onlyNames(a: string, b: string, pairs: Map<string, string>): boolean {
  let i = 0, j = 0
  const word = (s: string, at: number) => { WORD.lastIndex = at; return WORD.exec(s)?.[0] ?? '' }
  while (i < a.length && j < b.length) {
    const x = word(a, i), y = word(b, j)
    if (x !== y && !(x && pairs.get(readable(x)) === readable(y))) return false
    if (x) { i += x.length; j += y.length; continue }
    if (a[i++] !== b[j++]) return false
  }
  return i === a.length && j === b.length
}

export async function findReplacements(files: FileChange[], readOther: (word: string) => Promise<{ path: string; text: string }[]>) {
  const lineTokens = new Map<Token[], Map<number, Token[]>>()
  const onLines = (toks: Token[], l0: number, l1: number) => {
    let m = lineTokens.get(toks)
    if (!m) { m = new Map(); for (const t of toks) { const g = m.get(t.line); if (g) g.push(t); else m.set(t.line, [t]) } lineTokens.set(toks, m) }
    const out: Token[] = []
    for (let l = l0; l < l1; l++) out.push(...(m.get(l) ?? []))
    return out
  }
  interface Spot { f: FileChange; p: Piece; l: number; pairs: Map<string, string> }
  const spots: Spot[] = []
  const count = new Map<string, number>()
  for (const f of files) {
    if (!f.lang || !FAMILIES.has(f.lang.family) || !f.oldTokens || !f.newTokens || !f.oldOutline || !f.newOutline) continue
    for (const p of f.pieces) {
      if (p.label !== 'eyes' || p.other || p.between || p.o1 - p.o0 !== p.n1 - p.n0 || p.o0 === p.o1) continue
      for (let l = 0; l < p.o1 - p.o0; l++) {
        const pairs = namePairs(onLines(f.oldTokens, p.o0 + l, p.o0 + l + 1), onLines(f.newTokens, p.n0 + l, p.n0 + l + 1))
        if (!pairs) continue
        // Nothing but the names may differ, not even a space.
        if (!onlyNames(f.oldLines[p.o0 + l], f.newLines[p.n0 + l], pairs)) continue
        spots.push({ f, p, l, pairs })
        for (const [a, b] of pairs) count.set(`${a}\0${b}`, (count.get(`${a}\0${b}`) ?? 0) + 1)
      }
    }
  }
  const proven = new Set<string>()
  for (const [k, n] of count) {
    const [a, b] = k.split('\0')
    if (n >= 3 && [...count.keys()].filter(x => x.startsWith(a + '\0') || x.endsWith('\0' + b)).length === 1 && await provenRename(a, b, files, readOther)) proven.add(k)
  }
  const good = new Map<Piece, { f: FileChange; lines: Map<number, string> }>()
  for (const s of spots) {
    if (![...s.pairs].every(([a, b]) => proven.has(`${a}\0${b}`)) || suspicious(readable(s.f.newLines[s.p.n0 + s.l]))) continue
    const g = good.get(s.p) ?? { f: s.f, lines: new Map() }
    g.lines.set(s.l, [...s.pairs].map(([a, b]) => `${a} → ${b}`).join(', '))
    good.set(s.p, g)
  }
  for (const [p, { f, lines }] of good) {
    const out: Piece[] = []
    for (let l = 0; l < p.o1 - p.o0; l++) {
      const why = lines.get(l), last = out[out.length - 1]
      if (last && (why ? last.why === why : last.label === 'eyes')) { last.o1++; last.n1++; continue }
      out.push({ o0: p.o0 + l, o1: p.o0 + l + 1, n0: p.n0 + l, n1: p.n0 + l + 1, label: why ? 'replace' : 'eyes', why: why ?? p.why })
    }
    f.pieces.splice(f.pieces.indexOf(p), 1, ...out)
  }
}

async function provenRename(a: string, b: string, files: FileChange[], readOther: (word: string) => Promise<{ path: string; text: string }[]>): Promise<boolean> {
  const code = files.filter(f => f.lang && FAMILIES.has(f.lang.family) && !f.whole)
  const homes = code.filter(f => {
    const fam = f.lang!.family
    return f.oldOutline?.names.get(a)?.from === `${canonical(fam, f.oldPath)}#${a}` && f.newOutline?.names.get(b)?.from === `${canonical(fam, f.newPath)}#${b}`
  })
  if (homes.length !== 1) return false
  const home = homes[0], fam = home.lang!.family, js = fam !== 'python'
  const was = `${canonical(fam, home.oldPath)}#${a}`, now = `${canonical(fam, home.newPath)}#${b}`
  if (home.newOutline!.names.has(a) || home.oldOutline!.names.has(b)) return false
  if (js && home.oldOutline!.exports.has(a) && (home.oldOutline!.exports.get(a) !== a || home.newOutline!.exports.get(b) !== b)) return false
  const touches = (o: Outline | null, name: string, from: string) => { const e = o?.names.get(name); return !!e && e.from === from && e.count === 1 }
  for (const f of files) {
    if (f.whole?.label === 'generated') continue
    const mine = f.lang && (f.lang.family === 'python') === !js && FAMILIES.has(f.lang.family)
    const holds = (lines: string[], w: string) => { const re = new RegExp(`(?<![\\w$])${w.replace(/\$/g, '\\$')}(?![\\w$])`); return lines.some(l => re.test(l)) }
    if (!mine) continue
    const inOld = holds(f.oldLines, a), inNew = holds(f.newLines, b)
    if (!inOld && !inNew) continue
    if (!f.oldTokens && f.oldLines.length || !f.newTokens && f.newLines.length) return false
    const oldHas = (f.oldTokens ?? []).some(t => t.kind === 'w' && t.text === a), newHas = (f.newTokens ?? []).some(t => t.kind === 'w' && t.text === b)
    if (!oldHas && !newHas) continue
    if ((f.oldTokens ?? []).some(t => t.kind === 'w' && t.text === b) || (f.newTokens ?? []).some(t => t.kind === 'w' && t.text === a)) return false
    if (oldHas && !(touches(f.oldOutline, a, was) && placesFine(f, a, f.oldTokens!, f.oldOutline!, f === home))) return false
    if (newHas && !(touches(f.newOutline, b, now) && placesFine(f, b, f.newTokens!, f.newOutline!, f === home))) return false
    if (f.oldOutline?.star || f.newOutline?.star) return false
  }
  // Files that did not change may still use the old name.
  const changed = new Set(files.map(f => f.newPath))
  for (const { path, text } of await readOther(a)) {
    if (changed.has(path)) continue
    const lang = language(path)
    if (!lang || (lang.family === 'python') === js || !FAMILIES.has(lang.family)) continue
    const src = utf8(text), toks = src === null ? null : tokens(lang, src), o = toks && outline(lang.family, path, toks)
    if (!o || o.star || o.names.get(a)?.from === was) return false
  }
  return true
}

/** Whether each use of the name in this file is a plain use of the variable, not a property, a key, an argument name or text. */
function placesFine(f: FileChange, name: string, toks: Token[], o: Outline, home: boolean): boolean {
  const js = f.lang!.family !== 'python'
  const code = toks.filter(t => t.kind !== 'c')
  const path = new RegExp(`^['"\`](?:[\\w.]+\\.)?${name.replace(/\$/g, '\\$')}['"\`]$`)
  const inList = new Set<Token>()
  for (const [x, y] of o.imports) for (let i = x; i <= y; i++) inList.add(toks[i])
  const top = o.units.find(u => u.names.includes(name)), topLine = o.names.get(name)?.line ?? -1
  let declared = 0
  for (let i = 0; i < code.length; i++) {
    const t = code[i], p = code[i - 1], n = code[i + 1]
    if (t.kind === 's') {
      if (path.test(t.text)) return false
      if (!js && /^[a-z]*[ft][a-z]*["']/i.test(t.text) && new RegExp(`\\b${name}\\b`).test(t.text)) return false
      continue
    }
    if (t.kind !== 'w' || t.text !== name && !t.text.startsWith(name + '.')) continue
    if (t.text !== name) return false // <name.Part>
    if (inList.has(t)) continue
    if (isPunct(p, '.', '?.', '#', '@')) return false
    if (js) {
      const isTop = home && t.depth === 0 && (isWord(p, 'function', 'class', 'const', 'let', 'var', 'type', 'interface', 'enum') || (isPunct(p, '*') && isWord(code[i - 2], 'function')))
      if (isTop) { declared++; continue }
      if (isWord(p, 'function', 'class', 'const', 'let', 'var', 'type', 'interface', 'enum', 'get', 'set', 'static', 'async', 'as')) return false
      if (p?.key === 'x<' || p?.key === 'x/') { if (!/^[A-Z]/.test(name)) return false; continue }
      if (isPunct(n, ':') && !isPunct(p, '?') && !isWord(p, 'case')) return false
      if (isPunct(n, '?') && isPunct(code[i + 2], ':', ')', ',')) return false
      if (isPunct(p, '{', ',') && isPunct(n, ',', '}')) { if (inBraces(code, i)) return false }
      if (isPunct(p, '{', ';', '}') && isPunct(n, ';', '=', '!', '}')) return false
      if (isPunct(n, '=', '=>')) return false
      if (isPunct(n, '(', '<')) {
        let k = i + 1
        while (k < code.length && !(k > i + 1 && code[k].depth === t.depth && isPunct(code[k], ')'))) k++
        const after = code[k + 1]
        if (isPunct(after, '{') || (isPunct(after, ':') && !isPunct(p, '?'))) return false
      }
    } else {
      if (isWord(p, 'def', 'class') && t.depth === 0 && home && top && t.line >= top.l0 && t.line < top.l1 && declared === 0) { declared++; continue }
      if (isWord(p, 'def', 'class', 'as', 'global', 'nonlocal', 'for', 'import')) return false
      if (isPunct(n, '=') && t.depth === 0 && home && t.line === topLine && declared === 0) { declared++; continue }
      if (isPunct(n, '=', ':=', '+=', '-=')) return false
    }
  }
  return !home || declared === 1
}
/** Whether the bracket around code[i] is a brace: `{ name }` makes a property with that name. */
function inBraces(code: Token[], i: number): boolean {
  for (let k = i - 1; k >= 0; k--) if (code[k].depth < code[i].depth) return isPunct(code[k], '{')
  return false
}

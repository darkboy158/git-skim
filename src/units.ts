// Finds the top-level definitions of a file (functions, classes, types, plain constants), and what every
// top-level name in the file is bound to. A definition that moved is only called mechanical when each name
// it uses still means the same thing in its new place.
import type { Family } from './lex/index.ts'
import { isDirective, isPunct, isWord, type Token } from './lex/token.ts'
import { GO_KEYWORDS } from './lex/other.ts'

export interface Unit {
  key: string
  names: string[]
  l0: number; l1: number // lines, half open
  t0: number; t1: number // tokens, half open
  /** tokens before this one run when the file is loaded; the rest runs only when it is called */
  eagerTo: number
  /** true for definitions that may be used above the place where they stand */
  hoisted: boolean
  hazard: string | null
}
export interface Outline {
  units: Unit[]
  /**
   * name -> where it comes from. `count` above 1 means that it is bound more than once.
   * `line` is the line from which it can be used, or -1 when it can be used in the whole file.
   */
  names: Map<string, { from: string; count: number; line: number }>
  /** words used by code that runs when the file is loaded, with their lines; import lines are left out */
  eager: { word: string; line: number }[]
  /** exported name -> name in this file */
  exports: Map<string, string>
  imports: [number, number][]
  /** a star import: any name may come from it */
  star: boolean
  /** things that apply to the whole file: "use client", Go package and build lines */
  header: string
}

const JS_WORDS = new Set('break case catch class const continue debugger default delete do else export extends finally for function if import in instanceof new return super switch this throw try typeof var void while with yield let static async await of get set null true false undefined as satisfies type interface enum namespace declare abstract readonly public private protected override keyof infer is asserts unique string number boolean any unknown never object symbol bigint arguments constructor'.split(' '))
const JS_GLOBALS = new Set('console Math JSON Object Array String Number Boolean Symbol BigInt Function Promise Error TypeError RangeError SyntaxError Map Set WeakMap WeakSet WeakRef Date RegExp Proxy Reflect Intl globalThis window document navigator location process Buffer URL URLSearchParams TextEncoder TextDecoder AbortController fetch Request Response Headers FormData setTimeout setInterval setImmediate clearTimeout clearInterval queueMicrotask structuredClone performance crypto parseInt parseFloat isNaN isFinite NaN Infinity encodeURIComponent decodeURIComponent encodeURI decodeURI Uint8Array Int32Array Float32Array Float64Array ArrayBuffer DataView Record Partial Required Readonly Pick Omit Exclude Extract NonNullable ReturnType Parameters Awaited Iterable AsyncIterable Iterator NodeJS'.split(' '))
const PY_WORDS = new Set('False None True and as assert async await break class continue def del elif else except finally for from global if import in is lambda nonlocal not or pass raise return try while with yield self cls'.split(' '))
const PY_GLOBALS = new Set('abs all any ascii bin bool breakpoint bytearray bytes callable chr classmethod compile complex delattr dict dir divmod enumerate eval exec filter float format frozenset getattr globals hasattr hash help hex id input int isinstance issubclass iter len list locals map max memoryview min next object oct open ord pow print property range repr reversed round set setattr slice sorted staticmethod str sum super tuple type vars zip BaseException Exception ValueError TypeError KeyError IndexError AttributeError RuntimeError OSError IOError NotImplementedError StopIteration FileNotFoundError ImportError ZeroDivisionError AssertionError'.split(' '))
const GO_GLOBALS = new Set('append bool byte cap clear close comparable complex complex64 complex128 copy delete error false float32 float64 imag int int8 int16 int32 int64 iota len make max min new nil panic print println real recover rune string true uint uint8 uint16 uint32 uint64 uintptr any _'.split(' '))

const wordsOf: Record<string, Set<string>> = { js: JS_WORDS, ts: JS_WORDS, python: PY_WORDS, go: GO_KEYWORDS }
const globalsOf: Record<string, Set<string>> = { js: JS_GLOBALS, ts: JS_GLOBALS, python: PY_GLOBALS, go: GO_GLOBALS }
export const isGlobal = (f: Family, w: string) => globalsOf[f]?.has(w) ?? false
export const isKeyword = (f: Family, w: string) => wordsOf[f]?.has(w) ?? false
export const hasOutline = (f: Family) => f in wordsOf

/** Free words of a run of code: every word that is not a keyword and does not follow a dot. */
export function usedWords(f: Family, toks: Token[], from: number, to: number): Set<string> {
  const out = new Set<string>()
  let prev: Token | null = null
  for (let i = from - 1; i >= 0 && !prev; i--) if (toks[i].kind !== 'c') prev = toks[i]
  for (let i = from; i < to; i++) {
    const t = toks[i]
    if (t.kind === 'c') continue
    if (t.kind === 'w' && !(prev && prev.kind === 'p' && (prev.text === '.' || prev.text === '?.')) && !isKeyword(f, t.text)) out.add(t.text.includes('.') ? t.text.slice(0, t.text.indexOf('.')) : t.text) // <A.B> is one word
    // Names inside f"..." are part of the string for the lexer, but they are names.
    if (f === 'python' && t.kind === 's' && /^[a-z]*[ft][a-z]*["']/i.test(t.text)) for (const w of t.text.match(/[\p{ID_Start}_][\p{ID_Continue}]*/gu) ?? []) if (!isKeyword(f, w)) out.add(w)
    prev = t
  }
  return out
}

// ---------------------------------------------------------------- where a name comes from

const noExt = (p: string) => p.replace(/\.(d\.)?[cm]?[jt]sx?$/, '').replace(/(^|\/)index$/, '$1').replace(/\/$/, '')
export function canonical(f: Family, path: string): string {
  if (f === 'python') return path.replace(/\.pyi?$/, '').replace(/\/__init__$/, '').replace(/^src\//, '')
  if (f === 'go') return path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : '.'
  return noExt(path)
}
function joinPath(dir: string, rel: string): string | null {
  const parts = dir ? dir.split('/') : []
  for (const p of rel.split('/')) { if (p === '.' || p === '') continue; if (p === '..') { if (!parts.length) return null; parts.pop() } else parts.push(p) }
  return parts.join('/')
}
const dirOf = (p: string) => p.includes('/') ? p.slice(0, p.lastIndexOf('/')) : ''
function jsModule(path: string, spec: string): string {
  if (!/^\.\.?(\/|$)/.test(spec)) return 'package ' + spec
  const j = joinPath(dirOf(path), spec)
  return j === null ? 'outside ' + spec : noExt(j)
}

// ---------------------------------------------------------------- outline

export function outline(f: Family, path: string, toks: Token[]): Outline | null {
  const o: Outline = { units: [], names: new Map(), eager: [], exports: new Map(), imports: [], star: false, header: '' }
  if (f === 'python') python(path, toks, o)
  else if (f === 'go') go(path, toks, o)
  else if (f === 'js' || f === 'ts') js(path, toks, o)
  else return null
  const quiet = new Uint8Array(toks.length + 1)
  for (const u of o.units) quiet.fill(1, u.eagerTo, u.t1)
  for (const [a, b] of o.imports) quiet.fill(1, a, b + 1)
  toks.forEach((t, i) => { if (!quiet[i]) for (const word of usedWords(f, toks, i, i + 1)) o.eager.push({ word, line: t.line }) })
  return o
}
function bind(o: Outline, name: string, from: string, line = -1) { const e = o.names.get(name); if (e) e.count++; else o.names.set(name, { from, count: 1, line }) }

/** Closing bracket for each opening one, by depth. */
function closerOf(toks: Token[], i: number, end: number): number {
  for (let k = i + 1; k < end; k++) if (toks[k].kind === 'p' && toks[k].depth === toks[i].depth && ')]}'.includes(toks[k].text)) return k
  return -1
}

/** Adds the comments that stand directly above, and gives the line range, or null when the lines are shared with other code. */
function lines(toks: Token[], a: number, b: number): { l0: number; l1: number; t0: number; t1: number } | null {
  const back = (k: number) => { do k--; while (k >= 0 && toks[k].kind === 'i'); return k }
  let t0 = a, p = back(a)
  while (p >= 0 && toks[p].kind === 'c' && toks[p].end + 1 === toks[t0].line && (p === 0 || toks[back(p)]?.end !== toks[p].line)) { t0 = p; p = back(p) }
  if (p >= 0 && toks[p].end >= toks[t0].line) return null
  let t1 = b + 1
  const last = Math.max(...toks.slice(Math.max(a, b - 1), b + 1).map(t => t.end))
  while (t1 < toks.length && toks[t1].kind === 'i' && toks[t1].line <= last) t1++
  if (t1 < toks.length && toks[t1].kind === 'c' && toks[t1].line === last) { if (toks[t1].end !== last) return null; t1++ }
  let n = t1
  while (n < toks.length && toks[n].kind === 'i') n++
  if (n < toks.length && toks[n].line <= last) return null
  return { l0: toks[t0].line, l1: last + 1, t0, t1 }
}
function commentHazard(toks: Token[], t0: number, t1: number): string | null {
  for (let i = t0; i < t1; i++) if (toks[i].kind === 'c' && isDirective(toks[i].text) && !/next-line|ts-ignore|ts-expect-error|noqa|type:|-line\b|^\/\/ ?nolint|prettier-ignore|__PURE__/.test(toks[i].text)) return 'it contains an instruction comment for a tool'
  return null
}
const literal = (t: Token) => t.kind === 'n' || (t.kind === 's' && !t.text.endsWith('${') && !/^[a-z]*[ft][a-z]*["']/i.test(t.text))

// ---------------------------------------------------------------- JavaScript and TypeScript

const STARTERS = new Set(['import', 'export', 'const', 'let', 'var', 'function', 'class', 'interface', 'type', 'enum', 'namespace', 'module', 'declare', 'abstract', 'async', 'if', 'for', 'while', 'do', 'switch', 'try', 'throw', 'return'])

function js(path: string, toks: Token[], o: Outline) {
  const code = toks.map((t, i) => i).filter(i => toks[i].kind !== 'c')
  const starts: number[] = []
  code.forEach((ti, k) => {
    const t = toks[ti], p = k ? toks[code[k - 1]] : null
    if (t.depth) return
    if (!p) { starts.push(k); return }
    if (p.depth === 0 && p.kind === 'p' && p.text === ';') { starts.push(k); return }
    const ended = p.kind !== 'p' || [')', ']', '}'].includes(p.text)
    if (t.first && ended && !isWord(p, 'export', 'default', 'declare', 'abstract', 'async', 'const') && (isPunct(p, '}') || (t.kind === 'w' && STARTERS.has(t.text)) || isPunct(t, '@'))) starts.push(k)
  })
  const here = canonical('js', path)
  for (const t of toks) if (t.kind === 'c' && /@jsx|@flow|@ts-nocheck|@ts-check|@(jest|vitest)-environment|\/\/\/\s*</.test(t.text)) o.header += t.text.trim() + ';'
  // A script and a module follow different rules (strict mode, `this`).
  o.header += starts.some(s => isWord(toks[code[s]], 'export') || (isWord(toks[code[s]], 'import') && !isPunct(toks[code[s + 1]], '(', '.'))) ? 'module;' : 'script;'
  let prologue = true
  starts.forEach((s, n) => {
    const S = code.slice(s, starts[n + 1] ?? code.length)
    const at = (i: number): Token | undefined => toks[S[i]]
    if (prologue) { if (at(0)!.kind === 's' && (S.length === 1 || (S.length === 2 && isPunct(at(1), ';')))) { o.header += at(0)!.key + ';'; return } prologue = false }
    if (isWord(at(0), 'import') && !isPunct(at(1), '(', '.')) { o.imports.push([S[0], S[S.length - 1]]); jsImport(path, S.map(i => toks[i]), o); return }
    let i = 0
    let exported = false, isDefault = false
    if (isWord(at(i), 'export')) {
      exported = true; i++
      if (isWord(at(i), 'default')) { isDefault = true; i++ }
      if (isPunct(at(i), '{', '*') || (isWord(at(i), 'type') && isPunct(at(i + 1), '{', '*'))) { // binds nothing here
        o.imports.push([S[0], S[S.length - 1]])
        const own = !S.some(x => isWord(toks[x], 'from') && toks[x].depth === 0)
        for (let k = i; k < S.length; k++) if (at(k)!.kind === 'w' && at(k)!.depth === 1 && isPunct(at(k + 1), ',', '}')) {
          if (isWord(at(k - 1), 'as')) o.exports.set(at(k)!.text, own ? at(k - 2)!.text : '')
          else o.exports.set(at(k)!.text, own ? at(k)!.text : '')
        }
        return
      }
    }
    const declared = isWord(at(i), 'declare')
    if (declared) i++
    const own = (name: string, line: number) => { bind(o, name, here + '#' + name, line); if (exported && !isDefault) o.exports.set(name, name) }
    const add = (names: string[], kind: string, lazy: boolean, hoisted: boolean, hazard: string | null, last: number) => {
      const r = lines(toks, S[0], S[last])
      if (!r) return
      if (isDefault) hazard ??= 'it is the default export of its file'
      if (declared) hazard ??= 'it is an ambient declaration'
      const before = n > 0 ? toks[code[starts[n] - 1]] : null
      if (before && before.end >= r.l0) return
      if (n > 0 && isPunct(toks[code[starts[n - 1]]], '@')) hazard ??= 'it has a decorator'
      o.units.push({ key: `${kind} ${names.join(',')}`, names, ...r, eagerTo: lazy ? r.t0 : r.t1, hoisted, hazard: hazard ?? commentHazard(toks, r.t0, r.t1) })
    }
    const semi = isPunct(at(S.length - 1), ';') ? S.length - 2 : S.length - 1
    let j = i
    if (isWord(at(j), 'async') && isWord(at(j + 1), 'function')) j++
    if (isWord(at(j), 'function')) {
      j++
      if (isPunct(at(j), '*')) j++
      const name = at(j)
      if (name?.kind !== 'w') return
      own(name.text, -1)
      const open = S.findIndex((x, k) => k > j && isPunct(toks[x], '(') && toks[x].depth === 0)
      const close = open < 0 ? -1 : closerOf(toks, S[open], toks.length)
      const body = lastOpen(toks, S, S.length - 1)
      if (close < 0 || body < 0 || S[body] < close) return
      const between = S.slice(S.indexOf(close) + 1, body)
      if (between.length && !isPunct(toks[between[0]], ':')) return
      add([name.text], 'function', true, true, null, S.length - 1)
      return
    }
    if (isWord(at(j), 'abstract')) j++
    if (isWord(at(j), 'class')) {
      const name = at(j + 1)
      if (name?.kind !== 'w' || isWord(name, 'extends', 'implements')) return
      own(name.text, name.line)
      const body = lastOpen(toks, S, S.length - 1)
      if (body < 0) return
      let hazard: string | null = null
      for (let k = j + 2; k < body; k++) if (isPunct(at(k), '(', '{')) hazard = 'its heritage is computed'
      for (let k = 0; k < S.length; k++) {
        const t = at(k)!
        if (isPunct(t, '@') && t.depth <= 1) hazard = 'it has a decorator'
        if (isWord(t, 'static') && t.depth === 1 && k > body) {
          if (isPunct(at(k + 1), '{')) hazard = 'it runs static code when it is loaded'
          for (let m = k + 1; m < S.length && !isPunct(at(m), '(', ';', '}'); m++) if (isPunct(at(m), '=')) hazard = 'it runs static code when it is loaded'
        }
      }
      add([name.text], 'class', false, false, hazard, S.length - 1)
      return
    }
    const constEnum = isWord(at(j), 'const') && isWord(at(j + 1), 'enum')
    if (isWord(at(j), 'interface', 'enum') || constEnum) {
      if (constEnum) j++
      const kind = at(j)!.text, name = at(j + 1)
      if (name?.kind !== 'w' || !isPunct(at(S.length - 1), '}')) return
      own(name.text, kind === 'interface' ? -1 : name.line)
      add([name.text], kind, kind === 'interface', kind === 'interface', null, S.length - 1)
      return
    }
    if (isWord(at(j), 'type') && at(j + 1)?.kind === 'w' && isPunct(at(j + 2), '=', '<')) {
      own(at(j + 1)!.text, -1)
      if (isPunct(at(S.length - 1), ';') || isPunct(at(S.length - 1), '}')) add([at(j + 1)!.text], 'type', true, true, null, S.length - 1)
      return
    }
    if (isWord(at(j), 'namespace', 'module') && at(j + 1)?.kind === 'w') { own(at(j + 1)!.text, at(j + 1)!.line); return }
    if (isWord(at(j), 'const', 'let', 'var', 'using')) {
      const names = declarators(toks, S, j + 1)
      const req = requireOf(toks, S, j + 1)
      for (const name of names) if (req) bind(o, name, jsModule(path, req) + '#' + (names.length === 1 && at(j + 1)?.kind === 'w' ? '*' : name), at(j)!.line); else own(name, at(j)!.line)
      if (!isWord(at(j), 'const') || names.length !== 1 || at(j + 1)?.kind !== 'w' || req) return
      const eq = S.findIndex((x, k) => k > j && isPunct(toks[x], '=') && toks[x].depth === 0)
      if (eq < 0) return
      let v = eq + 1
      if (isWord(at(v), 'async')) v++
      let lazy = false
      if (isWord(at(v), 'function')) {
        const open = S.findIndex((x, k) => k > v && isPunct(toks[x], '(') && toks[x].depth === 0)
        const close = open < 0 ? -1 : S.indexOf(closerOf(toks, S[open], toks.length))
        const body = lastOpen(toks, S, semi)
        lazy = close > 0 && body > close && (body === close + 1 || isPunct(at(close + 1), ':'))
      } else {
        let arrow = -1
        if (isPunct(at(v), '(')) {
          const close = S.indexOf(closerOf(toks, S[v], toks.length))
          if (close > 0) { if (isPunct(at(close + 1), '=>')) arrow = close + 1; else if (isPunct(at(close + 1), ':')) arrow = S.findIndex((x, k) => k > close && isPunct(toks[x], '=>') && toks[x].depth === 0) }
        } else if (at(v)?.kind === 'w' && isPunct(at(v + 1), '=>')) arrow = v + 1
        if (arrow > 0) lazy = isPunct(at(arrow + 1), '{') ? S.indexOf(closerOf(toks, S[arrow + 1], toks.length)) === semi : semi < S.length - 1
      }
      if (lazy) { add(names, 'const', true, false, S.some(x => isWord(toks[x], 'this')) && !isWord(at(v), 'function') ? 'it uses the `this` of its file' : null, S.length - 1); return }
      const plain = semi > eq && S.slice(eq + 1, semi + 1).every((x, k, all) => {
        const t = toks[x], next = toks[all[k + 1]]
        return literal(t) || (t.kind === 'p' && ['{', '}', '[', ']', ',', ':', '-'].includes(t.text)) || (t.kind === 'w' && (['true', 'false', 'null', 'undefined', 'as', 'const'].includes(t.text) || isPunct(next, ':')))
      })
      if (plain && semi < S.length - 1) add(names, 'const', false, false, null, S.length - 1)
    }
  })
}
/** Position in S of the opening brace that the token at S[last] closes, or -1. */
function lastOpen(toks: Token[], S: number[], last: number): number {
  const end = toks[S[last]]
  if (!isPunct(end, '}') || end.depth !== 0) return -1
  for (let k = last - 1; k >= 0; k--) if (isPunct(toks[S[k]], '{') && toks[S[k]].depth === 0) return k
  return -1
}
function declarators(toks: Token[], S: number[], from: number): string[] {
  const names: string[] = []
  let want = true
  for (let k = from; k < S.length; k++) {
    const t = toks[S[k]]
    if (t.depth === 0 && isPunct(t, ',')) { want = true; continue }
    if (!want || t.depth) continue
    if (t.kind === 'w') names.push(t.text)
    else if (isPunct(t, '{', '[')) {
      const end = closerOf(toks, S[k], toks.length)
      for (let m = k + 1; m < S.length && S[m] < end; m++) if (toks[S[m]].kind === 'w' && !isPunct(toks[S[m + 1]], ':')) names.push(toks[S[m]].text)
    }
    want = false
  }
  return names
}
function requireOf(toks: Token[], S: number[], from: number): string | null {
  const eq = S.findIndex((x, k) => k >= from && isPunct(toks[x], '=') && toks[x].depth === 0)
  const at = (k: number) => toks[S[k]]
  if (eq < 0 || !isWord(at(eq + 1), 'require') || !isPunct(at(eq + 2), '(') || at(eq + 3)?.kind !== 's' || !isPunct(at(eq + 4), ')')) return null
  return S.length <= eq + 6 ? at(eq + 3).text.slice(1, -1) : null
}
function jsImport(path: string, S: Token[], o: Outline) {
  let k = 1
  const spec = S.findLast((t, i) => t.kind === 's' && (i < 2 || isWord(S[i - 1], 'from', 'import') || isPunct(S[i - 1], '(')))
  const from = spec ? jsModule(path, spec.text.slice(1, -1)) : 'unknown'
  if (isWord(S[k], 'type') && !isWord(S[k + 1], 'from') && !isPunct(S[k + 1], ',', '=')) k++
  for (; k < S.length && !isWord(S[k], 'from') && S[k].kind !== 's'; k++) {
    const t = S[k]
    if (t.kind === 'w' && t.depth === 0) { if (!isWord(t, 'as')) bind(o, t.text, from + (isPunct(S[k + 1], '=') ? '#*' : isWord(S[k - 1], 'as') ? '#*' : '#default')) }
    else if (isPunct(t, '{')) {
      let imported = '', local = ''
      for (k++; k < S.length; k++) {
        const u = S[k]
        if (isPunct(u, ',', '}')) { if (local) bind(o, local, from + '#' + imported); imported = local = ''; if (u.text === '}') break; continue }
        if (isWord(u, 'as')) continue
        if (isWord(u, 'type') && !imported && S[k + 1]?.kind === 'w' && !isWord(S[k + 1], 'as')) continue
        if (!imported) imported = u.text
        local = u.text
      }
    }
  }
}

// ---------------------------------------------------------------- Python

const QUIET_DECORATORS = new Set(['property', 'staticmethod', 'classmethod', 'abstractmethod', 'overload', 'override', 'final', 'cached_property', 'setter', 'getter', 'deleter'])

function python(path: string, toks: Token[], o: Outline) {
  const here = canonical('python', path)
  const list: { a: number; b: number }[] = [] // statements at indent 0; compound ones include their block
  let level = 0, fresh = true, a = -1, b = -1
  toks.forEach((t, i) => {
    if (t.kind === 'c') return
    if (t.kind === 'i') { if (t.key === '>') level++; else if (t.key === '<') level--; if (t.key !== 'BOM') fresh = true; return }
    if (fresh && level === 0 && t.depth === 0) { if (a >= 0) list.push({ a, b }); a = i }
    fresh = false
    b = i
  })
  if (a >= 0) list.push({ a, b })
  list.forEach(({ a, b }, n) => {
    const S: number[] = []
    for (let i = a; i <= b; i++) if (toks[i].kind !== 'c') S.push(i)
    const at = (k: number): Token | undefined => toks[S[k]]
    const add = (names: string[], kind: string, body: number, hazard: string | null) => {
      const r = lines(toks, a, b)
      if (!r) return
      if (n > 0 && isPunct(toks[list[n - 1].a], '@')) hazard ??= 'it has a decorator'
      o.units.push({ key: `${kind} ${names.join(',')}`, names, ...r, eagerTo: Math.min(body, r.t1), hoisted: false, hazard: hazard ?? commentHazard(toks, r.t0, r.t1) })
    }
    if (isWord(at(0), 'import', 'from')) o.imports.push([S[0], S[S.length - 1]])
    const line = toks[a].line
    if (isWord(at(0), 'import')) {
      let k = 1
      while (k < S.length) {
        let dotted = ''
        while (at(k) && (at(k)!.kind === 'w' ? !isWord(at(k), 'as') : isPunct(at(k), '.'))) dotted += at(k++)!.text
        if (isWord(at(k), 'as')) { bind(o, at(k + 1)!.text, dotted.replaceAll('.', '/') + '#*', line); k += 2 } else if (dotted) bind(o, dotted.split('.')[0], dotted.split('.')[0] + '#*', line)
        k++
      }
      return
    }
    if (isWord(at(0), 'from')) {
      let k = 1, up = 0, dotted = ''
      while (isPunct(at(k), '.', '...')) up += at(k++)!.text.length
      while (at(k) && !isWord(at(k), 'import')) dotted += at(k++)!.text
      let mod = dotted.replaceAll('.', '/')
      if (up) { let d = dirOf(path); for (let i = 1; i < up; i++) d = dirOf(d); mod = canonical('python', d ? (mod ? d + '/' + mod : d) : mod) }
      if (mod === '__future__') { o.header += S.map(i => toks[i].text).join(' ') + ';' }
      for (k++; k < S.length; k++) {
        if (isPunct(at(k), '*')) { o.star = true; return }
        if (at(k)!.kind !== 'w') continue
        const name = at(k)!.text
        if (isWord(at(k + 1), 'as')) { bind(o, at(k + 2)!.text, mod + '#' + name, line); k += 2 } else bind(o, name, mod + '#' + name, line)
      }
      return
    }
    let k = 0
    if (isWord(at(0), 'async') && isWord(at(1), 'def')) k++
    if (isWord(at(k), 'def') && at(k + 1)?.kind === 'w') {
      const name = at(k + 1)!.text
      bind(o, name, here + '#' + name, line)
      const colon = S.find((x, m) => m > k + 1 && isPunct(toks[x], ':') && toks[x].depth === 0) ?? b
      add([name], 'def', colon, defaultsHazard(toks, S, k + 2))
      return
    }
    if (isWord(at(0), 'class') && at(1)?.kind === 'w') {
      const name = at(1)!.text
      bind(o, name, here + '#' + name, line)
      add([name], 'class', b + 1, classHazard(toks, S))
      return
    }
    if (isPunct(at(0), '@')) return
    const eq = S.findIndex(i => isPunct(toks[i], '=') && toks[i].depth === 0)
    if (!isWord(at(0), 'if', 'for', 'while', 'with', 'try', 'except', 'finally', 'else', 'elif', 'match', 'global', 'del')) {
      const end = eq < 0 ? (isPunct(at(1), ':') ? 1 : 0) : S.findLastIndex(i => isPunct(toks[i], '=') && toks[i].depth === 0)
      const targets = new Set<string>()
      for (let m = 0; m < end; m++) if (at(m)!.kind === 'w' && !isPunct(at(m - 1), '.') && !isPunct(at(m + 1), '.', '[', '(')) { if (isPunct(at(m - 1), ':')) break; targets.add(at(m)!.text) }
      for (const w of targets) bind(o, w, here + '#' + w, line)
      if (eq > 0 && targets.size === 1 && eq === (isPunct(at(1), ':') ? eq : 1) && S.slice(eq + 1).every(i => literal(toks[i]) || isPunct(toks[i], '{', '}', '[', ']', '(', ')', ',', ':', '-') || isWord(toks[i], 'True', 'False', 'None'))) {
        const depths = S.slice(eq + 1).length
        if (depths) add([...targets], 'const', b + 1, null)
      }
      return
    }
    // A name bound inside a top-level if/try/for may have several sources: never treat it as known.
    for (let m = 0; m < S.length; m++) {
      const t = at(m)!
      if (t.kind !== 'w' || isKeyword('python', t.text) || isPunct(at(m - 1), '.')) continue
      if (isPunct(at(m + 1), '=', ',', ')') || isWord(at(m - 1), 'import', 'as', 'def', 'class', 'for') || isPunct(at(m - 1), ',', '(')) { bind(o, t.text, `${here}#${t.text}`, line); o.names.get(t.text)!.count += 1 }
    }
  })
}
function defaultsHazard(toks: Token[], S: number[], open: number): string | null {
  const end = isPunct(toks[S[open]], '(') ? closerOf(toks, S[open], toks.length) : -1
  if (end < 0) return 'its parameters cannot be read'
  let inDefault = false
  const depth = toks[S[open]].depth + 1
  for (let k = open + 1; k < S.length && S[k] < end; k++) {
    const t = toks[S[k]]
    if (t.depth === depth && isPunct(t, ',')) inDefault = false
    else if (t.depth === depth && isPunct(t, '=')) inDefault = true
    else if (inDefault && !(literal(t) || isPunct(t, '{', '}', '[', ']', '(', ')', ',', ':', '-') || isWord(t, 'True', 'False', 'None'))) return 'a default value is computed when it is loaded'
  }
  return null
}
function classHazard(toks: Token[], S: number[]): string | null {
  let level = 0
  for (let k = 1; k < S.length; k++) {
    const t = toks[S[k]], p = toks[S[k - 1]]
    if (t.kind === 'i') { if (t.key === '>') level++; if (t.key === '<') level--; continue }
    if (level === 0 && isPunct(t, '=')) return 'it has a metaclass or class options'
    if (level !== 1) continue
    if (isPunct(t, '@')) { let m = k + 1; while (toks[S[m]].kind !== 'i' && !isPunct(toks[S[m]], '(')) m++; if (!isPunct(toks[S[m]], '(') && QUIET_DECORATORS.has(toks[S[m - 1]].text)) { k = m; continue } return 'it has a decorator that git-skim does not know' }
    if (isWord(t, 'def', 'async') && (p.kind === 'i')) {
      const d = isWord(t, 'async') ? k + 1 : k
      const hazard = defaultsHazard(toks, S, d + 2)
      if (hazard) return hazard
      while (k < S.length && !(isPunct(toks[S[k]], ':') && toks[S[k]].depth === t.depth)) k++
      while (k + 1 < S.length && toks[S[k + 1]].kind !== 'i') k++
      continue
    }
    if (isPunct(t, '(') || (t.kind === 'w' && !isWord(t, 'pass', 'True', 'False', 'None') && isPunct(p, '='))) return 'it runs code when it is loaded'
  }
  return null
}

// ---------------------------------------------------------------- Go

function go(path: string, toks: Token[], o: Outline) {
  const code = toks.map((t, i) => i).filter(i => toks[i].kind !== 'c')
  const file = path.slice(path.lastIndexOf('/') + 1).replace(/\.go$/, '')
  o.header = 'suffix ' + (/((_test)|(_[a-z0-9]+){1,2})$/.exec(file)?.[0].split('_').filter(s => GO_TARGETS.has(s)).join('_') ?? '') + ';'
  for (const t of toks) if (t.kind === 'c' && /^\/\/(go:build| \+build|go:debug)/.test(t.text)) o.header += t.text.trim() + ';'
  const here = canonical('go', path)
  for (let s = 0; s < code.length;) {
    let e = s
    while (e < code.length && !(toks[code[e]].depth === 0 && isPunct(toks[code[e]], ';'))) e++
    const S = code.slice(s, e), at = (k: number): Token | undefined => toks[S[k]]
    s = e + 1
    if (!S.length) continue
    if (isWord(at(0), 'package')) { o.header += 'package ' + at(1)?.text + ';'; continue }
    if (isWord(at(0), 'import')) {
      o.imports.push([S[0], S[S.length - 1]])
      S.forEach((x, k) => {
        if (toks[x].kind !== 's') return
        const spec = toks[x].text.slice(1, -1), alias = at(k - 1)
        if (spec === 'C') o.header += `cgo ${path};`
        if (isPunct(alias, '.')) o.star = true
        const name = alias?.kind === 'w' && !isWord(alias, 'import') ? alias.text : spec.replace(/\/v\d+$/, '').split('/').pop()!
        if (name !== '_') bind(o, name, 'package ' + spec)
      })
      continue
    }
    const add = (names: string[], kind: string, hazard: string | null) => {
      const r = lines(toks, S[0], code[e] ?? S[S.length - 1]) // up to the semicolon that Go puts in
      if (r) o.units.push({ key: `${kind} ${names.join(',')}`, names, ...r, eagerTo: r.t0, hoisted: true, hazard: hazard ?? commentHazard(toks, r.t0, r.t1) })
    }
    if (isWord(at(0), 'func')) {
      let k = 1, owner = ''
      if (isPunct(at(1), '(')) { const c = S.indexOf(closerOf(toks, S[1], toks.length)); owner = S.slice(2, c).map(i => toks[i]).filter(t => t.kind === 'w').at(-1)?.text + '.'; k = c + 1 }
      const name = at(k)?.text ?? ''
      if (!owner) bind(o, name, here + '#' + name)
      add([owner + name], 'func', !owner && (name === 'init' || name === 'main' || name === '_') ? `func ${name} has a special meaning` : null)
    } else if (isWord(at(0), 'type', 'const', 'var')) {
      const kind = at(0)!.text, names: string[] = []
      if (isPunct(at(1), '(')) { S.forEach((x, k) => { if (toks[x].depth === 1 && toks[x].kind === 'w' && (k === 2 || isPunct(at(k - 1), ';', ','))) names.push(toks[x].text) }) }
      else for (let k = 1; at(k)?.kind === 'w'; k += 2) { names.push(at(k)!.text); if (!isPunct(at(k + 1), ',')) break }
      for (const w of names) bind(o, w, here + '#' + w)
      if (names.length) add(names, kind, kind === 'var' ? 'the order of variables can matter' : names.includes('_') ? 'it has no name' : null)
    }
  }
}
const GO_TARGETS = new Set('test aix android darwin dragonfly freebsd illumos ios js linux netbsd openbsd plan9 solaris wasip1 windows unix 386 amd64 arm arm64 loong64 mips mips64 mips64le mipsle ppc64 ppc64le riscv64 s390x wasm'.split(' '))
export const goTarget = (path: string) => path.endsWith('.go') ? path.slice(path.lastIndexOf('/') + 1, -3).split('_').slice(1).filter(s => GO_TARGETS.has(s)).join('_') : ''

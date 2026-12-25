// JavaScript and TypeScript, with JSX.
//
// A line break can change what JavaScript means (automatic semicolons, `return` and friends), so a token's key
// records the line break before it, except between tokens where the grammar makes a break harmless.
import { commentKey, isPunct, isWord, MAX_NESTING, quoteKey, type Token } from './token.ts'

const OPS = ['>>>=', '...', '===', '!==', '**=', '<<=', '>>=', '>>>', '&&=', '||=', '??=', '=>', '==', '!=', '<=', '>=', '&&', '||', '??', '?.', '++', '--', '+=', '-=', '*=', '/=', '%=', '&=', '|=', '^=', '<<', '>>', '**']
const ONE = '{}()[];,<>+-*/%&|^!~?:=.@#'

// After these a statement cannot be complete, so a break here never inserts a semicolon.
const OPEN_AFTER = new Set(['(', '[', '{', ',', ';', ':', '=', '=>', '.', '?.', '...', '&&', '||', '??', '|', '&', '^', '%', '*', '/', '**', '+', '-', '~', '<', '<=', '>=', '==', '!=', '===', '!==', '+=', '-=', '*=', '/=', '%=', '&=', '|=', '^=', '&&=', '||=', '??=', '**=', '<<=', '<<', '${'])
// These can neither begin a statement or class member nor be split from the word before by a rule of the grammar.
const CLOSED_BEFORE = new Set([')', ']', '}', ',', ';', ':', '.', '?.', '?', '=', '==', '!=', '===', '!==', '&&', '||', '??', '|', '&', '^', '%', '>=', '<=', '**', '+', '-'])
// After these words a line break has, or can have, a meaning of its own.
const RESTRICTED = new Set(['return', 'throw', 'break', 'continue', 'yield', 'await', 'async', 'type', 'interface', 'abstract', 'declare', 'namespace', 'module', 'global', 'get', 'set', 'static', 'accessor', 'let', 'using', 'readonly', 'public', 'private', 'protected', 'override', 'as', 'satisfies', 'is', 'asserts', 'keyof', 'unique', 'infer', 'of', 'debugger', 'enum', 'out', 'in'])
const REGEX_AFTER = new Set(['return', 'typeof', 'case', 'in', 'instanceof', 'delete', 'void', 'throw', 'new', 'else', 'do', 'default'])
const UNSURE_AFTER = new Set(['of', 'yield', 'await', 'as', 'satisfies', 'extends', 'is', 'keyof'])

const NOT_A_NAME = new Set([...REGEX_AFTER, 'if', 'for', 'while', 'switch', 'with', 'catch', 'const', 'let', 'var', 'import', 'export', 'extends', 'function', 'class', 'try', 'finally', 'await', 'yield', 'async', 'of', 'as', 'satisfies', 'readonly', 'keyof', 'is', 'infer', 'asserts', 'unique', 'implements'])

class Unsure extends Error {}
const wordStart = /[\p{ID_Start}$_\\]/u, wordChar = /[\p{ID_Continue}$\u200c\u200d]/u

export function lexJs(src: string, jsx: boolean): Token[] | null {
  try { return new Js(src, jsx).all() } catch (e) { if (e instanceof Unsure || e instanceof RangeError) return null; throw e }
}

class Js {
  out: Token[] = []
  i = 0
  line = 0
  depth = 0
  nesting = 0
  prev: Token | null = null
  /** a line break was seen since the last token that is not a comment */
  broke = false
  /** a line break was seen since the last token of any kind */
  brokeAny = true
  opener = new Map<Token, Token | null>()
  before = new Map<Token, Token | null>()
  waiting: Token | null = null
  src: string
  jsx: boolean
  constructor(src: string, jsx: boolean) { this.src = src; this.jsx = jsx }

  all(): Token[] {
    if (this.src.startsWith('#!')) { const e = this.eol(0); this.comment(this.src.slice(0, e)); this.i = e }
    this.code(null)
    this.settle(true)
    this.commas()
    return this.out
  }

  eol(from: number) { const e = this.src.indexOf('\n', from); return e < 0 ? this.src.length : e }

  /** A block comment's key also says whether a break follows it. */
  settle(broke: boolean) { if (this.waiting) { this.waiting.key += broke ? '\n' : ''; this.waiting = null } }

  push(kind: Token['kind'], text: string, key: string, from: number, quiet = false): Token {
    this.settle(this.brokeAny)
    let lines = 0
    for (let k = text.indexOf('\n'); k >= 0; k = text.indexOf('\n', k + 1)) lines++
    const mark = !quiet && this.broke && this.prev && this.breakMatters(this.prev, kind, text) ? '\n' : ''
    const t: Token = { kind, text, key: mark + key, line: from, end: from + lines, depth: this.depth, first: this.brokeAny }
    this.out.push(t)
    this.before.set(t, this.prev)
    this.prev = t
    this.broke = false
    this.brokeAny = false
    return t
  }

  breakMatters(prev: Token, kind: Token['kind'], text: string): boolean {
    if (prev.kind === 'p' && OPEN_AFTER.has(prev.text)) return false
    if (prev.kind === 'w' && RESTRICTED.has(prev.text)) return true
    if (prev.kind === 'w' && ['else', 'do', 'try', 'finally'].includes(prev.text)) { const b = this.before.get(prev); if (!b || (b.kind === 'p' && [';', '}', '{', ')'].includes(b.text))) return false }
    if (prev.kind === 'p' && prev.text === ')') { const o = this.opener.get(prev); if (o && o.kind === 'w' && ['if', 'for', 'while'].includes(o.text)) { const b = this.before.get(o); if (!b || !(b.kind === 'p' && (b.text === '.' || b.text === '?.' || b.text === '#'))) return false } }
    if (kind === 'p') {
      if (CLOSED_BEFORE.has(text)) return false
      if (text === '{') return false
    }
    if (kind === 'w' && (text === 'else' || text === 'catch' || text === 'finally') && prev.kind === 'p' && prev.text === '}') {
      const before = this.opener.get(prev)
      if (before && ((before.kind === 'p' && before.text === ')') || (before.kind === 'w' && ['else', 'try', 'catch', 'finally'].includes(before.text)))) return false
    }
    return true
  }

  comment(text: string) {
    this.settle(this.brokeAny)
    let lines = 0
    for (let k = text.indexOf('\n'); k >= 0; k = text.indexOf('\n', k + 1)) lines++
    const t: Token = { kind: 'c', text, key: 'c' + (this.brokeAny ? '\n' : ' ') + commentKey(text), line: this.line, end: this.line + lines, depth: this.depth, first: this.brokeAny }
    this.out.push(t)
    this.line += lines
    if (lines) this.broke = true
    this.brokeAny = false
    if (text.startsWith('/*')) this.waiting = t
  }

  /** Blanks and comments. Returns false at the end of the text. */
  skip(): boolean {
    const s = this.src
    for (; this.i < s.length;) {
      const c = s[this.i]
      if (c === '\n') { this.line++; this.broke = this.brokeAny = true; this.i++ }
      else if (c === ' ' || c === '\t') this.i++
      else if (c === '/' && s[this.i + 1] === '/') { const e = this.eol(this.i); this.comment(s.slice(this.i, e)); this.i = e }
      else if (c === '/' && s[this.i + 1] === '*') {
        const e = s.indexOf('*/', this.i + 2)
        if (e < 0) throw new Unsure()
        this.comment(s.slice(this.i, e + 2)); this.i = e + 2
      }
      else return true
    }
    return false
  }

  regexHere(): boolean {
    const p = this.prev
    if (!p) return true
    if (p.kind === 'n' || p.kind === 's') return false
    const b = this.before.get(p)
    if (p.kind === 'w') {
      if (b && b.kind === 'p' && (b.text === '.' || b.text === '?.')) return false
      if (UNSURE_AFTER.has(p.text)) throw new Unsure()
      return REGEX_AFTER.has(p.text)
    }
    if (p.text === ')') { const o = this.opener.get(p); return !!o && o.kind === 'w' && ['if', 'while', 'for', 'with'].includes(o.text) }
    if (p.text === ']') return false
    if (p.text === '}' || p.text === '++' || p.text === '--' || p.text === '>') throw new Unsure()
    if (p.text === '!' && b && (b.kind !== 'p' || b.text === ')' || b.text === ']')) {
      if (b.kind === 'w' && REGEX_AFTER.has(b.text)) return true
      throw new Unsure()
    }
    return true
  }

  /** Reads code up to the closing bracket `until`, or to the end of the text. */
  code(until: '}' | null) {
    if (++this.nesting > MAX_NESTING) throw new Unsure()
    const s = this.src
    const stack: { mark: string; before: Token | null }[] = []
    for (;;) {
      if (!this.skip()) {
        if (until || stack.length) throw new Unsure()
        this.nesting--
        return
      }
      const c = s[this.i], at = this.i, line = this.line
      if (until && !stack.length && c === until) { this.nesting--; return }
      if (/[0-9]/.test(c) || (c === '.' && /[0-9]/.test(s[at + 1] ?? ''))) {
        const m = /^(0[xXoObB][\da-fA-F_]+n?|(\d[\d_]*)?\.?[\d_]*([eE][+-]?\d[\d_]*)?n?)/.exec(s.slice(at, at + 400))!
        if (!m[0] || m[0].length >= 400) throw new Unsure()
        this.i += m[0].length
        if (this.i < s.length && wordChar.test(s[this.i])) throw new Unsure()
        this.push('n', m[0], 'n' + m[0], line)
        continue
      }
      if (c === '"' || c === "'") { this.string(c); continue }
      if (c === '`') { this.template(); continue }
      if (wordStart.test(String.fromCodePoint(s.codePointAt(at)!))) {
        let e = at
        while (e < s.length) {
          const ch = String.fromCodePoint(s.codePointAt(e)!)
          if (ch === '\\') { const u = /^\\u(\{[\da-fA-F]+\}|[\da-fA-F]{4})/.exec(s.slice(e, e + 12)); if (!u) throw new Unsure(); e += u[0].length }
          else if (wordChar.test(ch)) e += ch.length
          else break
        }
        this.i = e
        this.push('w', s.slice(at, e), 'w' + s.slice(at, e), line)
        continue
      }
      if (c === '<' && s.startsWith('<!--', at)) throw new Unsure()
      if (c === '-' && this.brokeAny && s.startsWith('-->', at)) throw new Unsure()
      if (c === '<' && this.jsx && /[A-Za-z_$>]/.test(s[at + 1] ?? '') && this.regexHere()) { this.element(); continue }
      if (c === '/' && this.regexHere()) { this.regex(); continue }
      if (c === '#' && !wordStart.test(s[at + 1] ?? '')) throw new Unsure() // #name is one word, a blank inside is a fault
      let op = OPS.find(o => s.startsWith(o, at)) ?? (ONE.includes(c) ? c : null)
      if (!op) throw new Unsure()
      if (op === '?.' && /[0-9]/.test(s[at + 2] ?? '')) op = '?'
      const closing = op === ')' || op === ']' || op === '}'
      if (closing) {
        const o = stack.pop()
        if (!o || o.mark !== op) throw new Unsure()
        this.depth--
        this.i += 1
        this.opener.set(this.push('p', op, 'p' + op, line), o.before)
        continue
      }
      this.i += op.length
      const before = this.prev
      this.push('p', op, 'p' + op, line)
      if (op === '(' || op === '[' || op === '{') {
        stack.push({ mark: op === '(' ? ')' : op === '[' ? ']' : '}', before })
        if (stack.length > 5000) throw new Unsure()
        this.depth++
      }
    }
  }

  string(q: string) {
    const s = this.src, at = this.i, line = this.line
    let e = at + 1
    for (; ; e++) {
      const c = s[e]
      if (c === undefined || c === '\n') throw new Unsure()
      if (c === '\\') { e++; if (s[e] === '\n') this.line++; continue }
      if (c === q) break
    }
    this.i = e + 1
    const raw = s.slice(at, e + 1)
    this.push('s', raw, quoteKey(raw, raw.slice(1, -1)), line)
  }

  template() {
    const s = this.src
    let at = this.i, line = this.line, e = at + 1, head = true
    for (; ; e++) {
      const c = s[e]
      if (c === undefined) throw new Unsure()
      if (c === '\n') this.line++
      else if (c === '\\') { e++; if (s[e] === '\n') this.line++ }
      else if (c === '`' || (c === '$' && s[e + 1] === '{')) {
        const stop = c === '`' ? e + 1 : e + 2
        const text = s.slice(at, stop)
        this.i = stop
        const t = this.push('s', text, 'T' + text, line, !head)
        t.line = line; t.end = this.line
        if (c === '`') return
        head = false
        const hole: Token = { ...t, kind: 'p', text: '${' }
        this.prev = hole
        this.before.set(hole, null)
        this.depth++
        this.code('}')
        this.settle(this.brokeAny)
        this.depth--
        at = this.i; line = this.line; e = at
      }
    }
  }

  regex() {
    const s = this.src, at = this.i
    let e = at + 1, set = false
    for (; ; e++) {
      const c = s[e]
      if (c === undefined || c === '\n') throw new Unsure()
      if (c === '\\') { e++; if (s[e] === '\n') throw new Unsure() }
      else if (c === '[') set = true
      else if (c === ']') set = false
      else if (c === '/' && !set) break
    }
    e++
    while (e < s.length && /[A-Za-z]/.test(s[e])) e++
    this.i = e
    this.push('s', s.slice(at, e), 'R' + s.slice(at, e), this.line)
  }

  mark(text: string, key = 'x' + text, kind: Token['kind'] = 'p') { const t = this.push(kind, text, key, this.line, true); this.i += text.length; return t }

  /** One JSX element, from its `<` to the end of its closing tag. Inside tags, blanks have no meaning. */
  element() {
    if (++this.nesting > MAX_NESTING) throw new Unsure()
    const s = this.src
    this.mark('<')
    this.depth++
    this.skip()
    if (s[this.i] !== '>') {
      const name = /^[\p{ID_Start}$_][\p{ID_Continue}$.:-]*/u.exec(s.slice(this.i, this.i + 200))
      if (!name) throw new Unsure()
      this.mark(name[0], 'w' + name[0], 'w')
      for (;;) {
        if (!this.skip()) throw new Unsure()
        const c = s[this.i]
        if (c === '>') break
        if (c === '/') {
          this.mark('/'); this.skip()
          if (s[this.i] !== '>') throw new Unsure()
          this.depth--
          this.mark('>').kind = 's'
          this.nesting--
          return
        }
        if (c === '{') { this.braces(); continue }
        const attr = /^[\p{ID_Start}$_][\p{ID_Continue}$:-]*/u.exec(s.slice(this.i, this.i + 200))
        if (!attr) throw new Unsure()
        this.mark(attr[0], 'a' + attr[0], 's')
        if (!this.skip()) throw new Unsure()
        if (s[this.i] !== '=') continue
        this.mark('=')
        if (!this.skip()) throw new Unsure()
        const v = s[this.i]
        if (v === '{') this.braces()
        else if (v === '<') this.element()
        else if (v === '"' || v === "'") {
          const e = s.indexOf(v, this.i + 1)
          if (e < 0) throw new Unsure()
          const raw = s.slice(this.i, e + 1), line = this.line
          const t = this.push('s', raw, quoteKey(raw, raw.slice(1, -1)), line, true)
          this.line = t.end
          this.i = e + 1
        } else throw new Unsure()
      }
    }
    this.mark('>')
    for (;;) {
      const at = this.i
      while (this.i < s.length && s[this.i] !== '<' && s[this.i] !== '{') { if (s[this.i] === '>' || s[this.i] === '}') throw new Unsure(); this.i++ }
      if (this.i >= s.length) throw new Unsure()
      this.words(s.slice(at, this.i))
      if (s[this.i] === '{') { this.braces(); continue }
      if (s[this.i + 1] !== '/') { this.element(); continue }
      this.mark('<'); this.mark('/')
      this.skip()
      const name = /^[\p{ID_Start}$_]?[\p{ID_Continue}$.:-]*/u.exec(s.slice(this.i, this.i + 200))![0]
      if (name) this.mark(name, 'w' + name, 'w')
      this.skip()
      if (s[this.i] !== '>') throw new Unsure()
      this.depth--
      this.mark('>').kind = 's'
      this.nesting--
      return
    }
  }

  braces() {
    this.mark('{')
    this.depth++
    this.code('}')
    this.depth--
    this.settle(this.brokeAny)
    this.mark('}')
  }

  /** JSX text, cleaned the way every JSX compiler cleans it: lines are trimmed and blank lines vanish. */
  words(text: string) {
    if (/[\f\v\u0085\u00a0\u1680\u2000-\u200b\u2028\u2029\u202f\u205f\u3000\ufeff]/.test(text)) throw new Unsure()
    const lines = text.split('\n')
    let last = -1, from = -1, value = ''
    lines.forEach((l, i) => { if (/[^ \t]/.test(l)) { last = i; if (from < 0) from = i } })
    lines.forEach((l, i) => {
      let t = l
      if (i > 0) t = t.replace(/^[ \t]+/, '')
      if (i < lines.length - 1) t = t.replace(/[ \t]+$/, '')
      if (t) value += t + (i !== last && last >= 0 && i < last ? ' ' : '')
    })
    if (value) {
      const first = from < 0 ? 0 : from, stop = last < 0 ? 0 : last
      const t = this.push('s', value, 'X' + value, this.line + first, true)
      t.end = this.line + stop
    }
    this.line += lines.length - 1
    if (lines.length > 1) this.brokeAny = true
  }

  /** Whether code[k] opens a list in which a last comma is allowed: a call, parameters, an array, an object, an enum. */
  listBracket(code: Token[], k: number, after: Token | undefined): boolean {
    const o = code[k], b = code[k - 1]
    if (!o || o.key.startsWith('x')) return false
    const name = !!b && b.kind === 'w' && !NOT_A_NAME.has(b.text)
    const closed = !!b && b.kind === 'p' && [')', ']'].includes(b.text)
    if (o.text === '(' && isWord(b, 'require') && isWord(code[k - 4], 'import')) return false // import a = require('b')
    if (o.text === '(') return (after?.kind === 'p' && after.text === '=>') || name || closed || isWord(b, 'function', 'super', 'constructor')
    if (o.text === '[') {
      // `{ [name]: value }` and `class { [name]() {} }` hold one name, not a list.
      if (b?.kind === 'p' && ['{', ';', '*', '>'].includes(b.text)) return false
      if (after?.kind === 'p' && (after.text === '(' || (after.text === ':' && !(b?.kind === 'p' && ['?', '('].includes(b.text))))) return false
    }
    if (o.text === '[') return !name && !closed && !(b && b.kind === 's') && !(b && b.kind === 'p' && ['}', '!', '?.'].includes(b.text))
    if (isWord(code[k - 2], 'enum')) return true
    for (let j = k + 1; j < k + 5; j++) if (isPunct(code[j], '[') && isWord(code[j + 2], 'in')) return false // { [K in keyof T]: V }
    return !!b && ((b.kind === 'p' && ['=', '(', '[', ',', '?', '&&', '||', '??', '...'].includes(b.text)) || isWord(b, 'return', 'import', 'export', 'const', 'let', 'var'))
  }

  /** A comma before a closing bracket has no meaning, unless it makes a hole or stands after a rest element. */
  commas() {
    const drop = new Set<Token>()
    const code = this.out.filter(t => t.kind !== 'c')
    for (let i = 1; i + 1 < code.length; i++) {
      const c = code[i], n = code[i + 1], p = code[i - 1]
      if (c.kind !== 'p' || c.text !== ',' || c.key.startsWith('x') || n.kind !== 'p' || !')]}'.includes(n.text)) continue
      if (p.kind === 'p' && [',', '(', '[', '{', ';'].includes(p.text)) continue
      let k = i - 1
      while (k >= 0 && !(code[k].depth <= c.depth && code[k].kind === 'p' && (code[k].text === ',' || code[k].depth < c.depth))) k--
      if (code[k + 1]?.text === '...') continue
      while (k >= 0 && code[k].depth >= c.depth) k--
      if (this.listBracket(code, k, code[i + 2])) drop.add(c)
    }
    if (drop.size) this.out = this.out.filter(t => !drop.has(t))
  }
}

// Go, Java, JSON and CSS.
import { commentKey, type Token } from './token.ts'

interface Rules {
  ops: string[]; one: string
  /** the end of a string or raw text that starts at i, or -1 when it does not end; null when none starts here */
  text(src: string, i: number): number | null
  lineComment: string | null
  number: RegExp
}

function scan(src: string, r: Rules): Token[] | null {
  const out: Token[] = []
  let i = 0, line = 0, first = true, depth = 0
  let waiting: Token | null = null
  const stack: string[] = []
  const settle = () => { if (waiting) { waiting.key += first ? '\n' : ''; waiting = null } }
  const push = (kind: Token['kind'], text: string, key: string) => {
    settle()
    const from = line
    for (let k = text.indexOf('\n'); k >= 0; k = text.indexOf('\n', k + 1)) line++
    const t: Token = { kind, text, key, line: from, end: line, depth, first }
    out.push(t)
    i += text.length
    first = false
    return t
  }
  while (i < src.length) {
    const c = src[i]
    if (c === '\n') { i++; line++; first = true; continue }
    if (c === ' ' || c === '\t') { i++; continue }
    if (r.lineComment && src.startsWith(r.lineComment, i)) {
      let e = src.indexOf('\n', i); if (e < 0) e = src.length
      push('c', src.slice(i, e), 'c' + (first ? '\n' : ' ') + commentKey(src.slice(i, e)))
      continue
    }
    if (src.startsWith('/*', i)) {
      const e = src.indexOf('*/', i + 2)
      if (e < 0) return null
      const raw = src.slice(i, e + 2)
      const t = push('c', raw, 'c' + (first ? '\n' : ' ') + commentKey(raw))
      if (raw.includes('\n')) first = false
      waiting = t
      continue
    }
    const e = r.text(src, i)
    if (e !== null) { if (e < 0) return null; push('s', src.slice(i, e), 'S' + src.slice(i, e)); continue }
    const n = r.number.exec(src.slice(i, i + 400))
    if (n) { if (n[0].length >= 400) return null; push('n', n[0], 'n' + n[0]); continue }
    const w = /^[\p{ID_Start}_$][\p{ID_Continue}$]*/u.exec(src.slice(i, i + 400))
    if (w) { if (w[0].length >= 400) return null; push('w', w[0], 'w' + w[0]); continue }
    const op = r.ops.find(o => src.startsWith(o, i)) ?? (r.one.includes(c) ? c : null)
    if (!op) return null
    if (op === ')' || op === ']' || op === '}') { if (stack.pop() !== op) return null; depth-- }
    push('p', op, 'p' + op)
    if (op === '(' || op === '[' || op === '{') { stack.push(op === '(' ? ')' : op === '[' ? ']' : '}'); depth++; if (depth > 5000) return null }
  }
  first = true
  settle()
  return stack.length ? null : out
}

/** The end of a one-line string with backslash escapes. */
function quoted(src: string, i: number, q: string): number {
  for (let e = i + 1; e < src.length; e++) {
    if (src[e] === '\\') e++
    else if (src[e] === '\n') return -1
    else if (src[e] === q) return e + 1
  }
  return -1
}

const NUMBER = /^(0[xX][\da-fA-F_]*(\.[\da-fA-F_]*)?([pP][+-]?[\d_]+)?|\d[\d_]*(\.(?!\.)[\d_]*)?([eE][+-]?[\d_]+)?|\.\d[\d_]*([eE][+-]?[\d_]+)?)\w*/

const go: Rules = {
  ops: ['<<=', '>>=', '&^=', '...', '&&', '||', '<-', '++', '--', '==', '!=', '<=', '>=', ':=', '+=', '-=', '*=', '/=', '%=', '&=', '|=', '^=', '<<', '>>', '&^'],
  one: '+-*/%&|^<>=!()[]{},;.:~',
  lineComment: '//', number: NUMBER,
  text(src, i) {
    if (src[i] === '`') { const e = src.indexOf('`', i + 1); return e < 0 ? -1 : e + 1 }
    return src[i] === '"' || src[i] === "'" ? quoted(src, i, src[i]) : null
  },
}

/** Go ends a statement at a line break after certain tokens. Those semicolons are made visible here. */
export function lexGo(src: string): Token[] | null {
  const raw = scan(src, go)
  if (!raw) return null
  const out: Token[] = []
  let prev: Token | null = null
  const ends = (t: Token) => t.kind === 'n' || t.kind === 's' ||
    (t.kind === 'w' ? !['break', 'continue', 'fallthrough', 'return'].includes(t.text) ? !GO_KEYWORDS.has(t.text) : true : ['++', '--', ')', ']', '}'].includes(t.text))
  const semi = (after: Token) => { out.push({ kind: 'p', text: ';', key: 'p;', line: after.end, end: after.end, depth: after.depth, first: false }) }
  const lineOf = { end: 0 }
  for (const t of raw) {
    if (t.kind === 'c') {
      // A comment that contains a line break, or runs to the end of the line, acts like a line break.
      if (prev && t.line > lineOf.end && ends(prev)) { semi(prev); prev = null }
      out.push(t)
      if (prev && t.end > t.line && ends(prev)) { out.splice(out.length - 1, 0, { kind: 'p', text: ';', key: 'p;', line: prev.end, end: prev.end, depth: prev.depth, first: false }); prev = null }
      continue
    }
    if (prev && t.line > lineOf.end && ends(prev)) semi(prev)
    out.push(t)
    prev = t
    lineOf.end = t.end
  }
  if (prev && ends(prev)) semi(prev)
  // "A semicolon may be omitted before a closing ) or }", and a comma there is only punctuation.
  const code = out.filter(t => t.kind !== 'c'), drop = new Set<Token>()
  code.forEach((t, i) => {
    const n = code[i + 1], p = code[i - 1]
    if (t.kind !== 'p' || !n || n.kind !== 'p' || (n.text !== ')' && n.text !== '}') || !p || (p.kind === 'p' && '([{,;'.includes(p.text))) return
    if (t.text === ';' || t.text === ',') drop.add(t)
  })
  return out.filter(t => !drop.has(t))
}
export const GO_KEYWORDS = new Set(['break', 'case', 'chan', 'const', 'continue', 'default', 'defer', 'else', 'fallthrough', 'for', 'func', 'go', 'goto', 'if', 'import', 'interface', 'map', 'package', 'range', 'return', 'select', 'struct', 'switch', 'type', 'var'])

const java: Rules = {
  ops: ['>>>=', '<<=', '>>=', '>>>', '...', '->', '::', '++', '--', '&&', '||', '==', '!=', '<=', '>=', '+=', '-=', '*=', '/=', '&=', '|=', '^=', '%=', '<<', '>>'],
  one: '+-*/%&|^<>=!()[]{},;.:?~@',
  lineComment: '//', number: NUMBER,
  text(src, i) {
    if (src.startsWith('"""', i)) {
      for (let e = i + 3; e < src.length; e++) { if (src[e] === '\\') e++; else if (src.startsWith('"""', e)) return e + 3 }
      return -1
    }
    return src[i] === '"' || src[i] === "'" ? quoted(src, i, src[i]) : null
  },
}
/** Java turns \u0022 into a quote before it reads anything else, so such escapes make the text unreadable for us. */
export const lexJava = (src: string) => /\\u+00[0-7]/.test(src) ? null : scan(src, java)

const json: Rules = {
  ops: [], one: '{}[],:', lineComment: '//', number: /^-?\d+(\.\d+)?([eE][+-]?\d+)?/,
  text: (src, i) => src[i] === '"' ? quoted(src, i, '"') : null,
}
export const lexJson = (src: string) => scan(src, json)

/** CSS: a run of blanks counts as one blank, and as none beside { } and ;. Custom properties are kept as written. */
export function lexCss(src: string): Token[] | null {
  const out: Token[] = []
  let i = 0, line = 0, first = true, space = true, depth = 0
  let prev: Token | null = null
  const push = (kind: Token['kind'], text: string, tag: string) => {
    const free = kind === 'c' || (prev && prev.kind === 'p' && '{};'.includes(prev.text)) || (kind === 'p' && '{};'.includes(text)) || !prev
    const from = line
    for (let k = text.indexOf('\n'); k >= 0; k = text.indexOf('\n', k + 1)) line++
    const t: Token = { kind, text, key: (kind === 'c' ? (first ? '\n' : ' ') : space && !free ? ' ' : '') + tag + (kind === 'c' ? commentKey(text) : text), line: from, end: line, depth, first }
    out.push(t)
    i += text.length
    first = false
    if (kind !== 'c') { prev = t; space = false }
  }
  while (i < src.length) {
    const c = src[i]
    if (c === '\n') { i++; line++; first = space = true; continue }
    if (c === ' ' || c === '\t') { i++; space = true; continue }
    if (src.startsWith('/*', i)) { const e = src.indexOf('*/', i + 2); if (e < 0) return null; push('c', src.slice(i, e + 2), 'c'); continue }
    if (c === '"' || c === "'") { const e = quoted(src, i, c); if (e < 0) return null; push('s', src.slice(i, e), 'S'); continue }
    if (/^url\(/i.test(src.slice(i, i + 4))) { const e = src.indexOf(')', i); if (e < 0 || /["'\n]/.test(src.slice(i, e).replace(/^url\(\s*(["'])[^"'\n]*\1\s*$/i, ''))) return null; push('s', src.slice(i, e + 1), 'U'); continue }
    const custom = /^--[\w-]+\s*:/.exec(src.slice(i, i + 200))
    if (custom && (!prev || '{};'.includes((prev as Token).text))) {
      const e = src.slice(i).search(/[;{}]/)
      if (e < 0 || src[i + e] === '{') return null
      push('s', src.slice(i, i + e), 'V')
      continue
    }
    const w = /^[-\w\u0080-\uffff\\.#%+@!$*=~|^&>]+/.exec(src.slice(i, i + 1000))
    if (w) { if (w[0].length >= 1000 || w[0].includes('\\')) return null; push('w', w[0], 'w'); continue }
    if (!'{}()[],;:<?/'.includes(c)) return null
    if (c === '}') { if (--depth < 0) return null }
    push('p', c, 'p')
    if (c === '{') depth++
  }
  return depth ? null : out
}

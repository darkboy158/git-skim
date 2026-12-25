// Python. Indentation is turned into INDENT and DEDENT tokens the way Python does it, so a change of indent
// width is layout, and a line that moves into or out of a block is not.
import { commentKey, MAX_NESTING, quoteKey, type Token } from './token.ts'

const OPS = ['**=', '//=', '>>=', '<<=', '...', ':=', '->', '**', '//', '>>', '<<', '<=', '>=', '==', '!=', '+=', '-=', '*=', '/=', '%=', '@=', '&=', '|=', '^=']
const ONE = '()[]{},:.;@=+-*/%&|^~<>'
// Words after which a bracket opens a value, not a call or an index.
export const PY_KEYWORDS = new Set(['False', 'None', 'True', 'and', 'as', 'assert', 'async', 'await', 'break', 'class', 'continue', 'def', 'del', 'elif', 'else', 'except', 'finally', 'for', 'from', 'global', 'if', 'import', 'in', 'is', 'lambda', 'nonlocal', 'not', 'or', 'pass', 'raise', 'return', 'try', 'while', 'with', 'yield', 'match', 'case', 'type', 'print', 'exec'])
// Words that may also be ordinary names.
const SOFT = new Set(['match', 'case', 'type', 'print', 'exec'])

export function lexPython(src: string): Token[] | null {
  const out: Token[] = []
  const indents = [0]
  const stack: string[] = []
  let i = 0, line = 0, atLineStart = true, first = true, usesTab = false, usesSpace = false
  let prev: Token | null = null
  const push = (kind: Token['kind'], text: string, key: string, from = line, end = line) => {
    const t: Token = { kind, text, key, line: from, end, depth: stack.length + (kind === 'i' ? 0 : indents.length - 1), first }
    out.push(t)
    if (kind !== 'c') prev = t
    first = false
    return t
  }
  while (i < src.length) {
    if (atLineStart && !stack.length) {
      let w = 0, tab = false, blank = false
      for (; src[i] === ' ' || src[i] === '\t'; i++) { w++; if (src[i] === '\t') tab = true; else blank = true }
      const c = src[i]
      first = true
      if (c === undefined) break
      if (c === '\n') { i++; line++; continue }
      if (c !== '#') {
        if (w) { if (tab) usesTab = true; if (blank) usesSpace = true }
        if (usesTab && usesSpace) return null
        if (w > indents[indents.length - 1]) { indents.push(w); if (indents.length > MAX_NESTING) return null; push('i', '', '>'); first = true }
        while (w < indents[indents.length - 1]) { indents.pop(); push('i', '', '<'); first = true }
        if (w !== indents[indents.length - 1]) return null
      }
      atLineStart = false
      continue
    }
    const c = src[i]
    if (c === '\n') {
      i++
      if (!stack.length) { if (prev && (prev as Token).kind !== 'i' && (prev as Token).text !== '\n') { const t = push('i', '\n', ';'); t.line = t.end = line } atLineStart = true }
      line++
      first = true
      continue
    }
    if (c === ' ' || c === '\t') { i++; continue }
    if (c === '\\') { if (src[i + 1] !== '\n') return null; i += 2; line++; first = true; continue }
    if (c === '#') {
      let e = src.indexOf('\n', i); if (e < 0) e = src.length
      push('c', src.slice(i, e), 'c' + (first ? '\n' : ' ') + commentKey(src.slice(i, e)))
      i = e
      continue
    }
    const m = /^[\p{ID_Start}_][\p{ID_Continue}]*/u.exec(src.slice(i, i + 300))
    if (m && m[0].length >= 300) return null
    let q = i
    if (m && /^([rbuft]|rb|br|rf|fr|rt|tr)$/i.test(m[0]) && (src[i + m[0].length] === '"' || src[i + m[0].length] === "'")) q = i + m[0].length
    else if (m) { push('w', m[0], 'w' + m[0]); i += m[0].length; continue }
    if (src[q] === '"' || src[q] === "'") {
      const prefix = src.slice(i, q).toLowerCase(), mark = src.startsWith(src[q].repeat(3), q) ? src[q].repeat(3) : src[q]
      let e = q + mark.length
      const from = line
      for (; ; e++) {
        const ch = src[e]
        if (ch === undefined) return null
        if (ch === '\\') { e++; if (src[e] === '\n') line++; continue }
        if (ch === '\n') { if (mark.length === 1) return null; line++; continue }
        if (src.startsWith(mark, e)) break
      }
      const body = src.slice(q + mark.length, e), raw = src.slice(i, e + mark.length)
      if (/[ft]/.test(prefix)) {
        // Since 3.12 the same quote may appear inside {...}. Then this scan stopped too early, with a brace open.
        let open = 0
        for (let k = 0; k < body.length; k++) {
          if (body[k] === '{') { if (!open && body[k + 1] === '{') k++; else open++ }
          else if (body[k] === '}') { if (!open && body[k + 1] === '}') k++; else if (--open < 0) return null }
        }
        if (open) return null
      }
      push('s', raw, prefix === '' && mark.length === 1 ? quoteKey(raw, body) : 'S' + raw, from, line)
      i = e + mark.length
      continue
    }
    if (/[0-9]/.test(c) || (c === '.' && /[0-9]/.test(src[i + 1] ?? ''))) {
      const n = /^(0[xXoObB][\da-fA-F_]+|(\d[\d_]*)?\.?[\d_]*([eE][+-]?\d[\d_]*)?[jJ]?)/.exec(src.slice(i, i + 400))!
      if (n[0].length >= 400) return null
      i += n[0].length
      if (i < src.length && /[\p{ID_Continue}]/u.test(src[i])) return null
      push('n', n[0], 'n' + n[0])
      continue
    }
    const op = OPS.find(o => src.startsWith(o, i)) ?? (ONE.includes(c) ? c : null)
    if (!op) return null
    if (op === ')' || op === ']' || op === '}') { if (stack.pop() !== op) return null }
    push('p', op, 'p' + op)
    if (op === '(' || op === '[' || op === '{') { stack.push(op === '(' ? ')' : op === '[' ? ']' : '}'); if (stack.length > MAX_NESTING) return null }
    i += op.length
  }
  if (stack.length) return null
  if (prev && (prev as Token).kind !== 'i') { const t = push('i', '\n', ';'); t.line = t.end = (out[out.length - 2] ?? t).end }
  return dropCommas(out)
}

/** Removes a comma before a closing bracket where Python gives it no meaning. `(a,)` and `x[a,]` keep theirs. */
function dropCommas(all: Token[]): Token[] {
  const code = all.filter(t => t.kind !== 'c'), drop = new Set<Token>()
  const open: { before: Token | undefined; commas: number; loop: boolean }[] = []
  code.forEach((t, i) => {
    if (t.kind === 'w' && t.text === 'for' && open.length) open[open.length - 1].loop = true // [x for x in y] is not a list of items
    if (t.kind !== 'p') return
    if ('([{'.includes(t.text)) { open.push({ before: code[i - 1], commas: 0, loop: false }); return }
    if (t.text === ',') { if (open.length) open[open.length - 1].commas++; return }
    if (!')]}'.includes(t.text)) return
    const o = open.pop()!, comma = code[i - 1]
    if (comma?.text !== ',' || comma.kind !== 'p' || o.loop) return
    const p = code[i - 2]
    if (p.kind === 'p' && [',', '(', '[', '{'].includes(p.text)) return
    const b = o.before
    const call = !!b && b.kind === 'w' && !PY_KEYWORDS.has(b.text)
    const list = !b || b.kind === 'i' || (b.kind === 'w' && PY_KEYWORDS.has(b.text) && !SOFT.has(b.text)) || (b.kind === 'p' && ![')', ']', '}'].includes(b.text))
    if (o.commas > 1 || t.text === '}' || (t.text === ')' ? call : list)) drop.add(comma)
  })
  return drop.size ? all.filter(t => !drop.has(t)) : all
}

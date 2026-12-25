import { lexJs } from './js.ts'
import { lexPython } from './python.ts'
import { lexCss, lexGo, lexJava, lexJson } from './other.ts'
import type { Lexer, Token } from './token.ts'

export type Family = 'js' | 'ts' | 'python' | 'go' | 'java' | 'json' | 'css'
interface Lang { family: Family; name: string; lex: Lexer }

const js: Lang = { family: 'js', name: 'JavaScript', lex: s => lexJs(s, true) }
const ts: Lang = { family: 'ts', name: 'TypeScript', lex: s => lexJs(s, false) }
const LANGS: Record<string, Lang> = {
  js, mjs: js, cjs: js, jsx: js,
  ts, mts: ts, cts: ts, tsx: { family: 'ts', name: 'TypeScript', lex: s => lexJs(s, true) },
  py: { family: 'python', name: 'Python', lex: lexPython },
  go: { family: 'go', name: 'Go', lex: lexGo },
  java: { family: 'java', name: 'Java', lex: lexJava },
  json: { family: 'json', name: 'JSON', lex: lexJson },
  css: { family: 'css', name: 'CSS', lex: lexCss },
}

export const extension = (path: string) => /\.([A-Za-z0-9]+)$/.exec(path.slice(path.lastIndexOf('/') + 1))?.[1] ?? ''
export const language = (path: string): Lang | null => { const e = extension(path); return Object.hasOwn(LANGS, e) ? LANGS[e] : null }

/**
 * Tokens of a whole file, or null when the text cannot be read with certainty.
 * All languages above treat CR LF as LF, also inside strings that span lines, so CR LF is read as LF.
 */
export function tokens(lang: Lang, text: string): Token[] | null {
  let src = text, mark = false
  if (src.startsWith('\ufeff')) { src = src.slice(1); mark = true }
  if (src.includes('\r')) { src = src.replaceAll('\r\n', '\n'); if (src.includes('\r')) return null }
  const list = lang.lex(src)
  if (list && mark) list.unshift({ kind: 'i', text: '', key: 'BOM', line: 0, end: 0, depth: 0, first: true })
  return list
}

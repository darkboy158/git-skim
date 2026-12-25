// A token's `key` holds everything about it that can matter to the language. Two texts are "the same code,
// laid out differently" only when their lists of keys are equal. A lexer that is unsure returns null, and
// the text is then treated as unproven.
export interface Token {
  key: string
  /** w word, n number, s string or other literal text, p punctuation, c comment, i layout (Python) */
  kind: 'w' | 'n' | 's' | 'p' | 'c' | 'i'
  text: string
  line: number
  /** last line the token touches */
  end: number
  /** bracket depth outside this token */
  depth: number
  /** true when a line break stands before the token */
  first: boolean
}
export type Lexer = (src: string) => Token[] | null

export const MAX_NESTING = 400

/** Comments that instruct a tool. They act on the lines around them, so layout near them is not free. */
const DIRECTIVE = /eslint|jshint|jslint|tslint|biome|oxlint|ts-(ignore|expect-error|nocheck|check)|prettier|dprint|istanbul|c8 |v8 ignore|coverage|webpack|@vite|__PURE__|__NO_SIDE_EFFECTS__|sourceMapp?ing|sourceURL|@jsx|@flow|@ts-|deno-|noqa|type:\s*ignore|type:|pylint|pyright|mypy|ruff|flake8|pragma|nosec|bandit|isort|yapf|fmt:|black:|coding[:=]|go:|\+build|nolint|lint:|noinspection|#(end)?region|nosonar|checkstyle|spotless|suppress|@formatter|cspell|spell-?check|codeql|semgrep|stylelint|^#!|^\/\/\/\s*<|@generated|do not (edit|modify)|@license|@preserve|exports?:|line \d|^\/\/export |#cgo|output:$/i
export const isDirective = (comment: string) => DIRECTIVE.test(comment)

/** Comment text without the layout that a formatter may change: trailing blanks, and the indent before a leading star. */
export function commentKey(text: string): string {
  if (text.startsWith('#!')) return text // read by the system, not by the language
  const lines = text.split('\n')
  if (lines.length === 1) return text.trimEnd()
  const starred = lines.slice(1).every(l => /^\s*\*/.test(l))
  return lines.map((l, i) => (i && starred ? l.trimStart() : l).trimEnd()).join('\n')
}

const PLAIN = /^[^\\"'`&\n\r]*$/
/** 'abc' and "abc" are the same value when nothing inside needs escaping. */
export const quoteKey = (raw: string, body: string) => PLAIN.test(body) ? 's"' + body : 'S' + raw

export const isWord = (t: Token | undefined, ...words: string[]) => !!t && t.kind === 'w' && words.includes(t.text)
export const isPunct = (t: Token | undefined, ...marks: string[]) => !!t && t.kind === 'p' && marks.includes(t.text)

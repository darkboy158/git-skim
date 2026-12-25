import type { Group, Report, Spot } from './report.ts'
import type { Label } from './model.ts'
import type { Split } from './split.ts'

export interface Look { colour: boolean; unicode: boolean; width: number; all: boolean }

const NAMES: Record<Label, [string, string]> = {
  eyes: ['need your eyes', ''],
  replace: ['one name replaced everywhere', 'the old name is gone, each place meant the same thing'],
  move: ['moved', 'same text, and its names mean the same there'],
  format: ['formatting only', 'same tokens, proven for the language'],
  generated: ['generated, lock and vendored', 'skimmed by name, not checked line by line'],
  rename: ['renamed files', 'same text, other name'],
}
const n = (x: number) => x.toLocaleString('en-US')
const plural = (x: number, one: string) => `${n(x)} ${one}${x === 1 ? '' : 's'}`

/** The first line. It is the one that people share, so it only says what was counted. */
export function headline(r: Report): string {
  if (!r.files) return 'Nothing changed.'
  const bare = r.bare === 1 ? '1 file without changed lines' : `${n(r.bare)} files without changed lines`, does = r.bare === 1 ? 'does' : 'do'
  if (!r.lines) return `No lines changed in ${plural(r.files, 'file')}. ${r.bare ? `${n(r.bare)} ${r.bare === 1 ? 'needs' : 'need'} your eyes.` : 'None needs your eyes.'}`
  if (!r.eyes) return `${plural(r.lines, 'line')} changed. None needs your eyes${r.bare ? `, but ${bare} ${does}` : ''}.`
  const eyes = r.eyes === r.lines ? (r.lines === 1 ? 'It needs your eyes.' : 'All of them need your eyes.') : `${n(r.eyes)} ${r.eyes === 1 ? 'needs' : 'need'} your eyes.`
  return `${plural(r.lines, 'line')} changed. ${eyes}${r.bare ? ` So ${does} ${bare}.` : ''}`
}

export function render(r: Report, about: string, notes: string[], look: Look): string {
  const c = (code: string) => (s: string) => look.colour && s ? `\x1b[${code}m${s}\x1b[0m` : s
  const strong = c('1'), quiet = c('2'), mark = c('38;5;130')
  const arrow = (s: string) => look.unicode ? s : s.replaceAll('→', '->').replaceAll('…', '...')
  const out: string[] = []
  const wide = Math.max(60, Math.min(look.width, 160))
  const cut = (s: string, room: number) => { s = arrow(s); const l = [...s]; return l.length <= room ? s : l.slice(0, Math.max(0, room - (look.unicode ? 1 : 3))).join('') + (look.unicode ? '…' : '...') }

  const first = headline(r)
  const at = first.indexOf('. ') + 1
  out.push(at ? first.slice(0, at) + strong(first.slice(at)) : first)
  out.push(quiet(cut(about, wide)))
  if (r.lines) {
    const w = Math.min(60, wide - 2)
    const part = r.eyes === 0 ? 0 : r.eyes === r.lines ? w : Math.max(1, Math.min(w - 1, Math.round(r.eyes / r.lines * w)))
    out.push('', mark((look.unicode ? '█' : '#').repeat(part)) + quiet((look.unicode ? '─' : '-').repeat(w - part)))
  }
  for (const w of [...notes, ...r.warnings.map(x => `Look twice: ${x}`)]) out.push('', arrow(w))

  const pad = Math.max(...r.groups.map(g => n(g.lines).length), 1)
  if (r.groups.length) out.push('')
  for (const g of r.groups) {
    const [name, about] = NAMES[g.label]
    const count = g.lines ? n(g.lines) : g.label === 'rename' ? n(g.files) : '0'
    const line = `${count.padStart(Math.max(pad, 5))}  ${name.padEnd(30)}`
    out.push(g.label === 'eyes' ? strong(line.trimEnd()) : line + quiet(about))
    if (g.label === 'eyes') continue
    const show = look.all ? g.items : g.items.slice(0, g.items.length > 4 ? 3 : 4)
    for (const i of show) {
      const tail = [i.lines ? plural(i.lines, 'line') : '', i.note].filter(Boolean).join(', ')
      const indent = ' '.repeat(Math.max(pad, 5) + 2)
      out.push(quiet(`${indent}${cut(i.text, wide - indent.length - tail.length - 2)}  ${tail}`.trimEnd()))
    }
    if (show.length < g.items.length) out.push(quiet(' '.repeat(Math.max(pad, 5) + 2) + `and ${n(g.items.length - show.length)} more`))
  }

  if (r.spots.length) {
    out.push('', strong('Read these'))
    const cap = look.all ? Infinity : 25
    const rows = look.all ? r.spots : perFile(r.spots)
    const list = rows.slice(0, rows.length > cap + 3 ? cap : rows.length)
    const place = (s: Spot) => s.path + (s.line ? `:${s.line}` : '')
    const col = Math.min(Math.max(...list.map(s => place(s).length)), Math.floor(wide * .5))
    for (const s of list) {
      const where = place(s)
      const lines = s.lines ? plural(s.lines, 'line') : ''
      const head = `  ${where.padEnd(col)}  ${lines.padEnd(9)}`
      out.push(`  ${where}${' '.repeat(Math.max(0, col - where.length))}  ${quiet(lines.padEnd(9))}${s.why ? '  ' + cut(s.why, Math.max(30, wide - head.length - 2)) : ''}`.trimEnd())
      if (s.show) out.push(...difference(s.show, { quiet, mark, strong }, look, wide))
    }
    if (list.length < rows.length) {
      const rest = rows.slice(list.length), files = new Set(rest.map(s => s.path)).size
      out.push(quiet(`  and ${n(rest.reduce((t, s) => t + s.lines, 0))} more lines in ${plural(files, 'file')}. --all shows them.`))
    }
  }
  return out.join('\n') + '\n'
}

/** Ordinary places in one file share a row, so that the traps stay visible. */
function perFile(spots: Spot[]): Spot[] {
  const out: Spot[] = [], seen = new Map<string, Spot[]>()
  for (const s of spots) {
    const plain = !s.first && s.line !== null && (!s.why || s.why === 'lines removed here'), again = s.why.startsWith('the same replacement')
    if (!plain && !again) { out.push(s); continue }
    const key = again ? s.why : s.path, g = seen.get(key)
    if (g) g.push(s); else { const list = [s]; seen.set(key, list); out.push(s) }
  }
  return out.map(s => {
    const same = seen.get(s.why)
    if (same) return { ...s, lines: same.reduce((t, x) => t + x.lines, 0), why: `first of ${s.why.replace(/^the same replacement in /, '').replace(' places', ' places with the same replacement')}` }
    const g = seen.get(s.path)
    if (!g || g[0] !== s || g.length < 2) return s
    const at = g.slice(1, 7).map(x => x.line)
    return { ...s, lines: g.reduce((t, x) => t + x.lines, 0), why: `also at ${at.join(', ')}${g.length > 7 ? ` and ${g.length - 7} more places` : ''}` }
  })
}

/** The changed characters of an edited line, with marks below them, so that they are visible without colour too. */
function difference(s: { old: string[]; now: string[] }, c: Record<'quiet' | 'mark' | 'strong', (s: string) => string>, look: Look, wide: number): string[] {
  const out: string[] = []
  const drop = Math.min(...[...s.old, ...s.now].filter(l => l.trim()).map(l => /^\s*/.exec(l)![0].length))
  for (let i = 0; i < Math.max(s.old.length, s.now.length); i++) {
    const a = s.old[i]?.slice(drop), b = s.now[i]?.slice(drop)
    if (a === undefined || b === undefined || s.old.length !== s.now.length) { if (a !== undefined) out.push(`      - ${a}`); if (b !== undefined) out.push(`      + ${b}`); continue }
    const x = [...a], y = [...b]
    let p = 0, q = 0
    while (p < x.length && p < y.length && x[p] === y[p]) p++
    while (q < x.length - p && q < y.length - p && x[x.length - 1 - q] === y[y.length - 1 - q]) q++
    const room = wide - 10, from = Math.max(0, Math.min(p - 20, Math.max(x.length, y.length) - room))
    const one = (l: string[], sign: string) => `      ${sign} ${c.quiet(l.slice(from, p).join(''))}${c.strong(l.slice(p, l.length - q).join(''))}${c.quiet(l.slice(l.length - q, from + room).join(''))}`
    out.push(one(x, '-'), one(y, '+'), ' '.repeat(8 + p - from) + c.mark((look.unicode ? '▔' : '^').repeat(Math.min(room - (p - from), Math.max(1, Math.max(x.length, y.length) - p - q)))))
  }
  return out
}

export function renderSplit(s: Split, look: Look): string {
  const c = (code: string) => (t: string) => look.colour ? `\x1b[${code}m${t}\x1b[0m` : t
  const strong = c('1'), quiet = c('2')
  const same = s.original === s.rebuilt
  return [
    `Made the branch ${strong(s.branch)}: ${s.commits.length} commits, read the last one.`, '',
    ...s.commits.map((k, i) => `  ${quiet(k.id.slice(0, 10))}  ${i === s.commits.length - 1 && k.label === 'eyes' ? strong(k.title) : k.title}`), '',
    `  original tree  ${s.original}`,
    `  rebuilt tree   ${s.rebuilt}  ${same ? 'the same' : 'NOT THE SAME'}`, '',
    'Commits in the middle may not build. Your branch, index and files were not touched.',
    quiet(`Read it:    git show ${s.branch}`),
    quiet(`Remove it:  git branch -D ${s.branch}`),
  ].join('\n') + '\n'
}
export type { Group }

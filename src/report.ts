// Turns labels on lines into something short enough to read.
import type { Analysis } from './classify.ts'
import { printable, printablePath } from './chars.ts'
import { readable } from './lines.ts'
import { STEPS, type FileChange, type Label, type Piece } from './model.ts'

export interface Spot { path: string; line: number | null; lines: number; why: string; first: boolean; show?: { old: string[]; now: string[] } }
export interface Group { label: Label; lines: number; files: number; items: { text: string; lines: number; note: string }[] }
export interface Report { lines: number; eyes: number; bare: number; files: number; groups: Group[]; spots: Spot[]; warnings: string[] }

const size = (p: Piece) => p.o1 - p.o0 + p.n1 - p.n0
/** Reasons that point at a trap, not at ordinary work. */
const TRAP = /^(it contains|the first line tells|edited in a|a download|new download|a second|the same version|the address|it is not downloaded|.* runs a script when|.* goes back from|this line does not|marked as generated, but|a minified file, but|a copy of other code, but|can hide|.* has no checksum)|became|points to|lock file: it is not/

export function report(a: Analysis): Report {
  const spots: Spot[] = []
  for (const f of a.files) {
    const path = printablePath(f.status === 'D' ? f.oldPath : f.newPath)
    for (const why of f.facts) spots.push({ path, line: null, lines: 0, why: f.nameLabel === 'eyes' && f.oldPath !== f.newPath ? `renamed from ${printablePath(f.oldPath)}: ${why}` : why, first: true })
    if (f.nameLabel === 'eyes' && !f.facts.length && !f.whole) spots.push({ path, line: null, lines: 0, why: `renamed from ${printablePath(f.oldPath)}`, first: true })
    if (f.whole?.label === 'eyes') { spots.push({ path, line: null, lines: f.lines, why: f.whole.why, first: TRAP.test(f.whole.why) }); continue }
    if (!f.pieces.length && !f.facts.length && !f.nameLabel && !f.whole) { spots.push({ path, line: null, lines: 0, why: 'changed without a line that differs', first: true }); continue }
    if ((f.status === 'A' || f.status === 'D') && f.pieces.length && f.pieces.every(p => p.label === 'eyes' && !p.other && (!p.why || !TRAP.test(p.why)))) { spots.push({ path, line: null, lines: f.lines, why: f.status === 'A' ? 'new file' : 'removed file', first: false }); continue }
    let last: Spot | null = null, end: Piece | null = null
    for (const p of f.pieces) {
      if (p.label !== 'eyes') { end = null; continue }
      if (p.gone && p.other) continue // shown together with the new text of the moved block
      const old = p.between ? p.between.lines : f.oldLines.slice(p.o0, p.o1)
      const lines = size(p) + (p.between && p.other ? p.between.lines.length : 0) // the old text of a moved block is listed here, not at its old place
      if (last && end && end.n1 === p.n0 && end.o1 === p.o0 && last.why === p.why && !last.show) { last.lines += lines; end = p; continue }
      last = { path, line: p.n1 > p.n0 ? p.n0 + 1 : null, lines, why: p.why, first: TRAP.test(p.why) }
      if (p.n1 === p.n0) { last.line = Math.max(1, p.n0); if (!p.why) last.why = 'lines removed here' }
      if (p.between && old.length <= 4 && p.n1 - p.n0 <= 4) last.show = { old: old.map(clean), now: f.newLines.slice(p.n0, p.n1).map(clean) }
      spots.push(last); end = p
    }
  }
  const groups: Group[] = []
  for (const label of [...STEPS].reverse()) {
    const mine = a.files.filter(f => f.nameLabel === label || f.whole?.label === label || f.pieces.some(p => p.label === label) || (label === 'eyes' && f.facts.length > 0))
    const lines = a.files.reduce((n, f) => n + f.pieces.reduce((m, p) => m + (p.label === label ? size(p) : 0), 0), 0)
    if (mine.length) groups.push({ label, lines, files: mine.length, items: label === 'eyes' ? [] : items(label, mine) })
  }
  const bare = new Set(spots.filter(s => !s.lines).map(s => s.path)).size
  return { lines: a.total, eyes: a.eyes, bare, files: a.files.length, groups, spots: [...spots.filter(s => s.first), ...spots.filter(s => !s.first)], warnings: a.warnings }
}
const clean = (l: string) => printable(readable(l).replace(/\r?\n$/, '')).trimEnd()

function items(label: Label, files: FileChange[]): Group['items'] {
  const sums = new Map<string, { lines: number; files: Set<FileChange>; note: string; blocks: Set<string>; text: string }>()
  const add = (key: string, lines: number, f: FileChange, note = '', text = key, block = text) => { const e = sums.get(key) ?? { lines: 0, files: new Set(), note, blocks: new Set(), text }; e.lines += lines; e.files.add(f); e.blocks.add(block); if (note) e.note = note; sums.set(key, e) }
  for (const f of files) {
    if (label === 'rename') {
      const a = f.oldPath.split('/'), b = f.newPath.split('/')
      while (a.length > 1 && b.length > 1 && a[a.length - 1] === b[b.length - 1]) { a.pop(); b.pop() }
      const folder = a.length < f.oldPath.split('/').length
      add(`${printablePath(a.join('/'))}${folder ? '/' : ''} → ${printablePath(b.join('/'))}${folder ? '/' : ''}`, 0, f)
      continue
    }
    if (label === 'generated') { add(printablePath(f.newPath), f.pieces.reduce((n, p) => n + (p.label === label ? size(p) : 0), 0), f, f.whole?.why ?? ''); continue }
    for (const p of f.pieces) {
      if (p.label !== label) continue
      if (label === 'move') { if (p.n1 > p.n0 && p.other) { const to = printablePath(f.newPath); add(`${p.other.replace(/:\d+$/, '')} → ${to}`, 2 * size(p), f, p.why.includes('with edits') ? 'with edits' : '', `${p.other} → ${to}:${p.n0 + 1}`, p.other) } else if (!p.other) add('blank lines beside them', size(p), f) }
      else add(p.why, size(p), f)
    }
  }
  const list = [...sums].map(([key, e]) => ({ text: e.blocks.size > 1 ? key : e.text, lines: e.lines, note: key.startsWith('blank lines') ? '' : label === 'move' && e.blocks.size > 1 ? [`${e.blocks.size} blocks`, e.note].filter(Boolean).join(', ') : label === 'generated' || label === 'move' ? e.note : e.files.size > 1 || label !== 'rename' ? `${e.files.size} file${e.files.size === 1 ? '' : 's'}` : '' }))
  return label === 'rename' ? list : list.sort((x, y) => y.lines - x.lines)
}

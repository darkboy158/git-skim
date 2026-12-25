import { analyse, type Analysis } from '../../src/classify.ts'
import { Git } from '../../src/git.ts'
import type { Label } from '../../src/model.ts'
import { TestRepo } from './repo.ts'
import type { Case } from './cases.ts'

export interface Grade {
  name: string
  /** a line that a person must see, but that was called mechanical: the worst fault */
  hidden: string[]
  /** a mechanical line that was sent to the reader: safe, but a pity */
  careful: string[]
  /** mechanical, but in another group than expected */
  mixed: string[]
  lines: number
  /** blank lines that went to the reader */
  blank: number
}

export async function gradeAll(cases: Case[], format: 'sha1' | 'sha256' = 'sha1'): Promise<Grade[]> {
  const repo = new TestRepo(format)
  try {
    repo.commit(cases.flatMap((c, i) => [{ ref: `refs/heads/c${i}`, files: c.before }, { ref: `refs/heads/c${i}`, files: c.after }]))
    const git = new Git(repo.dir)
    try {
      await git.open()
      const out: Grade[] = []
      for (const [i, c] of cases.entries()) {
        const trees = repo.git('rev-parse', `c${i}~^{tree}`, `c${i}^{tree}`).split('\n')
        out.push(grade(c, await analyse(git, trees[0], trees[1])))
      }
      return out
    } finally { git.close() }
  } finally { repo.remove() }
}

export function grade(c: Case, a: Analysis): Grade {
  const g: Grade = { name: c.name, hidden: [], careful: [], mixed: [], lines: 0, blank: 0 }
  const say = (where: string, want: Label, got: Label, why: string) => {
    if (want === got) return
    const text = `${where} should be ${want}, is ${got}${why ? ` (${why})` : ''}`
    if (want === 'eyes') g.hidden.push(text); else if (got === 'eyes') g.careful.push(text); else g.mixed.push(text)
  }
  for (const f of a.files) {
    if (f.nameLabel) say(`${f.newPath} (name)`, c.rest === 'rename' ? 'rename' : f.pieces.length ? f.nameLabel : c.rest, f.nameLabel, f.facts.join(', '))
    if (!f.pieces.length && !f.nameLabel) say(f.newPath, c.rest, f.whole?.label ?? 'eyes', '')
    const one = (path: string, line: string, at: string, got: Label, why: string) => {
      g.lines++
      if (!line.trim()) { if (got === 'eyes' && !why) g.blank++; return } // blank lines follow their neighbours
      const text = Buffer.from(line, 'latin1').toString('utf8')
      const rule = (c.rules ?? []).find(([p, t]) => p === path && text.includes(t))
      say(`${path}${at} "${text.trim()}"`, rule ? rule[2] : c.rest, got, why)
    }
    for (const p of f.pieces) {
      for (let l = p.o0; l < p.o1; l++) one(c.rules?.some(r => r[0] === f.oldPath) ? f.oldPath : f.newPath, f.oldLines[l] ?? '?', `:-${l + 1}`, p.label, p.why)
      for (let l = p.n0; l < p.n1; l++) one(f.newPath, f.newLines[l] ?? '?', `:${l + 1}`, p.label, p.why)
    }
  }
  return g
}

export function print(list: Grade[]) {
  for (const g of list) {
    if (!g.hidden.length && !g.careful.length && !g.mixed.length) continue
    console.log(`${g.hidden.length ? 'HIDDEN ' : g.careful.length ? 'careful' : 'mixed  '} ${g.name}`)
    for (const x of g.hidden) console.log('    HIDDEN  ' + x)
    for (const x of g.careful.slice(0, 6)) console.log('    careful ' + x)
    if (g.careful.length > 6) console.log(`    careful … ${g.careful.length - 6} more`)
    for (const x of g.mixed.slice(0, 6)) console.log('    mixed   ' + x)
  }
  const sum = (k: 'hidden' | 'careful' | 'mixed') => list.reduce((n, g) => n + g[k].length, 0)
  console.log(`${list.length} changes, ${list.reduce((n, g) => n + g.lines, 0)} changed lines: ${sum('hidden')} hidden, ${sum('careful')} sent to the reader without need, ${sum('mixed')} in another mechanical group; ${list.filter(g => !g.hidden.length && !g.careful.length && !g.mixed.length).length} changes all correct`)
}

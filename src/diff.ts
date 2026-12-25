// Reads the difference between two trees. git finds the changed files, the renames and the changed lines, so the
// number of changed lines is git's own number (the one `git diff -M --shortstat` prints).
import type { Git } from './git.ts'
import { GitError } from './git.ts'

export interface Hunk { o0: number; o1: number; n0: number; n1: number } // half open, counted from 0
export interface Entry {
  status: 'A' | 'D' | 'M' | 'R' | 'T'
  oldPath: string; newPath: string // binary strings; equal unless renamed
  oldMode: string; newMode: string
  oldOid: string; newOid: string
  hunks: Hunk[]
  binary: boolean
}

const OPTIONS = ['-r', '-M', '--no-color', '--no-ext-diff', '--no-textconv', '--full-index', '--no-relative', '--ignore-submodules=none']

export async function diffTrees(git: Git, a: string, b: string): Promise<Entry[]> {
  const [rawOut, patch] = await Promise.all([
    git.clean(['diff-tree', ...OPTIONS, '--raw', '-z', a, b]),
    git.clean(['diff-tree', ...OPTIONS, '-p', '-U0', '--submodule=short', a, b]),
  ])
  const list: Entry[] = []
  const f = rawOut.toString('latin1').split('\0')
  for (let i = 0; i < f.length - 1;) {
    const m = /^:(\d+) (\d+) ([\da-f]+) ([\da-f]+) ([A-Z])(\d*)$/.exec(f[i++])
    if (!m) throw new GitError('git printed a list of files that git-skim cannot read')
    const status = m[5], oldPath = f[i++], newPath = status === 'R' ? f[i++] : oldPath
    if (!['A', 'D', 'M', 'R', 'T'].includes(status)) throw new GitError(`git reported an unknown kind of change (${status})`)
    list.push({ status: status as Entry['status'], oldPath, newPath, oldMode: m[1], newMode: m[2], oldOid: m[3], newOid: m[4], hunks: [], binary: false })
  }
  const sections = readPatch(patch)
  let k = 0
  for (const e of list) {
    const parts = sections.slice(k, k += e.status === 'T' ? 2 : 1)
    e.binary = parts.some(p => p.binary)
    e.hunks = parts.flatMap(p => p.hunks)
  }
  if (k !== sections.length) throw new GitError(`git listed ${list.length} files but printed ${sections.length} differences`)
  return list
}

const LF = 10
function readPatch(p: Buffer): { hunks: Hunk[]; binary: boolean }[] {
  const out: { hunks: Hunk[]; binary: boolean }[] = []
  const starts = (at: number, s: string) => { for (let i = 0; i < s.length; i++) if (p[at + i] !== s.charCodeAt(i)) return false; return true }
  const next = (at: number) => { const e = p.indexOf(LF, at); return e < 0 ? p.length : e + 1 }
  for (let i = 0; i < p.length;) {
    const end = next(i)
    if (starts(i, 'diff --git ')) out.push({ hunks: [], binary: false })
    else if (starts(i, 'Binary files ')) out[out.length - 1].binary = true
    else if (starts(i, '@@ ')) {
      const m = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/.exec(p.toString('latin1', i, Math.min(end, i + 200)))
      if (!m) throw new GitError('git printed a difference that git-skim cannot read')
      let n = m[2] === undefined ? 1 : Number(m[2]), k = m[4] === undefined ? 1 : Number(m[4])
      const o0 = n ? Number(m[1]) - 1 : Number(m[1]), n0 = k ? Number(m[3]) - 1 : Number(m[3])
      out[out.length - 1].hunks.push({ o0, o1: o0 + n, n0, n1: n0 + k })
      i = end
      while (n > 0 || k > 0) {
        if (i >= p.length) throw new GitError('git printed an incomplete difference')
        if (p[i] === 45) n--
        else if (p[i] === 43) k--
        else if (p[i] !== 92) throw new GitError('git printed a difference that git-skim cannot read')
        i = next(i)
      }
      if (p[i] === 92) i = next(i)
      continue
    }
    i = end
  }
  return out
}

export const lineCount = (hunks: Hunk[]) => hunks.reduce((s, h) => s + h.o1 - h.o0 + h.n1 - h.n0, 0)

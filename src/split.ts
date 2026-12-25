// Writes the same change again as a series of commits, mechanical ones first. Everything is built in a private
// repository in the temp folder, with a private index. The user's repository only receives the finished objects
// and one new branch, after the final tree has been compared with the original one.
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { GitError, readCommit, type Commit, type Git } from './git.ts'
import type { Analysis } from './classify.ts'
import { STEPS, stepOf, type FileChange, type Label } from './model.ts'

const LAST = STEPS.length - 1
export const TITLES: Record<Label, string> = {
  rename: 'renamed files', generated: 'generated, lock and vendored files', format: 'formatting only', move: 'moved blocks', replace: 'the same replacement, many times', eyes: 'read this one',
}

export type State = { path: string; mode: string; oid?: string; text?: string } | null

/** The file as it stands after the commit with this number, or null when it does not exist then. */
export function stateAt(f: FileChange, step: number): State {
  if (step >= LAST) return f.status === 'D' ? null : { path: f.newPath, mode: f.newMode, oid: f.newOid }
  const comes = f.pieces.map(p => stepOf(p.label)), goes = f.pieces.map(p => stepOf(p.gone ?? p.label)), mid = f.pieces.map(p => p.between ? stepOf(p.between.from) : LAST)
  const none = f.pieces.length === 0
  if (f.status === 'A' && (none || step < Math.min(...comes, ...mid))) return null
  if (f.status === 'D' && !none && step >= Math.max(...comes, ...goes)) return null
  const path = f.nameLabel && step >= stepOf(f.nameLabel) ? f.newPath : f.oldPath
  const mode = f.status === 'A' ? f.newMode : f.oldMode
  const whole = f.oldLines.length + f.newLines.length === 0 // links, submodules, binary files: they change in one step
  if (whole) return { path, mode, oid: f.whole && step >= stepOf(f.whole.label) ? f.newOid : f.oldOid }
  const touched = f.pieces.map((p, i) => step >= Math.min(comes[i], goes[i], mid[i]))
  if (f.status !== 'A' && !touched.includes(true)) return { path, mode, oid: f.oldOid }
  if (f.status !== 'D' && comes.every(c => step >= c)) return { path, mode, oid: f.newOid }
  const out: string[] = []
  let o = 0
  f.pieces.forEach((p, i) => {
    for (; o < p.o0; o++) out.push(f.oldLines[o])
    if (step >= comes[i]) for (let k = p.n0; k < p.n1; k++) out.push(f.newLines[k])
    else if (step >= mid[i]) out.push(...p.between!.lines)
    else if (step < goes[i]) for (let k = p.o0; k < p.o1; k++) out.push(f.oldLines[k])
    o = p.o1
  })
  for (; o < f.oldLines.length; o++) out.push(f.oldLines[o])
  return { path, mode, text: out.join('') }
}

/** The steps in which something happens. */
export function stepsOf(a: Analysis): Label[] {
  const used = new Set<Label>()
  for (const f of a.files) {
    if (f.nameLabel) used.add(f.nameLabel)
    for (const p of f.pieces) { used.add(p.label); if (p.gone) used.add(p.gone) }
    if (!f.pieces.length && !f.nameLabel || f.facts.length || (f.status !== 'A' && f.status !== 'D' && f.oldMode !== f.newMode)) used.add('eyes')
  }
  return STEPS.filter(s => used.has(s))
}

export interface Planned { label: Label; tree: string }

/** Builds the tree of every step in the private repository. */
export async function buildTrees(git: Git, a: Analysis, oldTree: string): Promise<Planned[]> {
  const steps = stepsOf(a)
  const states = steps.map(s => a.files.map(f => stateAt(f, stepOf(s))))
  const texts = new Map<string, string>() // text -> file in the temp folder
  for (const list of states) for (const s of list) if (s?.text !== undefined && !texts.has(s.text)) {
    const file = join(git.tmp, `blob-${texts.size}`)
    writeFileSync(file, s.text, 'latin1')
    texts.set(s.text, file)
  }
  const ids = new Map<string, string>()
  if (texts.size) {
    const out = (await git.clean(['hash-object', '-w', '--no-filters', '--stdin-paths'], { input: [...texts.values()].map(p => p.replaceAll('\\', '/') + '\n').join('') })).toString().trim().split('\n')
    if (out.length !== texts.size) throw new GitError('git did not store all parts of the split')
    ;[...texts.keys()].forEach((t, i) => ids.set(t, out[i]))
  }
  // Nothing is checked out, so names that this system could not write to a disk are fine here.
  const index = (args: string[], input = '') => git.clean(['-c', 'core.protectNTFS=false', '-c', 'core.protectHFS=false', ...args], { input: Buffer.from(input, 'latin1') })
  await index(['read-tree', oldTree])
  const zero = '0'.repeat(git.idLength)
  const plan: Planned[] = []
  let now = new Map<string, string>() // path -> "mode oid", for the files of this change
  for (const f of a.files) if (f.status !== 'A') now.set(f.oldPath, `${f.oldMode} ${f.oldOid}`)
  for (const [i, label] of steps.entries()) {
    const next = new Map<string, string>()
    for (const s of states[i]) if (s) {
      if (next.has(s.path)) throw new GitError('two files would have the same name between two commits')
      next.set(s.path, `${s.mode} ${s.oid ?? ids.get(s.text!)}`)
    }
    const lines: string[] = []
    for (const p of now.keys()) if (!next.has(p)) lines.push(`0 ${zero}\t${p}\0`)
    for (const [p, v] of next) if (now.get(p) !== v) lines.push(`${v}\t${p}\0`)
    if (lines.length) await index(['update-index', '-z', '--index-info'], lines.join(''))
    const tree = (await index(['write-tree'])).toString().trim()
    now = next
    if (tree !== (plan[plan.length - 1]?.tree ?? oldTree)) plan.push({ label, tree })
  }
  return plan
}

export interface Split { branch: string; commits: { label: Label; id: string; title: string }[]; original: string; rebuilt: string }

export async function split(git: Git, a: Analysis, o: { base: string | null; tip: string; oldTree: string; newTree: string; branch: string; count: number }): Promise<Split | { nothing: string }> {
  const ref = `refs/heads/${o.branch}`
  if (await git.repoTry(['check-ref-format', ref]) === null) throw new GitError(`"${o.branch}" is not a valid name for a branch`)
  if (await git.repoTry(['rev-parse', '--verify', '--quiet', ref]) !== null) throw new GitError(`the branch ${o.branch} exists already. Delete it, or choose another name with --branch <name>`)
  const plan = await buildTrees(git, a, o.oldTree)
  if (plan.length === 0) return { nothing: 'The two sides are the same. There is nothing to split.' }
  if (plan.length === 1) return { nothing: `There is nothing to split: ${plan[0].label === 'eyes' ? 'every changed line needs your eyes' : `the whole change is one group (${TITLES[plan[0].label]})`}.` }
  const rebuilt = plan[plan.length - 1].tree
  if (rebuilt !== o.newTree) throw new GitError(`the result would not be the same.\n  original tree ${o.newTree}\n  rebuilt tree  ${rebuilt}\nNo branch was made. This is a fault in git-skim.`)

  const tip = await readCommit(git, o.tip)
  const me = (await git.repo(['var', 'GIT_COMMITTER_IDENT'])).toString('latin1').trim()
  const from = o.count > 1 && o.base ? `${o.base.slice(0, 12)}..${o.tip.slice(0, 12)}, ${o.count} commits` : o.tip.slice(0, 12)
  const commits: Split['commits'] = []
  let parent = o.base
  for (const [i, { label, tree }] of plan.entries()) {
    const last = i === plan.length - 1
    const lines = a.files.reduce((n, f) => n + f.pieces.reduce((m, p) => m + (p.label === label ? p.o1 - p.o0 + p.n1 - p.n0 : 0), 0), 0)
    const title = `[skim ${i + 1}/${plan.length}] ${TITLES[label]}`
    const about = label === 'eyes'
      ? `The mechanical part is in the ${i} commit${i === 1 ? '' : 's'} before this one.`
      : `${lines ? `${lines} changed line${lines === 1 ? '' : 's'}. ` : ''}Put here by the fixed rules of git-skim. This commit may not build on its own.`
    const { subject, body } = messageOf(tip)
    const text = Buffer.concat([
      Buffer.from(title, 'latin1'), Buffer.from(last ? ': ' : '', 'latin1'), last ? subject : Buffer.alloc(0),
      Buffer.from(`\n\n${about}\nSplit from ${from} by git-skim.\n`, 'latin1'), last && body.length ? Buffer.concat([Buffer.from('\n', 'latin1'), body]) : Buffer.alloc(0),
    ])
    const encoding = /\nencoding ([^\n]+)\n/.exec(tip.raw.toString('latin1', 0, Math.max(0, tip.raw.indexOf('\n\n')) + 1))
    const head = `tree ${tree}\n${parent ? `parent ${parent}\n` : ''}author ${tip.author}\ncommitter ${me}\n${encoding ? `encoding ${encoding[1]}\n` : ''}\n`
    parent = (await git.clean(['hash-object', '-t', 'commit', '-w', '--stdin'], { input: Buffer.concat([Buffer.from(head, 'latin1'), text]) })).toString().trim()
    commits.push({ label, id: parent, title: title + (last ? `: ${tip.subject}` : '') })
  }
  // Hand over the finished objects, then ask git, in the user's repository, for the tree of the new commit.
  const pack = await git.clean(['pack-objects', '--revs', '--stdout', '-q'], { input: [parent!, `^${o.tip}`, ...(o.base ? [`^${o.base}`] : [])].join('\n') + '\n' })
  const shared = await git.repoTry(['config', '--get', 'core.sharedRepository'])
  await git.clean([...(shared ? ['-c', `core.sharedRepository=${shared}`] : []), 'unpack-objects', '-q'], { input: pack, into: git.objects })
  const seen = (await git.repo(['rev-parse', `${parent}^{tree}`, `${o.tip}^{tree}`])).toString().trim().split('\n')
  if (seen[0] !== seen[1] || seen[1] !== o.newTree) throw new GitError(`the result is not the same.\n  original tree ${seen[1]}\n  rebuilt tree  ${seen[0]}\nNo branch was made.`)
  await git.repo(['update-ref', '-m', 'git skim --split', ref, parent!, '0'.repeat(git.idLength)])
  return { branch: o.branch, commits, original: seen[1], rebuilt: seen[0] }
}

function messageOf(c: Commit): { subject: Buffer; body: Buffer } {
  const at = c.raw.indexOf('\n\n')
  let b = at < 0 ? Buffer.alloc(0) : c.raw.subarray(at + 2)
  while (b.length && b[0] === 10) b = b.subarray(1)
  const e = b.indexOf(10)
  const subject = e < 0 ? b : b.subarray(0, e)
  let body = e < 0 ? Buffer.alloc(0) : b.subarray(e + 1)
  while (body.length && body[0] === 10) body = body.subarray(1)
  return { subject: subject.length ? subject : Buffer.from('(no message)'), body }
}

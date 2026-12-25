// Turns what the user typed into two trees to compare.
import { GitError, readCommit, type Git } from './git.ts'

export interface Target {
  /** the commit before the change; null for the first commit of a repository */
  base: string | null
  tip: string
  oldTree: string; newTree: string
  /** number of commits between the two */
  count: number
  /** the change in words */
  about: string
  notes: string[]
  merge: boolean
}

const short = (id: string) => id.slice(0, 10)
const EMPTY = { sha1: '4b825dc642cb6eb9a060e54bf8d69288fbee4904', sha256: '6ef19b41225c5369f1c104d45d8d85efa9b057b53b14b4b9b939dd74decc5321' }

export async function resolveTarget(git: Git, words: string[], baseName: string | null): Promise<Target> {
  const commit = (name: string) => git.repoTry(['rev-parse', '--verify', '--quiet', '--end-of-options', `${name}^{commit}`])
  const need = async (name: string) => { const id = await commit(name); if (!id) throw new GitError(`"${name}" is not a commit in this repository`); return id }
  const count = async (a: string, b: string) => Number(await git.repoTry(['rev-list', '--count', `${a}..${b}`]) ?? 1)
  const mergeBase = async (a: string, b: string) => { const m = await git.repoTry(['merge-base', a, b]); if (!m) throw new GitError('the two sides have no common commit (or the clone is too shallow to know it)'); return m.split('\n')[0] }
  const range = async (a: string, b: string, about: string): Promise<Target> => ({ base: a, tip: b, oldTree: (await readCommit(git, a)).tree, newTree: (await readCommit(git, b)).tree, count: await count(a, b), about, notes: [], merge: false })

  const single = async (id: string): Promise<Target> => {
    const c = await readCommit(git, id)
    const t: Target = { base: c.parents[0] ?? null, tip: id, oldTree: EMPTY[git.format], newTree: c.tree, count: 1, about: `commit ${short(id)}  ${c.subject}`, notes: [], merge: c.parents.length > 1 }
    if (!t.base) { t.notes.push('This is the first commit, so everything in it is new.'); return t }
    try { t.oldTree = (await readCommit(git, t.base)).tree } catch { throw new GitError(`the parent of ${short(id)} is not in this repository. In a shallow clone, fetch more history first: git fetch --deepen 1`) }
    if (t.merge) t.notes.push('This is a merge commit. It is compared with its first parent.')
    return t
  }
  /** The branch that others start from. */
  const trunk = async (): Promise<{ name: string; id: string } | null> => {
    if (baseName) return { name: baseName, id: await need(baseName) }
    const head = await git.repoTry(['symbolic-ref', '--quiet', '--short', 'refs/remotes/origin/HEAD'])
    for (const name of [head, 'origin/main', 'origin/master', 'main', 'master', 'trunk', 'develop']) { const id = name ? await commit(name) : null; if (id) return { name: name!, id } }
    return null
  }
  const against = async (id: string, name: string): Promise<Target> => {
    const t = await trunk()
    if (!t || t.id === id) return single(id)
    const m = await mergeBase(id, t.id).catch(e => { if (baseName) throw e; return null })
    if (!m || m === id) return single(id)
    const r = await range(m, id, '')
    r.about = `${name} since it left ${t.name}, ${r.count} commit${r.count === 1 ? '' : 's'}`
    return r
  }

  if (words.length > 2) throw new GitError('give one commit, one range or one branch')
  if (words.length === 2) return range(await need(words[0]), await need(words[1]), `${words[0]}..${words[1]}`)
  const word = words[0]
  if (!word) {
    const id = await commit('HEAD')
    if (!id) throw new GitError('there is no commit yet')
    return against(id, await git.repoTry(['symbolic-ref', '--quiet', '--short', 'HEAD']) ?? 'HEAD')
  }
  const dots = /^(.*?)(\.{2,3})(.*)$/.exec(word)
  if (dots && !await commit(word)) {
    const a = await need(dots[1] || 'HEAD'), b = await need(dots[3] || 'HEAD')
    return range(dots[2] === '...' ? await mergeBase(a, b) : a, b, word)
  }
  const id = await need(word)
  const branch = (await git.repoTry(['show-ref', '--verify', '--quiet', `refs/heads/${word}`])) !== null || (await git.repoTry(['show-ref', '--verify', '--quiet', `refs/remotes/${word}`])) !== null
  return branch || baseName ? against(id, word) : single(id)
}

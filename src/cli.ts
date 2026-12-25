import { analyse } from './classify.ts'
import { printable } from './chars.ts'
import { Git, GitError } from './git.ts'
import { headline, render, renderSplit, type Look } from './render.ts'
import { report } from './report.ts'
import { split } from './split.ts'
import { resolveTarget } from './target.ts'

declare const VERSION: string | undefined

const HELP = `git skim: which lines of a change need your eyes?

  git skim                     this branch against the main branch, or the last commit
  git skim <commit>            one commit
  git skim <branch>            a branch against the main branch
  git skim <a>..<b>            everything between two commits
  git skim <a>...<b>           what <b> did since it left <a>

  --split             also write the change as a new branch: mechanical commits first, the real change last
  --branch <name>     name of that branch (skim/<name of the change>)
  --base <branch>     compare with this branch
  --all               show every place and every group in full
  --json              print the result as JSON
  --fail-over <n>     exit code 1 when more than <n> lines need your eyes
  --no-color          no colours
  -h, --version

git skim only reads. --split adds one new branch; it never touches your branch, index or files.
Skimmed does not mean safe. It means: of a kind that a fixed rule could name.
`

interface Args { words: string[]; split: boolean; branch: string | null; base: string | null; all: boolean; json: boolean; limit: number | null; colour: boolean | null; help: boolean; version: boolean }
class Usage extends Error {}

export function parse(argv: string[]): Args {
  const a: Args = { words: [], split: false, branch: null, base: null, all: false, json: false, limit: null, colour: null, help: false, version: false }
  for (let i = 0; i < argv.length; i++) {
    const [key, inline] = argv[i].startsWith('--') && argv[i].includes('=') ? [argv[i].slice(0, argv[i].indexOf('=')), argv[i].slice(argv[i].indexOf('=') + 1)] : [argv[i], null]
    const value = () => { const v = inline ?? argv[++i]; if (v === undefined || v === '') throw new Usage(`${key} needs a value`); return v }
    if (inline !== null && !['--branch', '--base', '--fail-over'].includes(key)) throw new Usage(`${key} takes no value`)
    if (key === '--split') a.split = true
    else if (key === '--branch') { a.branch = value(); a.split = true }
    else if (key === '--base') a.base = value()
    else if (key === '--all') a.all = true
    else if (key === '--json') a.json = true
    else if (key === '--fail-over') { const v = value(); if (!/^\d+$/.test(v)) throw new Usage('--fail-over needs a number'); a.limit = Number(v) }
    else if (key === '--no-color' || key === '--no-colour') a.colour = false
    else if (key === '--color' || key === '--colour') a.colour = true
    else if (key === '-h' || key === '--help') a.help = true
    else if (key === '--version' || key === '-V') a.version = true
    else if (key.startsWith('-')) throw new Usage(`unknown option ${key}`)
    else a.words.push(key)
  }
  return a
}

export async function main(argv: string[]): Promise<number> {
  let git: Git | null = null
  const stop = () => { git?.close(); process.exit(130) }
  process.once('SIGINT', stop)
  try {
    const a = parse(argv)
    if (a.help) { process.stdout.write(HELP); return 0 }
    if (a.version) { process.stdout.write(`git-skim ${typeof VERSION === 'string' ? VERSION : 'development'}\n`); return 0 }
    const tty = process.stdout.isTTY === true
    const look: Look = {
      colour: a.colour ?? (tty && !process.env.NO_COLOR && process.env.TERM !== 'dumb'),
      // Windows programs read piped text in an old code page, where these marks turn into noise.
      unicode: process.env.TERM !== 'dumb' && (tty || process.platform !== 'win32' || process.env.GITHUB_ACTIONS === 'true' || a.colour === true),
      width: process.stdout.columns ?? (Number(process.env.COLUMNS) || 160), all: a.all,
    }
    git = new Git(process.cwd())
    if (await git.repoTry(['rev-parse', '--git-dir']) === null) throw new GitError('this is not a git repository')
    await git.open()
    const t = await resolveTarget(git, a.words, a.base)
    if (a.split && t.merge) throw new GitError('a merge commit cannot be split, because its other parent would be lost')
    const result = await analyse(git, t.oldTree, t.newTree), r = report(result)
    let made: Awaited<ReturnType<typeof split>> | null = null
    if (a.split) made = await split(git, result, { ...t, branch: a.branch ?? `skim/${await nameFor(git, a.words[0], t.tip)}` })
    if (a.json) {
      process.stdout.write(JSON.stringify({
        summary: headline(r), base: t.base, commit: t.tip, lines: r.lines, eyes: r.eyes,
        groups: r.groups.map(g => ({ name: g.label, lines: g.lines, files: g.files })),
        read: r.spots.map(s => ({ path: s.path, line: s.line, lines: s.lines, why: s.why })),
        warnings: r.warnings, ...(made && 'branch' in made ? { split: made } : {}),
      }, null, 2) + '\n')
    } else {
      process.stdout.write(render(r, printable(t.about), t.notes, look))
      if (made) process.stdout.write('\n' + ('nothing' in made ? made.nothing + '\n' : renderSplit(made, look)))
    }
    return a.limit !== null && r.eyes > a.limit ? 1 : 0
  } catch (e) {
    if (e instanceof Usage) { process.stderr.write(`git skim: ${e.message}\ngit skim -h shows the options\n`); return 2 }
    if (e instanceof GitError) { process.stderr.write(`git skim: ${e.message.replace(/^(fatal|error): /, '').replace(/[\x00-\x08\x0b-\x1f\x7f]/g, '?')}\n`); return 2 }
    throw e
  } finally { process.off('SIGINT', stop); git?.close() }
}

async function nameFor(git: Git, word: string | undefined, tip: string): Promise<string> {
  const branch = word ?? await git.repoTry(['symbolic-ref', '--quiet', '--short', 'HEAD'])
  if (branch && (await git.repoTry(['show-ref', '--verify', '--quiet', `refs/heads/${branch}`])) !== null) return branch
  return tip.slice(0, 10)
}

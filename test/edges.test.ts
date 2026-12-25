// Shapes of repositories and file names that break tools.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { KNOWN } from './known.cases.ts'
import { skim, skimWith, TestRepo } from './support/repo.ts'
import { analyse } from '../src/classify.ts'
import { Git } from '../src/git.ts'
import { signatureHolds } from '../src/locks.ts'
import { report } from '../src/report.ts'
import type { Files } from './support/cases.ts'

const with_ = (run: (r: TestRepo) => void, format: 'sha1' | 'sha256' = 'sha1', bare = false) => { const r = new TestRepo(format, bare); try { run(r) } finally { r.remove() } }
const json = (r: TestRepo, ...args: string[]) => { const x = skim(r.dir, '--json', ...args); assert.equal(x.code, 0, x.err); return JSON.parse(x.out) }
const F = (n: number, by = '  ') => `export function f${n}(x) {\n${by}const y = x + ${n}\n${by}return y\n}\n`

test('the number of changed lines is the number that git prints', async () => {
  const r = new TestRepo(), git = new Git(r.dir)
  try {
  await git.open()
  r.commit(KNOWN.flatMap((c, i) => [{ ref: `refs/heads/c${i}`, files: c.before }, { ref: `refs/heads/c${i}`, files: c.after }]))
  for (let i = 0; i < KNOWN.length; i++) {
    const stat = r.git('diff', '-M', '--shortstat', `c${i}~`, `c${i}`), trees = r.git('rev-parse', `c${i}~^{tree}`, `c${i}^{tree}`).split('\n'), num = (w: string) => Number(new RegExp(`(\\d+) ${w}`).exec(stat)?.[1] ?? 0)
    const j = report(await analyse(git, trees[0], trees[1]))
    assert.equal(j.lines, num('insertion') + num('deletion'), `${KNOWN[i].name}: ${stat}`)
    assert.equal(j.groups.reduce((n, g) => n + g.lines, 0), j.lines)
    for (const g of j.groups) if (g.label !== 'eyes') assert.equal(g.items.reduce((n, x) => n + x.lines, 0), g.lines, `${KNOWN[i].name}: the parts of "${g.label}" do not add up`)
    assert.equal(j.spots.reduce((n, g) => n + g.lines, 0), j.eyes, KNOWN[i].name)
  }
  } finally { git.close(); r.remove() }
})

test('first commit, merge commit, empty commit', () => with_(r => {
  r.commit([{ ref: 'refs/heads/main', files: { 'a.js': F(1) }, message: 'first' }, { ref: 'refs/heads/main', files: { 'a.js': F(1), 'b.js': F(2) } }])
  r.commit([{ ref: 'refs/heads/side', files: { 'a.js': F(1, '    ') }, parent: 'refs/heads/main~1' }])
  r.commit([{ ref: 'refs/heads/merged', files: { 'a.js': F(1, '    '), 'b.js': F(2) }, parent: 'refs/heads/main', merge: 'refs/heads/side' }])
  r.commit([{ ref: 'refs/heads/nothing', files: { 'a.js': F(1), 'b.js': F(2) }, parent: 'refs/heads/main' }])
  const first = skim(r.dir, 'main~1')
  assert.match(first.out, /^4 lines changed\. All of them need your eyes\.\n/); assert.match(first.out, /first commit/)
  const merged = skim(r.dir, 'merged~0')
  assert.match(merged.out, /^4 lines changed\. None needs your eyes\.\n/); assert.match(merged.out, /merge commit.*first parent/)
  const no = skim(r.dir, 'merged~0', '--split')
  assert.equal(no.code, 2); assert.match(no.err, /merge commit cannot be split/)
  assert.match(skim(r.dir, 'nothing~0').out, /^Nothing changed\.\n/)
  assert.match(skim(r.dir, 'nothing~0', '--split').out, /nothing to split/)
}))

test('the first commit can be split too', () => with_(r => {
  const lock = JSON.stringify({ name: 'a', lockfileVersion: 3, requires: true, packages: { '': { name: 'a' } } }, null, 2) + '\n'
  r.commit([{ ref: 'refs/heads/main', files: { 'a.js': F(1), 'package.json': '{ "name": "a" }\n', 'package-lock.json': lock } }])
  const x = skim(r.dir, '--split')
  assert.equal(x.code, 0, x.err)
  assert.equal(r.git('rev-parse', 'skim/main^{tree}'), r.git('rev-parse', 'main^{tree}'))
  assert.equal(r.git('rev-list', '--count', 'skim/main'), '2')
}))

test('names with blanks, quotes, line breaks, other alphabets and terminal codes', () => with_(r => {
  const names = ['with space.js', 'quo"te\'s.js', 'line\nbreak.js', 'tab\there.js', 'şəhər/küçə.js', '-rf.js', '日本.js', '\x1b[31mred.js', 'a/b/c d/e.js', '$(echo hi).js', '%PATH%.js', 'back\\slash.js', ':(top)x.js', 'con.js']
  const before: Files = Object.fromEntries(names.map((n, i) => [n, F(i) + F(i + 100)])), after: Files = Object.fromEntries(names.map((n, i) => [n, F(i, '    ') + F(i + 200)]))
  r.commit([{ ref: 'refs/heads/main', files: before }, { ref: 'refs/heads/main', files: after }])
  const x = skim(r.dir, '--split', '--all', 'main~0')
  assert.equal(x.code, 0, x.err)
  assert.doesNotMatch(x.out, /[\x00-\x09\x0b-\x1f\x7f]/)
  assert.match(x.out, /\\x1b\[31mred\.js/)
  assert.match(x.out, /line\\x0abreak\.js/)
  const branch = r.git('for-each-ref', '--format=%(refname:short)', 'refs/heads/skim')
  assert.equal(r.git('rev-parse', `${branch}^{tree}`), r.git('rev-parse', 'main^{tree}'))
}))

test('text that is not UTF-8, in a file and in a name', () => with_(r => {
  const bytes = (s: string) => ({ bytes: [...Buffer.from(s, 'latin1')] })
  r.commit([{ ref: 'refs/heads/main', files: { 'a.js': bytes('go(1, "caf\xe9")\n'), 'b.txt': bytes('\xe9\n') } }, { ref: 'refs/heads/main', files: { 'a.js': bytes('go(\n  1, "caf\xe9")\n'), 'b.txt': bytes('\xe8\n') } }])
  const j = json(r, 'main~0')
  assert.equal(j.eyes, j.lines)
  assert.ok(j.read.some((s: { why: string }) => s.why === 'not UTF-8 text'))
}))

test('escape codes in the text of a moved block are not printed', () => with_(r => {
  const block = 'export function show(x) {\n  const a = 1\n  const b = 2\n  const s = "\x1b[2J old"\n  return a + b + s\n}\n'
  r.commit([{ ref: 'refs/heads/main', files: { 'a.js': F(1) + block, 'b.js': F(2) } }, { ref: 'refs/heads/main', files: { 'a.js': F(1), 'b.js': F(2) + block.replace('old', 'new') } }])
  const x = skim(r.dir, 'main~0')
  assert.match(x.out, /- const s = "\\x1b\[2J old"/)
  assert.doesNotMatch(x.out, /\x1b/)
}))

test('what to compare: commit, branch, range, base', () => with_(r => {
  r.commit([{ ref: 'refs/heads/main', files: { 'a.js': F(1) } }])
  r.commit([{ ref: 'refs/heads/work', files: { 'a.js': F(1), 'b.js': F(2) }, parent: 'refs/heads/main' }, { ref: 'refs/heads/work', files: { 'a.js': F(1), 'b.js': F(2), 'c.js': F(3) } }])
  r.commit([{ ref: 'refs/heads/main', files: { 'a.js': F(1), 'z.js': F(9) } }])
  assert.equal(json(r, 'work').lines, 8)
  assert.equal(json(r, 'work~0').lines, 4)
  assert.equal(json(r, 'main...work').lines, 8)
  assert.equal(json(r, 'main..work').lines, 12)
  assert.equal(json(r, 'main', 'work').lines, 12)
  assert.equal(json(r).lines, 4, 'on the main branch: its last commit')
  r.git('symbolic-ref', 'HEAD', 'refs/heads/work')
  assert.equal(json(r).lines, 8, 'on another branch: everything since main')
  assert.equal(json(r, '--base', 'work~1').lines, 4)
  assert.equal(skim(r.dir, 'nowhere').code, 2)
  assert.equal(skim(r.dir, '--upload-pack=x').code, 2)
  assert.equal(skim(r.dir, 'a', 'b', 'c').code, 2)
}))

test('exit codes and options', () => with_(r => {
  r.commit([{ ref: 'refs/heads/main', files: { 'a.js': F(1) } }, { ref: 'refs/heads/main', files: { 'a.js': F(1).replace('x + 1', 'x + 2') } }])
  assert.equal(skim(r.dir, '--fail-over', '1').code, 1)
  assert.equal(skim(r.dir, '--fail-over=2').code, 0)
  assert.equal(skim(r.dir, '--fail-over', 'many').code, 2)
  assert.equal(skim(r.dir, '--split', '--branch', 'bad..name').code, 2)
  assert.match(skim(r.dir, '--version').out, /^git-skim /)
  assert.match(skim(r.dir, '-h').out, /--split/)
  assert.doesNotMatch(skim(r.dir).out, /\x1b/)
  assert.match(skim(r.dir, '--color').out, /\x1b\[1m/)
}))

test('from a folder inside, in a bare repository, in a second worktree, and outside of any', () => with_(r => {
  const files = { 'a.js': F(1), 'sub/b.js': F(2) }
  r.commit([{ ref: 'refs/heads/main', files }, { ref: 'refs/heads/main', files: { ...files, 'a.js': F(1, '    ') } }])
  r.git('reset', '-q', '--hard')
  const lines = json(r).lines
  const x = skim(join(r.dir, 'sub'), '--json')
  assert.equal(JSON.parse(x.out).lines, lines)
  r.git('worktree', 'add', '-q', '-b', 'other', 'tree2')
  const y = skim(join(r.dir, 'tree2'), '--json', 'other~0')
  assert.equal(y.code, 0, y.err); assert.equal(JSON.parse(y.out).lines, lines)
  const out = mkdtempSync(join(r.dir, '..', 'none-')); mkdirSync(join(out, '.git')); writeFileSync(join(out, 'x'), '')
  const z = skimWith({ GIT_CEILING_DIRECTORIES: join(out, '..') }, out)
  assert.equal(z.code, 2); assert.match(z.err, /not a git repository/)
}))
test('a bare repository', () => with_(r => {
  r.commit([{ ref: 'refs/heads/main', files: { 'a.js': F(1) } }, { ref: 'refs/heads/main', files: { 'a.js': F(1, '    '), 'b.js': F(3) } }])
  assert.equal(json(r).lines, 8)
  assert.equal(skim(r.dir, '--split').code, 0)
  assert.equal(r.git('rev-parse', 'skim/main^{tree}'), r.git('rev-parse', 'main^{tree}'))
}, 'sha256', true))

test('a shallow clone says what is missing', () => with_(r => {
  r.commit([{ ref: 'refs/heads/main', files: { 'a.js': F(1) } }, { ref: 'refs/heads/main', files: { 'a.js': F(2) } }])
  r.git('clone', '-q', '--depth', '1', `file://${r.dir.replaceAll('\\', '/').replace(/^(?=[A-Za-z]:)/, '/')}`, 'shallow')
  const x = skim(join(r.dir, 'shallow'))
  assert.equal(x.code, 2); assert.match(x.err, /shallow clone, fetch more history/)
}))

test('a SignedSource mark is checked the way Meta does it', () => {
  // The two values come from the tests of Meta's own code, see docs/SOURCES.md.
  assert.equal(signatureHolds('# @generated SignedSource<<d9b7b52f54978f54b84a0fd48145e470>>\ntest 1'), true)
  assert.equal(signatureHolds('# @generated SignedSource<<4c0c1ae4f5863c72731b2f543e830fd5>>\ntest 2'), true)
  assert.equal(signatureHolds('# @generated SignedSource<<4c0c1ae4f5863c72731b2f543e830fd5>>\ntest 3'), false)
  assert.equal(signatureHolds('# @generated\ntest 3'), null)
})

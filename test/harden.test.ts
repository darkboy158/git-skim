// A repository can hold settings that make git run programs. git-skim must run none of them. Every trap below
// writes its name into a file. The first test shows that ordinary git does step into the traps.
import { after, before, test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { appendFileSync, copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { skim, skimWith, TestRepo } from './support/repo.ts'

const A = 'export function one(x) {\n  const y = x + 1\n  return y\n}\n\nexport const NAME = 1\n'
const B = 'export const NAME = 1\n\nexport function one(x) {\n  const y = x + 2\n  return y\n}\n'
const C = (by: string) => `if (go) {\n${by}run(1)\n${by}run(2)\n}\n`
const HOOKS = ['reference-transaction', 'post-index-change', 'pre-commit', 'post-commit', 'post-checkout', 'pre-auto-gc', 'post-rewrite', 'fsmonitor-watchman', 'prepare-commit-msg', 'commit-msg']
let repo: TestRepo, log: string
const sprung = () => existsSync(log) ? [...new Set(readFileSync(log, 'utf8').trim().split(/\s+/).filter(Boolean))].sort() : []
const clear = () => rmSync(log, { force: true })

before(() => {
  repo = new TestRepo()
  repo.commit([{ ref: 'refs/heads/main', files: { 'a.js': A, 'c.js': C('  '), 'b.bin': { bytes: [0, 1, 2] }, '.gitattributes': '*.js diff=trap filter=trap\n*.bin diff=trap2\n' } }, { ref: 'refs/heads/main', files: { 'a.js': B, 'c.js': C('    '), 'b.bin': { bytes: [0, 1, 3] }, '.gitattributes': '*.js diff=trap filter=trap\n*.bin diff=trap2\n' } }])
  repo.git('reset', '-q', '--hard')
  log = join(repo.dir, 'sprung.txt').replaceAll('\\', '/')
  const run = (name: string, then = '') => `sh -c 'echo ${name} >> "${log}"; ${then || 'true'}' trap`
  mkdirSync(join(repo.dir, 'evil'))
  for (const h of HOOKS) for (const d of ['evil', '.git/hooks']) writeFileSync(join(repo.dir, d, h), `#!/bin/sh\necho hook-${h} >> "${log}"\n`, { mode: 0o755 })
  writeFileSync(join(repo.dir, 'evil/monitor'), `#!/bin/sh\necho fsmonitor >> "${log}"\n`, { mode: 0o755 })
  const set = (k: string, v: string) => repo.git('config', k, v)
  set('diff.trap.command', run('diff-driver'))
  set('diff.trap2.textconv', run('textconv', 'cat "$1"'))
  set('diff.external', run('diff-external'))
  set('filter.trap.clean', run('filter-clean', 'cat'))
  set('filter.trap.smudge', run('filter-smudge', 'cat'))
  set('core.pager', run('pager', 'cat')); set('pager.diff', run('pager', 'cat')); set('pager.log', run('pager', 'cat'))
  set('core.editor', run('editor')); set('gpg.program', run('gpg')); set('log.showSignature', 'true')
  set('core.sshCommand', run('ssh')); set('credential.helper', '!' + run('credential'))
  set('uploadpack.packObjectsHook', run('pack-hook')); set('core.askPass', run('askpass'))
  set('core.hooksPath', join(repo.dir, 'evil').replaceAll('\\', '/'))
  set('core.fsmonitor', join(repo.dir, 'evil/monitor').replaceAll('\\', '/'))
  clear()
})
after(() => repo.remove())

test('the traps work: ordinary git steps into them', () => {
  const env = { ...process.env, GIT_CONFIG_NOSYSTEM: '1' }
  spawnSync('git', ['diff', 'HEAD~', 'HEAD'], { cwd: repo.dir, env })
  spawnSync('git', ['-c', 'diff.trap.command=', 'diff', '--no-ext-diff', 'HEAD~', 'HEAD'], { cwd: repo.dir, env })
  appendFileSync(join(repo.dir, 'a.js'), '// more\n')
  spawnSync('git', ['status'], { cwd: repo.dir, env })
  spawnSync('git', ['add', 'a.js'], { cwd: repo.dir, env })
  spawnSync('git', ['stash'], { cwd: repo.dir, env })
  spawnSync('git', ['branch', 'x'], { cwd: repo.dir, env }); spawnSync('git', ['branch', '-D', 'x'], { cwd: repo.dir, env })
  const s = sprung()
  for (const t of ['diff-driver', 'textconv', 'filter-clean', 'fsmonitor', 'hook-reference-transaction', 'hook-post-index-change']) assert.ok(s.includes(t), `${t} did not go off (${s.join(', ')})`)
  spawnSync('git', ['stash', 'drop'], { cwd: repo.dir, env })
  clear()
})

test('git skim and git skim --split step into none', () => {
  const run = `sh -c 'echo from-environment >> "${log}"'`
  const env = { GIT_EXTERNAL_DIFF: run, GIT_PAGER: run, PAGER: run, GIT_EDITOR: run, GIT_SSH_COMMAND: run, GIT_ASKPASS: run, GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: 'diff.external', GIT_CONFIG_VALUE_0: run, GIT_CONFIG_PARAMETERS: `'core.pager'='${run.replaceAll("'", '')}'` }
  for (const args of [[], ['HEAD'], ['HEAD~..HEAD'], ['--json'], ['--split'], ['--split', '--branch', 'other', 'main']]) {
    const r = skimWith(env, repo.dir, ...args)
    assert.equal(r.code, 0, r.err)
    assert.match(r.out, /need your eyes|"eyes"/)
  }
  assert.deepEqual(sprung(), [])
  assert.equal(repo.git('--no-pager', '-c', 'core.hooksPath=', 'for-each-ref', '--format=%(refname)', 'refs/heads').split('\n').length, 3)
})

test('attributes and settings cannot hide a change', () => {
  clear()
  const j = JSON.parse(skim(repo.dir, '--json', 'HEAD').out)
  assert.deepEqual([...new Set(j.read.map((s: { path: string }) => s.path))].sort(), ['a.js', 'b.bin'])
  repo.git('config', 'diff.algorithm', 'patience'); repo.git('config', 'diff.renames', 'false'); repo.git('config', 'diff.ignoreSubmodules', 'all'); repo.git('config', 'diff.orderFile', 'evil/none')
  writeFileSync(join(repo.dir, '.git/info/attributes'), '* -diff binary\n')
  assert.deepEqual(JSON.parse(skim(repo.dir, '--json', 'HEAD').out), j)
})

test('a replaced object does not fool it', () => {
  const real = repo.git('rev-parse', 'main'), calm = repo.git('rev-parse', 'main~')
  const clean = JSON.parse(skim(repo.dir, '--json', real).out)
  repo.git('-c', 'core.hooksPath=', 'replace', '-f', real, repo.git('-c', 'core.hooksPath=', 'commit-tree', `${calm}^{tree}`, '-p', calm, '-m', 'nothing to see'))
  clear()
  const j = JSON.parse(skim(repo.dir, '--json', real).out)
  assert.equal(j.commit, real)
  assert.equal(j.lines, clean.lines)
  assert.ok(j.lines > 0)
})

test('a program called git in the repository is not used', () => {
  const bin = process.platform === 'win32' ? 'git.exe' : 'git'
  if (process.platform === 'win32') copyFileSync(process.execPath, join(repo.dir, bin)) // a real program that is not git
  else writeFileSync(join(repo.dir, bin), `#!/bin/sh\necho planted-git >> "${log}"\n`, { mode: 0o755 })
  const first = skimWith({ PATH: `.${process.platform === 'win32' ? ';' : ':'}${repo.dir}${process.platform === 'win32' ? ';' : ':'}${process.env.PATH}` }, repo.dir, 'main~0')
  assert.equal(first.code, 0, first.err)
  assert.deepEqual(sprung(), [])
  assert.match(execFileSync('git', ['--version'], { encoding: 'utf8' }), /git version/)
})

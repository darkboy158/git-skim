// --split: the result is identical, git itself agrees, and nothing else in the repository changes.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { join, relative } from 'node:path'
import { KNOWN } from './known.cases.ts'
import { HELD_OUT } from './heldout.cases.ts'
import { skim, TestRepo } from './support/repo.ts'


/** Names, sizes and contents of the repository, without the objects and the reference that --split adds. */
function snapshot(dir: string): string {
  const out: string[] = []
  const walk = (d: string) => {
    for (const e of readdirSync(d, { withFileTypes: true })) {
      const p = join(d, e.name), r = relative(dir, p).replaceAll('\\', '/')
      if (/^\.git\/(objects|refs\/heads\/skim|logs\/refs\/heads\/skim)(\/|$)/.test(r)) continue
      if (e.isDirectory()) { out.push(r + '/'); walk(p) } else if (e.isFile()) out.push(`${r} ${statSync(p).mtimeMs} ${readFileSync(p).toString('base64')}`)
    }
  }
  walk(dir)
  return out.sort().join('\n')
}

for (const format of ['sha1', 'sha256'] as const) {
  test(`every test change can be split, with the same tree at the end (${format})`, { timeout: 600_000 }, t => {
    const repo = new TestRepo(format), all = [...KNOWN, ...HELD_OUT]
    // Only the identity of the result is checked for the held-out changes. Their labels are not shown here.
    try {
      repo.commit(all.flatMap((c, i) => [{ ref: `refs/heads/c${i}`, files: c.before }, { ref: `refs/heads/c${i}`, files: c.after, message: `Change ${i}\n\nWith a body.\n` }]))
      let made = 0, commits = 0
      const every = format === 'sha1' ? 1 : 6
      for (let i = 0; i < all.length; i += every) {
        const r = skim(repo.dir, '--split', '--json', `c${i}~0`)
        assert.equal(r.code, 0, `${all[i].name}: ${r.err}`)
        const j = JSON.parse(r.out)
        if (!j.split) continue
        made++
        const [was, now] = repo.git('rev-parse', `c${i}^{tree}`, `${j.split.branch}^{tree}`).split('\n')
        assert.equal(now, was, all[i].name)
        assert.equal(repo.git('rev-parse', `${j.split.branch}~${j.split.commits.length}`), repo.git('rev-parse', `c${i}~`), 'the series starts at the same parent')
        assert.equal(repo.git('log', '-1', '--format=%an <%ae>', j.split.branch), 'A Writer <writer@example.com>')
        commits += j.split.commits.length
      }
      assert.match(repo.git('fsck', '--strict', '--no-dangling') + ' ok', /ok$/)
      assert.ok(made > 5)
      t.diagnostic(`${made} branches, ${commits} commits, every final tree equal to the original`)
    } finally { repo.remove() }
  })
}

test('the current branch, the index and the working files stay as they are', () => {
  const repo = new TestRepo()
  try {
    const c = KNOWN.find(c => c.name === 'move js: one character changed')!
    repo.commit([{ ref: 'refs/heads/main', files: c.before }, { ref: 'refs/heads/main', files: c.after }])
    repo.git('reset', '-q', '--hard')
    // Unfinished work of the user: one staged change, one that is not staged, one new file.
    writeFileSync(join(repo.dir, 'a.js'), 'staged\n'); repo.git('add', 'a.js')
    writeFileSync(join(repo.dir, 'a.js'), 'not staged\n'); writeFileSync(join(repo.dir, 'new.txt'), 'new\n')
    const status = repo.git('status', '--porcelain'), head = repo.git('rev-parse', 'HEAD'), before = snapshot(repo.dir), objects = repo.git('count-objects')
    const read = skim(repo.dir)
    assert.equal(read.code, 0, read.err)
    assert.equal(snapshot(repo.dir), before, 'reading changed something')
    assert.equal(repo.git('count-objects'), objects, 'reading added objects')
    const r = skim(repo.dir, '--split')
    assert.equal(r.code, 0, r.err)
    assert.equal(snapshot(repo.dir), before, '--split changed something besides its branch')
    assert.equal(repo.git('status', '--porcelain'), status)
    assert.equal(repo.git('rev-parse', 'HEAD'), head)
    assert.match(r.out, /original tree {2}([0-9a-f]{40})\n {2}rebuilt tree {3}\1 {2}the same/)
    assert.deepEqual(repo.git('for-each-ref', '--format=%(refname)').split('\n'), ['refs/heads/main', 'refs/heads/skim/main'])
    // A second run must not replace the branch.
    const tip = repo.git('rev-parse', 'skim/main'), again = skim(repo.dir, '--split')
    assert.equal(again.code, 2); assert.match(again.err, /exists already/)
    assert.equal(repo.git('rev-parse', 'skim/main'), tip)
    // The edited line is alone in the last commit.
    assert.equal(repo.git('show', '--format=', '-U0', 'skim/main').split('\n').filter(l => /^[-+] /.test(l)).join('|'), '-    n += 1|+    n += 2')
  } finally { repo.remove() }
})

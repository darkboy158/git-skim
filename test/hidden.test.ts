// One real edit at a random place of a file that is re-indented, or renamed, at the same time, in every language.
// The edited line must be among the lines for the reader. The rest should be skimmed.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { analyse } from '../src/classify.ts'
import { Git } from '../src/git.ts'
import * as samples from './support/samples.ts'
import { random } from './support/mutate.ts'
import { TestRepo } from './support/repo.ts'

const EACH = Number(process.env.EACH ?? 25)
// JSON on many lines, with nested parts, so that the new indentation changes most of them.
const JSON_LINES = JSON.stringify({ name: 'shop', version: '1.4.0', private: true, limits: { daily: 40, retries: 3, currencies: ['EUR', 'USD', 'GBP'] }, routes: [{ path: '/refund', timeout: 1500, roles: ['admin', 'clerk'] }, { path: '/orders', timeout: 900, roles: [] }], flags: { beta: false, log: 'debug < info' } }, null, 2) + '\n'
const SETS = [['js', samples.JS], ['tsx', samples.TSX], ['py', samples.PY], ['go', samples.GO], ['java', samples.JAVA], ['css', samples.CSS], ['json', [JSON_LINES]]] as const

function hurt(line: string, rnd: () => number): string | null {
  const spots = [...line.matchAll(/[A-Za-z_]+|[0-9]+|[<>+*]| /g)].filter(m => m[0] !== ' ' || line.slice(0, m.index).replace(/\\./g, '').split(line.includes('"') ? '"' : "'").length % 2 === 0)
  if (!spots.length) return null
  const m = spots[Math.floor(rnd() * spots.length)], w = m[0]
  const to = /[0-9]/.test(w) ? String(Number(w) + 1) : /[A-Za-z_]/.test(w) ? (rnd() < .5 ? w + 'q' : w.slice(0, -1) + (w.endsWith('e') ? 'a' : 'e')) : w === ' ' ? '  ' : { '<': '>', '>': '<', '+': '-', '*': '/' }[w]!
  return line.slice(0, m.index) + to + line.slice(m.index + w.length)
}

for (const [ext, list] of SETS) {
  test(`a hidden edit in a .${ext} file reaches the reader`, async t => {
    const src = list[0], rnd = random(77), made: { text: string; at: number; path: string }[] = []
    const plain = src.split('\n'), indented = plain.map(l => l.replace(/^([ \t]+)/, '$1$1'))
    while (made.length < EACH) {
      const wide = made.length % 5 ? indented : plain
      const at = Math.floor(rnd() * wide.length), line = hurt(wide[at], rnd)
      if (line === null || line === wide[at]) continue
      made.push({ text: wide.map((l, i) => i === at ? line : l).join('\n'), at, path: `src/${made.length % 5 ? 'one' : 'two'}.${ext}` })
    }
    const repo = new TestRepo(), git = new Git(repo.dir)
    try {
      await git.open()
      repo.commit(made.flatMap((m, i) => [{ ref: `refs/heads/h${i}`, files: { [`src/one.${ext}`]: src } }, { ref: `refs/heads/h${i}`, files: { [m.path]: m.text } }]))
      let lines = 0, eyes = 0
      for (const [i, m] of made.entries()) {
        const [a, b] = repo.git('rev-parse', `h${i}~^{tree}`, `h${i}^{tree}`).split('\n'), r = await analyse(git, a, b)
        lines += r.total; eyes += r.eyes
        const p = r.files.flatMap(f => f.pieces).find(p => m.at >= p.n0 && m.at < p.n1)
        const seen = p ? p.label === 'eyes' : r.files.some(f => f.whole?.label === 'eyes')
        assert.ok(seen, `line ${m.at + 1} is called ${p?.label}: ${m.text.split('\n')[m.at]}`)
      }
      assert.ok(eyes < lines * .6, `${eyes} of ${lines} lines went to the reader, so the test proves little`)
      t.diagnostic(`${EACH} edits, ${lines} changed lines, ${eyes} for the reader`)
    } finally { git.close(); repo.remove() }
  })
}

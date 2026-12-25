// The lexers decide what "formatting only" means, so they are judged here by the real thing: whenever git-skim
// says that two texts are the same code, esbuild, the TypeScript compiler, CPython and gofmt must agree.
import { after, test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { stop, transform } from 'esbuild'
import ts from 'typescript'
import { language, tokens } from '../src/lex/index.ts'
import * as samples from './support/samples.ts'
import { random, shuffleLayout } from './support/mutate.ts'

after(() => stop())
const ROUNDS = Number(process.env.ROUNDS ?? 1000)
const keys = (path: string, s: string) => { const t = tokens(language(path)!, s); return t && t.map(x => x.key).join('\u0001') }

/** The syntax tree as text, without positions. */
function shape(src: string, path: string): string | null {
  const f = ts.createSourceFile(path, src, ts.ScriptTarget.Latest, false)
  if ((f as unknown as { parseDiagnostics: unknown[] }).parseDiagnostics.length) return null
  const out: string[] = []
  const walk = (n: ts.Node) => {
    out.push(String(n.kind))
    if (ts.isJsxText(n)) { out.pop(); return } // judged by esbuild, which applies the JSX rules
    if ('text' in n && typeof n.text === 'string' && n.kind !== ts.SyntaxKind.SourceFile) out.push(n.text)
    if ('operator' in n) out.push('o' + String(n.operator))
    if ('rawText' in n && typeof n.rawText === 'string') out.push(n.rawText)
    out.push('(')
    ts.forEachChild(n, walk)
    out.push(')')
  }
  walk(f)
  return out.join(' ')
}
async function compiled(src: string, path: string): Promise<string | null> {
  try { return (await transform(src, { loader: path.endsWith('tsx') ? 'tsx' : 'jsx', minifyWhitespace: true, charset: 'utf8', logLevel: 'silent' })).code } catch { return null }
}

for (const [path, list] of [['a.js', samples.JS], ['a.tsx', samples.TSX]] as const) {
  test(`${path}: "same code" is confirmed by the TypeScript compiler and esbuild`, async () => {
    let same = 0, changed = 0
    for (const [n, src] of list.entries()) {
      const base = keys(path, src)
      assert.ok(base, `sample ${n} can be read`)
      const tree = shape(src, path), js = await compiled(src, path)
      const rnd = random(1000 + n)
      for (let r = 0; r < ROUNDS; r++) {
        const s = shuffleLayout(src, rnd)
        if (s === src) continue
        if (keys(path, s) !== base) { changed++; continue }
        same++
        if (tree !== null) assert.ok(shape(s, path) === tree, `the syntax tree differs for:\n${s}`)
        if (js !== null) assert.ok(await compiled(s, path) === js, `the compiled code differs for:\n${s}`)
      }
    }
    assert.ok(same > ROUNDS / 4, `only ${same} layouts were accepted, so the test proves little`)
    assert.ok(changed > 0)
  })
}

const python = ['python3', 'python'].find(p => spawnSync(p, ['-I', '-c', 'import ast']).status === 0)
test('a.py: "same code" is confirmed by CPython', { skip: python ? false : 'python is not installed' }, () => {
  const pairs: [string, string][] = []
  samples.PY.forEach((src, n) => {
    const base = keys('a.py', src)
    assert.ok(base)
    const rnd = random(2000 + n)
    for (let r = 0; r < ROUNDS * 3; r++) { const s = shuffleLayout(src, rnd); if (s !== src && keys('a.py', s) === base) pairs.push([src, s]) }
  })
  assert.ok(pairs.length > ROUNDS / 4, `only ${pairs.length}`)
  const judge = 'import sys,json,ast\nbad=[]\nfor a,b in json.load(sys.stdin):\n  try:\n    if ast.dump(ast.parse(a))!=ast.dump(ast.parse(b)): bad.append(b)\n  except SyntaxError as e: bad.append(str(e)+"\\n"+b)\nprint(json.dumps(bad))'
  const r = spawnSync(python!, ['-I', '-W', 'ignore', '-c', judge], { input: JSON.stringify(pairs), maxBuffer: 1 << 28 })
  const bad = JSON.parse(r.stdout.toString()) as string[]
  assert.equal(bad.length, 0, `${bad.length} of ${pairs.length} differ, first:\n${bad[0]}`)
})

const go = spawnSync('gofmt', ['-h']).error ? null : 'gofmt'
test('a.go: "same code" is confirmed by gofmt', { skip: go ? false : 'Go is not installed' }, () => {
  const src = samples.GO[0], base = keys('a.go', src), rnd = random(3000)
  const plain = (s: string) => { const r = spawnSync('gofmt', [], { input: s }); return r.status === 0 ? r.stdout.toString().replace(/\s+/g, ' ') : null }
  const want = plain(src)
  for (let r = 0; r < 600; r++) { const s = shuffleLayout(src, rnd); if (keys('a.go', s) === base) assert.equal(plain(s), want, s) }
})

test('a.css: "same code" is confirmed by esbuild', async () => {
  const src = samples.CSS[0].replace('url(img/a  b.png)', 'url(img/a%20b.png)'), base = keys('a.css', src), rnd = random(5000)
  const small = async (s: string) => { const r = await transform(s, { loader: 'css', minifyWhitespace: true, charset: 'utf8', logLevel: 'silent' }).catch(() => null); return r && !r.warnings.length ? r.code : null }
  const want = await small(src)
  assert.ok(want)
  let same = 0
  for (let r = 0; r < ROUNDS * 2; r++) { const s = shuffleLayout(src, rnd); if (s !== src && keys('a.css', s) === base) { same++; assert.equal(await small(s), want, s) } }
  assert.ok(same > ROUNDS / 10, `only ${same}`)
})

test('a.json: "same code" is confirmed by JSON.parse', () => {
  const src = samples.JSON_[0], base = keys('a.json', src), rnd = random(4000)
  let same = 0
  for (let r = 0; r < ROUNDS; r++) { const s = shuffleLayout(src, rnd); if (keys('a.json', s) === base) { same++; assert.deepEqual(JSON.parse(s), JSON.parse(src)) } }
  assert.ok(same > ROUNDS / 10)
})

test('every sample can be read', () => {
  for (const [p, l] of [['a.js', samples.JS], ['a.tsx', samples.TSX], ['a.py', samples.PY], ['a.go', samples.GO], ['a.java', samples.JAVA], ['a.css', samples.CSS], ['a.json', samples.JSON_]] as const)
    l.forEach((s, i) => assert.ok(keys(p, s), `${p} sample ${i}`))
})

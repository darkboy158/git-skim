// Judges the language readers on real code: every .js, .mjs, .ts, .tsx, .py, .css and .json file below a folder gets
// random blanks and line breaks. Whenever git-skim calls the result the same code, esbuild, Python or JSON.parse must agree. For
// TypeScript the TypeScript compiler must agree too, because esbuild does not look at types.
// Nothing in the folder is run or changed.
//   node tools/real.mjs <folder> [tries for each file]
import { spawnSync } from 'node:child_process'
import { readdirSync, readFileSync } from 'node:fs'
import { extname, join } from 'node:path'
import { stop, transform } from 'esbuild'
import ts from 'typescript'
import { language, tokens } from '../src/lex/index.ts'
import { random, shuffleLayout } from '../test/support/mutate.ts'

const [root, tries = '6'] = process.argv.slice(2)
if (!root) { console.error('usage: node tools/real.mjs <folder> [tries]'); process.exit(2) }
const LOAD = { '.js': 'js', '.mjs': 'js', '.cjs': 'js', '.jsx': 'jsx', '.ts': 'ts', '.tsx': 'tsx', '.css': 'css' }
const keys = (p, s) => { const t = tokens(language(p), s); return t && t.map(x => x.key).join('\u0001') }
/** The syntax tree of a TypeScript file as text, without positions. */
const tree = (p, s) => {
  if (!/\.tsx?$/.test(p)) return ''
  const f = ts.createSourceFile(p, s, ts.ScriptTarget.Latest, false), out = []
  if (f.parseDiagnostics.length) return null
  const walk = n => { out.push(n.kind, typeof n.text === 'string' && n !== f ? n.text : '', n.operator ?? '', '('); ts.forEachChild(n, walk); out.push(')') }
  walk(f)
  return out.join(' ')
}
const small = async (p, s) => { if (p.endsWith('.json')) try { return JSON.stringify(JSON.parse(s)) } catch { return null }
  const t = tree(p, s); if (t === null) return null; try { const r = await transform(s, { loader: LOAD[extname(p)], minifyWhitespace: true, legalComments: 'none', charset: 'utf8', logLevel: 'silent' }); return r.warnings.length ? null : r.code + t } catch { return null } }
const python = ['python3', 'python'].find(p => spawnSync(p, ['-I', '-c', 'import ast']).status === 0)
const difference = (a, b) => { let i = 0, j = 0; while (a[i] === b[i]) i++; while (j < a.length - i && j < b.length - i && a[a.length - 1 - j] === b[b.length - 1 - j]) j++; const cut = s => JSON.stringify(s.slice(Math.max(0, i - 60), s.length - Math.max(0, j - 30)).slice(0, 700)); return `    ${cut(a)}\n    ${cut(b)}` }
const count = {}, add = (k, f) => { count[k] ??= { files: 0, unread: 0, same: 0, other: 0, wrong: 0 }; count[k][f]++ }
const pairs = []
const list = readdirSync(root, { recursive: true, withFileTypes: true }).filter(e => e.isFile() && (LOAD[extname(e.name)] || ['.py', '.json'].includes(extname(e.name)))).map(e => join(e.parentPath, e.name))
for (const [n, p] of list.entries()) {
  if (process.env.ONLY && !p.includes(process.env.ONLY)) continue
  const src = readFileSync(p, 'utf8').replaceAll('\r\n', '\n'), kind = extname(p), rnd = random((n + 1) * Number(process.env.SEED ?? 1))
  if (src.length > 400_000 || src.includes('\ufffd')) continue
  const want = kind === '.py' ? '' : await small(p, src)
  if (want === null) continue // the referee cannot read it either
  add(kind, 'files')
  const base = keys(p, src)
  if (base === null) { add(kind, 'unread'); if (process.env.SHOW) console.log('unread', p); continue }
  for (let i = 0; i < Number(tries); i++) {
    const s = shuffleLayout(src, rnd)
    if (s === src) continue
    if (keys(p, s) !== base) { add(kind, 'other'); continue }
    add(kind, 'same')
    if (kind === '.py') pairs.push([p, src, s])
    else if (await small(p, s) !== want) { add(kind, 'wrong'); console.log(`WRONG ${p}, try ${i}`); if (process.env.SHOW) console.log(difference(src, s)) }
  }
}
stop()
let judged = 0
if (pairs.length && !python) { console.error('Python was not found, so the .py files cannot be judged'); process.exit(1) }
for (let i = 0; i < pairs.length; i += 200) {
  const r = spawnSync(python, ['-I', '-W', 'ignore', '-c', 'import sys,json,ast\njudged=0\nfor p,a,b in json.load(sys.stdin):\n  try: x=ast.dump(ast.parse(a))\n  except (SyntaxError,ValueError): continue\n  judged+=1\n  try: ok=ast.dump(ast.parse(b))==x\n  except (SyntaxError,ValueError): ok=False\n  if not ok: print(json.dumps([p,a,b]))\nprint(judged)'], { input: JSON.stringify(pairs.slice(i, i + 200)), maxBuffer: 1 << 28, encoding: 'utf8' })
  if (r.status !== 0) { console.error(`Python stopped, so these files are not judged:\n${r.stderr}`); process.exit(1) }
  const out = r.stdout.split('\n').filter(l => l.trim())
  judged += Number(out.pop())
  for (const p of out) { const [path, a, b] = JSON.parse(p); add('.py', 'wrong'); console.log(`WRONG ${path}`); if (process.env.SHOW) console.log(difference(a, b)) }
}
if (count['.py']) count['.py'].same = judged // files that Python itself cannot read are not counted
for (const [k, c] of Object.entries(count)) console.log(`${k}: ${c.files} files, ${c.unread} not readable for git-skim, ${c.same} called the same code, ${c.wrong} of them wrongly`)

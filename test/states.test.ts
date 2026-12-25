// Random changes, judged from outside. git-skim says which lines are mechanical; this test applies only those lines
// and asks the TypeScript compiler and CPython whether the program is still the same one. A real edit that hides in
// a mechanical group makes the two programs differ. The compiler also says what every name in a moved block refers to.
import { after, before, test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import ts from 'typescript'
import { analyse, type Analysis } from '../src/classify.ts'
import { Git } from '../src/git.ts'
import { stepOf } from '../src/model.ts'
import { stateAt } from '../src/split.ts'
import { TestRepo } from './support/repo.ts'
import { random, shuffleLayout } from './support/mutate.ts'
import type { Files } from './support/cases.ts'

const CASES = Number(process.env.CASES ?? 150), SEED = Number(process.env.SEED ?? 1)

// Two files of each kind that use the same names for different things. The tags tell definitions apart.
const JS: Files = {
  'lib/a.ts': `import { shared } from './shared'
import { size as measure } from './shared'

const LIMIT = 10

export function helper(x: number): number {
  const tag = '#1'
  return x + tag.length
}

export function first(x: number): number {
  const tag = '#2'
  const y = helper(x)
  return y > LIMIT ? shared(y) : tag.length
}

export const second = (list: number[]): number => {
  const tag = '#3'
  return list.map((v) => first(v)).length + tag.length
}

export function again(x: number) {
  const tag = '#13'
  const a = first(x)
  const b = first(a)
  return a > b ? first(tag.length) : plain([tag]).length
}

export function plain(items: string[]) {
  const tag = '#4'
  const out: string[] = []
  for (const it of items) {
    if (it === 'a  b') continue
    out.push(it + tag)
  }
  return out
}

export class Box {
  tag = '#5'
  open() {
    return measure(this.tag)
  }
}

export interface Shape {
  name: string
  size: number
}

export default function main() {
  const tag = '#6'
  return second([1, 2, 3]) + helper(tag.length)
}
`,
  'lib/b.ts': `import { shared } from './other'

const LIMIT = 99

function helper(x: number): number {
  const tag = '#7'
  return x * tag.length
}

export function third(x: number): number {
  const tag = '#8'
  return helper(x) + shared(LIMIT) + tag.length
}

export function lonely(a: number, b: number) {
  const tag = '#9'
  if (a < b) {
    return a - b
  }
  return tag
}
`,
  'lib/shared.ts': `export function shared(x: number) {
  const tag = '#10'
  return x + tag.length
}

export const size = (s: string) => {
  const tag = '#11'
  return s.length + tag.length
}
`,
  'lib/other.ts': `export function shared(x: number) {
  const tag = '#12'
  return x - tag.length
}
`,
}
const PY: Files = {
  'pkg/a.py': `import json
from pkg.util import load

LIMIT = 10


def helper(x):
    tag = "#1"
    return x + len(tag)


def first(x, y=2):
    tag = "#2"
    if x > LIMIT:
        return helper(x) + y
    return len(tag)


def again(x):
    tag = "#7"
    a = first(x)
    b = first(a)
    return first(len(tag)) if a > b else a


class Store:
    """Keeps  rows."""

    def __init__(self, path):
        self.path = path

    def rows(self):
        tag = "#3"
        return load(json.dumps(self.path)) + tag


def lonely(a, b):
    tag = "#4"
    out = []
    for i in range(a):
        if i == b:
            continue
        out.append(i)
    return out, tag
`,
  'pkg/b.py': `from pkg.other import load

LIMIT = 99


def helper(x):
    tag = "#5"
    return x * len(tag)


def third(x):
    tag = "#6"
    return helper(x) + load(LIMIT) + len(tag)
`,
}

/** Changes one letter or digit, but never a tag. */
function nudge(s: string, rnd: () => number): string {
  const at = Math.floor(rnd() * s.length), m = (rnd() < .5 ? /[0-9]/ : /[a-z0-9]/i).exec(s.slice(at))
  if (!m || /#\d?$/.test(s.slice(0, at + m.index))) return s
  return s.slice(0, at + m.index) + (/\d/.test(m[0]) ? String((Number(m[0]) + 1) % 10) : 'q') + s.slice(at + m.index + 1)
}

function change(from: Files, rnd: () => number): { files: Files; did: string[] } {
  const files: Record<string, string> = { ...(from as Record<string, string>) }
  const did: string[] = []
  const pick = <T>(l: T[]) => l[Math.floor(rnd() * l.length)]
  const py = Object.keys(files)[0].endsWith('.py'), gap = py ? '\n\n\n' : '\n\n'
  for (let n = 1 + Math.floor(rnd() * 4); n > 0; n--) {
    const path = pick(Object.keys(files)), s = files[path], kind = Math.floor(rnd() * 10)
    const blocks = s.replace(/\n$/, '').split(gap)
    if (kind <= 1) { files[path] = shuffleLayout(s, rnd); did.push('layout') }
    else if (kind === 2) { // a real edit of one letter or digit
      files[path] = nudge(s, rnd); did.push('edit')
    } else if (kind === 3) { // a real edit of an operator
      const ops: [string, string][] = [[' + ', ' - '], [' > ', ' < '], ['===', '!=='], ['==', '!='], ['continue', 'break'], ['return ', 'return -'], ['  b', ' b']]
      const [a, b] = pick(ops), at = s.indexOf(a)
      if (at >= 0) { files[path] = s.slice(0, at) + b + s.slice(at + a.length); did.push('operator') }
    } else if (kind <= 6) { // a block goes to another place
      const i = 1 + Math.floor(rnd() * (blocks.length - 1)), to = pick(Object.keys(files))
      if (blocks.length < 2) continue
      const [b] = blocks.splice(i, 1)
      files[path] = blocks.join(gap) + '\n'
      const there = files[to].replace(/\n$/, '').split(gap)
      const how = rnd()
      there.splice(1 + Math.floor(rnd() * there.length), 0, how < .2 ? shuffleLayout(b, rnd) : how < .5 ? nudge(b, rnd) : b)
      if (how >= .2 && how < .5) did.push('edit in the moved block')
      files[to] = there.join(gap) + '\n'
      did.push(`move ${path} ${to}`)
      if (to !== path && rnd() < .5) { // sometimes with the imports that make it work, sometimes with a wrong one
        const name = /(?:function|const|class|def) (\w+)/.exec(b)?.[1]
        if (name) files[path] = (py ? `from ${to.replace('.py', '').replace('/', '.')} import ${name}\n` : `import { ${name} } from './${to.slice(4, -3)}'\n`) + files[path]
      }
    } else if (kind === 7) { // a name gets another name everywhere, or almost everywhere
      const names = py ? ['first', 'first', 'helper', 'third', 'LIMIT', 'load'] : ['first', 'first', 'helper', 'second', 'shared', 'LIMIT', 'plain'], name = pick(names)
      const to = rnd() < .3 ? pick(names) : name + 'New' // sometimes a name that already means something else
      const skip = rnd() < .3 ? pick(Object.keys(files)) : ''
      for (const p of Object.keys(files)) if (p !== skip) files[p] = files[p].replace(new RegExp(`\\b${name}\\b`, 'g'), to)
      did.push(`name ${name} ${to}`)
    } else if (kind === 8) { // two lines change places
      const l = s.split('\n'), i = Math.floor(rnd() * (l.length - 2))
      if (!(l[i] + l[i + 1]).includes('tag =')) { [l[i], l[i + 1]] = [l[i + 1], l[i]]; files[path] = l.join('\n'); did.push('swap') } // the tag must stay in its definition
    } else { const to = path.replace(/(\w)(\.\w+)$/, '$1x$2'); files[to] = s; delete files[path]; did.push('rename') }
  }
  return { files, did }
}

/** All files as they stand after one step. */
function filesAt(from: Files, a: Analysis, step: number): Record<string, string> {
  const out: Record<string, string> = { ...(from as Record<string, string>) }
  for (const f of a.files) delete out[f.oldPath]
  for (const f of a.files) { const s = stateAt(f, step); if (s) out[s.path] = s.text ?? (s.oid === f.oldOid ? f.oldLines : f.newLines).join('') }
  return out
}

// ---- the TypeScript compiler as a referee
function statements(src: string, path: string, names: Map<string, string>): string[] | null {
  const f = ts.createSourceFile(path, src, ts.ScriptTarget.Latest, true)
  if ((f as unknown as { parseDiagnostics: unknown[] }).parseDiagnostics.length) return null
  const show = (n: ts.Node): string => {
    let s = String(n.kind)
    if ('text' in n && typeof n.text === 'string') s += JSON.stringify(ts.isIdentifier(n) ? names.get(n.text) ?? n.text : n.text)
    if ('operator' in n) s += 'o' + String(n.operator)
    const kids: string[] = []
    ts.forEachChild(n, c => { kids.push(show(c)) })
    return `${s}(${kids.join(' ')})`
  }
  return f.statements.filter(s => !ts.isEmptyStatement(s)).map(show)
}
/** What the names inside each top-level statement refer to, told by the tag of the definition. */
function meaning(files: Record<string, string>): { blocks: Map<string, string[]>; lines: Map<string, string> } {
  const host: ts.CompilerHost = {
    getSourceFile: (n, v) => files[n] === undefined ? undefined : ts.createSourceFile(n, files[n], v, true), getDefaultLibFileName: () => 'none.d.ts', writeFile() {},
    getCurrentDirectory: () => '', getCanonicalFileName: n => n, useCaseSensitiveFileNames: () => true, getNewLine: () => '\n', fileExists: n => files[n] !== undefined, readFile: n => files[n],
  }
  const program = ts.createProgram(Object.keys(files), { noLib: true, target: ts.ScriptTarget.ESNext, module: ts.ModuleKind.ESNext, moduleResolution: ts.ModuleResolutionKind.Bundler }, host)
  const checker = program.getTypeChecker(), out = new Map<string, string[]>(), lines = new Map<string, string>()
  for (const f of program.getSourceFiles()) for (const st of f.statements) {
    const refs: string[] = []
    const walk = (n: ts.Node) => {
      if (ts.isIdentifier(n) && !ts.isPropertyAccessExpression(n.parent)) {
        let sym = checker.getSymbolAtLocation(n)
        if (sym && sym.flags & ts.SymbolFlags.Alias) sym = checker.getAliasedSymbol(sym)
        const d = sym?.declarations?.[0]
        const top = d && !(d.pos >= st.pos && d.end <= st.end && d.getSourceFile() === f)
        const at = `${f.fileName}:${f.getLineAndCharacterOfPosition(n.getStart()).line}`
        lines.set(at, `${lines.get(at) ?? ''} ${d ? /#\d+/.exec(d.getText())?.[0] ?? 'local' : 'nothing'}`)
        if (!d) refs.push(`${n.text}=nothing`)
        else if (top) refs.push(`${n.text}=${/#\d+/.exec(d.getText())?.[0] ?? d.getText()}`)
      }
      ts.forEachChild(n, walk)
    }
    walk(st)
    const key = st.getText().replace(/^export (default )?/, '')
    out.set(key, [...(out.get(key) ?? []), refs.join(' ')])
  }
  return { blocks: out, lines }
}

let repo: TestRepo, git: Git
before(async () => { repo = new TestRepo(); git = new Git(repo.dir); await git.open() })
after(() => { git.close(); repo.remove() })

async function each(from: Files, run: (a: Analysis, files: Files, did: string[], n: number) => void) {
  const rnd = random(SEED * 7919), list = Array.from({ length: CASES }, () => change(from, rnd))
  const ref = `refs/heads/t${Object.keys(from)[0].replace(/\W/g, '')}`
  repo.commit(list.flatMap((c, i) => [{ ref: `${ref}${i}`, files: from }, { ref: `${ref}${i}`, files: c.files }]))
  const short = ref.slice('refs/heads/'.length)
  const trees = repo.git('for-each-ref', '--format=%(refname:short) %(tree) %(parent)', `${ref}*`).split('\n').map(l => l.split(' '))
  const old = repo.git('rev-parse', `${short}0~^{tree}`)
  const byName = new Map(trees.map(t => [t[0], t[1]]))
  for (const [i, c] of list.entries()) {
    const tree = byName.get(`${short}${i}`)!
    if (tree !== old) run(await analyse(git, old, tree), c.files, c.did, i)
  }
}
const share = { lines: 0, skimmed: 0, moved: 0, renamed: 0 }
const note = (a: Analysis) => { share.lines += a.total; share.skimmed += a.total - a.eyes; for (const f of a.files) for (const p of f.pieces) { const n = p.o1 - p.o0 + p.n1 - p.n0; if (p.label === 'move') share.moved += n; if (p.label === 'replace') share.renamed += n } }
const renames = (a: Analysis) => new Map(a.files.flatMap(f => f.pieces.filter(p => p.label === 'replace').flatMap(p => p.why.split(', ').map(w => w.split(' → ') as [string, string]))))

test('TypeScript: the mechanical part leaves the same program', async () => {
  await each(JS, (a, files, did, n) => {
    note(a)
    const say = (what: string) => `case ${n} (${did.join(', ')}): ${what}`
    const all = (f: Record<string, string>, names = new Map<string, string>()) => { const l = Object.entries(f).map(([p, s]) => statements(s, p, names)); return l.includes(null) ? null : l.flat().sort().join('\n') }
    const start = all(JS as Record<string, string>)
    const move = filesAt(JS, a, stepOf('move')), done = filesAt(JS, a, stepOf('replace'))
    assert.ok(all(filesAt(JS, a, stepOf('format'))) === start, say('layout only, but the code differs'))
    assert.ok(all(move) === start, say('moves only, but the statements differ'))
    const names = renames(a)
    // A line that is edited as well keeps the old name until the last step, so both sides are read with the new name.
    assert.ok(all(done, names) === all(move, names), say('renamed only, but the code differs'))
    // A replaced name must refer to the definition that the old name referred to.
    const was = meaning(JS as Record<string, string>), now = meaning(files as Record<string, string>)
    // When a file was renamed and an import still has the old name, the program does not build. That is not hidden.
    const broken = new Set([...now.blocks.values()].flat().join(' ').match(/\w+(?==nothing)/g) ?? [])
    const known = (refs: string[] | undefined) => [...new Set(refs)].map(x => x.replace(/(\w+)=\S+/g, (m, w) => broken.has(w) ? `${w}=?` : m))
    for (const f of a.files) for (const p of f.pieces) if (p.label === 'replace') for (let k = 0; k < p.o1 - p.o0; k++)
      if (!now.lines.get(`${f.newPath}:${p.n0 + k}`)?.includes('nothing')) assert.equal(now.lines.get(`${f.newPath}:${p.n0 + k}`), was.lines.get(`${f.oldPath}:${p.o0 + k}`), say(`a replaced name means something else: ${f.newLines[p.n0 + k]}`))
    // A moved block must refer to the same definitions, in the old and in the finished program.
    for (const f of a.files) for (const p of f.pieces) {
      if (p.label !== 'move' || p.n0 === p.n1 || p.why.includes('edits')) continue
      const text = f.newLines.slice(p.n0, p.n1).join('').trim().replace(/^export (default )?/, '')
      if (was.blocks.has(text) && now.blocks.has(text)) assert.deepEqual(known(now.blocks.get(text)), known(was.blocks.get(text)), say(`a moved block means something else:\n${text}`))
    }
  })
})

const python = ['python3', 'python'].find(p => spawnSync(p, ['-I', '-c', 'import ast']).status === 0)
test('Python: the mechanical part leaves the same program', { skip: !python && 'Python is not installed' }, async () => {
  const jobs: { start: string[]; format: string[]; move: string[]; done: string[]; names: [string, string][]; say: string }[] = []
  await each(PY, (a, _, did, n) => { note(a); jobs.push({ start: Object.values(PY) as string[], format: Object.values(filesAt(PY, a, stepOf('format'))), move: Object.values(filesAt(PY, a, stepOf('move'))), done: Object.values(filesAt(PY, a, stepOf('replace'))), names: [...renames(a)], say: `case ${n} (${did.join(', ')})` }) })
  const r = spawnSync(python!, ['-I', '-c', `
import ast, json, sys
def dump(files, names={}):
    out = []
    for f in files:
        t = ast.parse(f)
        for n in ast.walk(t):
            for k, v in ast.iter_fields(n):
                if k in ("id", "name") and v in names: setattr(n, k, names[v])
        out += [ast.dump(s) for s in t.body]
    return sorted(out)
for j in json.load(sys.stdin):
    try:
        s = dump(j["start"])
        if dump(j["format"]) != s: print(j["say"], "layout only, but the code differs")
        if dump(j["move"]) != s: print(j["say"], "moves only, but the statements differ")
        if dump(j["done"], dict(j["names"])) != dump(j["move"], dict(j["names"])): print(j["say"], "renamed only, but the code differs")
    except SyntaxError as e:
        print(j["say"], "the mechanical part does not parse", e)
`], { input: JSON.stringify(jobs), maxBuffer: 1 << 26 })
  assert.equal(r.status, 0, r.stderr.toString())
  assert.equal(r.stdout.toString().trim(), '')
})

test('the test is not empty: a good part of the lines was called mechanical', t => {
  t.diagnostic(`${share.lines} changed lines, ${share.skimmed} skimmed, ${share.moved} of them moved, ${share.renamed} renamed`)
  assert.ok(share.skimmed > share.lines / 10, `${share.skimmed} of ${share.lines}`)
  assert.ok(share.moved > 0 && share.renamed > 0)
})

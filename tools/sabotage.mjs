// Breaks git-skim on purpose, one proof at a time, in a copy. If the tests still pass, they prove nothing.
import { spawnSync } from 'node:child_process'
import { cpSync, readFileSync, writeFileSync } from 'node:fs'

const KEYS = "names.all(toks.map(t => t.key.startsWith('\\n') ? t.key.slice(1) : t.key))"
const cuts = [
  ['moves: no check of what the names mean', 'moves.ts', 'const why = whyNot(p, files, world, follow)', 'const why = null as string | null', 'states'],
  ['moves: blocks need not be equal', 'moves.ts', 'text(x.f.newLines, x.u))', "text(x.f.newLines, x.u).replace(/\\d/g, ''))", 'known', 'text(x.f.oldLines, x.u))', "text(x.f.oldLines, x.u).replace(/\\d/g, ''))"],
  ['formatting: operators are not compared', 'format.ts', KEYS, "names.all(toks.map(t => t.kind === 'p' && t.text.length === 1 && '+-<>'.includes(t.text) ? 'op' : t.key))", 'states', 'x.key === want[i].key', 'x.kind === want[i].kind'],
  ['formatting: Python indentation is ignored', 'format.ts', KEYS, "names.all(toks.filter(t => t.kind !== 'i' || t.key === ';').map(t => t.key))", 'states', 'const start = new Int32Array', "toks = toks.filter(t => t.kind !== 'i' || t.key === ';'); const start = new Int32Array", 'return !!t && t.length === want.length && t.every((x, i) => x.key === want[i].key)', 'return !!t'],
  ['replacement: every repeated replacement counts', 'replace.ts', "const homes = code.filter(f => {", 'if (a) return true\n  const homes = code.filter(f => {', 'states'],
  ['replacement: every repeated replacement counts, small set', 'replace.ts', "const homes = code.filter(f => {", 'if (a) return true\n  const homes = code.filter(f => {', 'known'],
  ['lock files: nothing is flagged', 'locks.ts', 'if (line >= 0 && !flagged.has(line)) flagged.set(line, why)', '', 'known'],
  ['suspicious characters are not cut out', 'classify.ts', "if (!f.whole || f.whole.label !== 'eyes') cutSuspicious(f)", '', 'known'],
  ['renames: the name does not matter', 'classify.ts', "if (f.nameLabel !== 'rename') return", 'return', 'known'],
]
const only = process.argv[2]
let bad = 0
for (const [name, file, from, to, test, ...more] of cuts) {
  if (only && !name.includes(only)) continue
  cpSync('src', '.tmp/sabotage/src', { recursive: true }); cpSync('test', '.tmp/sabotage/test', { recursive: true })
  let s = readFileSync(`.tmp/sabotage/src/${file}`, 'utf8')
  const pairs = [[from, to]]
  for (let i = 0; i < more.length; i += 2) pairs.push([more[i], more[i + 1]])
  for (const [a, b] of pairs) { if (!s.includes(a)) throw new Error(`${name}: "${a}" is not in ${file}`); s = s.replace(a, () => b) }
  writeFileSync(`.tmp/sabotage/src/${file}`, s)
  const r = spawnSync(process.execPath, ['--test', `.tmp/sabotage/test/${test}.test.ts`], { env: { ...process.env, CASES: process.env.CASES ?? '120' }, encoding: 'utf8' })
  const said = /AssertionError[^\n]*\n?[^\n]*/.exec(r.stdout)?.[0].replace(/\s+/g, ' ').slice(0, 150)
  console.log(`${r.status ? 'caught' : 'MISSED'}  ${name}${said ? `\n        ${said}` : ''}`)
  if (!r.status) bad++
}
console.log(bad ? `${bad} faults were not noticed` : 'every planted fault was noticed')
process.exitCode = bad ? 1 : 0

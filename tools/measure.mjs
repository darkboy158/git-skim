// Time and memory on a change with about 50,000 lines. Run `npm run bundle` first, then: node tools/measure.mjs
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync } from 'node:fs'
import { cpus } from 'node:os'
import { join, resolve } from 'node:path'

mkdirSync('.tmp/repos', { recursive: true })
const dir = mkdtempSync('.tmp/repos/big-')
const git = (args, input) => { const r = spawnSync('git', args, { cwd: dir, input, maxBuffer: 1 << 30 }); if (r.status) throw new Error(r.stderr.toString()); return r.stdout.toString().trim() }

const fn = (f, i, by) => `export function f${f}_${i}(items, limit) {\n${by}const out = []\n${by}for (const it of items) {\n${by}${by}if (it.size > limit) continue\n${by}${by}out.push(it.size * ${i + 2})\n${by}}\n${by}return out\n}\n`
const source = (f, by, from = 0, to = 25) => Array.from({ length: to - from }, (_, k) => fn(f, from + k, by)).join('\n')
const lock = v => JSON.stringify({ name: 'big', version: '1.0.0', lockfileVersion: 3, requires: true, packages: Object.fromEntries([['', { name: 'big', version: '1.0.0' }], ...Array.from({ length: 2500 }, (_, i) => [`node_modules/p${i}`, { version: `1.${v}.${i}`, resolved: `https://registry.npmjs.org/p${i}/-/p${i}-1.${v}.${i}.tgz`, integrity: `sha512-${Buffer.from(`${v}.${i}`).toString('hex').padEnd(86, '0')}==`, license: 'MIT' }])]) }, null, 2) + '\n'
const before = {}, after = {}
for (let f = 0; f < 90; f++) { before[`src/a${f}.js`] = source(f, '  '); after[`src/a${f}.js`] = source(f, '    ') } // another indentation
for (let f = 100; f < 130; f++) { before[`src/a${f}.js`] = source(f, '  '); after[`src/a${f}.js`] = source(f, '  ', 0, 10); after[`src/b${f}.js`] = source(f, '  ', 10) } // moved
for (let f = 200; f < 220; f++) { before[`src/a${f}.js`] = source(f, '  '); after[`src/a${f}.js`] = source(f, '  ').replaceAll('it.size > limit', 'it.size >= limit') } // real edits
before['package-lock.json'] = lock(1); after['package-lock.json'] = lock(2)
before['package.json'] = '{ "a": 1 }\n'; after['package.json'] = '{ "a": 2 }\n'

const commit = files => `commit refs/heads/main\ncommitter T <t@example.com> 1700000000 +0000\ndata 1\nx\ndeleteall\n` + Object.entries(files).map(([p, t]) => `M 100644 inline ${p}\ndata ${Buffer.byteLength(t)}\n${t}\n`).join('')
git(['init', '-q', '-b', 'main']); git(['config', 'user.name', 'T']); git(['config', 'user.email', 't@example.com'])
git(['fast-import', '--quiet'], commit(before) + commit(after))

const probe = 'data:text/javascript,' + encodeURIComponent('process.on("exit",()=>process.stderr.write("RSS "+Math.round(process.resourceUsage().maxRSS/1024)))')
console.log(`${git(['diff', '-M', '--shortstat', 'main~', 'main'])}\n${cpus()[0].model.trim()}, Node ${process.version}, ${git(['--version'])}`)
for (const args of [[], ['--split']]) {
  const t = performance.now()
  const r = spawnSync(process.execPath, ['--import', probe, resolve('dist/git-skim.js'), ...args], { cwd: dir, encoding: 'utf8' })
  if (r.status) throw new Error(r.stderr)
  console.log(`git skim ${args.join(' ')}: ${((performance.now() - t) / 1000).toFixed(1)} s, ${/RSS (\d+)/.exec(r.stderr)[1]} MB\n  ${r.stdout.split('\n')[0]}`)
  if (process.argv.includes('--show')) console.log(r.stdout)
}
console.log(`same tree: ${git(['rev-parse', 'main^{tree}']) === git(['rev-parse', 'skim/main^{tree}'])}`)

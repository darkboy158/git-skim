// Reads real lock files of public projects, two releases of each, and prints which lines git-skim would flag in the
// update from one to the other. Then it plants bad lines in the newer file, one at a time, and checks that they are
// flagged: another host, another checksum, no checksum. The files come from raw.githubusercontent.com and are not saved. Needs a network.
//   node tools/locks.mjs
import { checkLock, lockKind } from '../src/locks.ts'

const LIST = [
  ['npm/cli', 'package-lock.json', 'v10.0.0', 'v11.0.0'], ['microsoft/TypeScript', 'package-lock.json', 'v5.8.2', 'v5.9.2'],
  ['facebook/react', 'yarn.lock', 'v19.0.0', 'v19.1.0'], ['vitejs/vite', 'pnpm-lock.yaml', 'v6.0.0', 'v7.0.0'], ['vuejs/core', 'pnpm-lock.yaml', 'v3.5.0', 'v3.5.13'],
  ['BurntSushi/ripgrep', 'Cargo.lock', '14.0.0', '14.1.1'], ['astral-sh/ruff', 'Cargo.lock', '0.11.0', '0.12.0'],
  ['cli/cli', 'go.sum', 'v2.60.0', 'v2.70.0'], ['gohugoio/hugo', 'go.sum', 'v0.130.0', 'v0.147.0'],
  ['python-poetry/poetry', 'poetry.lock', '2.0.0', '2.1.0'], ['pydantic/pydantic', 'uv.lock', 'v2.11.0', 'v2.12.0'],
]
const get = async (repo, tag, file) => {
  const r = await fetch(`https://raw.githubusercontent.com/${repo}/${tag}/${file}`)
  if (!r.ok) throw new Error(`${repo} ${tag}: ${r.status}`)
  return Buffer.from(await r.arrayBuffer()).toString('latin1').split(/(?<=\n)/)
}
const plant = {
  'another host': l => /https?:\/\/[^/"]+\//.test(l) && !/^\s*"url":/.test(l) ? l.replace(/(https?:\/\/)[^/"]+\//, '$1files.example/') : l,
  'another checksum': l => l.replace(/(sha512-|sha1-|sha256:|h1:|checksum = "|integrity sha512-)([A-Za-z0-9])/, (_, a, c) => a + (c === 'b' ? 'c' : 'b')),
  'no checksum': l => l.replace(/, hash = "[^"]*"/, '').replace(/^checksum = .*\n|^\s+integrity sha.*\n|^\s+"integrity": .*,\n/, '').replace(/integrity: [^,}]+(, )?/, ''),
}
let lines = 0, flagged = 0, planted = 0, noticed = 0
for (const [repo, file, a, b] of LIST) {
  const old = await get(repo, a, file), now = await get(repo, b, file), r = checkLock(file, old, now)
  lines += now.length; flagged += r.flagged.size
  console.log(`${repo} ${file} ${a} to ${b}: ${now.length} lines, ${lockKind(file).read(now)?.packages.length} packages, ${r.unread ?? `${r.flagged.size} flagged`}`)
  for (const [l, why] of r.flagged) console.log(`    ${l + 1}: ${why}`)
  for (const [what, hurt] of Object.entries(plant)) {
    const spots = now.map((l, i) => i).filter(i => hurt(now[i]) !== now[i]), step = Math.max(1, spots.length / 40)
    let tried = 0, seen = 0, first = ''
    for (let k = 0; k < spots.length; k += step) {
      const i = spots[Math.floor(k)], bad = now.with(i, hurt(now[i])).filter(l => l), hit = checkLock(file, now, bad)
      // A removed line is reported at another line of the same package.
      tried++
      if (hit.unread || [...hit.flagged.keys()].some(l => Math.abs(l - i) <= 6)) seen++; else first ||= `${i + 1}: ${now[i].trim().slice(0, 110)}`
    }
    planted += tried; noticed += seen
    if (tried) console.log(`    planted ${what}: ${seen} of ${tried} flagged${first ? `, missed ${first}` : ''}`)
  }
}
console.log(`${LIST.length} files, ${lines} lines, ${flagged} flagged. Planted: ${planted}, flagged: ${noticed}`)

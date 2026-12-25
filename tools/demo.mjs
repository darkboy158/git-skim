// Makes a small repository with one large commit, like the ones that coding agents write. All code in it is made up.
//   node tools/demo.mjs <new folder>
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync } from 'node:fs'

const dir = process.argv[2]
if (!dir || existsSync(dir)) { console.error('usage: node tools/demo.mjs <new folder>'); process.exit(2) }
const parts = ['cart', 'order', 'invoice', 'stock', 'price', 'coupon', 'refund', 'parcel', 'address', 'wallet', 'review', 'search', 'report', 'ticket']
const cap = s => s[0].toUpperCase() + s.slice(1)

const view = (p, load) => `import { ${load} } from '../data/${load === 'fetchRow' ? 'row' : 'row'}.js'
import { money } from '../helpers/money.js'

export async function show${cap(p)}(id) {
  const row = await ${load}('${p}', id)
  if (!row) return null
  return { title: row.title, total: money(row.total) }
}

export async function list${cap(p)}s(ids) {
  const rows = []
  for (const id of ids) {
    const row = await ${load}('${p}', id)
    if (row && !row.hidden) rows.push(row)
  }
  return rows
}
`
const helper = p => `const NAMES = ['${p}', '${p}s']

export function is${cap(p)}(value) {
  return NAMES.includes(value)
}

export function label${cap(p)}(count) {
  return count === 1 ? NAMES[0] : NAMES[1]
}
`
const service = p => `export function open${cap(p)}(db, input) {
  const found = db.find('${p}', input.id)
  if (found) {
    return { ok: false, reason: 'exists' }
  }
  const row = { id: input.id, title: input.title, total: 0, hidden: false }
  for (const line of input.lines) {
    row.total += line.price * line.count
  }
  db.save('${p}', row)
  return { ok: true, row }
}

export function close${cap(p)}(db, id) {
  const row = db.find('${p}', id)
  if (!row) return { ok: false, reason: 'missing' }
  db.save('${p}', { ...row, hidden: true })
  return { ok: true, row }
}
`
const SESSION = `export function isFresh(token, now) {
  if (!token || !token.expires) {
    return false
  }
  return token.expires > now
}

export function readToken(header) {
  if (!header) return null
  const [kind, value] = header.split(' ')
  return kind === 'Bearer' ? value : null
}

export function sessionKey(user, device) {
  const parts = [user.id, device.id, device.kind]
  return parts.join(':')
}
`
const lock = v => JSON.stringify({
  name: 'shop', version: '2.4.0', lockfileVersion: 3, requires: true,
  packages: Object.fromEntries([['', { name: 'shop', version: '2.4.0' }], ...Array.from({ length: 180 }, (_, i) => {
    const name = `${['fast', 'tiny', 'safe', 'deep', 'lazy', 'pico'][i % 6]}-${['clone', 'merge', 'queue', 'parse', 'color', 'watch', 'stream', 'router', 'cache', 'fetch'][i % 10]}-${i}`
    const version = `${1 + i % 4}.${i % 7 + v}.${i % 3}`, host = v && i === 97 ? 'registry.npmjs.example' : 'registry.npmjs.org'
    return [`node_modules/${name}`, { version, resolved: `https://${host}/${name}/-/${name}-${version}.tgz`, integrity: `sha512-${Buffer.from(name + version).toString('hex').padEnd(86, '0').slice(0, 86)}==`, license: 'MIT' }]
  })]),
}, null, 2) + '\n'
const wide = s => s.replace(/^( {2})+/gm, m => m + m)

const before = { 'package.json': '{\n  "name": "shop",\n  "version": "2.4.0",\n  "type": "module",\n  "dependencies": {\n    "fast-clone-0": "^1.0.0"\n  }\n}\n', 'package-lock.json': lock(0) }
const after = { 'package.json': before['package.json'].replace('^1.0.0', '^1.1.0'), 'package-lock.json': lock(1) }
const row = name => `const cache = new Map()

export async function ${name}(kind, id) {
  const key = kind + ':' + id
  if (!cache.has(key)) cache.set(key, await fetch('/api/' + kind + '/' + id).then((r) => r.json()))
  return cache.get(key)
}
`
before['src/data/row.js'] = row('fetchRow'); after['src/data/row.js'] = row('loadRow')
before['src/helpers/money.js'] = after['src/helpers/money.js'] = "export const money = (n) => (n / 100).toFixed(2)\n"
for (const p of parts) {
  before[`src/views/${p}.js`] = view(p, 'fetchRow'); after[`src/views/${p}.js`] = view(p, 'loadRow')
  before[`src/names/${p}.js`] = helper(p); after[`src/labels/${p}.js`] = helper(p)
  before[`src/services/${p}.js`] = service(p); after[`src/services/${p}.js`] = wide(service(p))
}
after['src/services/refund.js'] = after['src/services/refund.js'].replace('if (!row) return', 'if (row) return')
before['src/server.js'] = `import http from 'node:http'\n\nconst PORT = 8080\n\n${SESSION}\nexport function start(handler) {\n  return http.createServer(handler).listen(PORT)\n}\n`
after['src/server.js'] = `import http from 'node:http'\nimport { isFresh, readToken } from './session.js'\n\nconst PORT = 8080\n\nexport function start(handler) {\n  return http.createServer((req, res) => {\n    const token = readToken(req.headers.authorization)\n    if (!isFresh(token, Date.now())) return res.writeHead(401).end()\n    return handler(req, res)\n  }).listen(PORT)\n}\n`
after['src/session.js'] = SESSION.replace('expires > now', 'expires < now')
after['src/limits.js'] = `const WINDOW = 60_000\nconst seen = new Map()\n\n/** Lets each address make 100 calls a minute. */\nexport function allowed(address, now) {\n  const calls = (seen.get(address) ?? []).filter((t) => now - t < WINDOW)\n  calls.push(now)\n  seen.set(address, calls)\n  return calls.length <= 100\n}\n`

mkdirSync(dir, { recursive: true })
const env = { ...process.env, GIT_AUTHOR_DATE: '1766000000 +0000', GIT_COMMITTER_DATE: '1766000000 +0000' }
const git = (args, input) => execFileSync('git', args, { cwd: dir, env, input })
const commit = (files, message) => `commit refs/heads/main\nauthor Demo <demo@example.com> 1766000000 +0000\ncommitter Demo <demo@example.com> 1766000000 +0000\ndata ${Buffer.byteLength(message)}\n${message}\ndeleteall\n` + Object.entries(files).map(([p, t]) => `M 100644 inline ${p}\ndata ${Buffer.byteLength(t)}\n${t}\n`).join('')
git(['init', '-q', '-b', 'main']); git(['config', 'user.name', 'Demo']); git(['config', 'user.email', 'demo@example.com']); git(['config', 'core.autocrlf', 'false'])
git(['fast-import', '--quiet'], commit(before, 'Shop, version 2.4') + commit(after, 'Tidy up the services and add a rate limit'))
git(['reset', '-q', '--hard'])
console.log(`cd ${dir}\ngit skim`)

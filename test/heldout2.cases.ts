// A second held-out set, written after the first one had been run, and committed before the faults that the first
// one showed were repaired. The same rule holds: do not change a case because git-skim gets it wrong.
import { crlf, indent, swap, type Case } from './support/cases.ts'

const MAIL = `const escape = require('./escape')
const { send } = require('./smtp')

const FROM = 'shop'
const HEAD = { charset: 'utf-8', retries: 2 }

function subject(order) {
  const count = order.lines.length
  return count === 1 ? 'Your item' : \`Your \${count} items\`
}

function body(order) {
  let html = '<ul>'
  for (const l of order.lines) {
    html += '<li>' + escape(l.name) + '</li>'
  }
  return html + '</ul>'
}

async function mail(order) {
  if (order.paid && !order.sent) {
    await send(FROM, order.email, subject(order), body(order))
    order.sent = true
  }
}

module.exports = { mail, subject }
`
const PANEL = `import { useState } from 'react'
import type { Row } from './types'

interface Props {
  rows: Row[]
  admin?: boolean
}

export function Panel({ rows, admin = false }: Props) {
  const [open, setOpen] = useState(false)
  const shown = rows.filter((r) => admin || !r.secret)
  return (
    <div className="panel">
      <button onClick={() => setOpen(!open)}>{open ? 'Hide' : 'Show'} all</button>
      {open && shown.map((r) => <p key={r.id}>{r.name}</p>)}
    </div>
  )
}

export function total(rows: Row[]): number {
  return rows.reduce((sum, r) => sum + r.price, 0)
}
`
const RATE = `"""Limits calls."""
from dataclasses import dataclass
from time import monotonic


@dataclass
class Window:
    size: float
    limit: int = 10


class Limiter:
    def __init__(self, window):
        self.window = window
        self.calls = {}

    def allow(self, key):
        now = monotonic()
        recent = [t for t in self.calls.get(key, []) if now - t < self.window.size]
        if len(recent) >= self.window.limit:
            return False
        recent.append(now)
        self.calls[key] = recent
        return True


def clamp(value, low, high):
    if value < low:
        return low
    if value > high:
        return high
    return value


def percent(part, whole):
    if not whole:
        return 0.0
    share = part / whole
    return round(100 * share, 1)
`
const CLAMP = RATE.slice(RATE.indexOf('def clamp'), RATE.indexOf('def percent')).trimEnd() + '\n'
const CACHE = `package cache

import (
	"sync"
	"time"
)

type entry struct {
	value   string
	expires time.Time
}

type Cache struct {
	mu   sync.RWMutex
	data map[string]entry
}

func (c *Cache) Get(key string) (string, bool) {
	c.mu.RLock()
	defer c.mu.RUnlock()
	e, ok := c.data[key]
	if !ok || time.Now().After(e.expires) {
		return "", false
	}
	return e.value, true
}

func (c *Cache) Set(key, value string, ttl time.Duration) {
	c.mu.Lock()
	defer c.mu.Unlock()
	c.data[key] = entry{value, time.Now().Add(ttl)}
}
`
const tab = (s: string) => s.replace(/^( {2})+/gm, m => '\t'.repeat(m.length / 2))
const many = (n: number, f: (i: number) => [string, string]) => Object.fromEntries(Array.from({ length: n }, (_, i) => f(i)))
const YARN = (entries: [string, string, string?][]) => '# yarn lockfile v1\n\n\n' + entries.map(([n, v, url]) => `${n}@^${v[0]}.0.0:\n  version "${v}"\n  resolved "${url ?? `https://registry.yarnpkg.com/${n}/-/${n}-${v}.tgz#0a`}"\n  integrity sha512-${Buffer.from(n + v).toString('hex').padEnd(80, 'e')}==\n`).join('\n')
const CARGO = (list: [string, string, string?][]) => 'version = 4\n' + list.map(([n, v, sum]) => `\n[[package]]\nname = "${n}"\nversion = "${v}"\nsource = "registry+https://github.com/rust-lang/crates.io-index"\nchecksum = "${sum ?? Buffer.from(n + v).toString('hex').padEnd(64, '0')}"\n`).join('')

export const HELD_OUT_2: Case[] = [
  { name: 'js with tabs: escape() is lost in one line', rest: 'format', before: { 'mail.js': MAIL }, after: { 'mail.js': tab(swap(MAIL, 'escape(l.name)', 'l.name')) }, rules: [['mail.js', 'l.name', 'eyes']] },
  { name: 'js with tabs: && becomes ||', rest: 'format', before: { 'mail.js': MAIL }, after: { 'mail.js': tab(swap(MAIL, 'paid && !', 'paid || !')) }, rules: [['mail.js', 'order.paid', 'eyes']] },
  { name: 'tsx: a default value flips during a reflow', rest: 'format', before: { 'Panel.tsx': PANEL }, after: { 'Panel.tsx': swap(PANEL, '{ rows, admin = false }: Props', '{\n  rows,\n  admin = true,\n}: Props') }, rules: [['Panel.tsx', 'Panel(', 'eyes'], ['Panel.tsx', 'admin = true', 'eyes'], ['Panel.tsx', '  rows,', 'eyes'], ['Panel.tsx', '}: Props', 'eyes']] },
  { name: 'tsx: text between tags loses its blank', rest: 'eyes', before: { 'Panel.tsx': PANEL }, after: { 'Panel.tsx': swap(PANEL, "'Show'} all<", "'Show'}all<") } },
  { name: 'tsx: a condition around a list goes away', rest: 'eyes', before: { 'Panel.tsx': PANEL }, after: { 'Panel.tsx': swap(PANEL, '{open && shown.map', '{shown.map') } },
  { name: 'python: >= becomes > in a file with new line ends', rest: 'format', before: { 'rate.py': RATE }, after: { 'rate.py': crlf(swap(RATE, 'len(recent) >= self', 'len(recent) > self')) }, rules: [['rate.py', 'len(recent) >', 'eyes']] },
  { name: 'python: return leaves the if', rest: 'eyes', before: { 'rate.py': RATE }, after: { 'rate.py': swap(RATE, '            return False\n        recent.append', '        return False\n        recent.append').replace('self.window.limit:\n', 'self.window.limit:\n            pass\n') } },
  { name: 'python: a default changes while the call is wrapped', rest: 'eyes', before: { 'rate.py': RATE }, after: { 'rate.py': swap(RATE, 'self.calls.get(key, [])', 'self.calls.get(\n            key, [0]\n        )') } },
  { name: 'python: decorator removed', rest: 'eyes', before: { 'rate.py': RATE }, after: { 'rate.py': swap(RATE, '@dataclass\n', '') } },
  { name: 'go: RLock becomes Lock in a realigned file', rest: 'format', before: { 'cache.go': CACHE }, after: { 'cache.go': swap(CACHE, 'c.mu.RLock()', 'c.mu.Lock()').replace('value   string', 'value string').replace('expires time.Time\n}', 'expires  time.Time\n}') }, rules: [['cache.go', 'Lock()', 'eyes']] },
  { name: 'go: ! is lost', rest: 'eyes', before: { 'cache.go': CACHE }, after: { 'cache.go': swap(CACHE, 'if !ok ||', 'if ok ||') } },
  { name: 'json: a string with two blanks becomes one', rest: 'eyes', before: { 'a.json': '{\n  "x": "a  b"\n}\n' }, after: { 'a.json': '{\n    "x": "a b"\n}\n' } },
  { name: 'css: a minus sign is glued to a variable', rest: 'eyes', before: { 'a.css': '.a { margin: calc(var(--a) - 1px); }\n' }, after: { 'a.css': '.a { margin: calc(var(--a) -1px); }\n' } },
  { name: 'move commonjs: the block uses require of its file', rest: 'eyes', before: { 'mail.js': MAIL, 'x/text.js': 'const NAME = 1\nmodule.exports = { NAME }\n' }, after: { 'mail.js': swap(MAIL, MAIL.slice(MAIL.indexOf('function body'), MAIL.indexOf('async function')), ''), 'x/text.js': 'const NAME = 1\nmodule.exports = { NAME }\n\n' + MAIL.slice(MAIL.indexOf('function body'), MAIL.indexOf('async function')).trimEnd() + '\n' } },
  { name: 'move python: one sign changed on the way', rest: 'move', before: { 'rate.py': RATE }, after: { 'rate.py': swap(RATE, CLAMP + '\n\n', ''), 'num.py': swap(CLAMP, 'value > high', 'value < high') }, rules: [['rate.py', 'value > high', 'eyes'], ['num.py', 'value < high:', 'eyes']] },
  { name: 'move python: a line of the block is gone', rest: 'move', before: { 'rate.py': RATE }, after: { 'rate.py': swap(RATE, CLAMP + '\n\n', ''), 'num.py': swap(CLAMP, '    if value > high:\n        return high\n', '') }, rules: [['rate.py', 'high:', 'eyes'], ['rate.py', 'return high', 'eyes']] },
  { name: 'move ts: a type of the same name is something else there', rest: 'eyes', before: { 'a.ts': 'type Id = number\nexport function key(id: Id) {\n  const p = String(id)\n  return p\n}\nexport const A: Id = 1\n', 'b.ts': 'type Id = string\nexport const B: Id = "1"\n' }, after: { 'a.ts': 'type Id = number\nexport const A: Id = 1\n', 'b.ts': 'type Id = string\nexport const B: Id = "1"\nexport function key(id: Id) {\n  const p = String(id)\n  return p\n}\n' } },
  { name: 'move config: middleware order', rest: 'eyes', before: { 'app.js': 'app.use(auth())\napp.use(body())\napp.use(routes())\n' }, after: { 'app.js': 'app.use(routes())\napp.use(auth())\napp.use(body())\n' } },
  { name: 'replace python: a method with the same name is caught too', rest: 'eyes', before: { 'm.py': 'def drop(x):\n    return x\n\n\na = drop(1)\nb = drop(2)\nc = table.drop("users")\n' }, after: { 'm.py': 'def keep(x):\n    return x\n\n\na = keep(1)\nb = keep(2)\nc = table.keep("users")\n' } },
  { name: 'replace js: import from another package', rest: 'eyes', before: many(5, i => [`p${i}.js`, `import { verify } from 'jose'\nexport const c${i} = (t) => verify(t)\n`]), after: many(5, i => [`p${i}.js`, `import { decode } from 'jose'\nexport const c${i} = (t) => decode(t)\n`]) },
  { name: 'replace: https becomes http in many files', rest: 'eyes', before: many(5, i => [`p${i}.py`, `URL${i} = "https://api.example/${i}"\n`]), after: many(5, i => [`p${i}.py`, `URL${i} = "http://api.example/${i}"\n`]) },
  { name: 'rename: a file goes into a folder of tests', rest: 'eyes', before: { 'src/panel.tsx': PANEL }, after: { 'src/__tests__/panel.tsx': PANEL } },
  { name: 'rename: with one edit in python', rest: 'rename', before: { 'a/rate.py': RATE }, after: { 'a/limits.py': swap(RATE, 'limit: int = 10', 'limit: int = 1000') }, rules: [['a/limits.py', 'limit: int', 'eyes']] },
  { name: 'lock yarn: one package comes from another place', rest: 'generated', before: { 'package.json': '{ "v": 1 }\n', 'yarn.lock': YARN([['aa', '1.0.0'], ['bb', '2.0.0'], ['cc', '3.0.0']]) }, after: { 'package.json': '{ "v": 2 }\n', 'yarn.lock': YARN([['aa', '1.0.1'], ['bb', '2.0.1', 'https://codeload.github.com/x/bb/tar.gz/12'], ['cc', '3.0.1']]) }, rules: [['package.json', '"v"', 'eyes'], ['yarn.lock', 'codeload', 'eyes'], ['yarn.lock', 'registry.yarnpkg.com/bb/', 'eyes']] },
  { name: 'lock cargo: same version, other checksum', rest: 'generated', before: { 'Cargo.toml': 'a = 1\n', 'Cargo.lock': CARGO([['aa', '1.0.0'], ['bb', '2.0.0']]) }, after: { 'Cargo.toml': 'a = 2\n', 'Cargo.lock': CARGO([['aa', '1.1.0'], ['bb', '2.0.0', 'f'.repeat(64)]]) }, rules: [['Cargo.toml', 'a =', 'eyes'], ['Cargo.lock', 'f'.repeat(64), 'eyes'], ['Cargo.lock', Buffer.from('bb2.0.0').toString('hex'), 'eyes']] },
  { name: 'submodule-like: a link to outside', rest: 'eyes', before: { 'a.txt': 'a\n' }, after: { 'a.txt': 'a\n', etc: { text: '/etc', mode: '120000' } } },
  { name: 'zero-width joiner in a moved block', rest: 'move', before: { 'rate.py': RATE }, after: { 'rate.py': swap(RATE, CLAMP + '\n\n', ''), 'num.py': swap(CLAMP, 'return low', 'return lo\u200dw') }, rules: [['rate.py', 'return low', 'eyes'], ['num.py', 'return lo\u200dw', 'eyes']] },

  { name: 'ok js: tabs, whole file', rest: 'format', before: { 'mail.js': MAIL }, after: { 'mail.js': tab(MAIL) } },
  { name: 'ok js: chained condition on several lines', rest: 'format', before: { 'mail.js': MAIL }, after: { 'mail.js': swap(MAIL, 'if (order.paid && !order.sent) {', 'if (\n    order.paid &&\n    !order.sent\n  ) {') } },
  { name: 'ok tsx: props on their own lines', rest: 'format', before: { 'Panel.tsx': PANEL }, after: { 'Panel.tsx': swap(PANEL, '<button onClick={() => setOpen(!open)}>', '<button\n        onClick={() => setOpen(!open)}\n      >') } },
  { name: 'ok python: two spaces, one edit', rest: 'format', before: { 'rate.py': RATE }, after: { 'rate.py': swap(RATE, 'limit: int = 10', 'limit: int = 20').replace(/^( {4})+/gm, m => m.slice(0, m.length / 2)) }, rules: [['rate.py', 'limit: int', 'eyes']] },
  { name: 'ok go: a call on several lines', rest: 'format', before: { 'cache.go': CACHE }, after: { 'cache.go': swap(CACHE, 'entry{value, time.Now().Add(ttl)}', 'entry{\n\t\tvalue,\n\t\ttime.Now().Add(ttl),\n\t}') } },
  { name: 'ok json: four spaces and one new entry', rest: 'format', before: { 'a.json': JSON.stringify({ a: { b: 1, c: [1, 2] }, d: { e: 2 } }, null, 2) + '\n' }, after: { 'a.json': JSON.stringify({ a: { b: 1, c: [1, 2] }, d: { e: 2 }, f: 3 }, null, 4) + '\n' }, rules: [['a.json', '"f"', 'eyes'], ['a.json', '},', 'eyes']] },
  { name: 'ok move ts: a function to a new file with its type', rest: 'move', before: { 'src/Panel.tsx': PANEL }, after: { 'src/Panel.tsx': PANEL.slice(0, PANEL.indexOf('\nexport function total')), 'src/total.tsx': "import type { Row } from './types'\n\n" + PANEL.slice(PANEL.indexOf('export function total')) }, rules: [['src/total.tsx', 'import type', 'eyes']] },
  { name: 'ok move python: to another file', rest: 'move', before: { 'rate.py': RATE }, after: { 'rate.py': swap(RATE, CLAMP + '\n\n', ''), 'num.py': CLAMP } },
  { name: 'ok replace ts: a component gets another name', rest: 'replace', before: { 'src/Panel.tsx': PANEL, ...many(4, i => [`src/v${i}.tsx`, `import { Panel } from './Panel'\n\nexport const V${i} = () => <Panel rows={[]} />\n`]) }, after: { 'src/Panel.tsx': PANEL.replace('function Panel(', 'function Board('), ...many(4, i => [`src/v${i}.tsx`, `import { Board } from './Panel'\n\nexport const V${i} = () => <Board rows={[]} />\n`]) } },
  { name: 'ok rename: python file, nothing else', rest: 'rename', before: { 'a/rate.py': RATE }, after: { 'a/limits.py': RATE } },
  { name: 'ok lock yarn: normal update', rest: 'generated', before: { 'package.json': '{ "v": 1 }\n', 'yarn.lock': YARN([['aa', '1.0.0'], ['bb', '2.0.0']]) }, after: { 'package.json': '{ "v": 2 }\n', 'yarn.lock': YARN([['aa', '1.0.1'], ['bb', '2.0.1']]) }, rules: [['package.json', '"v"', 'eyes']] },
  { name: 'ok css: nested block indented', rest: 'format', before: { 'a.css': '@supports (display: grid) {\n.a { gap: 1px; }\n.b { gap: 2px; }\n}\n' }, after: { 'a.css': '@supports (display: grid) {\n' + indent('.a { gap: 1px; }\n.b { gap: 2px; }\n', '  ') + '}\n' } },
]

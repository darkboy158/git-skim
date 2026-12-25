// Lock files and generated files. They are skimmed by name, not proven, so this file looks for the few things
// in them that a reader should see: another download address, a changed or missing checksum, an edit by hand.
import { createHash } from 'node:crypto'

interface LockKind { name: string; manifests: string[]; read(lines: string[]): Lock | null }
export interface Package { name: string; version: string; url: string; sum: string; lines: { url: number; sum: number; head: number; version: number }; needsSum: boolean; /** line that says that the package runs a program when it is installed */ script?: number; /** each file of the package with its checksum, where the tool lists them */ parts?: { text: string; line: number }[] }
interface Lock { packages: Package[]; odd: number[]; note?: string }

const base = (p: string) => p.slice(p.lastIndexOf('/') + 1)
const dir = (p: string) => p.includes('/') ? p.slice(0, p.lastIndexOf('/') + 1) : ''
const chomp = (l: string) => l.replace(/\r?\n$/, '')

const KINDS: Record<string, LockKind> = {
  'package-lock.json': { name: 'npm lock file', manifests: ['package.json'], read: npm },
  'npm-shrinkwrap.json': { name: 'npm lock file', manifests: ['package.json'], read: npm },
  'yarn.lock': { name: 'Yarn lock file', manifests: ['package.json'], read: yarn },
  'pnpm-lock.yaml': { name: 'pnpm lock file', manifests: ['package.json', 'pnpm-workspace.yaml'], read: pnpm },
  'Cargo.lock': { name: 'Cargo lock file', manifests: ['Cargo.toml'], read: cargo },
  'go.sum': { name: 'Go checksum file', manifests: ['go.mod'], read: goSum },
  'poetry.lock': { name: 'Poetry lock file', manifests: ['pyproject.toml'], read: l => toml(l, 'poetry') },
  'uv.lock': { name: 'uv lock file', manifests: ['pyproject.toml'], read: l => toml(l, 'uv') },
}
const OTHER_LOCKS = new Set(['bun.lock', 'Pipfile.lock', 'pdm.lock', 'composer.lock', 'Gemfile.lock', 'flake.lock', 'deno.lock', 'mix.lock', 'pubspec.lock', 'Podfile.lock', 'packages.lock.json', 'gradle.lockfile', '.terraform.lock.hcl', 'Package.resolved'])
export const lockKind = (path: string): LockKind | null => Object.hasOwn(KINDS, base(path)) ? KINDS[base(path)] : null
export const isUnknownLock = (path: string) => OTHER_LOCKS.has(base(path))
export const manifestFor = (lock: string, changed: string[]) => changed.some(p => p.startsWith(dir(lock)) && lockKind(lock)!.manifests.includes(base(p)))

const blank = { url: -1, sum: -1, head: -1, version: -1 }

/** npm writes this file with JSON.stringify. If writing it again gives other bytes, somebody else wrote it. */
function npm(lines: string[]): Lock | null {
  const text = lines.join('').replaceAll('\r\n', '\n')
  let data: unknown
  try { data = JSON.parse(text) } catch { return null }
  const indent = /^\{\n([ \t]+)/.exec(text)?.[1] ?? ''
  if (JSON.stringify(data, null, indent).trimEnd() !== text.trimEnd()) return null
  const packages: Package[] = []
  const stack: string[] = []
  let open: Package | null = null, openDepth = 0, linked = false
  lines.forEach((raw, i) => {
    const l = chomp(raw), depth = indent ? (/^[ \t]*/.exec(l)![0].length / indent.length) : 0
    const m = /^\s*"((?:[^"\\]|\\.)*)": (.*?),?$/.exec(l)
    if (open && depth <= openDepth && /^\s*\}/.test(l)) { if (linked) { open.needsSum = false; if (!/^[a-z+]+:/.test(open.url)) open.url = '' } packages.push(open); open = null }
    if (!m) return
    stack.length = depth
    stack[depth - 1] = m[1]
    const parent = stack[depth - 2]
    if (m[2] === '{' && (parent === 'packages' && depth === 2 || parent === 'dependencies' && stack[depth - 3] !== undefined && depth % 2 === 0 && stack[0] === 'dependencies' || (depth === 2 && parent === 'dependencies'))) {
      if (open) packages.push(open)
      open = { name: m[1], version: '', url: '', sum: '', lines: { ...blank, head: i }, needsSum: m[1].includes('node_modules/') || parent === 'dependencies' }
      openDepth = depth; linked = false
      return
    }
    if (!open || depth !== openDepth + 1) return
    const value = m[2].startsWith('"') ? JSON.parse(m[2]) as string : m[2]
    if (m[1] === 'version') { open.version = value; open.lines.version = i }
    else if (m[1] === 'resolved') { open.url = value; open.lines.url = i }
    else if (m[1] === 'integrity') { open.sum = value; open.lines.sum = i }
    else if (m[1] === 'hasInstallScript' && value === 'true') open.script = i
    else if ((m[1] === 'link' || m[1] === 'inBundle' || m[1] === 'bundled') && value === 'true') linked = true
  })
  if (open) packages.push(open)
  return { packages, odd: [] }
}

function yarn(lines: string[]): Lock | null {
  if (!lines.some(l => /^# yarn lockfile v1/.test(l))) return null
  const packages: Package[] = [], odd: number[] = []
  let p: Package | null = null
  lines.forEach((raw, i) => {
    const l = chomp(raw)
    let m
    if (!l || /^#/.test(l)) return
    if (/^\S.*:$/.test(l)) { p = { name: l.slice(0, -1).replaceAll('"', ''), version: '', url: '', sum: '', lines: { ...blank, head: i }, needsSum: true }; packages.push(p) }
    else if (p && (m = /^  version "([^"]*)"$/.exec(l))) { p.version = m[1]; p.lines.version = i }
    else if (p && (m = /^  resolved "([^"]*)"$/.exec(l))) { p.url = m[1]; p.lines.url = i }
    else if (p && (m = /^  integrity (\S+(?: \S+)*)$/.exec(l))) { p.sum = m[1]; p.lines.sum = i }
    else if (!/^  (optionalDependencies|dependencies):$|^  (uid|registry) "?[\w.-]*"?$/.test(l) && !/^    ("[^"]+"|[^\s"]+) ("[^"]*"|\S+)$/.test(l)) odd.push(i)
  })
  return { packages, odd }
}

function pnpm(lines: string[]): Lock | null {
  if (!/^lockfileVersion:/.test(lines.find(l => l.trim()) ?? '')) return null
  const packages: Package[] = [], odd: number[] = []
  let section = '', p: Package | null = null
  lines.forEach((raw, i) => {
    const l = chomp(raw)
    let m
    if (!l.trim()) return
    if ((m = /^([\w]+):/.exec(l))) { section = m[1]; p = null; return }
    if (!/^\s+(- )?('[^']*'|"[^"]*"|[^\s#&*!|>][^#]*?)(:( .*)?)?$/.test(l) || /[&*]\w+\s*$|<<:/.test(l)) { odd.push(i); return }
    if (section !== 'packages') return
    if ((m = /^  (\S.*):$/.exec(l))) { const key = m[1].replaceAll("'", '').replace(/^\//, ''), at = key.indexOf('@', 1); p = { name: at > 0 ? key.slice(0, at) : key, version: at > 0 ? key.slice(at + 1) : '', url: '', sum: '', lines: { ...blank, head: i, version: i }, needsSum: true }; packages.push(p); return }
    if (p && (m = /^    resolution: \{(.*)\}$/.exec(l))) {
      p.sum = /integrity: ([^,}\s]+)/.exec(m[1])?.[1] ?? ''; p.url = /(?:tarball|repo): ([^,}\s]+)/.exec(m[1])?.[1] ?? ''
      p.lines.sum = p.lines.url = i
      if (/type: directory$/.test(m[1])) p.needsSum = false // a folder of this repository
    }
  })
  return { packages, odd }
}

function cargo(lines: string[]): Lock | null {
  const packages: Package[] = [], odd: number[] = []
  let p: Package | null = null
  lines.forEach((raw, i) => {
    const l = chomp(raw)
    let m
    if (!l || l.startsWith('#') || /^version = \d+$/.test(l)) return
    if (l === '[[package]]') { p = { name: '', version: '', url: '', sum: '', lines: { ...blank, head: i }, needsSum: false }; packages.push(p) }
    else if (p && (m = /^name = "([^"]*)"$/.exec(l))) p.name = m[1]
    else if (p && (m = /^version = "([^"]*)"$/.exec(l))) { p.version = m[1]; p.lines.version = i }
    else if (p && (m = /^source = "([^"]*)"$/.exec(l))) { p.url = m[1]; p.lines.url = i; p.needsSum = m[1].startsWith('registry+') || m[1].startsWith('sparse+') }
    else if (p && (m = /^checksum = "([^"]*)"$/.exec(l))) { p.sum = m[1]; p.lines.sum = i }
    else if (!/^(dependencies = \[|\]| "[^"]*",?|dependencies = \[\])$/.test(l)) odd.push(i)
  })
  return { packages, odd }
}

function goSum(lines: string[]): Lock | null {
  const packages: Package[] = [], odd: number[] = []
  lines.forEach((raw, i) => {
    const m = /^(\S+) (v\S+) (h1:[A-Za-z0-9+/]{43}=)$/.exec(chomp(raw))
    if (m) packages.push({ name: m[1], version: m[2], url: '', sum: m[3], lines: { url: -1, sum: i, head: i, version: i }, needsSum: true })
    else if (chomp(raw)) odd.push(i)
  })
  return { packages, odd }
}

function toml(lines: string[], kind: 'poetry' | 'uv'): Lock | null {
  const packages: Package[] = [], odd: number[] = []
  let p: Package | null = null, table = ''
  lines.forEach((raw, i) => {
    const l = chomp(raw)
    let m
    if (!l || l.startsWith('#')) return
    if (l === '[[package]]') { p = { name: '', version: '', url: '', sum: '', lines: { ...blank, head: i }, needsSum: true }; packages.push(p); table = 'package'; return }
    if ((m = /^\[\[?([\w.\-"]+)\]\]?$/.exec(l))) { table = m[1]; if (!table.startsWith('package')) p = null; return }
    if (!/^\s*([\w.\-"]+ = .*|\{.*\},?|"[^"]*",?|\]|\},?)$/.test(l)) { odd.push(i); return }
    if (table === 'metadata.files' && (m = /^"?([\w.-]+)"? = \[/.exec(l))) { const name = m[1]; p = packages.find(x => x.name === name) ?? null } // Poetry before 1.3
    if (!p) return
    if (table === 'package' && (m = /^name = "([^"]*)"$/.exec(l))) p.name = m[1]
    else if (table === 'package' && (m = /^version = "([^"]*)"$/.exec(l))) { p.version = m[1]; p.lines.version = i }
    else if (kind === 'uv' && (m = /^source = \{ (\w+) = "([^"]*)"/.exec(l))) { if (['registry', 'git', 'url'].includes(m[1])) { p.url = m[2]; p.lines.url = i } p.needsSum = m[1] === 'registry' }
    else if (kind === 'poetry' && table === 'package.source' && (m = /^url = "([^"]*)"$/.exec(l))) { p.url = m[1]; p.lines.url = i }
    for (const [entry] of l.matchAll(/\{[^{}]*\}/g)) {
      const sum = /\bhash = "([^"]*)"/.exec(entry)?.[1], url = /\burl = "([^"]*)"/.exec(entry)?.[1]
      const file = /\bfile = "([^"]*)"/.exec(entry)?.[1]
      if (sum || file) { p.sum += sum + ' '; if (p.lines.sum < 0) p.lines.sum = i; (p.parts ??= []).push({ text: `${file ?? url} ${sum}`, line: i }) }
      if (file && !sum) odd.push(i)
      if (url && kind === 'uv' && !/^source = /.test(l)) packages.push({ name: `${p.name} file`, version: url, url, sum: sum ?? '', lines: { url: i, sum: i, head: i, version: i }, needsSum: true })
    }
  })
  return { packages, odd }
}

const DEFAULT_HOSTS = new Set(['registry.npmjs.org', 'registry.yarnpkg.com', 'github.com/rust-lang/crates.io-index', 'index.crates.io', 'pypi.org', 'files.pythonhosted.org'])
function host(url: string): string {
  const m = /^(?:[a-z]+\+)?([a-z][a-z0-9+.-]*):\/\/(?:[^/@]*@)?([^/:?#]+)(\/rust-lang\/crates\.io-index)?/i.exec(url)
  return m ? m[2].toLowerCase() + (m[3] ?? '') : url
}

export interface LockResult { kind: string; flagged: Map<number, string>; unread: string | null }
/** Lines of the new lock file that a person should see, each with the reason. */
export function checkLock(path: string, oldLines: string[], newLines: string[]): LockResult {
  const kind = lockKind(path)!
  const flagged = new Map<number, string>()
  const now = kind.read(newLines), was = oldLines.length ? kind.read(oldLines) : { packages: [], odd: [] }
  if (!now || !was) return { kind: kind.name, flagged, unread: 'it is not written the way its tool writes it' }
  const flag = (line: number, why: string) => { if (line >= 0 && !flagged.has(line)) flagged.set(line, why) }
  for (const i of now.odd) flag(i, 'this line does not look like a line of this lock file')
  const hosts = new Set(was.packages.filter(p => p.url).map(p => host(p.url)))
  if (!hosts.size) for (const h of DEFAULT_HOSTS) hosts.add(h)
  const id = (p: Package) => `${p.name}\0${p.version}`
  const before = new Map(was.packages.map(p => [id(p), p])), names = new Map(was.packages.map(p => [p.name, p]))
  const seen = new Map<string, Package>()
  const single = (list: Package[]) => { const c = new Map<string, number>(); for (const p of list) c.set(p.name, (c.get(p.name) ?? 0) + 1); return c }
  const wasCount = single(was.packages), nowCount = single(now.packages)
  for (const p of now.packages) {
    const twin = seen.get(id(p))
    if (twin && twin.sum !== p.sum) flag(p.lines.sum, `a second, different checksum for the same version of ${short(p)}`)
    seen.set(id(p), p)
    const old = before.get(id(p))
    const last = names.get(p.name)
    if (p.script !== undefined && last?.script === undefined && oldLines.length) flag(p.script, `${short(p)} runs a script when it is installed, and did not before`)
    if (old && old.url === p.url && old.sum === p.sum) continue
    if (last && wasCount.get(p.name) === 1 && nowCount.get(p.name) === 1 && older(p.version, last.version)) flag(p.lines.version, `${short(p)} goes back from ${last.version} to ${p.version}`)
    if (p.url && !hosts.has(host(p.url))) flag(p.lines.url, `new download address: ${host(p.url)}`)
    else if (/^http:/i.test(p.url)) flag(p.lines.url, 'a download address without encryption (http)')
    else if (p.url && !/^(https?:|registry\+|sparse\+)/i.test(p.url) && kind.name !== 'uv lock file') flag(p.lines.url, 'it is not downloaded from a registry')
    if (old && p.version) {
      if (old.url && old.url !== p.url) flag(p.url ? p.lines.url : p.lines.head, `the same version of ${short(p)}, but another download address`)
      if (old.sum && p.sum && old.sum !== p.sum) {
        const same = new Set(old.parts?.map(x => x.text)), other = p.parts?.filter(x => !same.has(x.text)).map(x => x.line) ?? []
        for (const line of other.length ? other : [p.lines.sum]) flag(line, `the same version of ${short(p)}, but another checksum`)
      }
    }
    if (!p.sum && (p.needsSum || old?.sum)) flag(p.lines.url >= 0 ? p.lines.url : p.lines.version >= 0 ? p.lines.version : p.lines.head, `${short(p)} has no checksum`)
    if (kind.name === 'npm lock file' || kind.name === 'Yarn lock file') {
      const m = /^https?:\/\/[^/]+\/(?:.*?\/)?((?:@[^/]+\/)?[^/]+)\/-\/[^/]+$/.exec(p.url.replaceAll('%2f', '/').replaceAll('%2F', '/'))
      const wanted = kind.name === 'npm lock file' ? [p.name.replace(/^.*node_modules\//, '')] : p.name.split(', ').map(s => { const alias = /@npm:(@?[^@]+)@/.exec(s); return alias ? alias[1] : s.slice(0, s.lastIndexOf('@')) })
      const real = m?.[1]
      const known = names.get(p.name)
      if (real && !wanted.some(w => w === real || w.endsWith('/' + real)) && !(known && known.url.includes(`/${real}/-/`))) flag(p.lines.url, `the address belongs to another package (${real})`)
    }
  }
  return { kind: kind.name, flagged, unread: null }
}
/** Whether version a comes before version b. Unusual versions are not compared. */
function older(a: string, b: string): boolean {
  const x = /^v?(\d+)\.(\d+)\.(\d+)$/.exec(a), y = /^v?(\d+)\.(\d+)\.(\d+)$/.exec(b)
  if (!x || !y) return false
  for (let i = 1; i < 4; i++) if (x[i] !== y[i]) return Number(x[i]) < Number(y[i])
  return false
}
const short = (p: Package) => (p.name.includes('node_modules/') ? p.name.slice(p.name.lastIndexOf('node_modules/') + 13) : p.name).split(', ')[0].slice(0, 60)

// ---------------------------------------------------------------- generated files

/** The "do not edit" mark in the opening comment of a file, with its line. A mark further down is not trusted. */
export function generatedMark(lines: string[]): { line: number; text: string } | null {
  let block = false
  for (let i = 0; i < Math.min(lines.length, 40); i++) {
    const l = chomp(lines[i]).trim()
    if (!l) continue
    const comment = block || /^(\/\/|#|\/\*|\*|--|;|<!--|%|"""|'''|rem\b)/i.test(l)
    if (!comment) return null
    if (/@generated\b/.test(l) || (/generated|autogenerated/i.test(l) && /do not (edit|modify|change)|don't edit/i.test(l)) || /^(\/\/|#) (code )?generated by .{2,}/i.test(l) ||
      (/do not (edit|modify)/i.test(l) && /generated/i.test(chomp(lines[i + 1] ?? '') + chomp(lines[i - 1] ?? '')))) return { line: i, text: l }
    if (l.startsWith('/*') || l.startsWith('<!--')) block = true
    if (block && /\*\/|-->/.test(l)) block = false
  }
  return null
}
/** The file that a generated file says it was made from. */
export function generatedFrom(lines: string[]): string | null {
  for (const l of lines.slice(0, 40)) { const m = /^\s*(?:\/\/|#|\*)\s*[Ss]ource:\s*([\w./-]+\.\w+)\s*$/.exec(chomp(l)); if (m) return m[1] }
  return null
}
/** Meta's SignedSource mark holds the MD5 of the file as it was with this token in the place of the mark. null: no such mark. */
export function signatureHolds(text: string): boolean | null {
  const m = /SignedSource<<([0-9a-f]{32})>>/.exec(text)
  if (!m) return null
  const token = '<<SignedSource::*O*zOeWoEQle#+L!plEphiEmie@IsG>>'
  return createHash('md5').update(Buffer.from(text.replace(m[0], token), 'latin1')).digest('hex') === m[1]
}
export const isMinified = (path: string, lines: string[]) =>
  /\.min\.(m?js|css)$/.test(path) ? lines.length > 0 && lines.reduce((s, l) => s + l.length, 0) / lines.length > 200
    : /\.(m?js|css)\.map$/.test(path) && /^\{"version":3,/.test(lines[0] ?? '')

/** Folders that hold copies of other people's code, and the files that must change together with them. */
export function vendored(path: string): string | null {
  const m = /^(.*?\/)?(node_modules|vendor)\//.exec(path)
  return m ? (m[1] ?? '') + m[2] + '/' : null
}
export const vendorPartner = (root: string, changed: string[]) => {
  const parent = root.slice(0, root.slice(0, -1).lastIndexOf('/') + 1)
  return changed.some(p => p === root + 'modules.txt' || (dir(p) === parent && ['go.mod', 'go.sum', 'package.json', 'package-lock.json', 'yarn.lock', 'pnpm-lock.yaml', 'composer.json', 'composer.lock', 'Cargo.toml', 'Cargo.lock'].includes(base(p))))
}

/** Files whose name or place gives them a job, so that a rename alone can change what happens. */
export function nameMatters(from: string, to: string): string | null {
  const test = (p: string) => /(^|\/)(test_[^/]*|[^/]*_test|conftest)\.\w+$|\.(test|spec)\.\w+$|(^|\/)(tests?|__tests__|spec)\//.test(p)
  const ext = (p: string) => /\.[^./]+$/.exec(base(p))?.[0] ?? ''
  if (from.toLowerCase() === to.toLowerCase()) return 'only the letter case of the name changed'
  if (ext(from) !== ext(to)) return 'the file type changed'
  if (test(from) !== test(to)) return test(from) ? 'by its name it was a test, and is not one any more' : 'by its name it is a test now'
  const under = (p: string) => /(^|\/)_[^_]/.test(p)
  if (under(from) !== under(to)) return 'some tools skip names that begin with an underscore'
  const hidden = (p: string) => /(^|\/)\./.test(p) || /^(Makefile|Dockerfile|GNUmakefile|Jenkinsfile|CODEOWNERS)$/.test(base(p))
  if (hidden(from) || hidden(to)) return 'tools give files at this place or with this name a special meaning'
  const special = /^(index|main|setup|manage|package|tsconfig|__init__|__main__|middleware|route|page|layout)\.\w+$|\.config\.\w+$/
  if (base(from) !== base(to) && (special.test(base(from)) || special.test(base(to)))) return 'tools give this file name a special meaning'
  return null
}

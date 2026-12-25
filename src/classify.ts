// Puts a label on every changed line. Everything starts as "needs your eyes"; a line only leaves that group
// when one of the proofs says so.
import type { Git } from './git.ts'
import { GitError } from './git.ts'
import { diffTrees, lineCount, type Hunk } from './diff.ts'
import { language, tokens } from './lex/index.ts'
import type { Token } from './lex/token.ts'
import { readable, splitLines, utf8 } from './lines.ts'
import { printable, printablePath, suspicious, suspiciousName } from './chars.ts'
import { canonical, hasOutline, outline } from './units.ts'
import { build, cutPieces, settleFormat } from './format.ts'
import { findMoves, slideHunks } from './moves.ts'
import { findReplacements } from './replace.ts'
import * as locks from './locks.ts'
import type { FileChange, Label, Piece } from './model.ts'

const MAX_TEXT = 32 << 20, MAX_CODE = 6 << 20

export interface Analysis {
  files: FileChange[]
  /** changed lines, the same number that `git diff -M --shortstat` gives as insertions plus deletions */
  total: number
  eyes: number
  warnings: string[]
}

const base = (p: string) => p.slice(p.lastIndexOf('/') + 1)
const dir = (p: string) => p.includes('/') ? p.slice(0, p.lastIndexOf('/')) : ''
const s = (n: number, one: string, many = one + 's') => `${n.toLocaleString('en-US')} ${n === 1 ? one : many}`

export async function analyse(git: Git, oldTree: string, newTree: string): Promise<Analysis> {
  const [entries, names] = await Promise.all([diffTrees(git, oldTree, newTree), git.clean(['ls-tree', '-r', '-z', '--name-only', newTree])])
  const warnings: string[] = []
  const paths = new Set(names.toString('latin1').split('\0').filter(Boolean))
  const changedPaths = entries.flatMap(e => [e.oldPath, e.newPath])
  const blobs = entries.flatMap(e => [[e.oldMode, e.oldOid], [e.newMode, e.newOid]]).filter(([m, o]) => m !== '160000' && /[1-9a-f]/.test(o)).map(x => x[1])
  const sizes = await git.sizes([...new Set(blobs)])
  const files: FileChange[] = []
  for (const e of entries) {
    const f: FileChange = {
      ...e, lang: e.status === 'T' ? null : language(e.newPath), oldLines: [], newLines: [], oldTokens: null, newTokens: null, oldOutline: null, newOutline: null,
      whole: null, nameLabel: e.status === 'R' ? 'rename' : null, pieces: [], lines: lineCount(e.hunks), facts: [],
    }
    files.push(f)
    if (e.status !== 'A' && e.status !== 'D' || e.binary) judgeKind(f)
    else if ([e.oldMode, e.newMode].includes('160000')) f.whole = { label: 'eyes', why: `submodule ${e.status === 'A' ? 'added' : 'removed'}` }
    else if ([e.oldMode, e.newMode].includes('120000')) f.whole = { label: 'eyes', why: `symbolic link ${e.status === 'A' ? 'added' : 'removed'}` }
    if (f.whole?.why === 'symbolic link points to another place') {
      const to = async (oid: string) => printablePath((await git.read(oid))?.data.toString('latin1').slice(0, 80) ?? '?')
      f.whole.why = `symbolic link points to another place: ${await to(e.oldOid)} → ${await to(e.newOid)}`
    }
    const name = suspiciousName(readable(e.newPath))
    if (name && e.status !== 'D') f.facts.push(`the file name contains ${name}`)
    if (f.whole) continue
    const big = Math.max(sizes.get(e.oldOid) ?? 0, sizes.get(e.newOid) ?? 0) > MAX_TEXT
    if (big) { f.whole = { label: 'eyes', why: 'too large to check' }; continue }
    const load = async (oid: string) => {
      if (!/[1-9a-f]/.test(oid)) return []
      const o = await git.read(oid)
      if (!o) throw new GitError(`the contents of ${printablePath(e.newPath)} are not in this repository (a partial clone?)`)
      return splitLines(o.data.toString('latin1'))
    }
    f.oldLines = await load(e.oldOid)
    f.newLines = e.newOid === e.oldOid ? f.oldLines : await load(e.newOid)
  }
  for (const f of files) if (!f.whole) judgeFile(f, files, paths, changedPaths, warnings)
  clashes(files)

  for (const f of files) {
    if (f.whole || !f.lang || !f.hunks.length) { if (!f.whole && f.status === 'R') judgeRename(f, files, paths); continue }
    const read = (lines: string[]): Token[] | null => {
      if (lines.reduce((n, l) => n + l.length, 0) > MAX_CODE) return null
      const text = utf8(lines.join(''))
      return text === null ? null : tokens(f.lang!, text)
    }
    f.oldTokens = f.status === 'A' ? [] : read(f.oldLines)
    f.newTokens = f.status === 'D' ? [] : read(f.newLines)
    if (hasOutline(f.lang.family) && f.oldTokens && f.newTokens) {
      if (f.status !== 'A') f.oldOutline = outline(f.lang.family, f.oldPath, f.oldTokens)
      if (f.status !== 'D') f.newOutline = outline(f.lang.family, f.newPath, f.newTokens)
      slideHunks(f)
    }
    if (f.status === 'R') judgeRename(f, files, paths)
  }
  const { oldClaims, newClaims, refused } = findMoves(files, { paths })
  for (const f of files) {
    if (f.whole) { if (!f.pieces.length) f.pieces = f.hunks.map(h => ({ ...h, label: f.whole!.label, why: f.whole!.why })); continue }
    if (f.pieces.length) continue
    f.pieces = cutPieces(f, oldClaims.get(f)!, newClaims.get(f)!)
    settleFormat(f)
  }
  await findReplacements(files, async word => {
    const out: { path: string; text: string }[] = []
    let list: string[] = []
    try { list = (await git.clean(['grep', '-l', '-z', '-I', '-w', '-F', '-e', word, newTree, '--'], { ok: [0, 1] })).toString('latin1').split('\0').filter(Boolean) } catch { return [{ path: 'unknown.js', text: '\\' }] }
    const wanted = list.map(l => l.slice(l.indexOf(':') + 1)).filter(p => language(p) && !changedPaths.includes(p))
    if (wanted.length > 2000) return [{ path: 'unknown.js', text: '\\' }]
    if (wanted.length) for (const l of (await git.clean(['ls-tree', '-r', '-z', newTree])).toString('latin1').split('\0')) {
      const tab = l.indexOf('\t'), path = l.slice(tab + 1)
      if (tab < 0 || !wanted.includes(path)) continue
      const o = await git.read(l.slice(0, tab).split(' ')[2])
      out.push({ path, text: o!.data.toString('latin1') })
    }
    return out
  })
  for (const f of files) {
    if (!f.whole || f.whole.label !== 'eyes') cutSuspicious(f)
    // The arithmetic: the pieces must rebuild the new file, and their size must be git's own number of lines.
    const n = f.pieces.reduce((t, p) => t + p.o1 - p.o0 + p.n1 - p.n0, 0)
    if (n !== f.lines) throw new GitError(`internal check failed: ${printablePath(f.newPath)} has ${f.lines} changed lines, but ${n} have a label`)
    if (f.oldLines.length + f.newLines.length && f.status !== 'T' && build(f, () => 'new').join('') !== f.newLines.join('')) throw new GitError(`internal check failed: the parts of ${printablePath(f.newPath)} do not add up to the new file`)
  }
  for (const { from, to, a, b, why } of refused) {
    const tell = (f: FileChange, l0: number, l1: number, old: boolean, text: string) => { for (const p of f.pieces) if (p.label === 'eyes' && !p.why && (old ? p.o0 < l1 && p.o1 > l0 && p.o0 < p.o1 : p.n0 < l1 && p.n1 > l0 && p.n0 < p.n1)) p.why = text }
    tell(from, a.l0, a.l1, true, `moved to ${printablePath(to.newPath)}:${b.l0 + 1}, but ${why}`)
    tell(to, b.l0, b.l1, false, `moved from ${printablePath(from.oldPath)}:${a.l0 + 1}, but ${why}`)
  }
  explain(files)
  const total = files.reduce((n, f) => n + f.lines, 0)
  const eyes = files.reduce((n, f) => n + f.pieces.reduce((m, p) => m + (p.label === 'eyes' ? p.o1 - p.o0 + p.n1 - p.n0 : 0), 0), 0)
  const made = files.filter(f => f.whole?.label === 'generated')
  if (made.some(f => f.kind === 'file') && files.every(f => f.whole?.label === 'generated')) warnings.push('Only generated files changed. The source that they are made from did not.')
  return { files, total, eyes, warnings }
}

/** Links, submodules, binary files, file modes. */
function judgeKind(f: FileChange) {
  const kinds: Record<string, string> = { '160000': 'submodule', '120000': 'symbolic link' }
  const a = kinds[f.oldMode] ?? 'file', b = kinds[f.newMode] ?? 'file'
  if (f.status === 'T') f.whole = { label: 'eyes', why: `${a} became ${b}` }
  else if (a === 'submodule' || b === 'submodule') f.whole = { label: 'eyes', why: f.oldOid === f.newOid ? 'submodule renamed' : 'submodule points to another commit' }
  else if (a === 'symbolic link' || b === 'symbolic link') f.whole = { label: 'eyes', why: f.oldOid === f.newOid ? 'symbolic link renamed' : 'symbolic link points to another place' }
  else if (f.binary) f.whole = { label: 'eyes', why: `binary file ${{ A: 'added', D: 'removed', R: 'renamed and changed' }[f.status as string] ?? 'changed'}` }
  if (f.whole) { if (f.nameLabel) f.nameLabel = 'eyes' }
  else if (f.oldMode !== f.newMode && f.status !== 'A' && f.status !== 'D') {
    f.facts.push(f.newMode === '100755' ? 'the file can be run as a program now' : f.oldMode === '100755' ? 'the file cannot be run as a program any more' : `file mode ${f.oldMode} became ${f.newMode}`)
    if (f.nameLabel) f.nameLabel = 'eyes'
  }
}

/** Lock files, generated files, vendored copies, .gitattributes. */
function judgeFile(f: FileChange, files: FileChange[], paths: Set<string>, changed: string[], warnings: string[]) {
  const path = f.newPath, shown = printablePath(path)
  if (f.status === 'A' && !f.lines) f.facts.push('new empty file')
  if (f.status === 'D' && !f.lines) f.facts.push('empty file removed')
  if (f.status === 'A' && f.newMode === '100755') f.facts.push('the new file can be run as a program')
  const eyes = (why: string) => { f.whole = { label: 'eyes', why }; if (f.nameLabel) f.nameLabel = 'eyes' }
  if (base(path) === '.gitattributes' || base(f.oldPath) === '.gitattributes') {
    const hides = f.hunks.flatMap(h => f.newLines.slice(h.n0, h.n1)).flatMap(l => l.match(/(?<!\S)(-diff|binary|diff=\S+|linguist-generated(=true)?|linguist-vendored|linguist-documentation|filter=\S+|export-ignore|working-tree-encoding=\S+)(?!\S)/g) ?? [])
    return eyes(hides.length ? `can hide files from a diff view (${printable([...new Set(hides)].join(', '))})` : 'attributes can change how files are shown')
  }
  if (locks.isUnknownLock(path)) return eyes('a lock file of a kind that git-skim does not check')
  if (locks.lockKind(path)) {
    if (f.status === 'R' || f.status === 'D') { f.facts.push(`the lock file was ${f.status === 'R' ? 'renamed' : 'removed'}`); return eyes('') }
    const r = locks.checkLock(path, f.oldLines, f.newLines)
    if (r.unread) return eyes(`${r.kind}: ${r.unread}`)
    f.whole = { label: 'generated', why: r.kind }
    f.kind = 'lock'
    const now = f.hunks.length && !locks.manifestFor(path, changed)
    if (now) warnings.push(`${shown} changed, but its ${locks.lockKind(path)!.manifests[0]} did not.`)
    f.pieces = pickLines(f, f.hunks, r.flagged, 'generated', r.kind)
    return
  }
  const root = locks.vendored(path)
  if (root) {
    if (!locks.vendorPartner(root, changed)) return eyes('a copy of other code, but nothing that manages it changed')
    f.whole = { label: 'generated', why: `copy of other code (${printablePath(root)})` }
    f.kind = 'vendored'
    if (f.nameLabel) f.nameLabel = 'generated'
    return
  }
  const minNow = locks.isMinified(path, f.newLines.length ? f.newLines : f.oldLines)
  if (minNow) {
    const stem = path.endsWith('.map') ? path.slice(0, -4) : path.replace(/\.min\.(m?js|css)$/, '')
    const source = changed.some(p => p !== path && (path.endsWith('.map') ? p === stem : p.replace(/\.(m?[jt]sx?|s?css|less)$/, '') === stem && !p.includes('.min.')))
    if (!source) return eyes('a minified file, but its source did not change')
    f.whole = { label: 'generated', why: 'minified file' }
    f.kind = 'minified'
    if (f.nameLabel) f.nameLabel = 'generated'
    return
  }
  if (!f.lines) return
  const old = f.status === 'A' ? null : locks.generatedMark(f.oldLines), now = f.status === 'D' ? null : locks.generatedMark(f.newLines)
  if (!old && !now) return
  if (f.status !== 'A' && f.status !== 'D' && (!old || !now)) { f.facts.push(old ? 'the mark "generated, do not edit" was removed' : 'the mark "generated, do not edit" was added'); return }
  if (f.status !== 'D' && locks.signatureHolds(f.newLines.join('')) === false) return eyes('marked as generated, but its checksum is wrong: edited by hand')
  const source = f.status === 'D' ? null : locks.generatedFrom(f.newLines)
  if (source && f.status === 'M') {
    const found = [...paths].filter(p => p === source || p.endsWith('/' + source) || p === (dir(path) ? dir(path) + '/' : '') + source)
    const head = Math.max(old!.line, now!.line, 12), sameHead = f.oldLines.slice(0, head).filter(l => /^\s*(\/\/|#|\*)/.test(l)).join('') === f.newLines.slice(0, head).filter(l => /^\s*(\/\/|#|\*)/.test(l)).join('')
    if (found.length && sameHead && !found.some(p => changed.includes(p))) return eyes(`marked as generated, but its source ${printable(source)} did not change`)
  }
  f.whole = { label: 'generated', why: 'marked as generated' }
  f.kind = 'file'
  if (f.nameLabel) f.nameLabel = locks.nameMatters(f.oldPath, f.newPath) ? 'eyes' : 'generated'
}

/** Cuts some new lines out of the changes of a file and sends them to the reader. */
function pickLines(f: FileChange, hunks: Hunk[], flagged: Map<number, string>, label: Label, why: string): Piece[] {
  const byHunk = new Map<Hunk, Map<number, string>>()
  for (const [line, text] of flagged) {
    const inside = hunks.find(h => line >= h.n0 && line < h.n1)
    if (inside) { const m = byHunk.get(inside) ?? new Map(); m.set(line, text); byHunk.set(inside, m); continue }
    // The line itself did not change (a checksum below it is gone): the nearest change is what the reader needs.
    const near = hunks.reduce<Hunk | null>((b, h) => !b || Math.abs(h.n0 - line) < Math.abs(b.n0 - line) ? h : b, null)
    if (near) byHunk.set(near, new Map([[-1, text]]))
  }
  return hunks.flatMap(h => {
    const m = byHunk.get(h)
    if (!m) return [{ ...h, label, why }]
    if (m.has(-1)) return [{ ...h, label: 'eyes' as const, why: m.get(-1)! }]
    const even = h.o1 - h.o0 === h.n1 - h.n0
    const out: Piece[] = []
    if (!even && h.o1 > h.o0) out.push({ o0: h.o0, o1: h.o1, n0: h.n0, n1: h.n0, label, why })
    for (let n = h.n0; n < h.n1; n++) {
      const o = even ? h.o0 + n - h.n0 : h.o1, text = m.get(n), last = out[out.length - 1]
      const l = text ? 'eyes' as const : label, w = text ?? why
      if (last && last.label === l && last.why === w && last.o1 === o && last.n1 === n) { last.n1++; if (even) last.o1++; continue }
      out.push({ o0: o, o1: even ? o + 1 : o, n0: n, n1: n + 1, label: l, why: w })
    }
    return out
  })
}

function cutSuspicious(f: FileChange) {
  f.pieces = f.pieces.flatMap(p => {
    if (p.label === 'eyes') return [p]
    const bad = new Map<number, string>()
    if (p.n0 === 0 && p.n1 > 0 && [f.oldLines[0], f.newLines[0]].some(l => l?.startsWith('#!')) && f.oldLines[0] !== f.newLines[0]) bad.set(0, 'the first line tells the system how to run this file, even its line end matters')
    for (let l = p.n0; l < p.n1; l++) { const w = suspicious(readable(f.newLines[l])); if (w) bad.set(l, `it contains ${w}`) }
    if (!bad.size) return [p]
    return pickLines(f, [p], bad, p.label, p.why).map(x => ({ ...x, other: p.other }))
  })
}

/** A rename keeps the text, but the name or the place can have a meaning of its own. */
function judgeRename(f: FileChange, files: FileChange[], paths: Set<string>) {
  if (f.nameLabel !== 'rename') return
  let why = locks.nameMatters(f.oldPath, f.newPath)
  if (!why && f.facts.some(x => x.startsWith('the file name'))) why = ''
  const text = f.oldLines.slice(0, 200).join('')
  if (why === null && !f.hunks.length && text.slice(0, 8000).includes('\0')) why = 'binary file renamed'
  if (why === null && f.newPath.endsWith('.go') && goSuffix(f.oldPath) !== goSuffix(f.newPath)) why = 'the name decides for which systems Go builds it'
  if (why === null) why = shadows(f, paths)
  if (why === null && dir(f.oldPath) !== dir(f.newPath)) why = relativeLinks(f, files, paths)
  if (why === null) return
  f.nameLabel = 'eyes'
  if (why) f.facts.push(why)
}
const goSuffix = (p: string) => base(p).replace(/\.go$/, '').split('_').slice(1).filter(x => /^(test|aix|android|darwin|dragonfly|freebsd|illumos|ios|js|linux|netbsd|openbsd|plan9|solaris|wasip1|windows|386|amd64|arm|arm64|loong64|mips\w*|ppc64\w*|riscv64|s390x|wasm)$/.test(x)).join('_')

/** Under its new name the file can be found by imports that were meant for something else. */
function shadows(f: FileChange, paths: Set<string>): string | null {
  const m = /^(.*?)(\/index|\/__init__)?\.(d\.ts|[cm]?[jt]sx?|pyi?)$/.exec(f.newPath)
  if (!m) return null
  if (/^py/.test(m[3])) {
    if (base(f.oldPath) !== base(f.newPath) && PYTHON_LIBRARY.has(base(m[1]))) return `it has the name of the Python module ${base(m[1])} now`
    return paths.has(`${m[1]}${m[2] ? '' : '/__init__'}.py`) ? 'an import of this name can find two files now' : null
  }
  for (const end of ['.js', '.mjs', '.cjs', '.jsx', '.ts', '.mts', '.cts', '.tsx', '.json', '/index.js', '/index.ts', '/index.jsx', '/index.tsx', '/package.json']) {
    const p = m[1] + end
    if (p !== f.newPath && !f.newPath.endsWith('.d.ts') && paths.has(p)) return 'an import of this name can find two files now'
  }
  return null
}
const PYTHON_LIBRARY = new Set('abc antigravity argparse array ast asyncio atexit base64 bdb binascii bisect builtins bz2 cProfile calendar cmath cmd code codecs codeop collections colorsys compileall concurrent configparser contextlib contextvars copy copyreg csv ctypes curses dataclasses datetime dbm decimal difflib dis doctest email encodings ensurepip enum errno faulthandler fcntl filecmp fileinput fnmatch fractions ftplib functools gc genericpath getopt getpass gettext glob graphlib grp gzip hashlib heapq hmac html http idlelib imaplib importlib inspect io ipaddress itertools json keyword linecache locale logging lzma mailbox marshal math mimetypes mmap modulefinder msvcrt multiprocessing netrc nt ntpath nturl2path numbers opcode operator optparse os pathlib pdb pickle pickletools pkgutil platform plistlib poplib posix posixpath pprint profile pstats pty pwd py_compile pyclbr pydoc pydoc_data pyexpat queue quopri random re readline reprlib resource rlcompleter runpy sched secrets select selectors shelve shlex shutil signal site smtplib socket socketserver sqlite3 sre_compile sre_constants sre_parse ssl stat statistics string stringprep struct subprocess symtable sys sysconfig syslog tabnanny tarfile tempfile termios textwrap this threading time timeit tkinter token tokenize tomllib trace traceback tracemalloc tty turtle turtledemo types typing unicodedata unittest urllib uuid venv warnings wave weakref webbrowser winreg winsound wsgiref xml xmlrpc zipapp zipfile zipimport zlib zoneinfo'.split(' '))

/** After a move to another folder, './x' is another file, unless that file moved along. */
function relativeLinks(f: FileChange, files: FileChange[], paths: Set<string>): string | null {
  const text = f.newLines.join('')
  const specs = new Set<string>()
  const python = /\.pyi?$/.test(f.newPath)
  if (python) { for (const m of text.matchAll(/^\s*from\s+(\.+)([\w.]*)\s+import\s+\(?\s*(\w+)/gm)) specs.add('./' + '../'.repeat(m[1].length - 1) + (m[2] || m[3]).replaceAll('.', '/')) }
  else for (const m of text.matchAll(/(['"`(])(\.\.?\/[^'"`)\n]*)['"`)]/g)) specs.add(m[2])
  if (!specs.size) return null
  const bare = (p: string) => p.replace(/\.(d\.)?([cm]?[jt]sx?|pyi?|css|scss|json|vue|svelte)$/, '').replace(/\/(index|__init__)$/, '')
  const moved = new Map(files.filter(x => x.status === 'R').map(x => [bare(x.oldPath), bare(x.newPath)]))
  const known = new Set([...paths].map(bare))
  for (const spec of specs) {
    const a = resolvePath(dir(f.oldPath), spec), b = resolvePath(dir(f.newPath), spec)
    if (a === null || b === null) return 'its relative imports point to other places now'
    if ((moved.get(bare(a)) ?? bare(a)) !== bare(b) && (known.has(bare(a)) || known.has(bare(b)) || files.some(x => bare(x.oldPath) === bare(a)))) return 'its relative imports point to other files now'
  }
  return null
}
function resolvePath(d: string, rel: string): string | null {
  const parts = d ? d.split('/') : []
  for (const p of rel.replace(/[?#].*$/, '').split('/')) { if (p === '.' || p === '') continue; if (p === '..') { if (!parts.length) return null; parts.pop() } else parts.push(p) }
  return parts.join('/')
}

/** A file in the place of a folder, or the other way round: git cannot hold both between two commits. */
function clashes(files: FileChange[]) {
  const old = new Set(files.map(f => f.oldPath)), folders = new Set<string>()
  for (const p of old) for (let d = dir(p); d; d = dir(d)) folders.add(d)
  for (const f of files) {
    if (f.status !== 'A' && f.status !== 'R') continue
    let hit = folders.has(f.newPath)
    for (let d = dir(f.newPath); d; d = dir(d)) hit ||= old.has(d)
    if (!hit) continue
    if (f.nameLabel) f.nameLabel = 'eyes'
    f.whole = { label: 'eyes', why: 'a file and a folder changed places here' }
    f.pieces = []
  }
}

/** Short reasons for lines that stay with the reader, where there is something helpful to say. */
function explain(files: FileChange[]) {
  const where = new Map<string, { f: FileChange; p: Piece }[]>()
  const key = (lines: string[]) => lines.map(l => l.trim()).filter(Boolean).join('\n')
  for (const f of files) if (!f.whole) for (const p of f.pieces) if (p.label === 'eyes' && !p.other && p.n0 === p.n1 && p.o1 - p.o0 >= 2) { const k = key(f.oldLines.slice(p.o0, p.o1)); if (k.length > 20) where.set(k, [...(where.get(k) ?? []), { f, p }]) }
  const repeats = new Map<string, Piece[]>()
  for (const f of files) {
    if (f.whole) continue
    for (const p of f.pieces) {
      if (p.label !== 'eyes' || p.why) continue
      const a = f.oldLines.slice(p.o0, p.o1), b = f.newLines.slice(p.n0, p.n1)
      if (!a.length) {
        const twin = where.get(key(b))
        if (twin?.length === 1) { const t = twin[0]; p.why = `the same lines as in ${printablePath(t.f.oldPath)}:${t.p.o0 + 1}, but the place can matter`; t.p.why ||= `the same lines are now in ${printablePath(f.newPath)}:${p.n0 + 1}` }
        continue
      }
      if (!b.length) continue
      if (f.lang && (!f.oldTokens || !f.newTokens)) p.why = utf8(b.join('')) === null || utf8(a.join('')) === null ? 'not UTF-8 text' : ''
      const flat = (l: string[], how: (x: string) => string) => l.map(how).join('')
      if (flat(a, l => l.replace(/\r?\n$/, '\n')) === flat(b, l => l.replace(/\r?\n$/, '\n'))) p.why ||= f.lang ? 'only line endings' : `only line endings, but that is not proven for ${kindOf(f)}`
      else if (a.join('').replace(/\n$/, '') === b.join('').replace(/\n$/, '')) p.why ||= 'only the last line break of the file'
      else if (flat(a, l => l.replace(/\s+/g, '')) === flat(b, l => l.replace(/\s+/g, ''))) p.why ||= f.lang ? 'only spaces or line breaks, but they can matter here' : `only spaces or line breaks, but that is not proven for ${kindOf(f)}`
      else if (f.oldTokens && f.newTokens) {
        const code = (t: Token[], from: number, to: number) => t.filter(x => x.line >= from && x.line < to && x.kind !== 'c').map(x => x.key.replace(/^\n/, '')).join(' ')
        if (code(f.oldTokens, p.o0, p.o1) === code(f.newTokens, p.n0, p.n1)) p.why ||= 'only comments'
      }
      if (!p.why && a.length === b.length) {
        const w = oneWord(a, b)
        if (w) { const g = repeats.get(w); if (g) g.push(p); else repeats.set(w, [p]) }
      }
    }
  }
  for (const [w, list] of repeats) if (list.length >= 3) for (const p of list) p.why = `the same replacement in ${s(list.length, 'place')}, not proven: ${printable(w)}`
}
const kindOf = (f: FileChange) => { const e = /\.([^./]+)$/.exec(base(f.newPath)); return e ? `.${printablePath(e[1])} files` : printablePath(base(f.newPath)) }
/** The one word that differs between two runs of lines, as "a → b". */
function oneWord(a: string[], b: string[]): string | null {
  let found: string | null = null
  for (let i = 0; i < a.length; i++) {
    const x = readable(a[i]).match(/[\p{L}\p{N}_$]+|[^\p{L}\p{N}_$]+/gu) ?? [], y = readable(b[i]).match(/[\p{L}\p{N}_$]+|[^\p{L}\p{N}_$]+/gu) ?? []
    if (x.length !== y.length) return null
    for (let k = 0; k < x.length; k++) { if (x[k] === y[k]) continue; const w = `${x[k].trim()} → ${y[k].trim()}`; if (found && found !== w) return null; found = w }
  }
  return found && found.length < 90 ? found : null
}
export { canonical }

// Runs git without letting the repository's own configuration run anything.
//
// Two kinds of call:
//   repo(...)   inside the user's repository, only for names -> hashes, and for creating the new branch.
//   clean(...)  inside an empty private repository in the temp folder, whose object store points at the
//               user's object store. The user's config, hooks, attributes, filters, diff drivers and
//               replace refs do not exist there, so git cannot be told to run them.
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { delimiter, isAbsolute, join, resolve, sep } from 'node:path'

export class GitError extends Error {}

const KEEP = new Set([
  'GIT_DIR', 'GIT_WORK_TREE', 'GIT_COMMON_DIR', 'GIT_OBJECT_DIRECTORY', 'GIT_ALTERNATE_OBJECT_DIRECTORIES',
  'GIT_EXEC_PATH', 'GIT_CEILING_DIRECTORIES', 'GIT_DISCOVERY_ACROSS_FILESYSTEM',
  'GIT_CONFIG_GLOBAL', 'GIT_CONFIG_SYSTEM', 'GIT_CONFIG_NOSYSTEM',
  'GIT_COMMITTER_NAME', 'GIT_COMMITTER_EMAIL', 'GIT_COMMITTER_DATE',
])

/** Finds git on PATH without ever looking in the current folder, where a repository could plant one. */
export function findGit(): string {
  const names = process.platform === 'win32' ? ['git.exe'] : ['git']
  const here = resolve(process.cwd())
  for (const raw of (process.env.PATH ?? process.env.Path ?? '').split(delimiter)) {
    const dir = raw.replace(/^"|"$/g, '')
    if (!dir || !isAbsolute(dir)) continue
    const full = resolve(dir)
    if (full === here || full.startsWith(here + sep)) continue
    for (const n of names) {
      const p = join(full, n)
      try { if (statSync(p).isFile()) return p } catch { /* not here */ }
    }
  }
  throw new GitError('git was not found on PATH')
}

function baseEnv(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {}
  for (const [k, v] of Object.entries(process.env)) if (!k.toUpperCase().startsWith('GIT_')) env[k] = v
  Object.assign(env, {
    GIT_TERMINAL_PROMPT: '0', GIT_NO_LAZY_FETCH: '1', GIT_NO_REPLACE_OBJECTS: '1', GIT_OPTIONAL_LOCKS: '0',
    GIT_PAGER: 'cat', PAGER: 'cat', LC_ALL: 'C',
  })
  return env
}

interface RunOpts { input?: Buffer | string; cwd?: string; ok?: number[] }

function run(bin: string, args: string[], env: NodeJS.ProcessEnv, o: RunOpts = {}): Promise<{ code: number; out: Buffer; err: string }> {
  return new Promise((done, fail) => {
    const p = spawn(bin, args, { env, cwd: o.cwd, windowsHide: true, shell: false })
    const out: Buffer[] = [], err: Buffer[] = []
    p.stdout.on('data', d => out.push(d))
    p.stderr.on('data', d => err.push(d))
    p.on('error', fail)
    p.stdin.on('error', () => { /* git closed early; its exit code tells the story */ })
    p.on('close', code => {
      const e = Buffer.concat(err).toString('utf8')
      if (!(o.ok ?? [0]).includes(code ?? -1)) fail(new GitError(e.trim() || `git ${args.find(a => !a.startsWith('-') && !a.includes('='))} failed (${code})`))
      else done({ code: code ?? -1, out: Buffer.concat(out), err: e })
    })
    p.stdin.end(o.input ?? '')
  })
}

/** One long-lived `git cat-file --batch`, so that reading many objects costs one process. */
class Reader {
  private p: ChildProcessWithoutNullStreams
  private chunks: Buffer[] = []
  private have = 0
  private wake: (() => void) | null = null
  private dead: string | null = null
  constructor(bin: string, args: string[], env: NodeJS.ProcessEnv, cwd: string) {
    this.p = spawn(bin, args, { env, cwd, windowsHide: true, shell: false }) as ChildProcessWithoutNullStreams
    this.p.stdout.on('data', (d: Buffer) => { this.chunks.push(d); this.have += d.length; this.wake?.() })
    this.p.stdin.on('error', () => {})
    this.p.stderr.resume()
    this.p.on('error', e => { this.dead = String(e); this.wake?.() })
    this.p.on('close', () => { this.dead ??= 'git cat-file stopped'; this.wake?.() })
  }
  private async more() {
    if (this.dead) throw new GitError(this.dead)
    await new Promise<void>(r => { this.wake = r })
    this.wake = null
  }
  private async take(n: number): Promise<Buffer> {
    while (this.have < n) await this.more()
    const all = this.chunks.length === 1 ? this.chunks[0] : Buffer.concat(this.chunks)
    this.chunks = all.length > n ? [all.subarray(n)] : []
    this.have = all.length - n
    return all.subarray(0, n)
  }
  private async line(): Promise<string> {
    for (;;) {
      if (this.chunks.length > 1) this.chunks = [Buffer.concat(this.chunks)]
      const at = this.chunks.length ? this.chunks[0].indexOf(10) : -1
      if (at >= 0) return (await this.take(at + 1)).toString('latin1', 0, at)
      await this.more()
    }
  }
  private queue: Promise<unknown> = Promise.resolve()
  get(oid: string): Promise<{ type: string; data: Buffer } | null> {
    const job = this.queue.then(async () => {
      this.p.stdin.write(oid + '\n')
      const head = (await this.line()).split(' ')
      if (head.length !== 3) return null
      const data = Buffer.from(await this.take(Number(head[2])))
      await this.take(1)
      return { type: head[1], data }
    })
    this.queue = job.catch(() => {})
    return job
  }
  close() { this.p.stdin.end(); this.p.kill() }
}

export interface TreeEntry { mode: string; name: string; oid: string }

export class Git {
  readonly bin = findGit()
  readonly tmp = mkdtempSync(join(tmpdir(), 'git-skim-'))
  private repoEnv: NodeJS.ProcessEnv
  private cleanEnv: NodeJS.ProcessEnv = {}
  private reader: Reader | null = null
  objects = ''
  format: 'sha1' | 'sha256' = 'sha1'
  private cwd: string

  constructor(cwd: string) {
    this.cwd = cwd
    this.repoEnv = baseEnv()
    for (const k of KEEP) if (process.env[k] !== undefined) this.repoEnv[k] = process.env[k]
  }

  get idLength() { return this.format === 'sha256' ? 64 : 40 }

  async open() {
    mkdirSync(join(this.tmp, 'no-hooks'))
    // One question per call: older versions of git do not know every option.
    this.format = (await this.repo(['rev-parse', '--show-object-format'])).toString().trim() === 'sha256' ? 'sha256' : 'sha1'
    const rel = (await this.repo(['rev-parse', '--git-path', 'objects'])).toString().replace(/\r?\n$/, '')
    this.objects = resolve(this.cwd, rel)
    const slash = (p: string) => p.replaceAll('\\', '/')
    const g = join(this.tmp, 'clean')
    for (const d of ['', 'refs', 'objects', 'objects/info', 'info']) mkdirSync(join(g, d))
    writeFileSync(join(g, 'HEAD'), 'ref: refs/heads/none\n')
    writeFileSync(join(g, 'config'),
      `[core]\n\trepositoryformatversion = ${this.format === 'sha256' ? 1 : 0}\n\tbare = true\n` +
      (this.format === 'sha256' ? '[extensions]\n\tobjectFormat = sha256\n' : ''))
    writeFileSync(join(this.tmp, 'empty'), '')
    const alternates = [this.objects]
    if (process.env.GIT_ALTERNATE_OBJECT_DIRECTORIES)
      for (const p of process.env.GIT_ALTERNATE_OBJECT_DIRECTORIES.split(delimiter)) if (p) alternates.push(resolve(this.cwd, p))
    writeFileSync(join(g, 'objects/info/alternates'), alternates.map(p => slash(p) + '\n').join(''))
    const empty = join(this.tmp, 'empty')
    this.cleanEnv = {
      ...baseEnv(), GIT_DIR: g, HOME: this.tmp, XDG_CONFIG_HOME: this.tmp,
      GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: empty, GIT_CONFIG_SYSTEM: empty, GIT_ATTR_NOSYSTEM: '1',
    }
    if (process.env.GIT_EXEC_PATH) this.cleanEnv.GIT_EXEC_PATH = process.env.GIT_EXEC_PATH
  }

  private guard(): string[] {
    const off = join(this.tmp, 'no-hooks').replaceAll('\\', '/')
    return ['--no-pager', '--no-optional-locks', '-c', `core.hooksPath=${off}`, '-c', 'core.fsmonitor=false',
      '-c', 'core.pager=cat', '-c', 'diff.external=', '-c', 'protocol.allow=never', '-c', 'credential.helper=',
      '-c', 'log.showSignature=false', '-c', 'core.sshCommand=false', '-c', `core.attributesFile=${off}/none`]
  }

  /** git in the user's repository. Used only for names, identity and update-ref. */
  async repo(args: string[], o: RunOpts = {}): Promise<Buffer> {
    return (await run(this.bin, [...this.guard(), ...args], this.repoEnv, { cwd: this.cwd, ...o })).out
  }
  async repoTry(args: string[]): Promise<string | null> {
    try { return (await this.repo(args)).toString('utf8').replace(/\r?\n$/, '') } catch { return null }
  }

  /** git in the private, empty repository. `into` lets the last step of --split write to the real object store. */
  async clean(args: string[], o: RunOpts & { into?: string } = {}): Promise<Buffer> {
    const env = o.into ? { ...this.cleanEnv, GIT_OBJECT_DIRECTORY: o.into } : this.cleanEnv
    return (await run(this.bin, [...this.guard(), ...args], env, { cwd: this.tmp, ...o })).out
  }

  read(oid: string) {
    this.reader ??= new Reader(this.bin, [...this.guard(), 'cat-file', '--batch'], this.cleanEnv, this.tmp)
    return this.reader.get(oid)
  }

  async sizes(oids: string[]): Promise<Map<string, number>> {
    const sizes = new Map<string, number>()
    if (!oids.length) return sizes
    const out = await this.clean(['cat-file', '--batch-check=%(objectname) %(objecttype) %(objectsize)'], { input: oids.join('\n') + '\n' })
    for (const line of out.toString('latin1').split('\n')) {
      const [oid, type, size] = line.split(' ')
      if (type === 'blob') sizes.set(oid, Number(size))
    }
    return sizes
  }

  async tree(oid: string): Promise<TreeEntry[]> {
    const o = await this.read(oid)
    if (!o || o.type !== 'tree') throw new GitError(`tree ${oid.slice(0, 12)} is not available in this repository`)
    return parseTree(o.data, this.format)
  }

  close() {
    this.reader?.close()
    if (existsSync(this.tmp)) try { rmSync(this.tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }) } catch { /* the system cleans its temp folder */ }
  }
}

export function parseTree(data: Buffer, format: 'sha1' | 'sha256'): TreeEntry[] {
  const raw = format === 'sha256' ? 32 : 20
  const list: TreeEntry[] = []
  for (let i = 0; i < data.length;) {
    const sp = data.indexOf(32, i), nul = data.indexOf(0, sp)
    list.push({ mode: data.toString('latin1', i, sp), name: data.toString('latin1', sp + 1, nul), oid: data.toString('hex', nul + 1, nul + 1 + raw) })
    i = nul + 1 + raw
  }
  return list
}

export interface Commit { tree: string; parents: string[]; author: string; committer: string; subject: string; message: string; raw: Buffer }

export async function readCommit(git: Git, oid: string): Promise<Commit> {
  const o = await git.read(oid)
  if (!o || o.type !== 'commit') throw new GitError(`commit ${oid.slice(0, 12)} is not available in this repository`)
  const at = o.data.indexOf('\n\n')
  const head = o.data.toString('latin1', 0, at < 0 ? o.data.length : at).split('\n')
  const get = (k: string) => head.filter(l => l.startsWith(k + ' ')).map(l => l.slice(k.length + 1))
  const message = decodeLoose(at < 0 ? Buffer.alloc(0) : o.data.subarray(at + 2))
  return {
    tree: get('tree')[0], parents: get('parent'), author: get('author')[0], committer: get('committer')[0],
    message, subject: message.trimStart().split('\n')[0].trim(), raw: o.data,
  }
}

export function decodeLoose(b: Buffer): string {
  try { return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(b) } catch { return b.toString('latin1') }
}

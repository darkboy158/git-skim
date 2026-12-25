import { execFileSync, spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import type { Files } from './cases.ts'

/** Test repositories live in .tmp/ inside the project, never in anybody else's folder. */
const ROOT = join(import.meta.dirname, '../../.tmp/repos')
const ENV = { ...process.env, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: join(ROOT, 'no-config'), GIT_AUTHOR_DATE: '1700000000 +0400', GIT_COMMITTER_DATE: '1700000000 +0400' }

export interface TestCommit { ref: string; files: Files; message?: string; parent?: string; merge?: string }
export class TestRepo {
  readonly dir: string
  constructor(format: 'sha1' | 'sha256' = 'sha1', bare = false) {
    mkdirSync(ROOT, { recursive: true })
    this.dir = mkdtempSync(join(ROOT, 'r-'))
    this.git('init', '-q', '-b', 'main', `--object-format=${format}`, ...(bare ? ['--bare'] : []))
    this.git('config', 'user.name', 'Test Person')
    this.git('config', 'user.email', 'test@example.com')
    this.git('config', 'core.autocrlf', 'false')
    this.git('config', 'core.protectNTFS', 'false') // names that Windows cannot store on a disk
  }
  git(...args: string[]) { return execFileSync('git', args, { cwd: this.dir, env: ENV, maxBuffer: 1 << 28, stdio: ['pipe', 'pipe', 'pipe'] }).toString('latin1').replace(/\n$/, '') }
  /** Writes commits without a working folder, so that links, modes and strange names work on every system. */
  commit(list: TestCommit[]) {
    const out: Buffer[] = []
    const put = (t: string | Buffer) => out.push(typeof t === 'string' ? Buffer.from(t, 'utf8') : t)
    const old = new Set(this.known), here = new Set<string>()
    for (const c of list) {
      const m = Buffer.from(c.message ?? 'change', 'utf8')
      if (!c.parent && !this.known.has(c.ref)) put(`reset ${c.ref}\n`)
      put(`commit ${c.ref}\nauthor A Writer <writer@example.com> 1700000000 +0400\ncommitter A Writer <writer@example.com> 1700000000 +0400\ndata ${m.length}\n`)
      put(m); put('\n')
      if (!here.has(c.ref) && old.has(c.ref)) put(`from ${c.ref}^0\n`)
      else if (c.parent && !this.known.has(c.ref)) put(`from ${c.parent}\n`)
      here.add(c.ref)
      if (c.merge) put(`merge ${c.merge}\n`)
      this.known.add(c.ref)
      put('deleteall\n')
      for (const [path, f] of Object.entries(c.files)) {
        const data = typeof f === 'string' ? Buffer.from(f, 'utf8') : 'bytes' in f ? Buffer.from(f.bytes) : Buffer.from(f.text, 'utf8')
        const mode = typeof f !== 'string' && 'mode' in f && f.mode ? f.mode : '100644'
        put(`M ${mode} inline ${quote(path)}\ndata ${data.length}\n`); put(data); put('\n')
      }
    }
    execFileSync('git', ['fast-import', '--quiet', '--force'], { cwd: this.dir, env: ENV, input: Buffer.concat(out), maxBuffer: 1 << 28 })
  }
  private known = new Set<string>()
  remove() { rmSync(this.dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }) }
}
const quote = (p: string) => '"' + p.replace(/[\\"\n\t]/g, c => ({ '\\': '\\\\', '"': '\\"', '\n': '\\n', '\t': '\\t' }[c]!)) + '"'

const MAIN = join(import.meta.dirname, '../../src/main.ts')
export function skim(cwd: string, ...args: string[]) { return skimWith({}, cwd, ...args) }
export function skimWith(env: NodeJS.ProcessEnv, cwd: string, ...args: string[]) {
  const r = spawnSync(process.execPath, [MAIN, ...args], { cwd, encoding: 'utf8', env: { ...ENV, ...env }, maxBuffer: 1 << 28 })
  return { code: r.status, out: r.stdout, err: r.stderr }
}

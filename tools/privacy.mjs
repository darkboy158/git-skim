// Looks through every file that git would commit for things that must not be public.
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { hostname, userInfo } from 'node:os'

const files = execFileSync('git', ['ls-files', '-z', '--cached', '--others', '--exclude-standard']).toString().split('\0').filter(Boolean)
  .concat(process.argv.slice(2)) // extra files, to see that the check finds something
const escape = s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
const rules = [
  ['an email address', /[\w.+-]+@(?!users\.noreply\.github\.com|noreply\.|example\.|\d)[\w-]+\.[a-z]{2,}\b/gi],
  ['a private path', /[A-Z]:[\\/]+(Users|Projects)\b|\/(home|Users)\/[a-z]/gi],
  ['the name of this computer or account', new RegExp(`\\b(${escape(hostname())}|${escape(userInfo().username)})\\b`, 'gi')],
  ['a phone number', /\+\d{1,3}[ -]?\(?\d{2,3}\)?[ -]?\d{3}[ -]?\d{2}[ -]?\d{2}\b/g],
]
let bad = 0
for (const f of files) {
  const text = readFileSync(f, 'latin1')
  for (const [what, re] of rules) for (const m of text.matchAll(re)) { console.log(`${f}: ${what}: ${m[0]}`); bad++ }
}
console.log(`${files.length} files checked, ${bad} findings`)
process.exitCode = bad ? 1 : 0

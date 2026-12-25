// Makes the pictures in docs/ from real output: builds the demo repository, runs the built program in it, and
// lets Chrome draw the coloured text. Chrome gets a profile of its own in .tmp.
//   node tools/picture.mjs            CHROME=<path> if Chrome is not found
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..'), COLUMNS = 112
const chrome = [process.env.CHROME, 'C:/Program Files/Google/Chrome/Application/chrome.exe', '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/usr/bin/google-chrome', '/usr/bin/chromium'].find(p => p && existsSync(p))
if (!chrome) { console.error('Chrome was not found. Set CHROME to its path.'); process.exit(2) }
mkdirSync(join(root, '.tmp'), { recursive: true }); mkdirSync(join(root, 'docs'), { recursive: true })
const work = mkdtempSync(join(root, '.tmp', 'picture-')), demo = join(work, 'demo')
execFileSync(process.execPath, [join(root, 'tools/demo.mjs'), demo])
const run = (...args) => execFileSync(process.execPath, [join(root, 'dist/git-skim.js'), '--color', ...args], { cwd: demo, env: { ...process.env, COLUMNS: String(COLUMNS) }, encoding: 'utf8' })

const THEMES = {
  dark: { page: '#17191c', text: '#dcdad5', quiet: '#96938c', strong: '#ffffff' },
  light: { page: '#fbfaf7', text: '#33312d', quiet: '#6b6862', strong: '#000000' },
}
const escape = s => s.replace(/[&<>]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' })[c])
function html(ansi, t) {
  let open = false
  const body = ansi.split(/(\x1b\[[\d;]*m)/).map(part => {
    const m = /^\x1b\[([\d;]*)m$/.exec(part)
    if (!m) return escape(part)
    const close = open ? '</span>' : ''
    open = m[1] !== '0'
    return close + (open ? `<span style="${{ 1: `color:${t.strong};font-weight:600`, 2: `color:${t.quiet}`, '38;5;130': 'color:#af5f00' }[m[1]]}">` : '')
  }).join('')
  return `<!doctype html><meta charset="utf-8"><style>
html{background:${t.page}}body{margin:0;padding:28px 32px;color:${t.text};font:15px/22px "Cascadia Mono",Consolas,Menlo,"DejaVu Sans Mono",monospace;font-variant-ligatures:none;white-space:pre}
</style>${body}`
}
function draw(name, text) {
  for (const [theme, t] of Object.entries(THEMES)) {
    const page = join(work, `${name}-${theme}.html`), out = join(root, 'docs', `${name}-${theme}.png`)
    writeFileSync(page, html(text, t))
    const rows = text.split('\n').length - 1
    execFileSync(chrome, ['--headless=new', `--user-data-dir=${join(root, '.tmp', 'chrome')}`, '--no-first-run', '--disable-gpu', '--disable-background-networking', '--disable-sync', '--hide-scrollbars', '--force-device-scale-factor=2', `--window-size=1080,${rows * 22 + 56}`, `--screenshot=${out}`, pathToFileURL(page).href], { stdio: 'ignore' })
    console.log(out)
  }
}
const prompt = s => `\x1b[2m$\x1b[0m ${s}\n\n`
draw('skim', prompt('git skim') + run())
const split = run('--split')
draw('split', prompt('git skim --split') + split.slice(split.indexOf('Made the branch')))

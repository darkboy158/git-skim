/** A small repeatable random source, so that a failing run can be repeated. */
export function random(seed: number) {
  let s = seed >>> 0
  return () => { s = (s + 0x6d2b79f5) >>> 0; let t = s; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296 }
}
/** Changes the layout of a text in one to three random places. Nothing here knows the language. */
export function shuffleLayout(src: string, rnd: () => number): string {
  let s = src
  const times = 1 + Math.floor(rnd() * 3)
  for (let t = 0; t < times; t++) {
    const kind = Math.floor(rnd() * 9), at = Math.floor(rnd() * s.length)
    if (kind === 0) s = s.slice(0, at) + ' ' + s.slice(at)
    else if (kind === 1) s = s.slice(0, at) + '\n' + s.slice(at)
    else if (kind === 2) { const m = findNear(s, /[ \t\n]/, at); if (m >= 0) s = s.slice(0, m) + s.slice(m + 1) }
    else if (kind === 3) { const m = findNear(s, /\n/, at); if (m >= 0) s = s.slice(0, m) + ' ' + s.slice(m + 1).replace(/^[ \t]+/, '') }
    else if (kind === 4) { const m = findNear(s, / /, at); if (m >= 0) s = s.slice(0, m) + '\n' + s.slice(m + 1) }
    else if (kind === 5) { const m = findNear(s, /[)\]}]/, at); if (m >= 0) s = s.slice(0, m) + ',' + s.slice(m) }
    else if (kind === 6) { const m = findNear(s, /,/, at); if (m >= 0) s = s.slice(0, m) + s.slice(m + 1) }
    else if (kind === 7) { const m = findNear(s, /\n[ \t]+/, at); if (m >= 0) s = s.slice(0, m + 1) + (rnd() < .5 ? '  ' : '') + s.slice(m + (rnd() < .5 ? 2 : 1)) }
    else { const m = /(['"])([^'"\\\n]*)\1/.exec(s.slice(at)); if (m) { const q = m[1] === '"' ? "'" : '"', p = at + m.index; s = s.slice(0, p) + q + m[2] + q + s.slice(p + m[0].length) } }
  }
  return s
}
function findNear(s: string, re: RegExp, at: number) { const m = re.exec(s.slice(at)); return m ? at + m.index : -1 }

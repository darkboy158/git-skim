// Characters that can hide something from a reader, and safe printing of text that comes from a repository.

const DIRECTION = /[\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/
const INVISIBLE = /[\u00ad\u034f\u115f\u1160\u17b4\u17b5\u180b-\u180e\u200b-\u200d\u2060-\u2064\u206a-\u206f\u3164\ufe00-\ufe0f\ufeff\uffa0\ufff9-\ufffb]|\udb40[\udc00-\udfff]|\ud834[\udd73-\udd7a]/
const CONTROL = /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f]/
const SPACES = /[\u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000]/
// Letters of other scripts that are drawn like ASCII letters.
const TWINS = 'АВЕЅІЈКМНОРСТУХԌԜаеорсухіјѕһԁԛԝӏѵңҺ' + 'ΑΒΕΖΗΙΚΜΝΟΡΤΥΧορνυικ' + 'օսոհց' + 'ıɑɡɩʋ' + 'ⅼⅽⅾⅿⅠⅤⅩⅬⅭⅮⅯⅰⅴⅹ'
const TWIN = new RegExp(`[${TWINS}\\uff21-\\uff3a\\uff41-\\uff5a\\uff10-\\uff19]|\\ud835[\\udc00-\\udfff]`)
const WORD = /[\p{L}\p{M}\p{N}_$]+/gu

const hex = (s: string) => 'U+' + s.codePointAt(0)!.toString(16).toUpperCase().padStart(4, '0')

/** Why a line must be looked at character by character, or null. Emoji joiners and variation marks inside emoji are fine. */
export function suspicious(line: string): string | null {
  if (!/[^\t\r\n\x20-\x7e]/.test(line)) return null
  const text = line.replace(/\r?\n$/, '')
  const plain = text.replace(/[\p{Extended_Pictographic}\u{1f3fb}-\u{1f3ff}\u20e3#*0-9]\ufe0f?(\u200d\p{Extended_Pictographic}\ufe0f?[\u{1f3fb}-\u{1f3ff}]?)*/gu, ' ')
  let m = DIRECTION.exec(plain)
  if (m) return `a character that changes the text direction (${hex(m[0])})`
  m = INVISIBLE.exec(plain)
  if (m) return `an invisible character (${hex(m[0])})`
  m = CONTROL.exec(plain)
  if (m) return `a control character (${hex(m[0])})`
  m = SPACES.exec(plain)
  if (m) return `an unusual space (${hex(m[0])})`
  for (const w of text.match(WORD) ?? []) {
    const t = TWIN.exec(w)
    if (t && /[A-Za-z]/.test(w)) return `a letter that only looks like a Latin one (${hex(t[0])} in "${printable(w)}")`
  }
  return null
}

/** The same test for a file name, where every look-alike counts, even without a Latin letter beside it. */
export function suspiciousName(path: string): string | null {
  const s = suspicious(path)
  if (s) return s
  const t = TWIN.exec(path)
  return t ? `a letter that only looks like a Latin one (${hex(t[0])})` : null
}

/** Repository text made safe to print: nothing in it can move the cursor, change colours or reorder the line. */
export function printable(text: string): string {
  return text.replace(/[\x00-\x1f\x7f-\x9f\u00ad\u061c\u200b-\u200f\u2028-\u202e\u2060-\u206f\ufeff\ufff9-\ufffb]|\udb40[\udc00-\udfff]|[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/g,
    c => c === '\t' ? ' ' : c.charCodeAt(0) < 256 ? '\\x' + c.charCodeAt(0).toString(16).padStart(2, '0') : `\\u{${c.codePointAt(0)!.toString(16)}}`)
}

/** A path given as bytes: UTF-8 when it is valid, otherwise with the odd bytes written as \xNN. */
export function printablePath(path: string): string {
  let text: string
  try { text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(Buffer.from(path, 'latin1')) }
  catch { return path.replace(/[\x00-\x1f\x7f-\xff]/g, c => '\\x' + c.charCodeAt(0).toString(16).padStart(2, '0')) }
  return printable(text)
}

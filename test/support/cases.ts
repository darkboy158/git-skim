import type { Label } from '../../src/model.ts'

/** A file: its text, or its text with a mode, or a symbolic link, or raw bytes. */
export type File = string | { text: string; mode?: '100755' | '120000' } | { bytes: number[] }
export type Files = Record<string, File>
/**
 * One change with a known answer. `rest` is the right label for every changed line that no rule names.
 * A rule names the changed lines (old and new) of a file that contain a text, and their right label.
 */
export interface Case { name: string; before: Files; after: Files; rest: Label; rules?: [path: string, contains: string, label: Label][] }

/** Replaces exactly one occurrence, and complains when the text is not there or not alone. */
export function swap(text: string, from: string, to: string): string {
  const at = text.indexOf(from)
  if (at < 0 || text.indexOf(from, at + 1) >= 0) throw new Error(`test data: "${from}" must occur once`)
  return text.slice(0, at) + to + text.slice(at + from.length)
}
export const indent = (text: string, by: string) => text.replace(/^(?=.)/gm, by)
export const crlf = (text: string) => text.replace(/\n/g, '\r\n')

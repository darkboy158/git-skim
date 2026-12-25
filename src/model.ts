import type { Entry } from './diff.ts'
import type { Outline } from './units.ts'
import type { Token } from './lex/token.ts'
import type { language } from './lex/index.ts'

/** In the order of the commits that --split makes. */
export const STEPS = ['rename', 'generated', 'format', 'move', 'replace', 'eyes'] as const
export type Label = typeof STEPS[number]
export const stepOf = (l: Label) => STEPS.indexOf(l)

/**
 * A run of changed lines with one label. Old and new ranges are half open and counted from 0; either may be empty.
 * All pieces of a file, in order, together with the unchanged lines between them, give the new file exactly.
 */
export interface Piece {
  o0: number; o1: number; n0: number; n1: number
  label: Label
  why: string
  /** the commit of --split in which the old lines go away, when that is not the commit of the label */
  gone?: Label
  /** text that stands here between two commits of --split: the old text of an edited line in a moved block */
  between?: { from: Label; lines: string[] }
  /** for a move: where the text came from or went to */
  other?: string
  /** blank lines only, in a language where they mean nothing */
  blank?: boolean
  /** pieces with the same number are one run of code, cut by lines that are equal by chance */
  segment?: number
}

export interface FileChange extends Entry {
  lang: ReturnType<typeof language>
  oldLines: string[]; newLines: string[] // binary strings with their line ends
  oldTokens: Token[] | null; newTokens: Token[] | null
  oldOutline: Outline | null; newOutline: Outline | null
  /** set when the file is judged as a whole and its lines are not split up */
  whole: { label: Label; why: string } | null
  /** where the new path belongs, for a renamed file */
  nameLabel: Label | null
  pieces: Piece[]
  /** number of changed lines, as git counts them */
  lines: number
  /** things about the file itself that a reader must see (mode, name, no lines at all) */
  facts: string[]
  kind?: string
}

// Small pieces of code with the awkward corners of each language. Written for these tests.
export const JS = [
`import a, { b as c } from './x.js'
export const LIMIT = 10, NAMES = ['a', "b"]
let i = 0
i
++i
const f = (x) => x + 1
const g = async (x, y,) => { await x; return y }
function h(a = 1, { b, c } = {}, ...rest) {
  if (a) return
  else { throw new Error('no') }
  return a
    ? b
    : c
}
`,
`class Box extends Base {
  static count = 0
  get
  x
  size() { return this.a
    .b
    ?.c }
  static { Box.count++ }
  async *items() { yield* this.list }
  #secret = 1
  ['computed'] = 2
}
label: for (const k of list) { if (k) continue label; else break }
do i++; while (i < 5)
const r = /a  b\\/[/ ]/gi, q = a / b / c
const t = \`x  \${ a  + \`in \${b}  ner\` }  y\`
const o = { a, b, 'c d': 1, e() { return 2 }, get f() { return 3 } }
var s = 'it\\'s', u = "say \\"hi\\""
`,
`const a = b
(function () { return 1 })()
const v = x
[1, 2].forEach(n => n)
let z = a - -b, y = a-- - b, w = a + +b
if (a)
  b()
else
  c()
switch (a) { case 1: b(); break; default: c() }
try { a() } catch { b() } finally { c() }
for (let i = 0, n = 5; i < n; i++) { a(i) }
const fn = function named() { return }
return_: { break return_ }
`]
export const TSX = [
`import type { A } from './a'
type Point = { x: number; y?: string }
type U =
  | 'a'
  | 'b'
interface Shape<T extends object = {}> { readonly name: string; area(): number; [key: string]: unknown }
enum Color { Red, Green = 'g', }
export abstract class S<T> implements Shape { private x!: number; constructor(public a: string, b?: T) { super() } abstract go(): void }
const n = value as unknown as number
const m = maybe!.b!.c
function over(a: string): string
function over(a: number): number
function over(a: any) { return a }
declare module 'm' { export const q: number }
`,
`export function View({ items, title }: Props) {
  const total = items.length < 3 ? 1 : 2
  return (
    <section className="a  b" title={title} {...rest}>
      <h1>Hello,   {title} and
        welcome</h1>
      {items.map((it) => (
        <Item key={it.id} name='x' render={() => <b>no  </b>}>
          {it.name} {' '} text
        </Item>
      ))}
      <></>
      <input disabled />
    </section>
  )
}
const Small = () => <p>a <i>b</i> c</p>
`]
export const PY = [
`import os
from a.b import (c, d as e,)

X = 1
def f(a, b=2, *args, **kw):
    """Doc
      string"""
    if a and \\
       b:
        return {'a': 1, "b": [1, 2, ], }
    elif not a: return (a,)
    else:
        x = a[1:2, ]
        y = f"{a!r:>{b}}  {x}"
    return x if y else lambda z: z


class K(Base):
    y: int = 3

    @property
    def g(self): return self.y

async def h():
    async with a as b, c as d:
        await b
    for i in range(3):
        pass
    try:
        z = 'it\\'s' "two" r'\\d  '
    except (A, B) as e: raise
    finally:
        print((yield), end='')
`]
export const GO = [
`package main

import (
	"fmt"
	x "os"
)

const (
	A = iota
	B
)

type T struct {
	Name string \`json:"name"\`
	N    int
}

func (t *T) Go(a, b int) (n int, err error) {
	if a := b; a > 1 {
		return a &^ b, nil
	} else {
		n++
	}
	for i := range []int{1, 2, 3} {
		switch {
		case i == 1:
			fallthrough
		default:
			fmt.Println(T{Name: "a  b", N: i}, 'x', <-c)
		}
	}
	return
}
`]
export const JAVA = [
`package a.b;
import java.util.*;
/** Doc. */
@Deprecated
public class A<T extends B> implements C {
  private final Map<String, List<Integer>> m = new HashMap<>();
  int x = 1, y[] = {1, 2, };
  String t = """
      a  "b"
      """;
  char q = '"';
  public <R> R go(int... a) throws E { for (int i = 0; i < 3; i++) { x >>>= 1; } return a -> b::c; }
}
`]
export const CSS = [
`@import url("a.css");
:root { --gap:  4px  2px; }
/* note */
a:hover > .b, a :hover , .c.d {
  color: red;
  background: url(img/a  b.png) no-repeat;
  margin: calc(1px + 2px) -1px;
  content: "a  b";
}
@media (min-width: 10px) and (max-width:20px) { .x { top:0 } }
`]
export const JSON_ = [`{ "a": [1, -2.5e3, true, null], "b  c": { "d": "\\"  x" } }
`]

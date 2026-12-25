# Sources

The facts that git-skim depends on, and where they come from. Read on 25 December 2026.

## Git

| Fact | Source |
| --- | --- |
| `core.hooksPath`, `core.fsmonitor`, `core.pager`, `diff.external`, `diff.<driver>.textconv` and `diff.<driver>.command` name programs that git starts | [git-config](https://git-scm.com/docs/git-config) |
| `clean`, `smudge` and `process` filters are chosen by `.gitattributes`; `-diff` hides a file in a diff; `linguist-generated` folds it on GitHub | [gitattributes](https://git-scm.com/docs/gitattributes), [GitHub: customizing how changed files appear](https://docs.github.com/en/repositories/working-with-files/managing-files/customizing-how-changed-files-appear-on-github) |
| The raw diff format, rename detection (`-M`) and unified diffs without context (`-U0`) | [git-diff-tree](https://git-scm.com/docs/git-diff-tree), [diff format](https://git-scm.com/docs/diff-format) |
| Object stores can be lent to another repository (`objects/info/alternates`) | [gitrepository-layout](https://git-scm.com/docs/gitrepository-layout) |
| File modes 100644, 100755, 120000 (symbolic link), 160000 (submodule) | [git-fast-import](https://git-scm.com/docs/git-fast-import) |
| Replace refs change what git shows for an object, unless `GIT_NO_REPLACE_OBJECTS` is set | [git-replace](https://git-scm.com/docs/git-replace) |
| `update-ref` with an old value of zeros only creates a ref, and never overwrites one | [git-update-ref](https://git-scm.com/docs/git-update-ref) |
| Repositories can use SHA-256 names | [hash function transition](https://git-scm.com/docs/hash-function-transition) |

## Languages

| Fact | Source |
| --- | --- |
| JavaScript adds semicolons at some line breaks; after `return`, `break`, `throw` and others a line break ends the statement | [ECMAScript, 12.10 Automatic Semicolon Insertion](https://tc39.es/ecma262/multipage/ecmascript-language-lexical-grammar.html#sec-automatic-semicolon-insertion) |
| JSX removes blanks at the beginning and end of a line, and keeps those inside a line | [React, JSX in depth](https://legacy.reactjs.org/docs/jsx-in-depth.html#string-literals-1) |
| Python: indentation makes INDENT and DEDENT tokens; inside brackets line breaks and indentation do not count | [Python reference, 2.1.6 and 2.1.8](https://docs.python.org/3/reference/lexical_analysis.html#indentation) |
| Go adds a semicolon after a line that ends with a name, a literal, `return`, `)`, `]`, `}` and a few others | [Go specification, Semicolons](https://go.dev/ref/spec#Semicolons) |
| Java reads `\uXXXX` before anything else; the indentation of a text block is part of its value | [Java specification, 3.3 and 3.10.6](https://docs.oracle.com/javase/specs/jls/se21/html/jls-3.html) |
| JSON: blanks around the six structural characters have no meaning | [RFC 8259, section 2](https://www.rfc-editor.org/rfc/rfc8259#section-2) |
| CSS: how blanks and comments become tokens; in `calc()` the blanks around `+` and `-` are required | [CSS Syntax 3, section 4](https://www.w3.org/TR/css-syntax-3/#tokenization), [CSS Values 3, calc syntax](https://www.w3.org/TR/css-values-3/#calc-syntax) |
| Comments that act on the line beside them | [ESLint](https://eslint.org/docs/latest/use/configure/rules#disabling-rules), [Python typing](https://typing.python.org/en/latest/spec/directives.html#type-ignore-comments), [Go build constraints](https://pkg.go.dev/cmd/go#hdr-Build_constraints) |

## Lock files and generated files

| Fact | Source |
| --- | --- |
| npm: `resolved`, `integrity`, `link`, `inBundle`, `hasInstallScript` | [package-lock.json](https://docs.npmjs.com/cli/v11/configuring-npm/package-lock-json) |
| Yarn 1: the header and the order of the fields | [yarn, stringify.js](https://github.com/yarnpkg/yarn/blob/master/src/lockfile/stringify.js) |
| pnpm: the layout, and the kinds of `resolution` | [lockfile 9.0](https://github.com/pnpm/spec/blob/master/lockfile/9.0.md), [@pnpm/lockfile.types](https://unpkg.com/@pnpm/lockfile.types/lib/index.d.ts) |
| Cargo writes `Cargo.lock`, people should not edit it | [The Cargo Book](https://doc.rust-lang.org/cargo/guide/cargo-toml-vs-cargo-lock.html) |
| `go.sum`: three fields, `h1:` is SHA-256 | [Go modules reference](https://go.dev/ref/mod#go-sum-files) |
| Poetry and uv write their lock files themselves | [Poetry](https://python-poetry.org/docs/basic-usage/), [uv](https://docs.astral.sh/uv/concepts/projects/layout/#the-lockfile) |
| Go: `// Code generated ... DO NOT EDIT.` must stand before the first code | [go command, generate](https://pkg.go.dev/cmd/go#hdr-Generate_Go_files_by_processing_source) |
| Meta's `@generated SignedSource<<...>>` holds an MD5 of the file; the two test values in `test/edges.test.ts` come from its tests | [relay, signedsource](https://github.com/facebook/relay/tree/main/compiler/crates/signedsource/src) |

The lock file readers were also tried on real files from eleven public projects (see the README).

## Characters

| Fact | Source |
| --- | --- |
| Direction marks and look-alike letters can hide code from a reader (CVE-2021-42574, CVE-2021-42694) | [Trojan Source](https://trojansource.codes/) |
| Letters that look alike, invisible characters | [Unicode confusables](https://www.unicode.org/Public/security/latest/confusables.txt), [UTS #39](https://www.unicode.org/reports/tr39/) |

git-skim uses a short list of look-alike letters, not the full table of Unicode.

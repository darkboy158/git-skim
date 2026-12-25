# git-skim

**Shows which lines of a big commit you have to read, and which are only moved, renamed, reformatted or generated.**

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/skim-dark.png">
  <img src="docs/skim-light.png" alt="Output of git skim: 1,612 lines changed, 25 need your eyes. Below it are the groups of mechanical changes, and a list of the places to read. One of them is a single changed character inside a block that moved to another file.">
</picture>

<sub>Real output. The shop is made up: `node tools/demo.mjs shop` creates it.</sub>

Try it in any repository. It needs Node 20 and git, and it only reads:

```
npx github:darkboy158/git-skim
```

Coding agents write large commits. Most of the lines are often mechanical, and the few that matter hide between them.
git-skim sorts the lines by fixed rules. No AI model, no network, no account.

## What it shows

The first line is the summary. Then come the groups:

| Group | A line is in it only when |
| --- | --- |
| **renamed files** | the text is the same, and the new name does not change the job of the file (a test, `index.js`, another file type) |
| **generated, lock and vendored** | the file has a known name or a "do not edit" mark. This is **not checked line by line** |
| **formatting only** | the file has the same tokens before and after, in JavaScript, TypeScript, JSX, Python, Go, Java, JSON or CSS |
| **moved** | whole definitions moved without a change, and every name in them means the same at the new place |
| **one name replaced everywhere** | a function, class or constant got a new name, the old one is gone, and each place meant the same thing |
| **need your eyes** | everything else |

When git-skim is not sure, the line goes to "need your eyes". These always go there:

- a changed character inside a moved or reformatted block. It is shown with a mark below it
- in a lock file: a new download host, a changed or missing checksum, an npm package that now runs a script, a lock file that
  changed without its manifest
- invisible characters, characters that turn the text direction, letters that only look like Latin ones
- file modes, symbolic links, submodules, binary files, `.gitattributes`
- a file marked as generated whose source did not change, or whose checksum is wrong

**Skimmed does not mean safe.** It means that a fixed rule could name the kind of change.

## How to use it

```
npm install -g github:darkboy158/git-skim
```

Then git knows the command `git skim`:

```
git skim                  this branch against the main branch, or the last commit
git skim <commit>         one commit
git skim <branch>         a branch against the main branch
git skim main..topic      a range
git skim --all            every place, not only the first 25
git skim --json           for scripts
git skim --fail-over 400  exit code 1 when more than 400 lines need eyes, for CI
git skim -h               all options (git keeps --help for itself)
```

### Split the commit

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/split-dark.png">
  <img src="docs/split-light.png" alt="Output of git skim --split: a new branch with six commits, five mechanical ones and one to read. The original tree and the rebuilt tree have the same hash.">
</picture>

`git skim --split` writes the same change as a new branch: the mechanical commits first, the real change last.
Reviewers can then read one commit and glance at the others.

- It compares the final tree with the original and prints both hashes. If they differ, it makes no branch.
- Your branch, your index and your files are not touched. To undo it, delete the branch.
- **Commits in the middle may not build.** Only the last one is the state that you wrote.
- The new commits are not signed. A merge commit cannot be split.

## What it cannot do

- **Commits written by hand gain little.** They hold few mechanical lines. In the first commit of this repository 2,925
  of 3,464 lines need eyes (`git skim 60a6ef3`). It helps with large refactorings, code formatters, renames and updates.
- It does not know whether a program still builds. If a file or a function moved and another file still uses the old
  place, your compiler or your tests will tell you, not git-skim.
- Generated files and lock files are recognised by name and mark. git-skim looks for the few signs above, not for more.
  A bad package with a correct checksum looks normal to it.
- Formatting in other languages (Rust, C, Ruby, shell, YAML, Markdown and so on) always needs your eyes.
- Replaced names are only proven for top-level names in JavaScript, TypeScript and Python, and only when at least three lines
  changed that way. A smaller rename needs your eyes.
- It reads commits. Work that is not committed is not looked at.
- The rules are tested, but they are not a formal proof. A mistake is possible. Please report a hidden edit as a bug.

## How it was tested

The worst fault of such a tool is a real edit in a mechanical group, so most tests try to cause that.
The results are from 25 December 2026, on Windows 11 with Node 24.18 and git 2.55. macOS, Linux and older versions of Node
were not tried yet. The tests need Node 22.18 or later.

**Two held-out sets**, written before the rules they test were finished, and not changed since:

- Set 1, first run: 45 of 45 changes with a trap had every line that matters shown to the reader. Of 20 harmless changes 16 were
  skimmed as planned, 4 were shown without need. Those 4 led to repairs, now it is 20 of 20.
- Set 2, written before those repairs, first run: 27 of 27 with a trap, and 11 of 12 harmless ones. The twelfth case reports two
  hidden lines, but there the case is wrong: its rule also matches a line that only moved to the right. The case stays as it is.

| Test | Result | Command |
| --- | --- | --- |
| held-out sets, today | 72 of 72 traps shown, 31 of 32 harmless ones skimmed | `node tools/heldout.mjs` |
| working set, used while writing the rules | 113 changes, 1,173 lines, every label right | `node --test test/known.test.ts` |
| one edit in a file that is also indented again or renamed, 7 languages | 175 of 175 edits shown | `node --test test/hidden.test.ts` |
| random edits, moves and renames in small programs | 2,400 changes, 26,200 lines, 8,054 of them skimmed; the skimmed part never changed the program | `SEED=1 CASES=300 node --test test/states.test.ts`, seeds 1 to 4 |
| random blanks and line breaks in real code | 28,620 new layouts of 3,796 files called "the same code", 0 wrong. See below | `node tools/real.mjs <folder>` |
| lock files of 11 public projects | 1,052 bad lines planted (other host, other checksum, no checksum), all flagged; 8 lines of 77,772 flagged in the real updates | `node tools/locks.mjs` |
| `--split` | 92 branches with 210 commits, every final tree identical; HEAD, index and files unchanged | `node --test test/split.test.ts` |
| git-skim broken on purpose, 9 ways | the tests noticed each one | `node tools/sabotage.mjs` |
| 51,072 changed lines in 172 files | `git skim` 2.0 to 3.4 s, `--split` 3.6 to 5.5 s, up to 257 MB (five runs, Ryzen 9 5900X) | `node tools/measure.mjs` |

The real code was the JavaScript and Python in npm 11.16, the standard library of Python 3.13, and the `node_modules` of this
repository (`SEED=22`, 40, 20 and 60 tries for each file). "The same code" was judged by others: esbuild, the TypeScript compiler,
Python and `JSON.parse`. Go was not installed, so the Go rules, and the Java rules, were only tested against my own cases.

**The 0 is the result after repairs.** Earlier runs on the same files found 8 kinds of wrong answer, most of them a comma in
a place where the language does not allow it. The real lock files found more, for example that a changed checksum in
`pnpm-lock.yaml` was not noticed. My own cases had missed all of these. Expect that other real code will find more.

## Safety

A repository can tell git to run programs: hooks, diff drivers, filters, a file system monitor, a pager. git-skim reads
your commits through an empty private repository in the temp folder, where those settings do not exist.
`test/harden.test.ts` sets such traps. Ordinary git steps into them, git-skim does not.
Text from the repository cannot send control codes to your terminal.

## Other tools

Parts of this exist, and they do more than git-skim in their own field:

- [sem](https://github.com/Ataraxy-Labs/sem) compares functions and classes in many languages, and finds moves and renames.
- [difftastic](https://github.com/Wilfred/difftastic) shows a diff by syntax. [delta](https://github.com/dandavison/delta) makes git's diff pleasant to read.
- `git diff --color-moved` marks moved lines, and `git diff -w` hides spaces.
- [hc](https://github.com/deligoez/hc) and [carve-it](https://github.com/gipcompany/skills) split a commit by a plan that an AI agent writes.

On 25 December 2026 I found no tool that sorts a finished commit by fixed rules and also splits it with a checked, identical result.

## Work on it

```
npm install
npm run check      types
npm test           about 12 minutes
npm run bundle     writes dist/git-skim.js, which is committed
```

The facts about git, the languages and the lock files are listed with links in [docs/SOURCES.md](docs/SOURCES.md).

Designed by Haji Gadirov, built with Claude Code. [MIT licence](LICENSE).

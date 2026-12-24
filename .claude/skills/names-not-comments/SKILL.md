---
name: names-not-comments
description: How to name a function and where a comment's thought goes, in a repository whose code has no comments. Use it when you write, rename, review or sweep TypeScript here, or are about to write or delete a comment.
---
# Names, not comments

## In short

- A name is right when a reader of the call alone, with no file open, knows what happened and to what:
  `openWorkspaceForRun`, not `opened`; `cutTextToSummaryLength`, not `clip`.
- Search the repository for a name before you give it: one meaning has one name. Two functions with one
  body are one function: keep the one both may import, in a change of its own, then rename.
- Use the word `docs/glossary.md` gives a thing, and no other word for it.
- Never delete a comment before you know its kind. A reason why the code is not simpler becomes a test
  named after the reason and a `// why:` line naming that test. A promise of a port becomes a case of its
  suite. A design decision becomes one sentence of `docs/architecture.md`. Only a comment that repeats
  the code is simply deleted.
- A name that reaches outside the code stays when code is renamed: the type of an event or a command, a
  park reason, a field of the API or of the project file, a command or a flag.

## How to think about it

In this repository a reader learns what the code does from names, types and tests. Most readers are
agents, who read a slice of the code and believe it. A name is read at every call and checked by the
compiler when it changes. A comment is read only in its file, checked by nothing, and goes on saying what
was true last month. A reason that matters is safer in a test, which fails the day someone forgets it.

### What may still be a comment

Only a line that a program reads:

- `// unobservable: <kind>: <reason>` right above a line that no test can see go wrong, with a kind of
  `quiet`, `encoding`, `duration`, `order` or `fence`. The mutation gate reads it.
- `// expect: <rule>` in a fixture of a lint rule.
- `// ruleid: <rule>` and `// ok: <rule>` in a file of `.github/semgrep`, which the test of the pattern
  scanner reads.
- The first line of a script that names its interpreter.
- `// why: <one sentence>; held by "<the name of a test>"` right above code that is not written the simpler
  way for a reason the code cannot show. Right above a named constant it may end
  `; measured in docs/measurements.md#<anchor>` instead.

Do not hide a comment in a string, in a name or in a test title to get around the check.

### Naming a function

1. **Say the action and its object.** A verb, then what it acts on. A yes-or-no answer starts with `is`,
   `has` or `can`. A function that only gives a value back may be named for the value:
   `newestCheckRunOfEachName`.
2. **Whole words.** The only short forms are `id`, `url`, `api`, `http`, `json`, `sql`, and a unit at the
   end of a constant (`_MS`, `_CHARS`, `_TOKENS`).
3. **One meaning, one name, in the whole repository.**
4. **No word that says nothing**: `handle`, `process`, `do`, `run`, `get`, `set`, `check`, `data`, `info`,
   `item`, `value`, `result`, `util`, `helper`, `manager` never carry the meaning alone.
5. **At most six words.** A name that needs more is telling you the function does two things.

From this code, before and after:

| Before | After | What the short name hid |
| --- | --- | --- |
| `clip(text)` | `cutTextToSummaryLength(text)` | to which length, and that there are other cuts |
| `latest(runs)` | `newestCheckRunOfEachName(runs)` | newest of what, and that names are grouped |
| `failureOf(feedback)` | `describeFailureForParkedStream(feedback)` | that it writes a sentence, and where it is shown |
| `anew(progress)` | `restartStepWithFullAllowance(progress)` | what starts again, and that its tries are given back |

The same holds for constants, types and parameters. A parameter named `at`, `of`, `it` or `the` is a
missing noun. A constant names the role of its value, not the value: `TROUBLE_SUBJECT_OF_THE_DISK`, not
`THE_DISK = "the disk"`. A string of syntax, such as `"\n"`, `"/"` or `".."`, is written where it is used.

### Removing a comment

The first three kinds lose nothing. The last three hold something the code does not, and it moves first.

1. **It repeats the code.** Delete it.
2. **It names a step inside a function.** Extract the step into a function with that name.
3. **It explains a value.** Put the meaning and the unit in the name of the constant: `POLL_MS` with "how
   often GitHub is asked" becomes `GITHUB_CHECKS_POLL_INTERVAL_MS`.
4. **It says why the code is not simpler.** Find the test that fails when the code is made the simpler way.
   If there is none, write it, name it after the reason, and see it fail against the simpler code. Then
   one `// why:` line says the reason and names the test. The workspace adapter puts a stream on a new
   trunk without `git rebase`, because a rebase goes on working after the boros that started it died:
   `// why: a git rebase goes on working after the boros that started it died; held by "leaves the branch where it was when boros dies in the middle"`.
   A reason that was measured points at the heading of `docs/measurements.md` instead; a guess gets no
   line at all, since beside a number it reads as a measurement.
5. **It states what a port promises.** That is a case of the contract suite of the port, in
   `@boros/application/testing`, where the adapter and the fake both have to pass it.
6. **It records a design decision.** One sentence in `docs/architecture.md`, on a line of its own. A
   decision that is hard to reverse already has a record in `docs/adr`.

A `// why:` line is one line. Wanting many in one file is the design asking for a function whose name says
the constraint.

### Splitting a function

Split when a part has a name of its own: a step you could describe without describing the rest. The limit of
lines is a sign to look, not the goal. Three functions that pass six values among them are worse than the
one they came from; cut a level higher instead.

### Renaming safely

- One package at a time, in the order of `tools/verify/src/checks/swept.ts`; enrol the package in the change
  that sweeps it. `pnpm sweep` does the mechanical part (`docs/design/sweep.md`).
- Rename with the language service, never with search and replace, which also changes strings and documents.
- Behaviour does not change, and no test changes but for the names it imports.
- A renamed function is a changed line, and the mutation gate tries it: a wrong change that no test notices
  was a gap before the rename, so write the test.

### When you review

A finding: a name you had to open the function to understand; a second function with a name already taken;
a deleted comment of kind 4, 5 or 6 whose test, case or sentence you cannot find; a `// why:` line whose
test still passes with the code made the simpler way.

### Where this comes from

The deletion of comments in favour of names and tests is this repository's rule (`docs/design/sweep.md`).
The table of before and after is from the sweep's own renames. "Prefer a name that cannot be misread" and
"one owner for each decision" follow pstack's `minimize-reader-load`.

## What the checks hold

They hold every line a change adds, in every package, and every line of a package that
`tools/verify/src/checks/swept.ts` lists as swept.

- A comment that is none of the four kinds: `boros/no-comment`.
- A comment that turns a check off: `boros/no-suppression`.
- A `// why:` line of the wrong form, place or kind of code: `boros/why-line-form`, `boros/why-line-place`,
  `boros/why-line-constant`.
- A `// why:` line that names no test that exists: `boros/why-line-test`.
- A `// why:` line whose anchor `docs/measurements.md` does not have: `boros/why-line-measurement`.
- A function named by one word that is not a glossary term: `boros/function-name-one-word`.
- A word that says nothing carrying the name: `boros/function-name-says-nothing`.
- A short form in a name: `boros/function-name-short-form`.
- A name of more than six words: `boros/function-name-length`.
- A name declared elsewhere too: `boros/function-name-taken`.
- Two bodies word for word: `boros/function-body-taken`.
- A parameter that is a missing noun: `boros/parameter-name`.
- A function too long: `boros/function-size` on added lines, `noExcessiveLinesPerFunction` in a swept package.
- The swept list and the blocks of `biome.json` disagree: `boros/swept-list`, `boros/function-size-list`,
  `boros/function-size-mark`.
- An `// unobservable:` line with no kind: `boros/unobservable-kind`.
- Words of another language: `boros/one-language`.

Not held by any program: whether a name can be misread, synonyms of glossary words, and whether a `// why:`
test fails with the simpler code. The reviewer reads those.

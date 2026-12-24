---
name: names-not-comments
description: The rule of this repository that code carries no comments and that every function has a name that cannot be misread, and how to apply it. Use it whenever you write, rename, review or refactor TypeScript here, whenever you are about to write or delete a comment, whenever a function grows long or its name is short, vague or shared with another function, and whenever someone asks to clean up, clarify, simplify or sweep a package, even if they do not mention comments or names.
---

# Names, not comments

In this repository a reader learns what the code does from names, types and tests, and from nothing
else. There are no comments. That is a rule the linter holds, package by package, so writing a
comment in a package that was swept fails `pnpm rules`. In a package not yet swept it holds, with the
rules of names, of reasons and of the size of a function, for every line that a change adds or changes.

The reason is that most of the readers are agents. An agent reads a slice of the code in each
session and believes what it reads. A name is read every time the function is called and is
checked by the compiler when it changes. A comment is read only by whoever opens that file, is
checked by nothing, and goes on saying what was true last month. A reason that matters is safer in
a test, which fails the day someone forgets it.

## What may still be a comment

Only a line that a program reads:

- `// unobservable: <kind>: <reason>` right above a line that no test can see go wrong, with a kind
  of `quiet`, `encoding`, `duration`, `order` or `fence`. The mutation gate reads it, and a reviewer
  reads every one.
- `// expect: <rule>` in a fixture of a lint rule.
- The first line of a script that names its interpreter.
- `// why: <one sentence>; held by "<the name of a test>"` right above code that is not written the
  simpler way for a reason the code cannot show. The check looks for a test with exactly that name
  and refuses the line when there is none, and a reviewer reads every one. Right above a named
  constant it may end `; measured in docs/measurements.md#<anchor>` instead. See "Removing a
  comment", kind 4.

Anything else is refused. Do not hide a comment in a string, in a name or in a test title to get
around the check: if the thought is worth keeping, the sections below say where it lives.

## Naming a function

A name is right when someone who reads only the call, with no file open, knows what happened and
to what. Prefer a longer name that cannot be misread to a short one that can.

1. **Say the action and its object.** Start with a verb for what it does, and name what it does it
   to: `openWorkspaceForRun`, not `opened`. A yes-or-no answer starts with `is`, `has` or `can`:
   `isStreamOpen`. A function that only gives a value back may be named for the value:
   `newestCheckRunOfEachName`. A function named by one word is refused, but for a term of the glossary.
2. **Whole words.** The only short forms are `id`, `url`, `api`, `http`, `json`, `sql`, and a unit
   at the end of a constant (`_MS`, `_CHARS`, `_TOKENS`).
3. **One meaning, one name, in the whole repository.** Two functions share a name only when they do
   the same thing. Before you name one, search for the name.
4. **No word that says nothing.** `handle`, `process`, `do`, `run`, `get`, `set`, `check`, `data`,
   `info`, `item`, `value`, `result`, `util`, `helper` and `manager` never stand alone or carry the
   meaning: `checkTrunkIsAncestorOf` says what is checked, `check` does not.
5. **At most six words.** A name that needs more is telling you the function does more than one
   thing. Split it, then name the parts.
6. **The words of the glossary.** `docs/glossary.md` has at most fifteen terms. Use its word for a
   thing and no other word for the same thing.

From this code, before and after:

| Before | After | What the short name hid |
| --- | --- | --- |
| `clip(text)` | `cutTextToSummaryLength(text)` | to which length, and that there are other cuts |
| `latest(runs)` | `newestCheckRunOfEachName(runs)` | newest of what, and that names are grouped |
| `opened(app, project, stream, continues)` | `openWorkspaceForRun(...)` | that it opens something, and for what |
| `failureOf(feedback)` | `describeFailureForParkedStream(feedback)` | that it writes a sentence, and where it is shown |
| `anew(progress)` | `restartStepWithFullAllowance(progress)` | what starts again, and that its tries are given back |

The same holds for constants, types and parameters. A parameter named `at`, `of`, `it` or `the`
is a missing noun.

## Removing a comment

Never delete a comment before you know which of these it is. The first three lose nothing. The
last three hold something the code does not, and that thing is moved first.

1. **It repeats the code.** Delete it.
2. **It names a step inside a function.** Extract the step into a function with that name.
3. **It explains a value.** Put the meaning and the unit in the name of the constant:
   `POLL_MS` with "how often GitHub is asked" becomes `GITHUB_CHECKS_POLL_INTERVAL_MS`.
4. **It says why the code is not simpler.** This is the kind that protects the project: why the
   steps come in this order, why the obvious way was not taken, what broke before. Find the test
   that fails when the code is made the simpler way. If there is none, write it, name it after the
   reason, and see it fail against the simpler code. Then replace the comment by one `// why:`
   line that says the reason in a sentence and names that test. The test is what protects the
   code; the line is what stops the next reader from taking the simpler way, watching the test
   fail, and "mending" the test.
5. **It states what a port promises.** That is a case of the contract suite of the port
   (`describeWorkStore`, `describeWorkspaces` and the others in `@boros/application/testing`). If
   the case is missing, add it there, where the adapter and the fake both have to pass it.
6. **It records a design decision.** One sentence in `docs/architecture.md`, where the part is
   described. Write it on a line of its own, as a sentence, an item or a paragraph of its own, never
   as a clause in the middle of a list item that another change may be editing: the map says why at
   its head. A decision that is hard to reverse already has a record in `docs/adr`.

An example of kind 4. The workspace adapter puts the commits of a stream on a new trunk without
`git rebase`, and a long comment says why: a `git rebase` keeps working in the folder after the
process that started it has died, and then meets what the next process does. A test kills the
process in the middle and shows the branch where it was meant to be, so the long comment becomes:

```ts
// why: a git rebase goes on working after the boros that started it died; held by "leaves the branch where it was when boros dies in the middle"
```

Had the test not existed, the comment could not have been shortened, and deleting it would have
left the next reader free to "simplify" the code back into the defect.

The reason for the value of a named constant is sometimes a measurement, which no test can hold.
Right above that constant, and nowhere else, the line points instead at the heading of
`docs/measurements.md` where the number is written, by the anchor GitHub makes from the heading:

```ts
// why: a cap of eight took 3.8 more rounds on average; measured in docs/measurements.md#the-cap-of-rounds
const MAX_ROUNDS_OF_REVIEW = 12;
```

A reason that a test can hold still names the test, and a guess gets no reason line: delete it.

A `// why:` line is one line. It is not a place for what the code does, for history, or for a
reason that a name could carry. If you find yourself wanting many of them in one file, the design
is asking for a function whose name says the constraint.

## Splitting a function

Split when a part has a name of its own: a step you could describe without describing the rest.
The linter holds a limit of lines per function; treat it as a sign to look, not as the goal. Three
functions that only make sense read together, passing six values among them, are worse than the
one they came from. When a function cannot be split well, it is usually doing two jobs at the
level above, and that is where to cut.

## Renaming safely

- One package at a time, in the order of `tools/verify/src/checks/swept.ts`, which lists the
  packages the rule is held for. Enrol the package in the same change that sweeps it: its block there
  says `swept: true`, and its block of `biome.json` holds `noExcessiveLinesPerFunction` at a level other
  than `off`.
- Rename with the language service (the editor's rename, or `ts-morph`), never with search and
  replace: a text match also changes strings, documents and names that only look the same.
- Merge before you rename. Two functions with the same parameters and the same body are one function:
  keep the one that both may import and delete the other, in a change of its own, and only then rename
  what is left. A sweep merges none.
- Behaviour does not change. No test changes except for the names it imports. If a rename makes a
  test fail, the rename is wrong.
- A renamed function is a changed line, and the mutation gate tries every changed line. A wrong
  change that no test notices was a gap before the rename: write the test, do not mark the line.
- Names that reach outside the code stay as they are unless the change says otherwise: the types of
  events and commands in the log, the fields of the API and of the project file, the commands of
  the command line.

## When you review

A name you had to open the function to understand is a finding, and so is a comment, a second
function with a name already taken, a deleted comment of kind 4, 5 or 6 whose test, contract case
or sentence you cannot find, and a `// why:` line whose test would still pass with the code made
the simpler way.

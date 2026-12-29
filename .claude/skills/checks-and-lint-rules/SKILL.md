---
name: checks-and-lint-rules
description: How to turn a rule into a program here - a Biome rule, a GritQL plugin in lint-rules, a check in tools/verify - or change the mutation gate. Use it when you touch one of them, or a mistake was found twice.
---
# Checks and lint rules

## In short

- Take the first home that can hold the rule: a type or the compiler; a rule Biome already has (the keys
  of `node_modules/@biomejs/biome/configuration_schema.json`); a plugin in `lint-rules/` for a pattern
  in one file; a check in the folder of its subject in `tools/verify/src/` when it needs comments, names
  across files, documents or a `package.json`; a test named after the reason.
- A Biome rule is set to `"error"`. GritQL sees the syntax of one file only: no type, no import's target, no
  comment. Write nodes by Biome's names, not by those of Grit's own reference.
- A message is `boros/<name>: <what is wrong>. <one way out>`, and the way out is one every other rule
  allows: never a comment, a suppression or a cast.
- A check is a pure function to `Finding[]`; reading the repository happens in `tools/verify/src/cli.ts`.
  Its test holds the refused case with `where` and `fix` written out, the nearest allowed case, the value on
  a limit and one past it, and a check that reads no file is a finding, not a pass.
- See it fail on a real past mistake before you trust it.
- Then delete the sentence it replaces from `AGENTS.md`.

## How to think about it

A sentence in a guide is a request; a check is a rule. "If you are about to write the same instruction a
second time, turn it into a check" is the line of `AGENTS.md` this text serves.

### Turning on a rule of Biome

Read the rule's own message first: if it tells the writer to add a comment or a suppression, it cannot be
used here as it is, as with `noEmptyBlockStatements`, which `boros/no-swallowed-failure` replaced. A rule of
a domain (the rules about tests, those of `types` and `project`) is not turned on by the preset: name it.
Naming a dependency in a `package.json` may turn a domain on for that package, so a change to a
`package.json` is a change to the linter. The two rules about tests are named one by one because the whole
group would bring `noExportsInTest`, which refuses every contract suite (`lint-rules/README.md`).

### Writing a plugin

1. `lint-rules/<name>.grit`: a snippet in backticks or a node of Biome by its name (`TsAsExpression()`,
   `JsCatchClause()`), narrowed with `where`, `<:`, `within`, `contains`, `not`.
2. Add it to `plugins` in `biome.json`, with `includes` there to hold it for part of the repository. A rule
   that the code cannot pass yet is listed only in `lint-rules/fixture-config/biome.json`, as
   `boros/no-fixed-wait` is, and moved when the code passes.
3. Fixtures in `lint-rules/fixtures/anywhere/` (or `kernel/`, `application/`): `<name>.bad.ts` with
   `// expect: boros/<name>` on every line to report, and `<name>.good.ts` with the nearest code allowed. Put
   in the bad file the way around the rule you would try yourself.
4. A row in `lint-rules/README.md`. What the rule finds in the code that exists is fixed in the same change,
   or the rule holds fewer files and the change says which are left.

### Writing a check of tools/verify

A new check goes in the folder of what it reads, and its test in `tests` inside that folder:

- `folders`: where a file may be and what it may import;
- `names`: what a line of code may say, such as a name, a comment or the title of a test;
- `documents`: what a text may say, such as the glossary, a record or a skill;
- `repository`: a workflow, a dependency, the kept log, a count over the whole repository;
- `shared`: no new check, only what the checks of several folders use.

These four folders of checks never import from each other. "The folders of tools/verify" and "The folders of
tools/mutation" in `docs/architecture.md` have the maps. A new folder gets a row there and a place in
`tools/verify/src/folders/tool-folders.ts`.

To read TypeScript use `withTypeScriptParser`; to see comments use `scanTokensKeepingComments`, since a
regular expression over the text takes a string for a comment. A finding has `rule`, `where` (a path, with
`:line`), `problem` (what is, with the numbers: "The glossary has 16 terms. The limit is 15.") and `fix` (an
order). Wire it into `collectFindings` in `cli.ts`, and give that line a test that runs over a small made-up
repository; the mutation gate tries it too. A check runs on every change: no network, no program but
`git ls-files`, nothing that grows with the history.

### A rule with many offenders is held on a list that only shrinks

New code is held now; old code package by package, as `tools/verify/src/names/swept.ts` does for names and
comments, and `tools/verify/src/repository/unobservable-counts.ts` for excused lines. The test fails when a
listed path would pass without being listed.

### The mutation gate is a judge of every stream

`tools/mutation` decides whether work passes. A change that makes it try less passes every test of every
stream after it. A new kind of wrong change goes in its README, "Its limits", with a test that the kind is
made and one that a test of the package notices it. Its own tests cannot run in a sandbox.

### Where this comes from

The order of homes and "prove each check fails on a real past mistake": pstack's `correct`. The list that
only shrinks: the ratchet of a published `codebase-design` skill. What GritQL cannot see, and the names of
nodes: Biome's pages on plugins and on severity. A message that names the fix: record 0004 of this
repository. The corrections of the second reader of the analysis of lint and guards are taken in.

## What the checks hold

- A rule that reports a line it should not, misses one it should, or has no marked line:
  `tools/verify/src/tests/lint-rules.test.ts`.
- A message that does not start with its rule, or that advises a comment, a suppression or a cast:
  `tools/verify/src/tests/lint-messages.test.ts`.
- A plugin not in `biome.json` or not in the README: `boros/lint-rule-registered`.
- A check that read no file: `boros/check-matched-nothing`.
- A file of `tools/verify` or `tools/mutation` out of its folder, an import against the order of the folders, or
  a test out of its place there or in `tools/sweep`: `boros/tool-folder`.
- A line that turns a check off: `boros/no-suppression`.
- Every line of a check: `pnpm mutation`.

Not held by any program: that the message can be understood by someone who has not read this file, and that
the rule is worth having. Read the message once as that person.

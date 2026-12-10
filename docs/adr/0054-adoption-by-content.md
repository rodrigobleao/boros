# 0054. Prey adoption is recognised by content, not by a key in the file

- Status: accepted
- Date: 2026-12-08
- Supersedes in part: [0018](0018-boros-in-lowercase-and-prey.md) (the `boros-prey: <item>@<version>` key in adopted
  files) and [0019](0019-the-old-catalog-key-is-not-read.md) (that key marking an adopted file, and a `boros-catalog`
  file never counting as adopted); the rest of both stands

## Context

An adopted file carried `boros-prey: <item>@<version>` in its frontmatter: boros-specific text in a project's own
files, although projects must never depend on boros. HEART-48 removed the key; this records the rule that replaced it.

## Decision

Prey files carry no adoption metadata and are copied unchanged. A project file counts as adopted when it is
byte-identical to a file the prey ships now or shipped in any commit of its git history.

- The heart looks at every path the prey ever shipped, plus the project's `.claude/rules/` files and
  `.claude/skills/**/SKILL.md`, so a rule or skill moved within those is still found. Empty files identify nothing.
- An item's version is the one most of its files match, and the newest of those on a tie.
- A prey copy replaces an existing file without asking only if its content is what some version of that item shipped
  at that same path. Otherwise the project changed it, and ADRs [0013](0013-prey-copies-without-approval.md) and
  [0016](0016-prey-adoption-without-agents.md) apply.

## Consequences

Projects hold nothing about boros, and a new item version needs no metadata edit. Any edit to a file, including an
adaptation made while installing it, stops that file from matching: an item with no matching file shows as not
adopted, gets no evolve updates and no evidence from later merges.

Recognition depends on the prey's history. Rewriting it forgets old versions, and a prey without git history knows
only its current files. A file that still has an old key is just content: it counts as adopted only if the prey
shipped exactly those bytes.

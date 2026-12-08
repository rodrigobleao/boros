# 0011. Protected writes through the heart and per-project package caches

- Status: accepted; how card sessions reach the package caches is partly superseded by [0044](0044-container-per-card.md)
- Date: 2026-12-03

## Context

Two things a card may legitimately need are out of a fang's reach. Runtime sandboxes can deny writes to the project's `.claude/` procedures and hooks even inside the worktree, so a card that adopts a prey skill or writes a hook cannot finish; those files steer later sessions, so opening them to agents is not safe. Package managers keep their caches and stores outside the worktree, where executors cannot write, so dependency installs fail inside the sandbox.

## Decision

### 1. The heart writes protected files, after approval

Protected paths are `.claude/skills/**`, `.claude/agents/**`, `.claude/commands/**` and `.claude/hooks/**`.

- A fang that must write under them sends a `write_request`. The content is either a prey copy (`<item>@<version>`) or authored by the fang.
- The heart validates that every path is both inside the card's write scope and a protected path. `.claude/settings*.json` can never be written this way.
- The request is shown in the boros chat and in Approvals with a diff. A prey copy is labelled identical to `<item>@<version>`.
- Only after biometric approval does the heart write the files, commit them and resume the fang.

Update rule: a prey copy goes over an existing file only if that file is identical to the previously adopted prey version; a missing file is simply created. In any other case the card goes to `needs_decision` with the diff.

### 2. One package cache per project

- A `sandbox.cacheDirs` setting defines the caches, with defaults for pnpm, npm and yarn.
- Each project has its own cache under `~/.boros/stores/<project>/`, writable only by that project's executors.
- Every runtime adapter passes the cache locations to its sessions through environment variables.

### Rejected alternatives

- A prey field on cards: it would not cover fang-authored content, and the need may only show up during the work.
- Inferring protected writes from the card's title or scope: a guess is not an explicit request for specific content that can be validated and reviewed.
- Direct fang writes to protected paths: agents could change what steers later sessions before anyone approved it.
- An automatic 3-way merge of prey updates over local changes: the result is content that neither the project nor the prey wrote, so a divergence is a decision for the user.
- A writable global store: one project's executor could alter packages that other projects, or the user, later run.
- Installing outside the sandbox: package install scripts are untrusted code and would run without isolation.

## Consequences

- Every protected write waits for the user, including an unchanged prey copy, so such cards cannot finish unattended.
- The heart gains a write path into worktrees; its path validation is part of boros's safety boundary.
- A file the project has changed since adoption is never overwritten silently; updating it takes a decision.
- Projects do not share cached packages: more disk use, and each project's first install downloads again.
- Each runtime adapter, present and future, has to make the project's cache writable and set the environment variables.
- The `write_request` protocol, the `sandbox.cacheDirs` setting and the sandbox policy change are high-risk work (sandbox, settings schema).

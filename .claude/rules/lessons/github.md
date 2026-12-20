---
paths:
  - "apps/heart/src/github/**"
  - "apps/heart/src/reconcile/**"
  - "apps/heart/src/ci/**"
  - "apps/heart/src/core/backend.ts"
  - ".github/**"
---

# Lessons learned: github

Short rules learned while working on this area of the project. Keep each one specific and actionable; remove it
when it is no longer true.

- GitHub issue bodies are parsed by splitting on '## Description' and '## Acceptance criteria' (github/cards.ts): reject those headings in user-supplied descriptions (HEART-18)
- GitHubBackend keeps per-process state (board, index, scope check) keyed on the GitHub instance: tests must return the same fake GitHub from its factory on every call (HEART-46)
- GET /api/projects/:slug/cards uses Heart.boardCards (never waits on GitHub once listed); Heart.cards still awaits a due reconcile and is for the heart's own decisions (FIX-59)
- A new CardsBackend method needs apps/heart/src/reconcile/cached-backend.ts too: the runner writes through CachedBackend (HEART-32)
- A new optional CardsBackend method is not forwarded by CachedBackend (reconcile/cached-backend.ts): the runner gets `this.backend`, so forward it there or wire the dep from `d.backend` in heart.ts (FIX-94)
- The runner gets the heart's CachedBackend (reconcile/cached-backend.ts), which forwards each CardsBackend method by hand: a new backend method needs a pass-through there or it never reaches GitHub (HEART-29)
- A new CardsBackend method also needs forwarding in apps/heart/src/reconcile/cached-backend.ts: include it in the card's write scope (FIX-23)
- CachedBackend (reconcile/, rarely in a card's scope) forwards only the CardsBackend methods it implements: a new optional read-only backend method must be called on the raw backend (Heart's d.backend), not this.backend (FIX-97)
- In apps/heart/src/ci/health.ts, report() may answer "wait" only for a card blocking() holds: the runner's merge loop retries a "ci_wait" at once otherwise (FIX-97)
- A flaky-CI card's file list includes passed files from the log tail: reproduce with the listed files under load and fix only the ones that fail (FIX-127)
- boros's CI runs only on GitHub-hosted ubuntu-latest runners and workflows must never use the self-hosted label (docs/operations.md 'CI runners'); do not plan CI on the Mac (HEART-116)
- A real kill -9 test in apps/heart can fork a child with execArgv ['--import', 'tsx'] and a file-backed fake fetch shared by both processes (see src/github/outbox-child.ts); the child must not import vitest (HEART-95)
- CardsBackend.updateCard through CachedBackend merges over GitHub's card and updates the passed card object in place: use that object, not an earlier copy, after the call (FIX-177)
- CachedBackend's `checked` hook only sees finished CI states (never pending), so it cannot tell two red runs of one card apart without a time window or the commit sha (HEART-36)
- A test that commits through Git (keepWork, commitAll) must set user.name and user.email in its clone: CI has no global git identity, so it passes locally and fails there (FIX-194)
- Rattle must work offline: in heart/commands.ts reuse the cards rattle already read instead of calling boardCards again, which throws while a never-listed project's GitHub is unreachable (HEART-120)
- A new CardsBackend method needs backend.ts (interface, GitHubBackend, MemoryBackend) and reconcile/cached-backend.ts in the card's write scope (HEART-103)
- CachedBackend.updateCard (FIX-177) merges a stale card copy with GitHub's version, so a stale-status bug shows in the heart's cache rather than on the issue: assert on heart.cachedCard to reproduce it (HEART-136)
- replaceCards must pass CachedBackend.seen the cards exactly as GitHub listed them: seen() is the three-way merge base, and a normalised copy makes updateCard put back the old set-field values (e.g. dependsOn) (HEART-141)
- native.test.ts pins the board's field names and createField count: adding a field to BOARD_FIELDS (github/cards.ts) needs those assertions updated (HEART-149)
- GitHubBackend keeps its card index per GitHub client: a test factory `async () => fakeGitHub()` that builds a new client per call loses every card between calls; build the client once (test/contract/fake.ts fakeBackend) (HEART-154)
- Connectivity.githubDown() means GitHub answers board writes with server errors (FIX-171), not a lost connection: a change to how a lost connection holds cards must leave holdWhileGitHubFails alone, or native.test.ts's FIX-171 hold test fails (boros#695)
- CardsBackend has no way to read an issue's comments: to post a comment at most once across a restart in apps/heart, set a kv mark before backend.comment and clear it only when the call throws; the GitHub outbox (ADR 0067) replays a comment a killed heart left half-sent (boros#1277)
- The Reconciler (apps/heart/src/reconcile/reconciler.ts) calls replace (Heart.replaceCards) only when GitHub reports a change or on the hourly full listing: anything that measures board freshness must also hook the unchanged conditional check (boros#1374)
- apps/heart/src/ci/classify.ts: never identify GitHub's aggregate job by start time alone (a queued project job also starts after others end and may name no test); require that it ran no actions/checkout step too (boros#1421)
- InfraCause in apps/heart/src/ci/classify.ts is billing|no_runner|runner_lost|network|setup|not_started: test CiVerdict literals must use one of them or tsc fails while vitest passes (boros#1451)
- cardToIssue (github/cards.ts) rebuilds an issue's title on every card write and GitHubCards.cardIds (github/native.ts) indexes a card from its stored id: a change to how an old id is stored in the title or block needs both files and their tests in scope up front (boros#1595)
- native.ts imports a function named readIds from cards.ts: a GitHubCards field of the same name shadows nothing at compile time but confuses readers; pick another name (apps/heart/src/github/native.ts) (boros#1621)
- When docs/operations/ci-that-did-not-run.md describes an infrastructure cause, word it from the predicate in apps/heart/src/ci/classify.ts infraCause (`failed.every(...)` also holds for mixed setup and install steps and for no failed step), not from one example case such as 'setup passed, install failed' (boros#1670)

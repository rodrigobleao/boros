# Architecture

boros has three parts that run on your Mac, and a few GitHub repositories that hold everything worth keeping.

```
 phone / Mac browser (PWA)
        │  HTTPS via `tailscale serve`, passkey session, WebSocket for live updates
        ▼
 ┌──────────────────────────────── heart (Node daemon, launchd) ────────────────────────────────┐
 │ orchestration: sessions · runner · scheduler · merge   economy: Feast · quota   provisioning  │
 │      │              │         │                                                       │     │
 │      │        runtime adapters (Claude Agent SDK · Codex CLI · fake)                 Octokit │
 │      │              │  each session inside the OS sandbox built from one policy               │
 │   state.db (node:sqlite)   ~/.boros: worktrees, references, transcripts, mounts, logs          │
 └───────────────────────────────────────────────────────────────────────────────────────────────┘
        │ git / gh                                     │
        ▼                                              ▼
 project repositories (1..n per project)   boros-prey   boros-settings   boros (tool, brain)
```

## Repositories

| Repository | Holds | Written by |
| --- | --- | --- |
| `boros` | The tool: heart, UI, brain (boros's own rules), docs | You and boros (as the `boros` project) |
| `boros-prey` | Validated skills, guidelines, processes and recipes; stack detection rules; a Claude Code plugin marketplace for its skills | You and boros (as the `boros-prey` project, every card high risk) |
| `boros-settings` | `settings.yaml` (only your overrides), `projects.yaml` (registry), `changelog.jsonl` | The heart, auto-committed in batches |
| Project repositories | Code and the project's own knowledge, in standard files; one GitHub issue per card in the repository the card changes | Agents through the heart (branch, PR, squash merge) |

Nothing that matters lives only on the Mac. `~/.boros` is disposable machine state.

## Projects stay standard

boros never adds a boros-specific file to a project. Everything a project knows lives where any AI coding tool
looks for it:

| What | Where |
| --- | --- |
| Instructions for every agent | `AGENTS.md`, with `CLAUDE.md` importing it (`@AGENTS.md`) |
| Topic or path rules | `.claude/rules/<topic>.md` |
| Procedures | `.claude/skills/<name>/SKILL.md` |
| Decisions | `docs/adr/` (or the project's existing decision log) |
| Contracts | In the code that owns them (OpenAPI, schemas, shared types) |
| Lessons learned | `.claude/rules/lessons/<area>.md` (loaded for the area's `paths:`) and `general.md` (always), added by a periodic lessons PR (`LESSONS-N`, ADR 0085) |
| Card reports and handoffs | Comments on the card's GitHub issue |
| Related repositories | A section in each repository's `AGENTS.md` |

Sessions load these natively: the Claude Agent SDK runs with `settingSources: ["project"]` in the repository (or the
card's worktree), and Codex reads `AGENTS.md`. boros adds only its own rules (Constitution, protocol) and a short
card brief. A project's other repositories, reference checkouts and the prey are readable; only the worktree is
writable.

## The prey

The prey is its own repository, `boros-prey`, versioned and released on its own. boros is one consumer; a
person using plain Claude Code is another (its skills install as plugins from its marketplace, its guidelines are
plain files to copy).

- **Items:** **skills**, **guidelines**, **processes** and **recipes**. Each has an `item.yaml` (version, the stack
  tags it applies to, the interview question, install notes) and a `files/` payload laid out as it lands in a
  repository. Recipes and third-party skills point to a reference pinned by full commit SHA instead.
- **Taxonomy:** `stacks.yaml` defines the stack tags and how each is detected (files, npm dependencies, text in a
  manifest). boros reads it, so a new stack never needs a change in boros.
- **Adoption** is a card: the fang copies the payload into the project, merging with what exists. Adopted files
  carry no boros metadata: boros knows what was adopted by content, because a project file counts only when it is
  byte-identical to one the prey shipped, now or in its git history (`prey/history.ts`). A file the project edited
  or merged matches no version. `evolve` compares adopted versions with the prey and offers updates.
- **Validation**, in three layers:
  1. structure — the prey's own CI (`pnpm check`) validates every item and keeps the marketplace in sync;
  2. source — a recipe's commit must have green CI in its repository; the heart checks it on `fetch_reference`
     and on the Prey screen;
  3. use — every merged card is recorded with the items its repository had adopted (`prey_usage`), giving
     per-item evidence: projects, cards merged, first-pass rate. Heads see it in the interview.
- **Proposals:** `milk` and general lessons become cards in the `boros-prey` project; they are always high risk.
- **strike** ports an implementation: `fetch_reference` clones the source read-only at a commit into
  `~/.boros/references/` and reports its CI state, the head interviews only on divergences, and each card carries
  `references: [{github, sha, paths}]` so its fang reads the exact same code.

## The heart

The heart is one Node process (`apps/heart`), started by launchd at login and restarted if it exits. Agent sessions
run outside it, in the session supervisor (`apps/supervisor`, ADR 0058): a process the heart starts detached and talks
to over `supervisor.sock` in the state folder. It journals each session's output until the heart has stored it, so a
heart that restarts attaches to its sessions again and loses none of their output; if the supervisor itself dies, its
sessions are marked lost. Heads, the judge and rescue run there too: their inspector tools stay in the heart, which
answers the calls the supervisor relays to it (a call waiting during a restart is answered by the next heart). A
head's action tools (`boros_<action>`, ADR 0077) are relayed the same way: each call runs in the heart as a persisted
one-action batch, like a fenced `boros-action` block, and answers in the head's turn.

- **Server** (`server/app.ts`): REST for the UI, one WebSocket for live updates and event streams, static PWA. Binds to `127.0.0.1`;
  `tailscale serve` is the only way in from other devices. When the app reconnects it refetches everything it holds,
  and `GET /api/feast` answers with a snapshot that waits for no tick, so what a restart made untrue (the self-update
  line) goes at once.
- **Sessions** (`sessions/manager.ts`): starts an agent session on the AI the routing matrix picks (`routing/`), persists
  every message, masks secrets in transcripts, tracks cost and usage, stops loops (same tool call repeated), and
  lets the rest of the heart await each turn. With the supervisor, it attaches again after a restart (`reattach`) and
  marks sessions lost when the supervisor goes away. A project has several head chats (Boros Head, card chats, free chats;
  `sessions/chats.ts`, ADR 0027); head action results and pending actions are routed to the session that sent them.
  Every new session is admitted by one start limiter (`sessions/start-limiter.ts`, HEART-167): at most
  `sessions.startsPerMinute` starts in any minute and at most `sessions.maxConcurrent` sessions that are not fangs
  working at once (a chat counts only during its turns; fangs keep `scheduler.maxAgents`). A session past the limits
  exists at once, its messages wait, and its runtime starts when its turn comes: fangs, reviews and rescues first, then
  chats and interviews, then scope questions and research. A fail-over or a resume in place keeps its admission. So a
  quota reset or a restart releases queued work gradually; `inspect_scheduler` and the status file show the queue.
  When Ready cards wait and none runs, `GET /api/state` carries the reason per project (`idleReasons`, from
  `heart/idle-reason.ts`: offline, a self-update draining, the AI quota window used up, or the eat stopped) and the
  header shows it right of the logo (UI-49); the UI never recomputes it.
  The limiter also holds the spend-rate alarm's pause (HEART-168): the `spend-rate` detector
  (`detectors/spend-rate.ts`, read by `heart/spend-alarm.ts` from `llm_calls` joined to `sessions` and the stored
  quota readings) fires when sessions that are not fangs raise the session window more than `spend.alarm.windowPct`
  points within `spend.alarm.minutes`, or a role of theirs spends more than `spend.alarm.roleUsdPerHour` in an hour
  for each card under way (a lease row; FIX-255). It sends one `time_sensitive` heart.problem saying what it paused
  and the background spend per hour that holds (its incident's opening notification, ADR 0096: `time_sensitive`
  whatever `heart.problem` is set to, and not sent when the alarm fires again while that incident is open), pauses background sessions for `spend.alarm.coolMinutes` (unless
  `spend.alarm.keep`) and wakes the head with the facts. The pause (`StartPause.holds`) never holds what a card under
  way needs to finish (its reviews, verifications, rescues, judge answers), fangs or chats; it holds scope questions,
  research and sessions for no card or a card not under way. Spend still rising during the pause escalates it once:
  new card starts (a card's first fang) wait too.
  Each session's fixed prompt is measured at its start (HEART-179, `sessions/prompt-size.ts`): the approximate tokens
  of every part boros controls go to `session_prompts` and `session_prompt_parts`, never pruned, and the first
  `llm_calls` row's input tokens join them once the session's first call is recorded. The `prompt-growth` detector
  (`detectors/prompt-growth.ts`) reads them every ten minutes and raises one warning signal per role whose recent
  sessions average more than `detectors.promptGrowth.pct` over the days before. Its incident tells it (ADR 0096):
  one `passive` heart.problem when it opens, stored in the inbox and never pushed, and none when the role grows
  again while that incident is open.
- **Supervision** (`supervision/`, HEART-107, HEART-122, HEART-123): a heartbeat per agent attempt of fangs, chews,
  judges, rescues and interviews. `attempt.ts` hears the session's events and samples its agent's and tool's processes
  (`processes.ts`, a pid told apart from a reused one by its start time) and classifies the attempt into an **attempt
  state**: `working`, `running-tool`, `waiting-model`, `waiting-quota`, `waiting-network`, `waiting-user` or
  `stalled`. Progress is an agent event, a change of activity, a tool that used CPU or wrote output, or the end of a
  wait; waits never count toward a stall or the cap. `ladder.ts` decides on each sample: a stalled agent is nudged in
  its own session, then killed and resumed in place, then escalated. If the runtime refuses the resume, the session
  starts fresh under the same ID without its history and receives the message it was working on. A tool with no CPU
  and no output is killed with its process tree. An attempt at its cap is checkpointed and resumes with a wrap-up,
  and a second cap escalates.
  Each step is recorded in `supervision_steps` (`journal.ts`) before it is taken; `sessions.ts` drives each turn
  through the ladder for the SessionManager, and an escalation ends the turn for its caller (a fang's card is blocked
  as `stalled` or `attempt_cap`). `GET /api/projects/:slug/attempts` reports each card's attempt state
  (`supervision/cards.ts`: the stalled session first, then one at work, then one waiting) for the board and the card
  modal (HEART-124). Its settings are `supervision.stallMinutes`, `supervision.toolStallMinutes` and
  `supervision.attemptCapMinutes` (see [operations](operations/agent-supervision.md)).
- **Interviews** (`interviews/queue.ts`): `lick all`, a persistent queue of backlog interviews per project (ADR 0030).
  It keeps `interview.maxParallel` card chats open, opens the next when one ends (card promoted or cancelled, chat
  dropped) or waits for the user, holds while the session window is at `feast.stopAtUsage`, and survives restarts.
- **Runner** (`pipeline/runner.ts`, its methods by subject in `pipeline/runner/`): the life of one card — lease, worktree, fang, escalation, commit, write-scope
  check, project lessons kept for later, push, PR, chew review rounds, approval for an irreversible step, merge queue (rebase,
  wait for CI, squash merge), card report on the issue, general lessons to the prey. Before the PR and before every
  review round the branch is rebased onto the current default branch, its new migrations renumbered as at merge, and
  conflicts go to the card's own fang in its session (early integration, ADR 0062); a card started from a queued
  dependency's branch is integrated at its merge instead.
- **Lessons** (`project/lessons.ts`): card branches carry no lessons. The heart keeps each repository's project
  lessons in `state.db`, deduplicated. When 10 wait, or the oldest has waited a day, and the economy allows the
  project to start a card, it writes them on a branch of its own, as a `LESSONS-N` card, into the lesson files by
  area (`project/lesson-areas.ts`, ADR 0085): `.claude/rules/lessons/<area>.md`, whose `paths:` frontmatter makes
  Claude Code load it only for files under those paths, or the always-loaded `general.md`. The area rules are the
  `lessons` setting (per project: areas with `paths` and `words`, and `general` words); a branch still holding the
  old single `.claude/rules/lessons.md` has it moved into the area files and deleted. When the default branch moved
  meanwhile, the branch is written again on it rather than rebased. It merges after chew review and green CI, through
  the merge queue, without waiting for approval (it only appends lessons; ADR 0113). If it does not merge, the card is cancelled and the lessons wait
  at least a day for another; a lesson refused 3 times (by the review, or by cancelling the card) is dropped. After a
  merge, the lesson files that got `lessons.consolidateAfter` lines since their last consolidation, or hold more than
  `lessons.maxLines`, get one consolidation card together (`DOCS-N`, scoped to those files, ADR 0117), except a file
  an open consolidation card covers; a project gets at most `lessons.cardsPerDay` (1) consolidation cards and lessons
  pull requests a day, and no other card waits for them.
- **Economy** (`feast/economy.ts`): pure policy over reported quota — eat stop and resume, self-consumption, fair
  share of agent slots. It never starts an agent; the heart loop does.
- **Provisioning** (`provisioning/`): creating repositories (hatch), registering existing ones (coil), reference
  checkouts and prey proposals. Called only when a head asks.
- **Prey service** (`prey/`): what fits a project, what it adopted, and the evidence for each item.
- **Scheduler** (`scheduler/`): ready cards (dependencies done, contracts frozen), ordering (priority level
  critical → high → normal → low → rank, ranked before unranked and lower first → among critical cards a fix first →
  critical path → lowest version → oldest; ADR 0070, superseding ADR 0052's ordering; the express slot stays for
  critical fixes); while one of boros's SLOs is burned over its long window and still burning over its short one
  (`slo.shortWindowHours`, boros#1375, ADR 0097), the error budget policy puts the boros project's fix cards before
  all others and makes its feature cards yield to them (boros#1399, ADR 0099): a feature waits while a startable
  fix, perf or chore card takes the free slot, and with none, at most `slo.burnFeatureSlots` features run at once, so
  a burned budget never leaves boros idle (`inspect_scheduler` names the windows holding it and since when, and counts
  the features that yielded and ran), except a card a named bite started, which keeps a budget
  pass through its automatic retries (boros#1351) and counts against no limit, `scheduler/budget-policy.ts`, boros#1199);
  every hold (error budget, circuit breaker, red main, shared file, spec) declares its remedy, what ends it and when
  (`scheduler/waits.ts`, ADR 0101, boros#1424), and one whose remedy is not in flight degrades to one slot
  (`HeartScheduling.startDegraded`: one card it alone holds starts at a time; never the kill switch or a spec hold),
  `inspect_scheduler` listing each hold with its remedy and the day's idle minutes by hold cause, the queue in that order (`GET /api/projects/:slug/queue`, the next five in rattle), effective risk, and adaptive parallelism. Write scopes are optimistic (FIX-87,
  `scheduler/concurrency.ts`): overlaps in lockfiles, changelogs, boros's heart module registry
  (`heart/registry-modules.ts`, built in, HEART-176) and `scheduler.mergeablePaths` never block; any other
  shared file takes up to `scheduler.sharedFileConcurrency` cards (a Markdown file under `docs/` up to
  `scheduler.sharedDocsConcurrency`, boros#1426), and the conflict is resolved when the later card merges. Only cards
  that write count: a leased card in CI, in the merge or waiting for its review (its status, or its open phases in the
  event log, `card.phase_changed`) takes no place on a shared file. Migrations, `scheduler.exclusivePaths`, a code symbol two cards' plans both name and refactors still lock. A
  file a card moves, splits or deletes (its title, description or criteria say so, or its branch's diff shows it
  renamed or deleted, recorded by the runner) is that card's alone until it merges (HEART-169): other cards that write
  it wait for it, Ready ones too while it is Ready, whatever their place in the queue. A
  card that waited more than 2 rounds goes ahead of later cards on the same file; the conflict-share feedback
  (`scheduler/feedback.ts`) lowers the limit by one while conflict rework exceeds `scheduler.maxConflictShare` of the
  last 20 merges. `merge_outcomes` keeps every merge (HEART-163), with the files the card's rebases conflicted on and
  the runs and rebases it needed; the feedback reads only the last 20. Two write scopes overlap (`scheduler/scope.ts`) when they are in the same repository and some path
  could match both: segments are compared from the root, plain names must be equal and a name with `*` or `?` must
  be able to match the other (`apps/heart/vitest*.config.ts` never overlaps `apps/heart/src/git.ts`, FIX-150); a `**`
  or bare `*` segment, other glob syntax, or a scope that ends first (a folder) counts as an overlap. Two scopes that
  both lie in the exclusive paths (migrations, `scheduler.exclusivePaths`) still overlap when one's folder holds the
  other (`scopesMeet` in `scheduler/concurrency.ts`), since those files are ordered by folder. An aged card's
  reservation uses the same rule, so it holds only the files its globs can match, and only while the card could start
  once what it waits for is free (HEART-160): it is next for all its files and waits only for running cards. An aged
  card behind another one's reservation holds nothing, so smaller cards take its other files meanwhile.
  Write scopes follow the code (FIX-107, `scheduler/scope-refresh*.ts`) and stay narrow (HEART-114): a merge that
  splits a file into several in one folder adds `<dir>/**` to the scopes that held it, never the list of its
  successors, and the refresh narrows it at once to the successors the card's text names (its title, description or
  criteria, by path or file name). A card that names none keeps `<dir>/**` provisionally; when it starts, it is
  narrowed by rule when its text points at exactly one of the files (its file name, its own changelog fragment, an ADR
  it cites; `scheduler/scope-narrow-rule.ts`), or else by a model of the cheap `scope` routing role, which reads only
  the card and each file's first lines, with no tools, inspector or project checkout (FIX-234), or by the judge when
  that model gives no answer; its reason is posted, recorded as the card's decision and audited. A scope an earlier
  refresh expanded with every successor of a split file is narrowed the same way, once per card. The same path narrows contested folders (HEART-160, scope hygiene): a Ready
  card's folder glob (`dir/**`) over a folder that other Ready or running cards write is narrowed, in the refresh pass,
  to the tracked files its text names; the tick's pass over every card asks no model (FIX-234). The rule, then the
  `scope` model, narrow it only when the scheduler picks the card to start, at most `scheduler.scopeNarrowings`
  (default 2) models at a time, with as many waiting their turn; meanwhile the card is not startable, so it holds no
  reservation. Folders of migrations and of files a merge resolves (changelogs, lockfiles) stay whole, and each folder
  glob is narrowed once (kv `scope-contested:<project>/<card>`): a folder the model keeps is never asked about again.
  Each change goes in the undo log and the card's lease follows its scope. A Ready card holds at most
  `scheduler.scopeCap` scope entries (`scheduler/scope-cap.ts`), a folder glob counting as the files it matches on the default branch when the heart
  checks a card before it starts (a piece of a split counts its entries, as the replan checked them):
  `create_cards` and `promote_card` refuse a card above it, naming the cap and the count,
  and a Ready card above it that the scheduler would start is split first by a replan session
  (`pipeline/replan.ts`, `brain/protocols/replan.md`): the card's issue keeps the first piece, the next pieces are new
  cards chained by `dependsOn`, the last one produces what the card produced and the card's dependents depend on it,
  so the pieces start in order. The split runs while the card counts as running, so the eat goes on and the first piece starts right after it. A split that fails twice (the session's one retry) never lets the card start above the cap (FIX-1152): it stays Ready but held (`splitHeld`, kv `replan-failed:<project>/<card>`) until its write scope changes, and the head is told once. New pieces take `AREA-?` placeholders, the area of the card's old id or alias or else its type, and `CardIds.assign` never gives an id `card_ids` already holds; a piece names the n-th piece as `AREA-?n` (a bare `AREA-?` itself) anywhere, write scope included, and `withPieceIds` replaces it with that piece's id (FIX-258). `replanCard` is the only
  replan routine; other callers (the autopilot, nightly grooming) use the heart's `replan` hook, and a caller that may not do everything a replan does gives it limits (`maxPieces`, `moves`, `admit`, `keepParked`). A piece created before a later step failed keeps its undo entry. Each piece's sibling
  pieces and their write scopes are kept (kv `split-of:<project>/<card>`, FIX-222): a piece's fang brief lists them and
  says to leave their files alone, and files a piece's branch changed that a sibling owns (an earlier run did the whole
  card) are restored to the merge base's version and committed by the heart, which goes on instead of stopping
  `out_of_scope`. A split never gives a file to two pieces (boros#1299): an answer whose pieces both write a file is
  refused unless the piece that does not own it marks it `shared` with its owner (kept in the split record and named
  in its brief). A card whose branch already holds work (its recorded branch, read against the default branch) splits
  around it: the first piece, which keeps the branch, gets every file the branch changed, the later pieces lose them,
  and the split record keeps them (`kept`): that piece's brief says the work is kept and what each later piece adds,
  never to restore anything, and the heart never restores a kept file. A card without a branch splits as before.
  A run that deletes a file an earlier run added on the card's branch, when the card's text does not name it, stops
  `deleted_work` (one automatic retry) with the files put back on the branch, instead of going to review.
  A phase loop that repeats with no state change (boros#1425, `pipeline/runner/loop-guard.ts`): each merge round
  (merge and CI) and each review round (fix and review) starts from its card's commit, latest recorded CI run and last
  review result; a round that starts from the same state as the round before waits `pipeline.loopBackoff` first (no
  session or turn starts meanwhile), and once `pipeline.loopLimit` rounds ran with no change the card stops
  `no_progress_loop` (one automatic retry) naming the loop and its phases. A run's first round, a wait for a red main
  to turn green and a closed CI incident start the count again: only rounds of one run with nothing outside in between
  repeat. The loop is kept in kv `phase-loop:<project>/<card>`, where the board shows the loop, its phases and the
  next try time, or, once it blocked the card, the block cause.
  Implied write scope (FIX-229, `scheduler/implied-scope.ts`): the rules of `scheduler.impliedScope` name the files
  every card of a kind needs (a changelog fragment for `brain/`, the migrations registry, any free number for an ADR
  path, sibling tests, the wiring files of a new heart or runner module). The cap check can leave implied entries out
  (`explicitEntries`, passed to `scope-cap.ts` as `countable`). `create_cards`, `promote_card` and the replan apply the
  rules (`impliedScopeOf` in `heart/card-changes.ts`, boros#1103): each Ready card's write scope gets what its
  entries imply, the onlyNew rules reading the repository's tracked files, and a split piece gets only what the split
  card's scope covers (`withPieceImplied`; its own changelog fragment counts as the card's). None of them, nor the
  check before a card starts, counts an implied entry toward the cap. The wiring files are
  `scheduler.mergeablePaths`, so implied files make no card wait.
  Backlog cards are promoted by the scheduler itself (ADR 0073, `scheduler/promotion.ts`): each tick of an eating
  project promotes the backlog cards Ready cards depend on (transitively; cancelled or done ones never, a cycle is told
  once; a long-term one never, nor what lies behind it, ADR 0109) and, when the lowest milestone with open work has fewer than `scheduler.wavePromoteAt` open cards, the next
  milestone's near-term backlog, one wave at a time, in version order until none is left: the lowest milestone's own
  near-term backlog counts as a wave too, so the last milestone empties as well (ADR 0110). A near-term card without
  a write scope or criteria is pulled instead (`heart/backlog-pull.ts`, ADR 0110): its card chat opens in autonomous
  mode with a brief that checks it against main and the other cards (`close_card` with the commit, a duplicate merged
  and cancelled, stale fields refreshed) and plans it with `promote_card`; an open product or design decision goes
  through the interview, the judge answering for the user (`answerForUser`) and only an irreducible question waiting
  for them. Pulls are stored in kv (`backlog-pull.<project>`): a pull waiting for an answer, failed after
  `PULL_ATTEMPTS` tries or kept is parked (`parkedPulls`, passed to `planPromotions`), so it holds no wave and no
  card, and the digest lists it with the outcome of every pull; no pull opens while boros updates itself or the
  session window is at `feast.stopAtUsage` (`pullHeld`), at most `interview.maxParallel.autonomous` at a time, and a
  running one keeps the eat. Each runs through the head's `promote_card` (scope cap, risk,
  undo log) with a comment naming why. A backlog card above `scheduler.scopeCap` is first split by the replan session
  into chained pieces under the cap, in the background (FIX-225): its first piece is promoted, the others follow by `dependsOn`, and a
  failed split is told to the head once, never retried while the scope is the same. A long-term backlog card is never
  promoted or started by boros (ADR 0109): `planPromotions` drops it, `Economy.eligible` and `launch` refuse it, and
  triage skips it; only the user's `promote_card` or a move to the near-term lane makes it Ready. `promote_card` and an
  `update_card` taking a card out of the long-term lane run only when the user asked for them in the chat
  (`longTermRefusal` in `heart/actions.ts`, the `asked` of FIX-232): the heart's own promotion, an operator, an
  analysis proposal applied by itself and a head's automatic turn are refused. A plan is older than its awaits, so the
  stored card decides again right before each promotion and over-cap split (`stillDue`), in the replan before it
  creates pieces, in `launch` and after triage prepared a retry. A Ready card it holds (`longTermHolds`: directly or
  through any unfinished card) is told to the head once, listed once in the digest, and named with the card and its
  lane in a bite's answer and queued reason and in `inspect_scheduler`; it keeps no eat alive, is not open work of its
  wave (`wavePromotions`) and is no candidate for a breaker's half-open try (`readyCached`). A spec-backed card is never split (its pieces would read back with the whole spec phase's scope): the head is told once to split the phase in the spec.
- **Specs written by heads** (`pipeline/spec-docs.ts`, `specs/writer.ts`, ADR 0036): a head's `create_spec` holds
  one spec per repository. Each is rendered and checked with the spec reader first; any error refuses the whole
  action back to the chat, with the reader's errors, before anything is written. Each valid spec takes the next free
  `specs/<NNN>-<name>` number on the repository's default branch (past numbers of docs pull requests still open), is
  committed on its own branch and merged through a docs pull request recorded as a `SPEC-N` card: one review, green
  CI, the merge lock, no tap (ADR 0026); a failure blocks that card, whose retry continues on the same branch. One
  spec-backed card per phase is created at once, each naming its spec folder and phase; its `dependsOn` holds the
  phases the reader orders before it and the `SPEC-N` card, so no phase starts before its spec is merged. A feature,
  bug or decision interview closes with `create_spec`; a fang reads its spec folder and works only on its phase's
  tasks, never ticking `tasks.md` checkboxes.
- **Dependency references** (`heart/card-refs.ts`, `scheduler/dependencies.ts`, `resolveCardRef` in
  `packages/shared`, ADR 0035): `dependsOn` names a card by `#12`, `repo#12` or its old `AREA-N` id. The heart stores
  the card's own id when a head action writes it, reads a stored reference as the card it names when it caches the
  cards, and every scheduler dependency check (readiness, preflight, cycles, critical path, backlog promotion) resolves
  references the same way. The card a head action acts on (`retry_card`, `cancel_card`, `update_card`,
  `promote_card`, `reply_fang`, `reply_reviewer`) is resolved the same way before the action runs (HEART-152,
  HEART-156). An unknown reference, or
  a bare `#12` that two repositories of the project have, is rejected with the reason, which the head is told.
  The CLI and the server's card endpoints resolve the card they name the same way (`cardOf`/`cardRefId`, boros#891):
  `findCard`, `editCard` and `bite` take any reference, and the routes resolve one before calling a method that takes
  an id (card details and history, chat, model, decisions, interviews, `boros reply`); an unknown or ambiguous one
  answers an error with the reason, which `boros` prints. The event and usage reads keep the id as written (a card's
  events outlive it), and approvals are by id.
  `boros inspect [tool] [--key value …]` (boros#1180) runs the head inspector's read-only tools from the CLI through
  `POST /api/cli/inspect`: without a tool it prints every registered tool with its description as the heart returns
  them (nothing is hard-coded in the CLI), `--help` prints a tool's arguments from its zod input schema, and a long
  output ends with the exact command for its next page (`--cursor <c>`). An unknown tool or invalid arguments print
  the heart's 400 reason.
  A head's batch does not stall on one failure (FIX-242): `set_priority` changes the backlog or Ready cards it can and
  lists the skipped ones with their status; a `cancel_card` depends on a failed action only through its own card, not
  through a card its reason mentions; a batch that ends with a failed or not-run action gives the head one
  heart-initiated turn with the failures; and a head chat message refused for quota first moves to the next eligible AI
  of the head's routing chain (boros#1285, `SessionManager.send`: each AI once per turn, the chat's conversation as the
  new head's seed, the refused turn's tool calls told and an action it already ran refused if repeated). Only when no
  AI is left is it stored (kv `head-quota:<session>`, the global head's too) and sent again by the tick after the
  runtime that refused last resets, also after a restart (`HeartQuota.pauseHead`, `continuePausedHeads`). Only the head's
  answer to that message ends the pause: a turn of the heart's meanwhile never replaces it, a further message of the
  user waits with it, and a lick all interview that gave up gets no failure turn (`interview.actionRetries` bounds it).
- **Notifier** (`notifications/`): stores every event and pushes it by its level: `passive` never, `active` in the
  work and awake periods, `time_sensitive` in every period (ADR 0026). The push shows the phone view of the text
  (`notifications/format.ts` `phoneView`): times in the user's zone on a 24-hour clock, cards by their short title,
  no links, JSON, ids or setting names, and a body of at most two short lines. Each line is shown as written unless
  it holds such machine detail, and then only up to it, never with words missing from its middle; the stored
  notification keeps the producer's whole text for the detail screen.
- **Digest** (`digest/`): the undo log of head card actions, with each card's previous state, and each project's
  digest: an inbox of provisional decisions, actions to undo, what nightly grooming did, failures, parked cards and
  merges, sent once a day when there is something new, with its open and veto rates (ADR 0026). Only an irreversible
  step waits for the user (`scheduler/risk.ts` irreversibleKind, ADR 0113); every other card and action goes on
  without them, whatever its risk level, and the digest lists it: an action with its undo, a merged card with the
  risk it merged at (`risk high: merged without waiting for the user`, marked `(high risk)` in the text digest's
  Merged line; boros#1594).
- **Settings** (`settings/`): defaults from `brain/defaults.d/` (one file per section, ADR 0080) merged with your
  overrides; validated, with a change log; invariants such as "every role has an enabled runtime" and "shares sum to 100".
- **Heart loop** (`heart.ts`, its methods by subject in `heart/`): every few seconds — asks the economy what may
  run, picks ready cards with the scheduler and starts them; sends each project's digest when it is due.

`heart.ts` and `pipeline/runner.ts` only hold their class's state and wiring: each method lives in a mixin module of
its subject (`heart/scheduling.ts`, `pipeline/runner/scope.ts`…), so cards on different subjects get write scopes
that do not overlap and run at once. A heart module registers itself (`heart/registry.ts`, HEART-176): a new one
adds only its file and one import line in `heart/registry-modules.ts`, which the scheduler lets cards share, so cards
adding different modules never wait for each other. [module-map.md](module-map.md) lists every module and what moved
there (HEART-106).

### Event log

The heart is event-driven at its core (ADR 0072): what happens is appended to `events` in `state.db`, with a `seq`
that only grows, and features that react to it read the log instead of being called from the code they observe. The
current-state tables stay the source of truth: nothing is rebuilt by replaying.

- **Vocabulary** (`packages/shared/src/events.ts`): the closed list of kinds, actors and the data of each. Card events
  (created, status changed, merged, phase changed) and system events (heart start and stop, eat state, quota, connectivity, holds,
  board listings, commands, user messages and notifications by reference). No free text, personal data or tokens.
- **Board SLO** (boros#1374): each listing of a project's cards from GitHub, and each check that confirms nothing changed since the last one,
  appends a `board.listed` system event
  naming the project in its data (subject project `""`, so a project's Activity is not one line per reconcile).
  `slo/sources.ts` reads back each project's listings of the SLO window, plus the last one before it (the partial
  expression index `events_board_listed`, migration 0043, serves that lookup by project), and
  `slo/board-samples.ts` samples every minute of the window: a sample holds the project's last listing at that minute
  and is bad when it is older than `slo.board.maxStaleSeconds`. That threshold defaults to 180 s, three
  `github.reconcileSeconds` intervals (boros#1379): the heart lists a project every 60 s but only on its 5 s tick, so
  listings land about 60-65 s apart, and a 60 s threshold made about 8% of the minute samples bad, burning the 99%
  target with a healthy board; three intervals still catch a reconcile that stopped. No sample is taken before a project's first recorded
  listing nor while the user basked it (its `eat.changed` paused with reason `bask`: the heart does not list a basked
  project), and minutes GitHub was unreachable (`connectivity.changed`) are left out. Read from the log alone, the
  measure is the same after a restart.
- **Writer** (`events/log.ts`): `EventLog.append` is the only one. Inside a `Db.tx`, the event commits or rolls back
  with its change. Card events are kept with the card; system events are pruned by the janitor after the
  `disk.systemEventDays` setting (default 90, read at each prune, so a change applies without a restart), and first
  appended to the analysis archive (`~/.boros/archive`, HEART-162).
- **Named consumers** (`events/consumers.ts`): each reads in `seq` order from its own cursor in `event_consumers`, at
  least once, so handlers are idempotent; a failing one is retried and reported without holding the others. A new
  feature that reacts to events registers one on `heart.eventConsumers`, as `card-story` does (the card story, below), the problem watch
  (`heart.problem` notifications) and the incidents' consumers (`incident-notifications`, `heart-problem-issues`…).
- **Readers.** `GET /api/projects/:slug/events` and `GET /api/cards/:project/:id/events` page by `seq`
  (`?after=<seq>&limit=<1..500>`, answering `{events, next, more}`). The live socket's `events.subscribe`
  (`{project, after}`) sends a project's events past `after`, then each new one (`events/stream.ts`); a client that
  reconnects asks again with the last `next` it got. Neither moves a consumer's cursor. Events of a kind this release
  cannot read are left out.

### Card timeline

A card's timeline is derived when read, never stored (HEART-71): `timeline/read-model.ts` turns the card's
`card.status_changed` events into phases (In Progress and Review are `working`; Ready, Blocked, Needs decision and
Awaiting approval are `waiting`), groups them by attempt (the ones `attempts/history.ts` finds) and returns the
`CardTimeline` of `packages/shared/src/card-timeline.ts`, with per-card totals. A working phase takes its tokens (input,
output, cache read, cache write) and API-equivalent cost from `llm_calls`, summed per read for the card's fang and chew
sessions within the phase's interval (`timeline/tokens.ts`); any call of unknown cost makes the phase's cost null. A
card whose events do not cover its sessions (it ran before status changes were logged) gets best-effort phases from
those sessions and their calls, marked `backfilled` (`timeline/backfill.ts`).

`timeline/record.ts` (HEART-165) holds the recorder of a card's phases as `card.phase_changed` events: `CardPhases` opens
and closes a `started` and an `ended` event per stretch, for `fang` (an implementation turn), `review` (a chew
session), `fix` (the fang addressing review findings), `ci` (a wait for checks), `merge` and `quota` (a pause until the
runtime's quota resets). Each event carries the attempt (from `attempts/`), the session, its runtime and model. A wait
inside a phase (CI, quota) ends it and starts it again after (`pause`), so no stretch of time is two phases and waiting
never inflates working time, and `closeOpen` ends the phases a restart or a quota park left open. The card runner
calls it (`pipeline/runner/`): each fang turn, chew review, wait for CI, merge and quota pause is recorded through the
heart's event log, and a run's start ends the phases a stopped heart left open.

A card's interview (lick) is a `working` phase of status `backlog` per card-chat head session that spent tokens, with the
head's runtime, model and tokens summed from the ledger by session. `GET /api/cards/:project/:id/timeline` answers the
`CardTimeline` (404 naming the project or the card when unknown); the log is the only store, so an open phase survives a
restart and ends with the next recorded event.

### Card story

A card's whole story has one read model (ADR 0088): `GET /api/cards/:project/:id/story` answers the `CardStory` of
`packages/shared/src/card-story.ts` (404 naming the project or the card when unknown) with the attempts, phases, status
changes, stops with how each ended (`card_stops`), review findings in full (`review_findings`), the merge outcome
(`merge_outcomes`) and the follow-ups. The `card-story` consumer of the event log (`card-story/projection.ts`) rebuilds
a card's story at each of its events and keeps it in `kv`; its cursor in `event_consumers` carries it over a restart,
and `CardStories.rebuild` regenerates every story from the log.

A status change the card cache sees that boros did not make itself (a move on GitHub, a reconcile) appends its own
`card.status_changed` event (`recordStatusChange`), ending one status interval and starting the next at the same time.

Finished-card sessions (boros#1709, `heart/finished-card-sessions.ts`) are ended by a consumer of the same events: when a
card becomes Done or Cancelled, every open fang, chew, rescue, research and judge session of it ends, whichever path
made the change (chats are archived with their card, not ended). It ignores events from before it first ran on the
database (kv `finished-card-sessions.since`) and a late or replayed event for a card that has been reopened since. A
sweep at boot and on every tick interval ends the sessions of a card that finished while no consumer ran; a failure
of that sweep is told as a problem and the tick still runs.

Criteria reconciliation (#1277, `heart/criteria-reconcile.ts`) is a consumer of the same events: when a card becomes
Blocked and its acceptance criteria require tests in files outside its write scope, it adds only those exact paths to
the scope and records the scope before and after in a comment on the card and in the digest. It never retries a card
itself (ADR 0040): it corrects only a card whose stop has an automatic retry pending, and that retry returns the card
to Ready with its brief. A card whose stop has none (a cause without remedy, retries used up, a stop the run sent to
the digest, a card blocked by hand, whose older stop's retry already ran) is left unchanged and told once to the
head, as are a spec-backed card (its write scope comes from the spec phase, ADR 0036, so a scope added here would
vanish at the next read), two criteria asserting
opposite outcomes of the same behaviour (compared without their test locations) and a path that is protected
(Constitution, sandbox, settings schema, lessons, ADRs, the project's protected patterns, a path leaving the
repository). The decided correction is kept in `kv` until its last step, so a failed step or a restart continues it
(also after the card left Blocked) and a replayed event records nothing twice; the comment is marked as handed over
before it is sent, and from then on the GitHub outbox (ADR 0067) delivers it once.

Blocked-card triage (#1278, `heart/blocked-triage.ts`, ADR 0093) is another consumer of these events, so a blocked
card whose fix is on record does not wait for a human. It classifies each blocked occurrence by the stop that caused
it, read from the event itself (the card's last stop recorded at or before the event and not resumed before it),
never from the card's current status or its pending retry, which a due retry may have changed before the consumer
runs. One action follows, checked in this order:

- **escalate**, never act, when the stop needs an irreversible step (deleting data, credentials, publishing, read from
  its reason by `irreversibleStep`; #1296, #1525, ADR 0095). Only the stop's own words count: a `review_exhausted`
  stop is read by its header alone, since the rest quotes the open findings, and any other stop loses only the
  passages it attributes to a source (`the log says "…"`), so a command in backticks or quotes and a fang's own
  `Still open:` list still count. The operator's blocked-card diagnosis reads a stop the same way: it passes the
  stop's recorded cause to `irreversibleStep` (#1547). Whatever else the stop allows, triage drops its pending
  automatic retry (ADR 0040) and tells the human once per cause, with options to take the step themselves, narrow the
  card or cancel it (an earlier escalation for the bound does not count); a later such stop is **held**: its
  automatic retry is dropped and nothing else is done;
- **split** when the stop shows the card's scope is too wide for one run (`scopeTooWide`: an `attempt_cap` stop, or
  a reason that names the scope cap or asks for smaller cards), in place of any retry: the replan routine
  (HEART-114) rewrites the card as its first piece (`update_card`) and creates the others (`create_cards`), chained by
  `dependsOn`; the first piece keeps the card's id, branch and pull request and goes back to Ready with the split's
  brief. Once per card: a piece of a split that stops as too wide again, or a split that cannot be made, escalates;
- **retry** on the card's branch for `review_exhausted` (the causes in `RETRIED_CAUSES`), with
  an instruction that quotes the open review findings of its pull request (from the review ledger) and the criteria
  to check. At most 2 per card and cause and 4 per card. It is scheduled as the card's automatic retry (ADR 0040),
  the instruction added to its stop reason, after a backoff of 5 minutes tripled at each further retry of the card
  (at most an hour), so the tick's due retries start it with the same checks as any other;
- **escalate** once to the human (a comment, a `card.needs_decision` notification and a note for the head) naming the
  cause, the attempts and the options, when a bound is reached (no further automatic retry is taken for that cause) and the occurrence's stop is still the card's last;
  the card stays blocked and the escalation ladder (ADR 0069) stays its fallback;
- **defer** for everything else: a stop with an automatic retry (ADR 0040), a rescue round still to come (ADR 0053),
  a cause of the ladder (ADR 0069) or one triage does not retry (`ci_failed`, `out_of_scope`…, which keep their
  ADR 0040 plan), or a card blocked by hand.

Triage waits for the criteria reconciler's cursor to pass the event before it decides: an occurrence the reconciler
corrected (its correction kept in `kv` for that event) is its own, and triage records nothing for it; otherwise the
reconciler escalated or declined it, and triage acts. Every action keeps the card's branch and pull request (never
`from: "scratch"`). A retry, a split and an escalation write a digest note with their reason, in the transaction that marks
their row done; a defer writes none, its reason staying in its row. Each occurrence is one row of `blocked_triage`,
keyed by the event's `seq` and written before acting, whose step is marked as the action goes (a retry is scheduled,
and audited, in the same transaction that marks its row done, and only while the occurrence's stop is still the
card's last with nothing pending): a replayed event or a heart restarted between deciding and acting finishes that
row and never acts twice. Events from before triage first ran on a database are left to the ladder.

Between triage and the ladder's rewrite rung sits the operator's diagnosis (boros#1455, ADR 0103,
`operator/blocked-retry.ts`, wired by `heart/operator-loop.ts`: the tick's blocked-card pass reads each project's
cards through it before the ladder looks). A card
blocked for `review_exhausted` after its rescue round, or with no recorded cause (`unrecorded`, a stop boros could
not diagnose), with no automatic retry pending or being prepared, gets one operator session with `brain/runbooks/review-exhausted.md`.
It reads the stop reason, the review findings of its pull request, the CI log (what `inspect_ci` reads) and the diff,
all quoted as data, each up to 20,000 characters with a line saying what was cut, and answers with a
`boros-instruction` block (`change`, `keep`, `done`); the card is then retried on its branch with that instruction,
kept within `retry_card`'s 4,000 characters, and audited as `retry_card` (digest, undo). A stop that needs an
irreversible step is never diagnosed (ADR 0095), nor a card the heart runs itself; a card whose last stop triage has
not decided and acted on yet waits for it. The card, its stop and the operator's stops are read again before the
session, after it and after the retry is prepared: an instruction for a stop that is no longer the card's is dropped.
While the diagnosis waits (triage, the budget), the card is kept out of the ladder's pass; while the operator is off
or stopped, the ladder takes it as before. Once per card and situation (kv `operator.blocked-retry.<project>/<card>/<situation>`,
written before the session starts). A diagnosis that fails retries nothing, so the ladder's rewrite rung takes the
card after its grace; a card that blocks again for the same situation goes to the ladder too.

### Detector registry

What boros watches about itself runs through one registry (HEART-129, `apps/heart/src/detectors/`), called once per
tick (`HeartAutopilot.detect`, after the tick's starts). Each detector reads its input only, never a model or the
network: the clock, the event log's recent window (`EventWindow`: the first read seeks the window's start, later
reads take only what was appended since) and, for the heart's own checks, the tick's projects and cards.

- **Types** (`packages/shared/src/signals.ts`): a `Detector` has a `name` and `detect(input)`, which returns
  `Signal`s. A signal carries its dedup `key`, its `severity` (`info`, `warning`, `critical`), its `evidence` (event
  `seq`s and facts) and a `quiet(input)` check.
- **Registry** (`detectors/registry.ts`): a key detected again is the same open signal (its severity and evidence
  follow the latest reading), never a new one. A signal a tick no longer detects stays open until its quiet check
  holds, so a condition that flickers around its threshold is one signal. The heart logs each raised and cleared
  signal once; `heart.detectors.open()` lists the open ones. A detector that throws is reported and skipped.
- **Detectors**, in the order they run: `stalls` (the stall watch, which takes its ladder steps itself; it waits
  while offline or in the GitHub budget's reserve), `idle` (the 'nothing running' anomaly check), `breakers` (an open
  or half-open circuit breaker), then the system-level ones read from the event log, with thresholds in the
  `detectors` settings: `throughput` (cards started and none merged, a merge being a card's move to done), `bursts` (several cards of a project blocked at
  once), `shared-causes` (several cards blocked right after one release, outage, quota refusal or budget hold) and
  `flapping` (a card entering the same status again and again, or the connection changing often), and last
  `waiting-on-human` (HEART-155): a card blocked or in needs_decision, or an eating (or finished) project with Ready
  cards and nothing running, for longer than `detectors.waitingOnHuman.minutes` (15) with no automatic retry, quota
  pause or update pending. It reads the tick's cards, or the stored ones of a project that does not eat, and the
  heart's facts (`HeartWaitingOnHuman.waitFacts`: recorded stops, pending retries and quota wake-ups, the eat). Each
  case is claimed once in the kv table (`waiting-on-human.acted.<case>`), so neither later ticks nor a restart act on
  it again; the heart then wakes the project's head with the stop reason, the recovery plan and what it waits for,
  files a FIX card when the heart itself is the cause (a block with no recorded stop, a question no run waits for,
  Ready cards nothing explains), and records a digest note with what the head did (its audited actions since).
  The heart adds `idle-with-work` once, after building the registry (`HeartScheduling.watchIdleWithWork`,
  `DetectorRegistry.registerOnce`; boros#1424, ADR 0101): an eating project with free slots, quota available and Ready
  cards but no card started for `scheduler.idleAlertMinutes` (15) is noted once per idle stretch to its head and in
  one digest item naming each hold and how long it held, and its idle minutes accrue by hold cause per day (kv
  `idle-minutes:<project>`, shown in the digest and `inspect_scheduler`). It acts through the heart and raises no signal.
- **Battery hold** (boros#1555, `scheduler/power.ts` `PowerWatch`, wired by the `heart/power-watch.ts` module): the
  tick reads the power source first (the `power` port of `HeartDeps`: the daemon, `main.ts`, wires `systemPower()`,
  `pmset -g batt` at most every 30 s; a heart without the port, as in tests, watches no battery).
  On battery with cards running it sends one `machine.problem` notification per battery period (AC power ends the
  period). Under `scheduler.batteryMinPercent` (20; 0 never holds) the tick holds like an update (`batteryHold()`: no
  start, resume, bite or express; `startable` and `cardHold` name the battery level), keeps every eat as it is
  (`economy.finish` keeps an eating project's eat; no eat state ever changes), closes the runner's turn gate (shared
  with a self-update's drain through `TurnGateHolders`: neither opens the other's hold) so
  fangs start no new turn, and commits each running card's work (`wip(<card>): checkpoint on low battery`) once its
  turn under way ends. A card awaiting approval, a card without a worktree and a card whose worktree is broken are
  left as they are: none is committed, and the notifications' card count leaves them out. AC power, or a charge above
  the threshold, opens the gate and starts cards again without user action. A power source it cannot read holds
  nothing and logs one warning until it reads again.
- **Adding a detector:** write `detectors/<name>.ts` exporting a function that returns a `Detector` (its thresholds
  from a settings getter, so a change applies without a restart), with a test fed with recorded events that fires it
  and one that shows it stays quiet on healthy input (`detectors/events.test.ts` records them through the real event
  log). Register it in `heartDetectors` (`detectors/index.ts`) and widen `lookbackMinutes` if it reads further back.
  New thresholds go in the detectors section (`packages/shared/src/settings/detectors.ts`) with a default in
  `brain/defaults.d/detectors.yaml`, mirrored in `brain/defaults.yaml`. Its imports stay within what
  `detectors/tick.test.ts` allows.

### Incidents

One open problem is one incident (HEART-98, `apps/heart/src/incidents/`). After each detector pass the tick calls
`HeartIncidents.trackIncidents`, which hands the pass and the registry's open signals to `Incidents.follow`:

- A raised signal opens an incident (table `incidents`) with the signal's detector, dedup key, severity, summary and
  evidence. A partial unique index keeps at most one unresolved incident per detector and key: the problem occurring
  again after it went quiet, while the incident is not resolved, raises its `count` (and turns a `mitigated` incident
  back to `open`).
- An incident's quiet time starts when the registry clears its signal (its quiet check held); it is resolved only
  once that lasted `incidents.quietMinutes` (default 30). Seen again before that, the quiet time starts over. A
  resolved incident is final: the problem coming back later opens a new one.
- The registry's signals live in memory, incidents in the database. After a restart, a problem the new registry raises
  again without having gone quiet is the same occurrence (no count). An incident no registry of this process holds,
  and that was not quiet before the restart, is never taken as quiet: it waits for its detector to raise and clear it.
- States are `open`, `mitigating`, `mitigated` and `resolved` (`INCIDENT_STATES`); `Incidents.mark` moves one to
  `mitigating` or `mitigated`. Every state change is an `incident.changed` event, appended in the same transaction.
- The operator's verification (#1454, wired by #1479 in `heart/registry-modules.ts`) is the `operator-verify` consumer of
  `incident.changed`: a resolved incident closes its shadow record (proposal scored against the head commands in
  `undo_log`), a mitigated incident that opens again gets one more operator run, and a second failure asks the user once.
- `IncidentFollowUp` (HEART-158, `incidents/follow-up.ts`) keeps one GitHub issue per incident (`IncidentIssues`,
  `incidents/issues.ts`), titled `[<severity>] <title>`: a rise of the count gets at most one comment an hour, a state
  change a comment, and resolving closes the issue. When the incident needs a fix, `fixCard` writes the FIX card's
  block onto that same issue, so the problem never has a second issue; a fix card owns the issue from then on (it is
  not closed on resolve). Without GitHub, incidents have no issue and the FIX card is created as usual. The release
  lag and the heart's own problems use it (below); the rest of the heart's wiring comes with HEART-184.
- The heart's own problems are incidents (boros#1070, `reportProblem` in `heart/problems.ts`): each cause (its place
  and its message without paths and numbers, hashed by `problemKey`) is one incident of the `heart-problem` detector,
  raised and cleared in one pass, so a repeat raises its count and it resolves once the problem stayed away for
  `incidents.quietMinutes`. The same key files its FIX card once (kv `problem.filed.<key>`), on the incident's own
  issue (`problemIssues().fixCard`), so a burst of one problem is one incident, one issue and one card. Its opening
  (or reopening) is told by the producer's `Problem in <where>` alert, its `OWN_ALERTS` entry. Every cause in one
  place has that title, so the consumer takes a stored alert as the incident's only when its body is of the same cause
  (`sameAlertCause`, the cause FIX-224 holds a repeat by): another cause's alert in the same place tells nothing of
  it. FIX-224 holds that alert back when the same cause was told within the hour; the consumer then tells the change
  itself, unless it is an opening and that earlier alert was stored after the last incident of the same problem ended
  (`heldFor`), when the alert already told it. A repeat tells nothing (it still feeds the burst watch, ADR 0076, and the issue's hourly
  comment); its later changes are the `incident-notifications` consumer's, and the consumer `heart-problem-issues`
  comments them on the issue once it is the FIX card. A problem joined to an open
  card of the same problem, or with no source file of the repository the heart runs from, keeps no issue.
- Notifications follow the incident (HEART-183, ADR 0096): the consumer `incident-notifications` of the event log,
  registered when the heart is built (before a tick, an operator or the culprit service can change an incident),
  sends one `heart.problem` notification per `incident.changed` event, whoever made the change. A repeat records no
  event, so it sends nothing; a severity that rises records a change from the state to itself (the incident got
  worse). Only a critical incident pushes (`incidentLevel`, `time_sensitive`); any other is stored as `passive`, never
  pushed. The one exception is the resolution (ADR 0116): it is pushed when a push about that incident reached a
  device since it opened (`pushedToUser`: a stored notification of the incident routed to push, without the kv
  record `push.undelivered:<id>` that `Notifier.emit` keeps for a push no device received; `emit` drops it after 30 days and marks
  the notification as not pushed), whatever severity it ended
  with, and is `passive` otherwise. The notification's id comes from the event's `seq` (`Notifier.emit`'s `key`), so
  an event delivered again is never stored or pushed twice. The consumer reads every retained event but tells only the changes made since it
  first ran on the database (kv `incident-notifications.since`). A producer that alerts on its own keeps that alert as
  the change's one notification (`OWN_ALERTS`: the breaker's `breaker.opened`, the release lag's Needs you alert,
  the `heart.problem` of an idle anomaly or a waiting case the heart caused, a heart problem's, the spend alarm's): for a problem
  raised (opened, worse, open again) the consumer looks that alert up among the stored notifications, within two
  minutes of the change (a heart problem's also by its cause, and for an opening as far back as FIX-224's hour,
  above), and sends its own only when there is none (the producer held it back, or never sent it).
  The spend alarm's alert goes out through `tellOpening`, so it is not sent while its incident is open. The culprit
  of a broken release keeps its one passive `card.handoff` for the whole incident (`TOLD_ELSEWHERE`, ADR 0082).
- A non-critical incident, which never pushes, is also told in its project's digest (boros#1237): the consumer
  `incident-digest` (`heart/digest.ts`) keeps one note per incident (ref `incident:<id>`) with its severity, state,
  summary and count, updated by each later change and brought back to the inbox if the user acknowledged it. A
  critical incident was pushed already and stays out (`incidentInDigest` in `notifications/route.ts`). It passes over
  the same changes as the notifications: those before `incident-notifications.since` and `TOLD_ELSEWHERE` incidents. A circuit breaker's incident
  adds none either (`NOTED_ELSEWHERE`): the breaker notes each of its states in the digest itself.
- A resolved incident may need a postmortem (boros#1238, `incidents/postmortem.ts`): it does when it was critical at
  any time, lost data (evidence fact `lostData: true`), lasted over an hour from its opening until it went quiet, or
  the user found it before boros did (evidence fact `foundBy: "user"`). An incident's row keeps only its latest
  severity and evidence, so `Incidents.follow` carries these three on from reading to reading (`keepPostmortemFacts`;
  having been critical is the evidence fact `wasCritical: true`): a breaker that was open and resolves half-open, as
  a warning, still was critical. The consumer `incident-postmortems` (`heart/incidents.ts`) then writes a blameless
  postmortem request for its project's head into the database, once per incident: the kv mark
  `incident.postmortem.<id>` and the pending request `incident.postmortem-pending.<id>` are written in one
  transaction, so a failed write stores neither and the event's next delivery asks again. The request survives a
  restart until the project's current head takes it at its next turn (`takePostmortemRequests`, called by
  `headFacts`), which keeps it in the head's chat and removes it in one transaction. It runs only for resolutions made
  after it first ran on the database (kv `incident-postmortems.since`).

### boros's own agents

Agents boros runs for itself, apart from a card's fang (the operator, nightly grooming, analysis sessions, the learning
loop, the watchdog's repair agent), share one shape (ADR 0087): a **runbook** in `brain/runbooks/`, a **trigger**
(incident, schedule or user), a **budget** (a settings section with `enabled` and caps per period and per run), a
**routing role**, **actions as tools** that run in the same turn (ADR 0077), **audit** (audited actions, undo, the
run's events) and **gating** (reversible acts run at once; shadow mode before a new agent acts; what ADR 0026 gates
stays gated). The ADR maps HEART-130, HEART-33, HEART-83, HEART-132 and HEART-92 onto it.

The operator (HEART-130, `apps/heart/src/operator/`) is the first of them inside the heart, on a loop (ADR 0103): an
incident's opening wakes it (`operator-wake`, a consumer of the event log) unless its type's remedy is code; it
diagnoses, mitigates, fixes and verifies through the head's action tools, and its mitigation is verified by the
detector's quiet check (`operator/verify.ts`). Shadow mode (`operator/shadow.ts`: a type's tool calls recorded as a
proposal until it is promoted) is built and scored, but the running operator's tools are not wrapped by it yet, so an
enabled operator acts at once. Its budget (`operator/budget.ts`, settings `feast.operator`) charges each turn, as it
is sent, and its tokens: past `turnsPerHour` turns in the last hour or `tokensPerDay` tokens in the last 24 hours, the
wake-up queues the incident in kv, and every tick (`Operator.drain`) wakes the operator for the most severe waiting
one once there is room (a new incident queues behind a waiting one as severe, by its current severity, that could
take the room); once a quota window of a runtime its turn may run on (the pick or a usable fallback; session or weekly) reaches
`quotaGuard`, only critical
(flow-stopping) incidents wake it. The kill switch, an open breaker and `incidents.operator.enabled: false` stop it.

Nightly grooming's actions pass a guard (`apps/heart/src/loops/grooming-guard.ts`, ADR 0104): the head batch runner
refuses any action of a session marked as grooming other than `create_cards`, `update_card` and `cancel_card` before
it runs or waits for the user, and `executeNow` judges those three: Ready and backlog cards no run holds, held in
`editing` while the action runs; no priority change; no lane change of a long-term backlog card (ADR 0109: the tick
would promote it as near-term); an `update_card` that takes acceptance criteria or write scope
from a card runs the HEART-114 replan instead, limited for grooming (`ReplanLimits`: at most the new cards the cap
leaves, backlog pieces stay in the backlog, only Ready and backlog dependents move); cancels only of duplicates
(`duplicate of <ID>`); at most `loops.dailyCardCap` new cards per project per day, each counted on the day it is
created. There is no card-created event to consume, so the count is a kv record written ahead of the creations and
settled against the board after a restart (`settleGroomingLeftovers`). A refused action fails with its reason and is
recorded as a note in the project's digest ([settings](operations/settings.md#nightly-groomings-guard)).

The grooming session itself is an operator runbook (`apps/heart/src/loops/grooming.ts`, HEART-33): the first tick
inside the sleep period (the notification schedule) starts, for each registered project not groomed that night, one
session marked as grooming (`Heart.startGrooming`: no chat, the `planning` row, the head's card tools) whose
instructions are `brain/protocols/backlog-review.md` and the shared checklist `brain/analyses/backlog.md`. The night is
written to kv (`grooming.night:<project>`) before the session starts, so a restart never grooms twice; a project the
kill switch covers or whose breaker is open gets no session and a digest note saying why. It follows the operator's
budget (no room: a later tick of the night tries again; each turn is charged). The tick starts grooming after the
digest's step and holds the digests while a run is in progress (at most two hours), so the run finishes before the
project's digest is sent.

The next digest has a Grooming section (boros#1190). The heart runs each action of a grooming session inside a
grooming context (`actAsGrooming`), and its undo log (`GroomingUndoLog`) marks every `create_cards`, `update_card` and
`cancel_card` entry recorded there as grooming's, by session (kv `grooming.action:<project>:<entry>`), whatever path
recorded it: the action itself, a split's replan, or a restart's recovery. Those entries still open are listed with
their undo; grooming's notes (refused actions, a night with no session and why, a run that did not finish) move there
from the Notes, and the section ends with the ranked critical path of the project's Ready cards
(`apps/heart/src/loops/critical-path.ts`: the scheduler's `orderReady` over `Heart.schedulingInput`'s error budget and
merge queue, with what each card unblocks and why it cannot start yet). A digest where grooming left nothing open has
no section. The kill switch and an open breaker are checked before the operator's budget, and while the heart is
offline, so a covered project's night always gets its note.

### Analysis sessions

An analysis session (HEART-83, ADR 0087) is a planning-role agent that reads boros's own data read-only and answers one
question with a report of findings, each with its evidence and proposals. It runs in a chat of its own, started from the
operator, the API (`POST /api/projects/:slug/analyses`), the CLI or the **Analyze** control of a project's chat, which
shows what the last analysis of the chosen type measurably cost (`GET /api/projects/:slug/analyses/:type/last`) before
it starts, never an estimate, and keeps Start disabled until that is read. The backlog review has project routes too:
`POST /api/projects/:slug/reviews` starts one and `GET /api/projects/:slug/reviews/last` reads the latest report.

The accepted report is kept with the chat, and `GET /api/sessions/:id/messages` hands it to the UI as
`ChatMessage.review` on the message that announces it, so the chat shows the report itself: its findings, evidence,
recommendation and each proposal as text, with an **Apply** and a **Skip** control per proposal.

Each proposal is in one state ([ADR 0111](adr/0111-analysis-proposal-states.md)): `pending`, `running`,
`waiting_confirmation`, `applied`, `failed` or `skipped`. The allowed transitions are `pending` → `running` or
`skipped`; `running` → `applied`, `failed` or `waiting_confirmation`; `waiting_confirmation` → `running` or `failed`;
`failed` → `running` (Apply again retries it) or `skipped`; `applied` and `skipped` are final. `POST
/api/chats/:id/review/apply` and `POST /api/chats/:id/review/skip` take `{ findings, proposal?, at? }`. Apply runs a
`pending` or `failed` proposal as its own audited action; any other state runs nothing and the answer says why (409
when nothing could run). Skip never touches a proposal that is running or waiting for confirmation. When the user
confirms a queued proposal in the chat, the report shows it `applied`, or `failed` with the reason. After a restart of
the heart, a proposal left `running` follows the head action it ran as when the report is next read (`applied` when
the heart finished it, `failed` with the reason when it failed, still `running` only while the heart finishes it), and
one whose queued confirmation was lost is `failed`, so Apply retries it. `at` is the report's
time: a newer analysis replaced it, the route answers 409 and runs nothing, also for the proposals not yet started. In
an **autonomous** chat every proposal is attempted as soon as the report is accepted, through the same states and the
unchanged action gates: one that needs the user's tap (an offered command, a release, an adoption) ends
`waiting_confirmation`; in a **manual** chat nothing runs until the user asks. Every change of a state, and the
acceptance of a report, publishes `review.updated`, on which the UI reads the chat's messages again. The report's text
and the reasons are masked like transcripts when `transcripts.maskSecrets` is on.

A **messages** report also carries outcomes (boros#795): after its `boros-analysis` block the session lists them in a
`boros-messages` block, each naming a finding whose `user_message` evidence is its source.
`apps/heart/src/analysis/messages-outcomes.ts` runs them when the report is accepted, in any chat mode, through the
audited actions, so the digest lists each one with its undo. A stated preference or rule becomes a memory item whose
`source` is that message (`runMemoryAction`). When an item of the same name exists, it is updated instead. A principle
about how boros runs becomes a near-term backlog card in boros that edits `docs/principles.md`. A feature request
becomes a near-term backlog card, or an `update_card` that appends it to the open card it `joins`, read from the card
cache the heart refreshes before it accepts the report (a done, cancelled or unknown card gets a new card instead).
From the acceptance to the persisted batches nothing awaits: memory outcomes are written and recorded, and the card
outcomes are recorded `running` with the head-action batch they run in (one per project), in kv
`analysis.outcomes.<chat>` with the report's `at`. A restart resumes those batches with the other heads' actions
(`resumeHeadBatches`), and each `running` outcome follows its `head_actions` row (`settleOutcomes`, after the run and
whenever the review is served). The report's proposals keep the states above.

| Outcome state | Moves to | Duplicate (same report again) | Late (a newer report) | Failed | Interrupted (restart) |
|---|---|---|---|---|---|
| none | `applied` or `failed` (memory, refused), `running` (card) | runs nothing for a recorded outcome | the newer report's outcomes replace the record | recorded `failed` with why, never retried | nothing ran: no record, no effect |
| `running` | `applied` (action done), `failed` (failed, not run, record gone) | runs nothing | its batch still finishes; the result is no longer recorded | `failed` with the action's reason | the batch is resumed at boot; the outcome follows its row |
| `applied`, `failed` | final | runs nothing | kept until replaced | final | final |

A new analysis type is added by one file in `brain/analyses/` (its question, sources and checklist); the file name is the
type. No code changes: the heart lists the types from that folder (`GET /api/analyses/types`), and the **Analyze**
control offers exactly those. The decisions are recorded in [ADR 0106](adr/0106-backlog-review.md) and [ADR 0111](adr/0111-analysis-proposal-states.md).

A card with states, concurrent actions, retries or confirmations defines its rules before code: a table of states,
allowed transitions, and the outcome of duplicate, late and failed requests, which the fang writes or confirms first
and the reviewer checks the code against ([ADR 0112](adr/0112-state-rules-before-code.md)).

### Roles and runtimes

Sessions have a role; the routing matrix in **AI page > Routing** (`/ai`, [ADR 0091](adr/0091-ai-page.md)) decides which AI of the catalogue
(`settings.ais`: runtime, model, family, capabilities, effort) plays it ([ADR 0056](adr/0056-routing-matrix.md)). Each role has a row: a default chain
and a chain per card risk (empty: the row default), plus a family-alternation toggle. `routing/resolve.ts` takes the
first link of the cell's chain that is on an enabled runtime, has what the role needs, is isolated (executor roles),
installed and not resting; every link it skips carries the rule that skipped it, shown in the routing cell, in "Who
takes this?" (`POST /api/routing/explain`) and in the session's log. An AI may set an `effort` (low, medium, high,
xhigh, max). `EFFORT_RUNTIMES` in `packages/shared` lists Claude, Codex and the fake runtime. Claude passes the level
through the SDK's `effort` option. Codex passes low, medium, high and xhigh through `model_reasoning_effort` and
omits the option for max. Other runtimes ignore effort.

A card may pin its fang's model (`modelOverride`: runtime, model, optional effort,
UI-41): the fang starts on it instead of the matrix's pick, at bite and eat alike; reviews and the judge keep their own
routing, and the card's `tokenBudget` is unchanged. The pin is set or removed from the UI (`PUT`/`DELETE
/api/cards/:project/:id/model`), by a head (`update_card` with `modelOverride`, an object or `null`, audited and undone
like its other changes) and by `boros model <project> <card> <runtime/model[:effort]|default>`
(`POST /api/cli/model`); all end in `Heart.setModelOverride`, which accepts only backlog and Ready cards and a model
the runtime's catalogue offers. Each entry of the Bite dropdown shows its relative quota cost against the card's default
(the matrix's configured fang pick for its risk), e.g. "about 2x the window use of Opus 5.5" (UI-45):
`GET /api/cards/:project/:id/model/costs` gives every catalogue model's API-equivalent cost per 1k tokens measured from
`llm_calls` over 30 days (`UsageLedger.modelRates`, by the model that answered) and an estimate from the price table's
list prices for a typical token mix (`estimatedUsdPer1kTokens`), and the UI compares the ledger's rates when both models
have one, else the estimates, labelled `estimate:`. Cost per token is the vendor-neutral stand-in for window use: no
vendor's limits are read, and choosing a model never changes the card's `tokenBudget`. When the pinned runtime is off, not installed, not isolated or the
model rests, the matrix decides and the session's log says why. Every row of `llm_calls` records the model and effort the session asked for
(`request_model`, `request_effort`) and the routing role of the session (`role`, never empty: the ledger refuses a call without one, and migration 38 filled the rows written before it from `sessions.role`, or from the session's kind). The last call of
a turn that failed for availability also records why (`unavailable`).

`usage-metrics/performance.ts` measures each (model, role) over 30 days, shown per link in the matrix and returned by
`GET /api/routing` and the preview. An attempt (a session's calls on a card) succeeds when the card is done and no
later attempt in the same role followed; it fails when one followed or the card ended blocked or cancelled;
availability failures and open cards count as neither. The success rate needs 3 finished attempts. Cost per merged card
is all the model's cost in the role over the merged cards it took part in, unknown when any call's cost is.

`GET /api/projects/:slug/model-performance?role=&risk=&days=` (boros#1282, `usage-metrics/api.ts`) answers what the
models actually did, read from the ledger, `runs`, `card_stops` and the undo log. A cell is the sessions of one role,
card risk and runtime that asked for one model and ran on one: a session counts under the model that answered
(`response_model`) and the cell names the requested to observed pair. `review` is read as the reviewer's `chew` role. A
cell gives its sample size; its outcomes (merged, model failures, quota failures, open); its automatic retries (stops
planned to retry) and its manual ones (`retry_card` in the undo log), counted separately; its duration and its tokens,
a session's tokens being the last of its cumulative totals and never their sum; and the quota failures. A session is a
quota failure when it ended on a rate limit or its card was stopped by `quota_loop`, and a model failure when a later
session followed or its card was blocked for another cause or cancelled. A figure no session could tell is null and
listed in `unknown`. Every statement filters by project, card or session through an index (`hot-queries.test.ts`).

| Role | Does | Permission level |
| --- | --- | --- |
| head | The project chat: interview, planning, commands | planner (reads every repository, writes nothing) |
| global head | The home chat: cross-project questions, `hatch`, `coil` | planner |
| fang | Implements one card in its worktree | executor (edits, builds, tests) |
| chew | Reviews a card's PR; a second chew session (the verifier) checks its blocking findings | investigator (reads, runs checks, no edits) |
| handoff | Writes the pack that lets another model continue a card | planner |
| mechanical | Small deterministic chores | executor |

Web search is only available to the head and planning roles. A fang that needs research emits a
`research_request`; it reaches you as a question and waits for your answer or approval.

### Runtime adapters

An adapter turns a session into a stream of events (`session`, `text`, `tool`, `result` with cost and token usage,
`rate_limit` with usage percentages and reset times, `error`).

- **Claude** — Claude Agent SDK. Loads the repository's own settings (`settingSources: ["project"]`), never your
  personal `~/.claude`. boros's control skills are mounted as a plugin into heads. The SDK sandbox is configured from the boros policy and fails
  closed. `rate_limit_event` gives the 5-hour and weekly usage; an accepted event without utilization keeps the
  window's known, unexpired reading from the quota reader instead of erasing it, unless its reset time starts a new
  window (boros#1347). Its read-only quota reader asks the SDK's experimental
  usage control request of a Claude Code process that is never sent a message, so no model turn runs: `rate_limits`
  `five_hour` and `seven_day` become the `session` and `weekly` windows (ADR 0094). A refusal is read only from an error result whose whole text is
  the refusal sentence, never from the model's text in a successful turn. The one exception is the refusal wrapped
  in a failed compaction ("Prompt is too long · automatic compaction failed: You've hit your … limit · resets …"):
  when it is the whole text, even of a successful result, it is that quota refusal, and Claude Code's own copy of it
  is never delivered as the assistant's answer (boros#1285).
- **Codex** — `codex exec --json` with its own sandbox mode. Off by default; enabled after it passes the isolation
  test. Its `rate_limits` (primary and secondary) are mapped to the same `session` and `weekly` windows. Its
  read-only quota reader asks `codex app-server` for `account/rateLimits/read`. Like every reader, it runs again as
  soon as a stored window's reset passes, on the next tick and before the next start, even when nothing runs on Codex.
  A start joins a read already under way instead of planning on the old reading, and reads again when that read
  began before the reset and answered with the old window. A reader that fails keeps the
  previous reading, and its last cause (secrets masked) and time show in `inspect_economy` and the status
  until a read succeeds (boros#1349).
- **Fake** — deterministic test double used by the test suite and demos.

## A card from start to merge

1. The head finishes the interview and emits a `create_spec` action (one spec per repository; `create_cards` stays for
   backlog cards and work with no spec). The heart creates the issues at once and records
   each Ready card in the undo log; you audit them in the project's digest and may undo them
   ([ADR 0026](adr/0026-audit-instead-of-approval.md)).
2. `bite`, `eat` or Feast picks a ready card and takes a **lease** on its write scope.
3. The heart creates a worktree in `~/.boros/worktrees/<project>/<card>` on branch `<type>/<card-id>-<slug>`.
4. A **fang** session starts in the worktree with the project's own rules loaded, plus the Constitution, the fang
   protocol and the card brief (other repositories, reference implementations and the prey are readable).
5. The fang works until it ends with a `boros-report`. Its questions (`needs_decision`, `research_request`) go to
   the **judge** (`brain/protocols/judge.md`), which gets the question, the card, the project's facts and the user's
   swaps but never the fang's transcript. It decides the question, sends it to a read-only **research** session, or
   denies it; either way the decision goes provisionally into the **decision ledger** and the fang goes on
   ([ADR 0025](adr/0025-decision-ledger.md)). A card denied 3 times in a row, or 10 times in its last 50 questions,
   switches strategy: its question is researched, then the fang proposes a split. The judge runs on the `judge` role
   (default: the runtime's reasoning model) and never approves an irreducible action (credentials, payments,
   deleting data, publishing outside). A request to widen the write scope (`pipeline/scope-widening.ts`) is
   granted at once when every path is inside the repository and matches no protected pattern (`scope.protected`
   plus the project's `scope.projects` list in the settings) and no running card's lease; the fang's justification
   is posted on the issue. A protected path (not a pattern with wildcards) is granted the same way when
   `quality.approvalRisks` does not hold `high` (FIX-208): the card becomes high risk and the issue says which paths
   are protected and that the settings require no approval for them. The same rule widens the scope of a card
   stopped `out_of_scope` before its automatic retry, and the late check of doc drift. A card whose files outside its
   scope are kept from it only by running cards' leases does not stop (FIX-222): it keeps its work, frees its slot and
   waits within its run for those cards to end (as a parked card, also while boros updates itself), then its scope is
   widened with the files and it goes on; a card that itself waits for this one holds nothing from it, so two cards
   never wait for each other. The `out_of_scope` stop and its remedy (ADR 0040) are unchanged. Otherwise the judge grants it, hands the change to the overlapping running card, leaves
   it to a follow-up card or denies it; a path outside the repository is never granted. A widening updates the
   card's lease, so the scheduler counts the new paths, and the reviewer's brief lists the changed files outside the
   original scope. After 3 denied widenings on a card, and when the judge leaves it to you, the next one waits for
   your tap. Only that, an exhausted budget, a one-way door's irreversible final step and failures wait for you
   (`needs_decision`).
   **A scope request always ends in one of three outcomes** (boros#1452, `pipeline/runner/scope.ts`): a **grant** (the
   paths join the card's write scope and lease), a **refusal with a reason** sent to the fang (the judge's or your
   denial, a path that can never be granted, a request that names no path), or a **split** (the change leaves the
   card: handed to the running card whose scope covers it, or left to a follow-up card the fang reports as a
   finding). The fang never gets its own prompt back without a decision: a report's `scope` is not capped (a cap of
   10 voided whole reports, so the heart answered only "finish with the boros-report block"), and a report block
   that does not parse is answered with what is wrong in it. When the spend alarm pauses background sessions, the
   judge of a card under way still runs; a judge the pause holds, or one its runtime refuses for quota, waits and
   decides once it can, and the fang's answer says whether it was decided during the pause or after it lifted.
   A card's own changelog fragment (`brain/changelog.d/<card id>.md`, the id's `#` written as `-`) is always in its
   write scope, listed or not; another card's fragment is not.
   **Docs follow behaviour** (BRAIN-6, `apps/heart/src/docscope/`): before the fang starts, the docs
   (`sweep.docPatterns`) that mention the identifiers the card's text names join its write scope, and after each of
   its turns those that mention what its diff changes (setting keys, declared names, flags, environment variables,
   as they are or as they were on the default branch). The issue records it as "scope widened for docs". Protected
   paths, the lesson files (`.claude/rules/lessons.md`, `.claude/rules/lessons/**`), changelogs, fixtures and docs past `scheduler.scopeCap` are not added, and an
   identifier more than 8 docs mention is ignored. An accepted ADR is never added, nor granted to a widening request:
   a new ADR that supersedes it joins the scope instead. The reviewer's brief lists the docs to check against the
   diff, and a finding the fang reports about one of them gets no follow-up card: the fang is told to fix it here.
6. The heart commits, rejects changes outside the write scope, pushes and opens the PR. A fang that stops to **wait
   for other cards** (a `blocked` report with `waitFor`, or `blocks` with its findings) does not block its card
   (FIX-218): they join its `dependsOn` and it goes back to Ready, its work kept on its branch. A follow-up it filed
   earlier and now waits for stops depending on it, and a dependency that would close a cycle is refused and reported
   once on the issue.
7. A **chew** session reviews. Only blocking findings that cite evidence or a rule, and that a separate verifier
   session confirms against the code, go back to be fixed (ADR 0048). Rounds continue while they make progress (ADR
   0106): the open blocking findings, counted by identity in the review ledger, fall from one round to the next. The
   fang fixes the first `quality.maxReviewRounds` reviews of a medium or high risk card; later fixes are rescue rounds
   on the rescue role's model, and a retry starts at the level reached. A low-risk card's fang fixes every round that
   made progress; from that level on, the rescue role takes only a round that did not (ADR 0117). Two rounds in a
   row without progress, or `quality.reviewRoundCap` (5) rounds, stop the card for `review_exhausted` with a reason
   triage reads as too wide, so it splits the card; a card that cannot be split gets one final clean round by the
   strongest AI, then goes to the digest. The card's `tokenBudget` (spent by the fixing sessions) always ends the
   loop. A confirmed essential finding still open never merges: it goes back to the fixer. Nits are posted as
   one comment on the PR, pre-existing problems become follow-up cards; neither starts a round. The first review of a
   medium or high risk pull request (`quality.dualReviewRisks`) has two reviewers of different model families, each on
   the whole diff, when the routing matrix has two usable families: the second starts only when another family than
   the first reviewer's is usable then, so with one usable family the first reviewer reviews alone (with the
   same-family note when it shares the author's family) and no second session starts. A reviewer that leaves without a
   review (refused for quota while the other one reviews, or whose session lands on the first one's family because the
   other became unusable meanwhile) leaves the round to the other one, which completes it with its findings. Their
   verdicts merge into one (deduplicated) before the verifier, so the fang gets every finding of the first review at
   once ([ADR 0105](adr/0105-first-review-finds-everything.md), refined by
   [ADR 0108](adr/0108-one-reviewer-when-one-family.md)). Each finding may list its **siblings**, the other places or
   variants with the same error: the fang fixes the whole class with a test that covers the set, and the next review
   checks the class. Every finding a round opens is recorded with where it was found (first review, code a fix changed,
   code no fix touched since an earlier review), and the digest and the usage metrics report the share opened after the
   first review, split that way. A reviewer that
   cannot judge without an answer ends its turn with a `boros-question` block instead of its verdict and waits, like
   a fang that asked, until the head's `reply_reviewer` or the user in its tab answers, or the stall time
   (`supervision.stallMinutes`) passes; then it gives its verdict (HEART-156).
8. Only a card whose step is irreversible waits for your approval before its merge (Face ID / Touch ID): one that
   changes `brain/constitution.md`, deletes data, spends money or publishes outside the project
   (`scheduler/risk.ts` irreversibleKind; the request and the card's issue say which, boros#156,
   [ADR 0113](adr/0113-irreversible-merge-approval.md)). Every other card merges without waiting, whatever its risk
   and `quality.approvalRisks`, and the digest lists it with that risk for you to audit (boros#1594). A card
   whose write scope can touch one of its project's own protected patterns (`scope.projects[<slug>]` in the
   settings; for boros: Constitution, defaults, sandbox, scheduler, merge rules, scope widening, update, safety,
   settings schema) is always high risk, and so is every card of `boros-prey`. The generic `scope.protected` list
   (manifests, lockfiles, agent files) does not raise risk (FIX-209).
9. The **merge queue** merges one PR at a time: it rebases the branch on the latest default branch, waits for CI and
   squash-merges. A red CI is classified from GitHub Actions' own records (`apps/heart/src/ci/`, FIX-97):
   *infrastructure* (jobs that ran no step: billing, no runner, an outage; jobs that failed only in setup steps, or on a
   GitHub 5xx, a failed connection, a network timeout or a lost runner, and an aggregate job red only because of them,
   boros#1421) never blocks the card, it opens one CI
   incident and the card waits with its PR, holding no agent slot; a *code* failure goes to the self-healing CI
   (HEART-29). The same infrastructure failure or failing test on 2+ cards within 30 minutes is systemic: merges and
   CI-only retries pause while cards keep coding up to their PR. The tick probes the open incident every 5 minutes:
   when jobs start again it closes, waiting PRs re-run CI and cards blocked because CI never ran resume. A red main is
   judged by its cause (ADR 0102, boros#1449): a *project* failure is FIX-110's incident (one re-run, then a critical
   fix first, then a revert of the culprit merge); an *infrastructure* failure in a run that did run re-runs main's
   failed jobs up to `ci.infraReruns` times with a growing wait, files no fix card and holds nothing, and once those
   re-runs are spent holds new cards (`CI infrastructure failing on main`, with a digest note) until main's CI passes,
   still with no fix card. A fix card of an incident is cancelled, its fang stopped, when main turns green at the
   commit it was red at.
10. The heart comments the card report on the issue, turns general lessons into a prey card, and moves the card
    to done. Project lessons are not in the card branch's diff: the PR description lists those the fang had reported
    when the PR was opened, and they reach the repository in a later lessons PR (see **Lessons** above).

While cards run, the heart keeps masked status files in `~/.boros/status/<project>/` that only heads read, and the
head can answer a fang, cancel, retry, promote or update a card (ADR 0012). These run at once and go in the undo log;
the digest lists them for you to undo or acknowledge (ADR 0026). `boros digest <project>` shows it in the terminal.

A project's head chat is **manual** (the user answers its `boros-questions`) until the user switches it to
**autonomous** in the chat header: then the judge answers each question, each answer is a provisional link (card
`interview`), and the answers go to the head as the user's reply would; only an irreducible question reaches the
user. A card's pull request lists its links as assumptions, with their ids.

Every decision the judge or a research session takes, and every decision a fang's final report lists, is a link of its card in
the decision ledger (in `~/.boros/state.db`, posted on the card's issue, never in the repository). You accept or swap
links from the board or with `boros decisions`; a swap supersedes the old link, creates a near-term backlog card to
implement the other option, and becomes a preference for later research of the same kind (ADR 0025).

A fang's small findings (documentation drift, cleanups) go to the project's **sweep ledger** instead of becoming FIX
cards (HEART-108), and come back as **sweep cards** (HEART-125, `apps/heart/src/sweep/`). Every minute the tick
groups the open items by area (a repository's folder, two levels deep). An area with `sweep.cardMinItems` (8) open
items, or whose oldest item is `sweep.cardMaxAgeDays` (3) old, is due, never while another sweep card of that area is
open. A project gets at most `sweep.cardsPerDay` (1) `SWEEP-N` cards a day (ADR 0117), each covering every area due
of a repository with at most `sweep.cardMaxItems` (10) items, taken from each area in turn (one per area when more
areas are due). Its write scope is the items' files. Its fang fixes
each item in its own commit naming it (`sweep #<id>`) and reports each item's outcome: done, obsolete or promoted
(each with a reason), or failed. The pull request carries a checklist that maps each item to its commit or outcome. A
promoted item becomes a FIX card. A failed item goes back to the ledger. Fixed items are done once the card merges,
and a cancelled card returns its items. An item that failed `sweep.judgeAfterFailures` (2) sweeps goes to the judge,
which sweeps it again, promotes it or drops it. A sweep card whose items all ended without a fix is cancelled with
its checklist.
A card's pull request opens as soon as the fang's criteria map holds (every criterion has a test found in the tree,
HEART-115). The heart's quick checks (lint and typecheck of the touched packages) then run beside the first review
round and CI, never before them (HEART-170). A failing quick check reaches the fang as a finding of that round, and runs
again in the next one. The merge still waits for green CI.

The digest shows the open ledger (HEART-126) with two actions per item: promote it to a FIX card, or drop it as
obsolete with a reason. Both are undo log entries (`promote_sweep_item`, `drop_sweep_item`); undoing one sends the
item back to the ledger, cancelling the promoted card first. The digest also shows findings per card merged in the
last 7 days, items per sweep card and the share of ended items that were obsolete (`sweep/metrics.ts`).

When cards cannot fix something (boros itself is broken, or a fix cannot wait), a **rescue** is an agent you talk to
directly from the project's chat, shipped through review and CI. After any merge into boros, the heart updates its
checkout and restarts on its own, and rolls back a version that cannot stay up (ADR 0014). Agent sessions run in the
session supervisor, a process of its own, so an update of the heart alone restarts it at once with no drain: no session
is paused and the new heart attaches to every session again (ADR 0058). Only an update that replaces the supervisor
(any module it loads, found from its entry's imports, the dependencies installed under it, or a protocol it can no
longer speak) drains, the **drain before a supervisor update**: no new card or
interview starts; once the running cards end it restarts, and past `scheduler.updateDrainMinutes` (10) their work is
checkpointed on their branches and they resume in their own runtime session after the restart (ADR 0038). The heart
and the supervisor agree on a protocol version when the heart attaches; a newer heart speaks an older supervisor's.

### Checkpoint and resume cascade

A card cut short by a restart is never put back in Ready nor redone from the default branch (ADR 0071, superseding
ADR 0005). On SIGTERM, SIGINT or a self-update past the drain deadline (which first aborts the fang turns still under
way), the heart commits each running card's worktree (`wip(<card>): checkpoint before <reason>`) and stores a **checkpoint**
(`pipeline/resume.ts`, kv `checkpoint:<project>/<card>`): head sha, the heart's and the runtime's session ids, the
worktree, the reason and the question a `needs_decision` card waited on (such a card no longer holds an update). A
crash leaves no checkpoint; the fang session the run remembered (`pipeline/runner/resume.ts`) stands in for it.

On boot, `recover()` keeps such cards in progress (or waiting for their answer) and the next tick runs the **resume
cascade**, the first step that works:

1. Resume the same runtime session in the same worktree; its first message gives the reason, the branch's HEAD and
   asks the agent to check `git status` first (a waiting card gets the answer instead).
2. When the runtime refuses the resume or never gave a session id: a fresh session in the same worktree, seeded with
   `git log` and `git diff --stat` against the base and the earlier session's last boros-report.
3. When that fails too: the card is blocked, its branch kept, with "every resume path failed after a restart" in the
   digest.

A quota refusal mid-turn needs no special path: Claude's transcript keeps the turn's work and the same session goes
on once the message is sent again (measured and pinned in `pipeline/resume.test.ts`). Claude sessions keep their
transcripts for ten years (`cleanupPeriodDays`, inline SDK settings) so there is always one to resume. A checkpoint
is cleared when the card's run ends.

## Feast

- Shares are set per project with linked sliders that always sum to 100.
- Accounting is by **cost-equivalent** in the **current session window** of the runtime playing the fang role (5
  hours for Claude; whatever window a runtime reports, in the vendor-neutral `session` / `weekly` shape). The next free slot goes to the eating
  project furthest below its share; a project with nothing to start lends its share.
- Eating uses the whole window: it pauses only when the window is full and resumes automatically after the reset
  (`feast.stopAtUsage` no longer stops it, boros#1202).
- **Self-consumption** (`selfConsumption.mode`, on or off, [ADR 0090](adr/0090-self-consumption-without-reserve.md)): while on, every project not
  eat-locked takes the ready cards whose risk is in `selfConsumption.eligibleRisks`, with no planned start, no
  reserve of the session or weekly window and no stop threshold: known, unknown, stale or high usage never holds it
  back (a refused window pauses the cards that hit it, as for any card). The Feast screen shows the mode with a switch
  and, when nothing starts, the current reason; a notification is sent only when it starts or stops dispatching.
- While self-consumption is on, the tick starts every **dispatchable** card by itself, with no eat or bite
  (boros#1203): Ready, its dependencies merged, its write scope allowed next to the leases by the scheduler's
  shared-file rules (an overlap with a card that only waits in CI, the merge or review never stops it), its risk eligible, its
  project not basked, no pending quota wake-up of its own, no update drain under way, and never a backlog card. Due
  quota wake-ups resume first ([ADR 0051](adr/0051-durable-quota-wake-ups.md)), then new cards follow the scheduler's
  order. A card retried automatically, by the escalation ladder or by anyone becomes Ready and starts the same way.
  When a provider refuses a card's turn for quota, the card pauses with its wake-up, and self-consumption starts no
  other card routed to that runtime (its pinned model's, or the routing matrix's fang pick) until the wake-up is due
  or a reading shows the window reset; cards routed to other runtimes keep starting (`dispatchable`,
  `heart/scheduling.ts`). An eat still starts every Ready card of its project whatever its risk; bask stops
  self-consumption in that project until the next eat.
- Self-consumption is switched off and on from the Feast screen, by a head's `set_setting` of
  `selfConsumption.mode` (only in a turn that answers the user's message, like the eat state; boros#1204) or by
  `boros self-consumption on|off [reason]` (`POST /api/cli/self-consumption`), which makes the same audited change
  under boros's own project. The tick reads the mode each time, so the switch applies at the next tick: off starts no
  card by itself (running cards finish, an eat goes on), on starts the dispatchable cards again.
- Parallelism is the number of independent ready cards, reduced on CPU or memory pressure, recent rate limits or a
  long merge queue, with a safety ceiling of 6. A long merge queue holds only new cards: cards a restart interrupted
  resume through it (they are often the queue's own entries, and only resuming them drains it).

## Security

- **Access:** passkeys (Face ID / Touch ID) over Tailscale. The first device pairs with a one-time code printed on
  the Mac. Sensitive actions (approvals, releases, new projects, security settings) need a fresh re-authentication.
- **Sandbox:** one boros policy (what each session may write, read and reach on the network) is translated into each
  runtime's own OS sandbox. Nested macOS sandboxes are not possible, so this replaces a single outer sandbox; the
  translation is proven per runtime by `boros doctor --isolation` ([ADR 0003](adr/0003-sandbox-per-runtime.md)). Sensitive
  folders (`~/.ssh`, `~/.aws`, `~/.gnupg`, GitHub CLI config, keychains, boros's database, keys, transcripts and
  logs, personal folders) are denied. Heads and reviewers can write nothing; a fang can write only its worktree.
- **Credentials:** agents hold no GitHub credentials. Every push, PR, merge and release is done by the heart.
- **Transcripts:** kept locally with secrets masked, for 30 days. Card reports and handoffs stay on the issues.

## The brain

`brain/` is boros's own rules: a small Constitution (universal safety rules; the project's own rules win on style
and architecture), the head and global head rules, the fang and chew protocols, the control skills (interview,
plan-cards, shed, evolve, hatch, coil, strike, milk) and the defaults. It is versioned with boros in
`brain/CHANGELOG.md` (each card adds a fragment under `brain/changelog.d/`; a release assembles them) and never copied
into projects.

## Data on the Mac

| Path | What |
| --- | --- |
| `~/.boros/state.db` | Sessions, messages, cards cache, runs and cost, usage, notifications, passkeys, leases, merge queue, decision ledger, undo log, digest, pending lessons, event log, card stops and merge history (`card_stops`, `card_rebases`, `merge_outcomes`: never pruned; `card_recovery` holds only each card's last stop, HEART-163) |
| `~/.boros/transcripts/` | Masked full transcripts (30 days) |
| `~/.boros/archive/` | The analysis archive: monthly JSONL of sessions (row, messages, transcript) and system events past their retention; never deleted (HEART-162) |
| `~/.boros/worktrees/` | One worktree per running card |
| `~/.boros/references/` | Read-only checkouts of reference implementations, one per `repo@sha` |
| `~/.boros/mounts/` | boros's control skills mounted into heads |
| `~/.boros/logs/` | Heart logs; `supervisor.log`, the session supervisor's |
| `~/.boros/supervisor.sock` | The session supervisor's socket (owner only) |
| `~/.boros/vapid.json` | Web Push keys |
| `~/.boros/isolation.json` | Results of `boros doctor --isolation` |

## Extension points

- A new runtime implements `RuntimeAdapter` (`runtimes/types.ts`) and maps its sandbox from `SandboxPolicy`.
- The card store is behind `CardsBackend` (`core/backend.ts`): GitHub in production, in-memory in tests.
- Everything tunable is a setting of a section, with its schema in `packages/shared/src/settings/<section>.ts` and its
  default in `brain/defaults.d/<section>.yaml` (ADR 0080); `brain/defaults.yaml` is the same defaults in one file,
  kept for the code that still reads it whole.

## Working without GitHub

While GitHub is unreachable (boros#695, ADR 0089) a finished card joins the local merge queue (`connectivity/integration.ts`)
and a card that depends on a queued card (`dependsOn`) or writes its files starts from `boros/integration`, the default
branch with the queued cards merged on top, never pushed. On return `connectivity/resync.ts` merges GitHub's cards with
the heart's per field before the outbox is applied, each write once (idempotency keys).

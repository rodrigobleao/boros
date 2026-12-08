# Brain changelog

The brain is boros's own set of rules and control skills: the Constitution, the head and global head rules, the fang
and chew protocols, and the skills behind lick, plan-cards, shed, evolve, hatch, coil, strike and milk. It is
versioned with semantic versioning together with boros. Projects do not pin it: they only adopt prey items.

## [Unreleased]

### Changed
- Head rules: lessons are added to `.claude/rules/lessons.md` by the periodic lessons pull request (`LESSONS-N`), not
  by each card's (FIX-67).
- Fang protocol: project lessons no longer travel in the card's branch. The heart keeps them, deduplicated, and
  proposes them in one lessons pull request (`LESSONS-N`) once 10 wait or a day after the first, only while the
  project may start such a card (eating, or Always Feasting for its risk); it is reviewed and merged like any card
  (FIX-64).
- Head rules: a card whose branch is on the remote always continues on it, after a restart, a recovery or a retry; its
  open pull request is never overwritten and pushes only use `--force-with-lease`. `retry_card` with
  `"from": "scratch"` is the only way to start a card over: it closes the open pull request with a comment and the
  next run starts a new branch (FIX-63).
- Head rules and `plan-cards` skill: `update_card` edits a backlog card in place (`title`, `description`, `acceptance`, `dependsOn`, `lane`,
  `priorityCritical`) and takes `priorityCritical` on any unfinished card. A failed action holds back the actions of
  the same message that depend on it; cancellations run after the other card actions, and commands after them
  (ADR 0039, FIX-49).
- Head rules: only a bare command, with its own options, is run by the heart as typed; a sentence that starts with a
  command word reaches the head. Asked in words, the head runs `eat`, `bite`, `bask`, `resume` or `lick all` with
  `run_command` and reports the result, offers a run button when unsure, and never says a command will run when
  nothing was started (FIX-50).
- Head rules, `plan-cards` and `milk` skills: the heart assigns card ids. New cards carry placeholders (`WEB-?1`),
  which the heart resolves in dependencies and text, and the action result lists the final ids (FIX-26).

### Renamed
- The tool is written `boros`, in lowercase, everywhere; the catalog is now **prey** (`boros-prey`) (ADR 0018).

### Added
- Defaults: `cards.stallMinutes` (20). A fang whose turn shows no progress for that long is nudged once (its turn is
  interrupted and it is asked to continue); after as long again its work is checkpointed on its branch, its slot is
  freed and it is retried automatically on that branch (cause `stalled`). Quota pauses, questions to the user, CI and
  merge waits never count (HEART-66).
- Defaults: a role assignment may set its own `model` (instead of its tier's) and an `effort` level, and the Claude
  runtime lists the models a role may pick (`fable`, `opus`, `sonnet`, `haiku`). Settings with only a tier work as
  before (HEART-105).
- Conflict protocol (`protocols/conflict.md`): a fang resolves the conflicts left when boros squashes a blocked
  card's branch and rebases it on the default branch, keeping both sides' intent and running the checks; boros
  finishes the rebase and merges only after CI is green on the resolved commit (ADR 0040, HEART-24).
- Defaults: the `lick.finished` event (passive): a `lick all` ended and its run summary is ready; `eat.finished` now
  links to the eat's run summary too (UI-35).
- Defaults: `github.reconcileSeconds` (60): the tick decides from the local card cache and never calls GitHub; each
  project's cards are reconciled with GitHub this often, and at once after boros changes one of its cards (HEART-54).
  Each reconcile first asks whether anything changed: a conditional request on the issues (ETag; a longer
  `x-poll-interval` wins) plus a fingerprint of the board's items and the issue counts, so a card moved on the board
  or a deleted issue is seen within the interval. Only then are the cards listed; they are listed in full anyway
  every 10 intervals.
- Fang protocol: status `report_bug` files a bug found mid-run at once, deduplicated; with `"blocks": "card"` or
  `"everything"` it is a critical fix based on the default branch, and the fang keeps its work, yields its slot and is
  resumed after the fix ends. With every slot taken, one critical fix runs in an express slot; a fix for a bug that
  blocks everything pauses one low-priority fang at a turn boundary when the express slot is taken (HEART-65).
- Head rules: `close_card` closes an unfinished card as done when its fix is already on the default branch, naming
  the commit; the digest lists it and the user may undo it (FIX-47).
- Head rules: `lick all [long-term]` and `lick stop` are commands the heart handles: a queue of backlog interviews,
  a few card chats at a time, autonomous by default; a card chat opened by it ends with `promote_card` or
  `cancel_card` (ADR 0030, HEART-39).
- Defaults: `interview.maxParallel` (`autonomous: 5`, `manual: 3`): how many interview chats `lick all` keeps open at
  once (HEART-39).
- Defaults: `feast.quotaRetryMinutes` (15): work paused for quota tries again this often in case the provider reset
  the window early; the `usage.reset` event (passive) when a reading shows a window reset (HEART-43).
- Defaults: `interview.actionRetries` (2): a failed action in an autonomous `lick all` interview goes back to its head
  with the error in a new turn this many times in a row; then the interview leaves its slot, its chat stays open and
  the digest lists the card with why (FIX-25).
- Defaults: `scheduler.updateDrainMinutes` (30): with a self-update due, no new card or interview starts; running
  cards get this long to end, then their work is checkpointed and they continue on their branch after the restart
  (FIX-46).
- Research protocol (`protocols/research.md`): a research session answers a fang's question with a provisional
  decision in a `boros-decision` block, read-only, with the runtime's web tools only and its own token cap (ADR 0025).
- Judge protocol (`protocols/judge.md`): the judge answers fangs' questions and the questions of a head chat in
  autonomous mode instead of the user, in a `boros-judgement` block: decide, research, deny, or leave an irreducible
  action (credentials, payments, deleting data, publishing outside) to the user. It runs on the `judge` role
  (default: the runtime's reasoning model), read-only, without a fang's transcript.
- Defaults: the `judge` role (`roles.judge`).

### Changed
- Head rules: `reply_fang` answers a fang waiting for a decision only; a fang never waits for a budget, since it is
  extended once and then the card is blocked (FIX-35, FIX-41).
- Fang protocol: adopting a prey item no longer asks to keep a `boros-prey` metadata line; prey files are copied
  unchanged and recognised by content (HEART-48, FIX-30).
- Interview skill: the card that adopts an adapted prey item no longer asks for `boros-prey` metadata in the files
  (HEART-48, FIX-32).
- Evolve skill: finds an adopted copy at the item's paths, with the adopted version from the project facts, no longer
  by `boros-prey` metadata (HEART-48, FIX-31).
- Head rules: a project has several head chats (Boros Head, card chats, free chats); action results come back in the
  chat that sent the action, project-wide events go to the current Boros Head, and a card id being created by
  another chat is refused (ADR 0027).
- Head rules: copy contracts verbatim from the status file's list of produced contracts, prefer `dependsOn` when
  only the order matters, and fix a card in place with `update_card` (now also `title`, `description`, `consumes`
  and `produces`), never by cancelling and recreating it (FIX-13).
- Head rules: the user's standing rules about how boros operates are recorded in boros's `docs/principles.md`
  (and an ADR when needed), and boros cards are planned consistent with it (ADR 0028).
- Head rules, `interview` and `plan-cards` skills: card actions (`create_cards`, `promote_card`, `update_card`,
  `cancel_card`, `retry_card`, `reply_fang`) run at once and are audited in each project's digest, where the user may
  undo them; a tap no longer approves them. `adopt_items` still waits for a tap; `release`, `create_project` and
  `start_rescue` for Face ID (ADR 0026).
- Fang and chew protocols: remove every `mktemp -d` folder before reporting (principle 9, HEART-40).
- Defaults: `scheduler.minFreeDiskGb` (5): under it no new card starts; new event `machine.problem`
  (`active`) for environment errors (a full disk, no memory, the network), which never become FIX cards
  (principle 7, HEART-40).
- Defaults: `disk.budgetGb` (10) and `disk.logMaxMb` (50) for the hourly janitor; new event `disk.cleaned`
  (`active`) when it deletes the oldest leftovers over the budget; new event `disk.low` (`time_sensitive`), so a disk
  under `scheduler.minFreeDiskGb` pushes at any hour while other machine problems stay `active` (principle 9,
  HEART-42, ADR 0029).
- Defaults: notification levels `passive`, `active` and `time_sensitive` replace priorities and the per-period push
  table; new events `card.one_way_door`, `main.red` and `digest.ready`; `digestAt` (null: when sleep ends) replaces
  `summaryOnSleepEnd`.
- Fang protocol: a widening of the write scope with paths inside the repository that match no protected pattern and
  no running card's scope is granted at once, with the fang's justification on the card's issue; a protected path, a
  path with wildcards, a path outside the repository or one overlapping a running card's scope goes to the judge
  (grant, hand the change to that card, follow-up card, or deny); after 3 denied widenings on a card the next waits
  for the user's tap.
- Chew protocol: the reviewer comments on each file outside a widened card's original write scope.
- Defaults: `scope.protected` (`.github/**`, `.claude/**`, `AGENTS.md`, `CLAUDE.md`, package manifests and
  lockfiles) and `scope.projects` (patterns a project adds; boros adds the Constitution, `brain/defaults.yaml`, the
  sandbox, scheduler, merge rules, settings schema, updater and the widening rules).
- Fang protocol: questions go to the judge first, which may decide, research or deny them; a card denied 3 times in a
  row, or 10 times in its last 50 questions, has its question researched, then proposes a split, and never waits.
- Head rules: a head chat is manual (the user answers its questions) unless the user switches it to autonomous in the
  chat header; then the judge answers each question and the answers come back as the user's reply would.
- Fang protocol: `needs_decision` and `research_request` no longer wait for the user; they are researched and decided
  provisionally, and the fang continues. Only a one-way door's irreversible final step (`"irreversible": true`), a
  wider write scope or an exhausted budget wait. Questions carry a `kind`; the decisions of a final report become
  provisional decisions of the card (ADR 0025).
- Fang protocol: when other cards are open, the fang judges its findings against them in a `boros-duplicates` block;
  a finding that repeats an open card becomes a comment on it instead of a new card.
- shed skill: the head sends the release notes, the version tag and the `release` action in the same message, and the
  user's Face ID is the approval; it no longer waits for approval in plain text first (ADR 0023).
- plan-cards skill: before sending cards, they are checked against every unfinished card in the status file; hidden
  dependencies (types, schemas, contracts, files one card creates and another reads) become `dependsOn`, ordered so
  every intermediate main passes the checks; a new prerequisite of an unfinished card is added to it with
  `update_card` (or raised with the user when that card is in progress, in review or done); cards with overlapping
  write scopes always have a dependency between them.
- Head rules and the interview skill: the head decides alone whatever best practice, the project's conventions, its
  ADRs and long-term scale settle (SOLID, clean boundaries, no dead code) and states those decisions in the summary;
  it asks only questions whose answer changes the outcome and that only the user can decide (product behaviour,
  preference, cost, risk), dropping those of low relevance; with nothing left to ask, it goes straight to the summary
  with the action.
- Head and global head rules and the interview skill: the `boros-questions` format no longer has combinations, and
  the `All recommended` one is gone (ADR 0024).
- Head rules and the interview, plan-cards, strike, milk, evolve and hatch skills: the head sends the summary and the
  action in the same message, and the user's tap (or Face ID) on the action is the approval; it no longer asks for
  approval in plain text first (ADR 0023).
- Head rules: a `create_cards` with any card that is not a backlog card waits for the user's tap; backlog-only
  batches still run at once (ADR 0023).
- plan-cards skill: step 3 says a `create_cards` with any card that is not a backlog card waits for the user's tap,
  which approves the interview summary, and that backlog-only batches still run at once (ADR 0023).

### Added
- Head and global head rules and the interview skill: each round of questions is sent as one `boros-questions` block
  (ADR 0021); the heart adds the `All recommended` combination and the answer arrives as plain text.
- Head rules: `lick <ID>` for a backlog card (the board's "Lick this" button) starts the interview about that card and
  ends with `promote_card`, never a new card.
- Backlog cards (ADR 0020): status `backlog` in two lanes, `near-term` and `long-term`, that the scheduler never
  starts. The head creates them without an interview (`create_cards` with `backlog` and `description`) and moves
  them to Ready with `promote_card` after the interview and the user's tap; head rules and the plan-cards skill
  explain both.
- Default `sandbox.cacheDirs`: executors get a writable package cache per project for pnpm (store), npm (cache) and
  yarn (cache), under `~/.boros/stores/<project>/<tool>`, with the environment variables that point each tool at it.
- Head rules: `retry_card` runs a blocked card again from its existing branch and pull request, after the user's tap
  (also `POST /api/cards/:project/:id/retry`).
- Fang protocol: protected paths (`.claude/skills`, `agents`, `commands`, `hooks`) are written through a
  `write_request` (a prey copy or fang-authored files), applied by the heart after the user's approval.
- Head rules: card status files (`~/.boros/status/<project>/`) and three card actions, `reply_fang`, `cancel_card`
  and `update_card`, which run after the user's tap in the chat (ADR 0012).

- Rescue protocol (`protocols/rescue.md`): a supervised agent the user talks to directly, for what cards cannot fix,
  shipped through review and CI; the head proposes one with `start_rescue` (ADR 0014).

- Default `sandbox.cacheDirs.pnpm.locks`: pnpm's fixed `/tmp` lock folders, writable by executors (ADR 0015).

- Head rules: `adopt_items` copies prey items unchanged in one pull request without agents (ADR 0016); the
  interview, evolve and hatch skills use it for items that need no adapting.

### Changed
- Fang and chew protocols: whether another card is merged comes from the "Related cards" section boros writes (the
  heart fetches for them); squash merges mean commit ancestry never proves a merge. Head rules and the plan-cards
  skill: a card that needs another merged first lists it in `dependsOn`.
- Head rules: `dependsOn` names only cards that exist and are not cancelled (the heart refuses others); the status
  file lists the ids of done and cancelled cards so they are never reused. `bite <id>` waits for the same
  dependencies and contracts as the scheduler.
- Chew protocol: the verdict's example shows a finding as one string with file, line and rule. The heart also reads
  findings written as objects, and when a verdict cannot be read it gives the fang the review's own text.
- Head rules: `update_card` replaces whole lists; the status files now show each card's write scope and acceptance
  criteria to start from.
- Fang protocol: a file outside the write scope is asked for with `"scope"`; the user widens the scope with a tap
  in the chat, never with an answer, and the heart updates the card and its issue.
- Follow-up cards are not created for a file that changed on main since the card started: it may be fixed already.
- Fang protocol: problems found outside the card's scope go in the report's `findings`; the heart turns each into a
  `FIX-N` card, ready to run.
- Chew protocol: the reviewer no longer runs the project's checks; the fang runs them and CI gates the merge. Its
  read-only sandbox made every attempt fail.
- Plan-cards: card ids are never reused, not even those of cancelled or done cards; the heart refuses them.
- Head rules: acceptance criteria ask for the project's checks only on cards that change code, configuration or
  tests.
- Head rules: the status files outrank the conversation so far; typed `bite`, `eat`, `bask`, `rattle` go to the heart.
- Fang protocol: a prey copy identical to the prey's current version is applied without asking (ADR 0013).
- Head rules: `create_cards` runs without a confirming tap, and the result of every action, rejections included,
  stays in the chat and reaches the head on its next turn.

## [1.0.0] - 2026-12-03

### Added
- Constitution (small, universal), head rules, global head.
- Fang and chew protocols with escalation rules, report formats and lessons in two levels.
- Control skills: interview (lick), plan-cards, shed, evolve, hatch, coil, strike, milk.
- Defaults for every tunable value.

# Settings

Every value is in **Settings** in the app. Only the values you change are stored, in `boros-settings/settings.yaml`,
committed automatically a few minutes after the last change. To go back to a default, use **Reset** next to the
value. The change log is at the bottom of the page and in `changelog.jsonl`.

The defaults boros ships are one file per section in `brain/defaults.d/<section>.yaml`, with the section's schema in
`packages/shared/src/settings/<section>.ts` (ADR 0080); `brain/defaults.yaml` is the same values assembled in one file,
kept for the code that still reads it whole.

A change made in **Settings** applies at once. A hand edit of `boros-settings/settings.yaml` is read only when the
heart starts: restart the heart (or let the next self-update do it) for it to apply.

A head or the operator changes one value with `set_setting` (HEART-157), validated like a change in **Settings** and
written to the same file and change log; the digest lists it with its reason and the old and new values. Its result
says whether the value needs a restart: `web.port` and the `state` section are read only when the heart starts. The
`sandbox` and `safety` sections and `quality.approvalRisks` guard boros against its own agents, so `set_setting`
refuses them. Only you change them. Listing `high` in `quality.approvalRisks` prevents the heart from granting
protected paths automatically. Even with an empty list, the heart waits for your approval before a merge that
changes `brain/constitution.md`, deletes data, spends money or publishes outside the project. All other cards,
including lessons, skip the approval wait regardless of risk ([ADR 0113](../adr/0113-irreversible-merge-approval.md)).

`operator.restartMinIntervalMinutes` (default 60) is how long after a
`restart_heart` another one is refused.

`scheduler.updateHeadTurnMinutes` (default 5, from 0 to 30, boros#1717) is how long a self-update that ends Head
sessions (one that replaces the session supervisor) waits for a Head turn under way, once the cards' drain is over.
Meanwhile no new Head turn starts: a message you send is stored, the chat says its answer comes after the restart, and
boros answers it then in the same chat. A turn still running at the deadline, or one a crash cut, is taken up again
after the restart without repeating its actions ([ADR 0118](../adr/0118-head-message-state.md)). A `restart_heart`
keeps the supervisor's sessions, so it does not wait.

The `ci` section (boros#1421) holds `ci.infraReruns` (default 3, a whole number from 0): how many times a CI run that
failed only for infrastructure reasons is rerun before boros reports it. `apps/heart/src/ci/classify.ts` calls such a
run infrastructure, never the project's failure: a GitHub 5xx, a failed connection to GitHub, a network timeout, a lost
runner, a platform cancellation, or a job that failed only in setup steps (checkout, toolchain setup), and an aggregate
job red only because of them. The merge phase applies it (boros#1450): when a card's pull request is red because
GitHub or the network failed under its jobs (a 5xx, a failed connection, setup steps, a lost runner), boros reruns the
failed jobs up to `ci.infraReruns` times, waiting longer before each (three polls, doubled each time, at most 15
minutes), inside the same CI wait, so no new merge session opens while CI stays red on the same commit. The board shows
`CI failed on GitHub infrastructure, rerunning (2/3)`. Once the reruns are spent the card blocks with cause
`ci_infrastructure` (one automatic retry, which runs CI again without implementing the card again). Jobs that never
ran (billing, no runner) still wait for the project's CI incident. Main reads it too (boros#1449, ADR 0102): such a
failure on a default branch re-runs its failed jobs up to `ci.infraReruns` times, the first at once and then 5, 10,
20… minutes apart, with no fix card and no card held; once they are spent and main still fails, new cards wait with the
reason `CI infrastructure failing on main` until main's CI passes (0 holds at once). A main whose CI never ran
(billing, no runner) is left to the CI incident as well.

The `pipeline` section (boros#1425) bounds a card phase loop that repeats with no state change: a merge round (merge
and CI) or a review round (fix and review) that starts on the same commit, with the same latest CI run and the same
review result as the round before. `pipeline.loopBackoff` (default `[1, 2, 4, 8]`, minutes, each above 0) is the wait
before each such repeated round, the last entry repeating past the end; no session or turn starts while it waits, and
the board shows `The merge and CI loop (merge, ci) repeats with no new commit, CI run or review result: round 3 of 6,
next try at 14:05 UTC`. `pipeline.loopLimit` (default 6, a whole number from 2) is how many rounds a loop may run with
no state change: the next one blocks the card with cause `no_progress_loop` (one automatic retry), whose reason names
the loop and its phases. A new commit, a new CI run or a new review result resets both the wait and the count, and so do a
new run of the card (also one resumed after a restart), a red main turning green and a closed CI incident.

The `slo` section (boros#372) holds boros's own service level objectives, each measured over a rolling window of
`slo.windowDays` (default 7) by `apps/heart/src/slo/`: no lost approval or user decision (`decisions`); while idle, the
running heart at most `release.maxLagMinutes` (60) behind the newest release; the board at most
`board.maxStaleSeconds` (180, three `github.reconcileSeconds` intervals) behind GitHub, sampled each minute of the window from the board listings the event log
records (a basked project and the minutes GitHub was unreachable are not counted); no Ready card waiting more than `ready.maxWaitMinutes` (2) with quota while
boros eats; a blocked card remedied within `blocked.remedyMinutes` (15), leaving out a card blocked because its CI
failed on infrastructure (`ci_infrastructure`, `ci_cancelled`; boros#1451). Each `target` is the share of good outcomes
asked for; the rest is the SLO's error budget, and an SLO whose bad outcomes exceed it is burned.
Each SLO is also measured over a short window, `slo.shortWindowHours` (default 24), over the same outcomes
(boros#1375, ADR 0097): with fewer than `slo.shortWindowMinOutcomes` (default 10) outcomes in it, any bad outcome counts
as burning and none as not burning; otherwise it is judged against the same target. A still-open late wait counts there
from when it became late. While any SLO is burned over its long window and still burning over the short one, the error
budget policy (`apps/heart/src/scheduler/budget-policy.ts`, boros#1199) changes the boros project's scheduling: its fix
cards go ahead of every other card, whatever their priority, other non-feature types (perf, chore…) next, and its
feature cards yield to them (boros#1399, ADR 0099): a feature waits while a startable fix, perf or chore card takes the
free slot, and once none can start, at most `slo.burnFeatureSlots` (default 1) features run at the same time while the
budget burns, the next one waiting until one ends. So an eat with only features Ready never ends idle on a burned budget.
A feature a named bite started holds a budget pass and neither waits for this rule nor counts against the limit. A
feature resumed after a restart does not wait for it either, but once it runs it counts against the limit unless it
holds a budget pass (ADR 0114).
A burned SLO under target over the short window is recovering: it
holds nothing, and the digest says so. Interrupted cards and cards the user
names with `bite <project> <card>` can still start, including named bites waiting for dependencies. A card a named
bite started keeps a budget pass through its own automatic retries, so its retry starts again without a new bite; the
pass is kept in the heart's database (it survives a restart) and ends once a stop has no automatic retry (it waits
for a human) or the card is done or cancelled (boros#1351). The exception applies only to the error budget. File
reservations, dependency checks and safety holds still apply. `inspect_scheduler` (and `Heart.cardHold`) says why a
feature waits, naming the windows that hold it and since when (`error budget burned (SLO ready: burned over 7 days,
burning over the last 24 h since …): features yield to fixes`) when a non-feature card takes the slot, or `one feature
at a time while the error budget burns` when the limit holds it, and the digest's SLO lines say the same. The digest
keeps one note per burn, and `inspect_scheduler` one line, with how many features yielded to fixes and how many ran
under the limit. The heart recomputes the SLOs in the background at most every five minutes; other projects are never
affected, and the kill switch and circuit breakers stay separate.

`scheduler.maxAgents` caps the cards that eat starts; `boros bite <project> <card>` starts a card beside that cap
(never past a reserved or overlapping write scope, which it reports instead). Each fang runs its own checks, so on an
8 GB machine every card above the cap costs about a gigabyte of memory and fills swap quickly: bite a few cards past
the cap only to push a priority through, and watch `sysctl vm.swapusage`.

Every agent session, not only cards' fangs, starts through one limiter: at most `sessions.startsPerMinute` (default 6)
start in any minute, and at most `sessions.maxConcurrent` (default 4) sessions that are not fangs (reviews, judges,
research, rescues, chats during their turns) work at once. Fangs pass only the rate; their number stays
`scheduler.maxAgents`'s. A start past the limits waits its turn, never dropped: fangs, reviews and rescues first, then
chats and interviews, then scope questions and research. After a quota reset or a restart this releases the queued
work a few sessions a minute instead of all at once. `inspect_scheduler` and the project's status file show the
sessions waiting to start.

`archive.enabled` (default true) keeps what the retention removes (old sessions' messages and transcripts, old
system events) in the monthly files of `~/.boros/archive` before deleting it; off, it is deleted as before
([disk](disk.md)).

`release.stepTimeoutMinutes` (default 20) is how long one step of boros's own release (a git or GitHub call, the
wait for the merge lock) may take: past it the release is abandoned, notified and tried again on the next tick
([releases and rollback](releases-and-rollback.md)).

A spend-rate alarm watches what sessions that are not fangs spend (HEART-168): when they raise the session (5-hour)
window more than `spend.alarm.windowPct` points (default 10) within `spend.alarm.minutes` (default 15), or one of their
roles spends more than `spend.alarm.roleUsdPerHour` USD (default 15) in an hour for each card under way (at least one;
FIX-255, so five cards' reviews are normal traffic), boros sends one time-sensitive heart.problem saying what it
paused, the background spend per hour that holds, and the top roles with their cards and session counts. That alert is
its spend-rate incident's opening notification (ADR 0096): when the alarm fires again while that incident is open,
boros sends nothing and only logs it. It pauses only background work: scope questions, research, and sessions for no
card or a card not under way. What a card under way needs to finish still starts (its reviews, verifications, rescues
and judge answers; CI fixes and conflicts are its fang's own turns), and so do fangs and the chats. If spend keeps
rising during the pause (what was spent since the alarm is over the limits again), new card starts wait too (a card's
first fang; cards under way go on), with a second notification. The window's level alone never fires it, and the spend
that fired it never fires it again. The pause lifts by itself after `spend.alarm.coolMinutes` (default 30);
`spend.alarm.keep: true` keeps it until it is turned off again. `inspect_scheduler` and the project's status file show
the current spend rate and the pause. The header also says why nothing runs while a card is Ready (quota window used
up, offline, update draining, eat stopped), from `GET /api/state`'s `idleReasons`.

Each session records the size of its fixed prompt at its start (HEART-179): the approximate tokens of every part boros
controls (its instruction pieces, the project's rule files loaded in every session, the skill and plugin listings, the
inspector tool definitions) and, once known, the real input tokens of its first model call. `inspect_prompt_sizes` and
the project's status file show each role's average over the last 7 days with its heaviest parts. When a role's
sessions of the last `detectors.promptGrowth.recentHours` (default 24) average more than `detectors.promptGrowth.pct`
percent (default 20) over its sessions of the `detectors.promptGrowth.days` before (default 7, at least three
sessions), boros opens a warning incident for that role, which sends one passive heart.problem (stored in the inbox,
never pushed; ADR 0096). A role that grows again while its incident is open only raises the incident's count; it is
told again only after that incident resolved, once the growth stopped holding for `incidents.quietMinutes`.

A fang session keeps everything it was told, so its later turns are deltas (boros#1283): a `### ` section of a turn
(such as the related cards) that the session already received unchanged is left out with a one-line note, a changed
acceptance criterion or write scope is sent whole, and every delta turn still names the branch, the pull request and
the hard constraints (write scope, Constitution). A session with no record of what it was told (a new one, a restart
or rescue, a switch to another AI) gets the full turn. The record is in memory only, so a heart restart sends full
turns again.

An eating project promotes backlog cards by itself (ADR 0073): a backlog card a Ready card depends on, and, once the
lowest milestone with open work has fewer open cards than `scheduler.wavePromoteAt` (default 3; 0 never promotes a
wave), the next wave: the lowest milestone, in version order, that still holds near-term backlog cards, never more
than one milestone past the lowest one with open work. Waves follow until no near-term card is left, the last
milestone's own included (ADR 0110). A near-term card without a write scope or criteria is pulled: boros opens its
card chat in autonomous mode, where the head checks it against main and the other cards, plans it and promotes it,
interviewing it only for an open product or design decision; no pull opens while the session window is at
`feast.stopAtUsage`, and at most `interview.maxParallel.autonomous` run at once. Each promotion comments on the issue
why and is in the digest's undo log; the digest also lists what each pull did and the pulls waiting for your answer or
failed. To hold a card back from its wave, move it to the `long-term` lane or a later milestone. A
long-term card is never promoted or started by boros (ADR 0109), not even when a Ready card depends on it: that Ready
card waits, named once in the digest and to the head (and in a bite's answer and `inspect_scheduler`), until you
promote the long-term card with `promote_card` or move it to the near-term lane. Only you do: a head's `promote_card`
or lane change of a long-term card runs when you ask for it in that chat, and is refused in any turn you did not start
(a wake-up, an operator, an analysis proposal applied by itself). The waiting card does not hold back the next wave,
other cards' files or a circuit breaker's half-open try.

Every scheduler hold declares its remedy (boros#1424, ADR 0101): the error budget, an open or half-open circuit
breaker, a red main, a wait for files and a spec not on the default branch each say what ends them and when (an ISO
time or `unknown`): `inspect_scheduler` lists each hold with its reason, its remedy and the cards it holds. A hold
whose remedy is not in flight (no fix card running or startable, no half-open try possible, a lease whose card no
longer runs) degrades to one slot: in an eating project, one card it alone holds starts at a time, and its
reason says `nothing is fixing it now, so it degrades to one slot`. The kill switch and a spec hold never degrade.
After `scheduler.idleAlertMinutes` (default 15) with free slots, quota available and Ready cards but no card started,
the `idle-with-work` detector notes it once to the project's head and adds one digest item naming each hold and how
long it held; it does not repeat for the same idle stretch. The digest (one note per day) and `inspect_scheduler` show
the idle minutes by hold cause. An eat whose Ready cards are held only until a known time (a quota wake-up, an open
breaker's half-open try) does not finish: it waits, and its cards start at the tick after that time.

Codex is a fallback in every default role once enabled. Custom chains keep their own choices. The Head uses a
private, per-turn MCP connection for its assigned tools. Quota comes from the authenticated Codex app-server.
A missing reading stays unknown.

**AI** opens with the model and runtime picked for each role, the fallback order and why earlier choices were
skipped. Each role has a default and may have separate choices by risk. The runtime is the program that runs
the model. **Runtime setup** shows the next step and quota for each runtime. Missing readings show as unknown.
Enabling a runtime asks you to confirm its name. **Add AI** adds a model to the catalogue without assigning it
to a role.

Expand **Advanced** to edit routing, effort, models offered and cooldown. **Tools** lists the status of each runtime
and the health and quota of each AI. **Add AI** offers models from installed subscription or local runtimes.
The page saves additions, effort changes and removals in order. Each uses the latest catalogue. Before removing
an AI, the page names the cells that use it.

**Routing** is the role × risk matrix. Tap a cell to edit its chain. Each cell says whether it has its own chain
or inherits the row default. It shows why the first choice was skipped (resting, not installed, not isolated,
a missing capability, a runtime that is off, the author's family). **Save** checks your edits against the latest
matrix, including any row defaults changed in another tab. If a role would have no usable AI, you can cancel
and keep editing. Saving asks for Face ID and sends only the fields you changed plus a revision.
If AI settings change after the preview, the heart refuses the stale save. Review the draft and save again.

**Who takes this?** shows each role's chain for a card (`project/CARD-1`) or a risk. Settings files that use
the AI list or the older roles matrix still load with the same picks.

A review costs about as much as the fang it reviews, so the default matrix routes it by the card's risk (HEART-171):
a low-risk card's review goes to the cheaper `claude-sonnet`, a medium-risk one to `claude-opus` and a high-risk one to
Codex first (once enabled), then `claude-opus`. The verifier, which checks a review's blocking findings, plays the
review role at the same risk and starts only when the review raised a blocking finding; a review without one starts
no verifier session.

**Review rounds** (ADR 0107, ADR 0117) continue while they make progress: a round makes progress when the open blocking
findings of the pull request, counted by identity in the review ledger, fall below the previous round's.
`quality.maxReviewRounds` (default 2, a whole number from 1) is how many reviews a medium or high risk card's fang
fixes; every later fix runs on the rescue role's model, in a clean session briefed with every review's findings, and a
retry of a card that reached that level starts at it. A low-risk card's fang fixes every round that made progress: from
that level on, only a round that made none goes to the rescue role's model. Two rounds in a row without progress stop
the card for `review_exhausted` so blocked-card triage splits it. `quality.reviewRoundCap` (default 5, a whole number
from 1 to 50) is the absolute bound: at that many rounds the card is stopped and split the same way, whatever the
progress. A card that cannot be split (it writes one file, it is already a piece of a split, or its replan gives one
piece) gets one final clean round by the strongest AI (the rescue role) with only the open findings instead; if its
review still asks for changes, the card goes to the digest with its reason. The card's `tokenBudget`, spent by the fang
and the rescue sessions that fixed its reviews, bounds the rounds too: reaching it stops the card for
`budget_exhausted`. Cards the heart drafts itself (a lessons file's consolidation, a prey adoption, a spec's docs card)
get `cards.defaultTokenBudget` like any other card; one stored earlier with the placeholder budget of 1 is read as
`cards.defaultTokenBudget` too (`baseBudgetOf`). A confirmed correctness, security, acceptance or docs finding still
open never merges.

**Daily upkeep** (ADR 0117): `lessons.cardsPerDay` and `sweep.cardsPerDay` (default 1 each, a whole number from 1)
bound the upkeep cards a project gets in a rolling day. One lessons consolidation card covers every lesson file due
(`lessons.consolidateAfter` lines added, or more than `lessons.maxLines` lessons), and `lessons.cardsPerDay` also
bounds the lessons pull requests; one sweep card covers every sweep area due of a repository (taking items from each
area in turn, at most `sweep.cardMaxItems`, or one per area when more are due). A file or area left out waits for the
next day; no other card ever waits for a lessons file or its consolidation card. The digest's last line shows the
week's spend: the cost of each merged card grouped by its review rounds, and the share of upkeep and of rescue sessions.

`quality.dualReviewRisks` (default `[medium, high]`, a list of risks, ADR 0105, refined by ADR 0108, boros#1522,
boros#1533) are the risks whose pull request's first review has two reviewers of different model families, when the
review row has two usable. The first is the review row's pick as above; the second starts with it only when the row
resolves another family than the first one's then (usable, and not every AI of that family resting). Each reads the
whole diff on its own; their findings are merged and deduplicated (the same claim at another place becomes a sibling),
then verified once and sent to the fang as one list. With only one family usable, one reviewer reviews and no second
session starts; when it shares the author's family, the same-family note goes on the pull request as for any review. A
reviewer that leaves without a review (refused for quota while the other one reviews, or whose session lands on the
first one's family because the other became unusable meanwhile) leaves the round to the other one, which completes it
with its findings. Later rounds, and the first review of a card of another risk, have one reviewer. `[]` turns the dual
review off.

**Review rules** (`routing.reviewRules`, #1280) prefer a given reviewer for some work, by name and in order. A rule
matches a review when the implementer's AI has its `implementer` runtime, model or family and the card's risk is one of
its `risks`. The review then goes first to the catalogue's AI that plays `prefer` (runtime, model and effort when set).
If no such AI is in the catalogue, or it cannot take the work (resting after a used-up quota, its runtime off or not
installed), the review row's chain decides as usual. A rule ignores the row's `alternateFamily` unless it sets
`otherFamily: true`. A model override on the review session wins over any rule. Each case is written in the review
session's routing note: the rule that matched, the override that won or why the rule fell back. The defaults ship one
rule, `astra-high-for-sol`: medium-risk work written by `sol` is reviewed by `astra` at high effort on Codex, once an
AI like that is in the catalogue. Set a rule to `null` in your settings to remove it.

## Running on battery

boros watches the Mac's power source on every tick (boros#1555). When it switches to battery with cards running, you
get one notification for that battery period. Below `scheduler.batteryMinPercent` (default 20, a whole number from 0
to 100; 0 turns the hold off), no new card starts (an eat's pick, a bite, a resume or an express fix), and each
running card's work is committed on its branch. A card awaiting approval, a card without a worktree and a card whose
worktree is broken are left as they are: none is committed, and the notification does not count them. Its fang
finishes the turn it is in and then waits. The hold's reason
(in a bite's answer, `inspect_scheduler` and the daemon log) names the battery level. Your eat state never changes:
an eat stays on, and a bask or an eat that is off stays as you set it. When AC power returns, or the charge rises above
the threshold, paused cards continue and new cards start again by themselves. If boros cannot read the power source
(another platform, `pmset` failing), it holds nothing and logs one warning.

## Cards that share files

Two Ready cards whose write scopes overlap may run at once: the later one to merge resolves the conflict in its
conflict remedy, where a conflicted lockfile (`pnpm-lock.yaml`, `package-lock.json`, `yarn.lock`) is regenerated by the
package manager before the fang sees what is left. A card that changed files outside its own write scope that only a
running card's scope holds is not stopped `out_of_scope`: it waits, its slot free, until that card ends, then its scope
is widened with them and it goes on (FIX-222). It never reaches the digest for that, and of two cards that changed
each other's files only one waits. A card's own changelog fragment (`brain/changelog.d/<card id>.md`, the id's `#`
written as `-`) never counts as outside its write scope, listed or not (boros#1452); another card's fragment does.

- `scheduler.sharedFileConcurrency` (default 2): how many cards may write the same file at once; 1 makes every
  overlap between two writing cards wait. Only cards that write count (boros#1426): a running card in CI, in the
  merge or waiting for its review (status Review, Awaiting approval or Merging, an open `ci`, `merge` or `review`
  phase, or a quota pause of its reviewer, with no fang or fix turn under way) takes no place on its files, even at
  1, so cards looping in the merge never hold others back. Markdown files under `docs/` follow
  `scheduler.sharedDocsConcurrency` instead. A
  file a card moves, splits or deletes never counts as shared (HEART-169): the card holds
  it alone until it merges, and other cards that write it wait for it, with that reason. boros knows it from the
  card's title, description or criteria (a sentence with move, split, delete or rename naming a file of its write
  scope) or from its branch (`git diff --name-status` shows the file renamed or deleted). That hold stays exclusive
  whatever the card's phase or the file's path, a mergeable path included, and whichever project's card it is when
  projects share a repository.
- `scheduler.sharedDocsConcurrency` (default 4, boros#1426): the same limit for Markdown files under `docs/`
  (`docs/**/*.md`, or a pattern of Markdown files there such as `docs/adr/*-notes.md`; a folder such as `docs/**`
  keeps the ordinary limit), whose conflicts are cheap to resolve at merge. The conflict-share feedback lowers only
  `scheduler.sharedFileConcurrency`, never this one.
- `scheduler.mergeablePaths`: globs whose overlaps never block, besides lockfiles, changelogs (`CHANGELOG.md`,
  `changelog.d/`, `.changeset/`) and boros's heart module registry, `boros:apps/heart/src/heart/registry-modules.ts`
  (HEART-176: built in, one import line per module, so two cards that add different heart modules never wait; the
  setting cannot remove it). `<repo>:<glob>` applies in that repository only. boros's defaults list its two
  settings registries, `boros:packages/shared/src/settings.ts` and `boros:brain/defaults.yaml` (ADR 0080): each
  settings section has its own schema and defaults files, so two cards that add different sections never wait, and its wiring files `boros:apps/heart/src/heart.ts`,
  `boros:apps/heart/src/heart/support.ts` and `boros:apps/heart/src/pipeline/runner.ts` (implied by a new module, below).
- `scheduler.impliedScope` (FIX-229): rules, keyed by name, of files every card of a kind needs. A scope entry that
  matches `when` (and no `except` glob) also writes each file of `add`, where `{card}` is the card's id, `{dir}` the
  entry's folder, `{base}` its name without extension, `{ext}` its extension and `{unnumbered}` its name without its
  leading number; with `onlyNew`, only an entry naming a file the repository lacks (or a pattern) implies. The
  defaults give a `brain/` card its changelog fragment, a migration the registry, an ADR path any free number, a
  source file its sibling test and a new heart or runner module its wiring files. The rules are read by
  `scheduler/implied-scope.ts`: `create_cards`, `promote_card` and the replan add what a card's entries imply to its
  write scope (a split piece only what the split card's scope covers, its own fragment named by its own id), and the
  cap never counts an implied entry, at creation, at promotion, in a replan or before a card starts (boros#1103).
- `scheduler.exclusivePaths`: globs two cards never write at once, besides existing migrations (`migrations/`,
  `migrations.*`). Adding a numbered migration never waits (ADR 0057): a scope naming a file that does not exist yet
  (`db/migrations/0020-what.ts`, or `db/migrations/*-what.ts` for whichever number is free) and the registry next to
  the folder (`db/migrations.ts`) are shared by any number of cards. When a card merges, the heart renumbers its new
  migrations after the highest on the default branch (in merge order, their `version` and every reference with
  them) and merges the registry keeping both sides' lines; a scope over the whole migrations folder, or one that
  names an existing migration, still waits. Two folder scopes overlap on an exclusive path when the repository tracks a matching file under
  the shared folder (read with `git ls-files`, every 5 minutes and after each merge; if it cannot be read, every
  folder overlap waits). Two cards whose plans name the same code symbol in backticks, refactor cards, and a card on
  a file another card moves, splits or deletes also wait.
- `scheduler.maxConflictShare` (default 0.3): when more than this share of the project's last 20 merges needed
  conflict rework, the shared-file limit drops by one; it goes back once the share falls under half of it. Each move
  is a note in the digest.

`rattle` lists each Ready card that waits for a file (`- waits: …`) with why and how many rounds it waited, and the
digest's "Did not run" says the same. A card that waited more than 2 rounds goes ahead of later cards that would take
the same file, and its whole write scope (except the files whose overlaps never block: lockfiles, changelogs,
boros's heart module registry and `scheduler.mergeablePaths`) is reserved for it until it starts: no later card takes
any of those files, so cards that keep taking its other files cannot starve it (FIX-99). The reservation holds only
while the aged card could start once the files it waits for are free: it is next for all its files and waits only
for running cards. An aged card that waits behind another aged card's reservation holds nothing, and smaller cards
take its other files meanwhile (HEART-160); it reserves again once it is next. The cards held back say so:
`src/heart.ts is reserved for HEART-106 until FIX-23 ends`. Every path that starts a card respects reservations: eat,
Self-consumption, a resumed card, an urgent or critical fix, and `bite <id>`, which answers with the reservation
instead of starting the card. Cards that touch no reserved file keep filling free slots, and two aged cards on the
same files start in their priority order.

To see where the queue is stuck, `boros status <project>` (rattle), the project's status file (`cards.md`, under
`## Queue`) and the inspector's `inspect_scheduler` show the agent slots the project uses against
`scheduler.maxAgents` (and how many every project uses), then the files that hold the most Ready cards, up to five,
each with the cards waiting on it and the card holding it: a running card whose end frees it, or an aged card the file
is reserved for (`src/heart.ts: held by FIX-23; waiting: HEART-106, HEART-110`). The holders are the scheduler's own
planBatch decision over every Ready card it could pick, whether the project eats or not (HEART-161).

Write scopes follow the code (FIX-107). Before each tick plans, and again whenever a card starts (eat, `bite <id>`
on a project that is not eating, a resume after a restart, an express fix), a Ready card's plain paths (never globs, never other repositories' paths) are read against the project's default
branch, counting only merges since the card was planned or last refreshed:

- a file a merge split into modules, keeping the file, adds the modules; a file a merge renamed or split and deleted
  is replaced by where its content went (git's rename, or new files holding at least half of its lines);
- a changelog a release assembles from `changelog.d/` fragments (such as `brain/CHANGELOG.md`) is dropped;
- a file deleted with no successor is dropped; a path never on the default branch is a file the card creates and stays.

Each change is a comment on the card ("Write scope refreshed") and an `update_card` entry in the undo log. When a
deleted file's content went nowhere clearly, or the refresh would leave the card with no path, boros's judge decides
(replace, drop or keep the path; keep the old scope or block the card) and the card does not start until it has;
nothing is added to a scope without that decision. On the first boot with FIX-107, every backlog and Ready card of
each project is refreshed once (kv `scope-refresh.once:<project>`); a backlog card's unclear paths are dropped
instead of asked about, since it is planned again when promoted.

A Ready card's folder glob (`dir/**`) over a folder that other Ready or running cards write is narrowed by the same
refresh (HEART-160): to the folder's tracked files the card's text names; else, by rule, to the one file its text
points at (its file name, with spaces for its dashes, the card's own changelog fragment or file, or an ADR the card
cites by number; FIX-234); else by a model of the `scope` routing role (claude-haiku, then claude-sonnet, by
default), which reads only the card and each file's first lines, with no tools, inspector or project rules; a
question it leaves unanswered goes to the judge. The card
does not start (so it reserves nothing) until the folder is narrowed. The tick's pass over every card asks no model:
a model is asked only for a card the scheduler picks to start, at most `scheduler.scopeNarrowings` (default 2) at a
time with as many waiting their turn; a card picked while those are taken is held out of planning until one ends.
Folders of migrations, changelogs and lockfiles stay whole; each folder glob is narrowed once, and a folder the model
keeps stays. Before a card starts, a folder glob counts toward `scheduler.scopeCap` as the files it matches on the
default branch, so a card whose folders hold more files than the cap is split by a replan session first (a spec-backed card is not: the head is told to split its spec phase). A card
whose split fails does not start above the cap: it waits, and the head is told once, until its write scope changes.

A refresh changes only the write scope of the card as boros knows it when it saves, never its status: a card that
was closed (done or cancelled) while the refresh read git or waited for the judge is left untouched, issue and board
alike, and a card whose scope was edited meanwhile is refreshed again at the next pass (FIX-131).

## Quota readings

boros never calls a model only to read quota. It reads the quota from the work agents already do: Claude's rate limit
events and its refusals, and Codex's rate limits. A Codex AI entry's model (`-m`) and effort (`model_reasoning_effort`: low, medium, high, xhigh; `max` is not passed) go to `codex exec`. Each reading is stored as a fraction of the window (0..1), with its
time and its source.

- A window's reading expires at its reset time, or once it is older than the window. With no newer reading, the
  window shows "unknown since <time>" in the app, the digest and the head's status file. Eats then resume as after
  a reset, and self-consumption keeps starting cards: unknown usage never stops dispatch
  ([ADR 0090](../adr/0090-self-consumption-without-reserve.md)).
- `runtimes.<runtime>.plan`: your subscription plan, e.g. `max-20x`. Change it when you switch plans: boros
  clears that runtime's readings and notes "plan or limits changed" in every project's digest. boros does the same
  when the runtime's use drops without a reset, or when it accepts work while its window is stored as used up.
- A Codex usage-limit error pauses work for quota without spending crash retries. The adapter checks the
  account windows over the local app-server. Concurrent cards and models share that refusal until the reset
  or an earlier reading shows capacity. If the window is unknown, the adapter suppresses duplicate launches
  for one minute and the normal quota retry schedule applies. A nonzero exit alone is still a failure.
  While a card waits, the heart checks stale quota readings even when no eat is active.
- Runtimes with a read-only quota reader (Codex, and Claude since ADR 0094) are read without a model turn: at boot, on
  the tick for the runtimes cards run on (and every runtime while work is paused for quota) once their reading is
  older than `feast.quotaReadMaxAgeMinutes` (5), and before a card or its review starts, for every enabled runtime
  (whether or not anything runs on it), when the reading is unknown or that old. A reading one of whose windows
  expired (its reset time passed) since the reader last ran is read again at once, however young it is: on the next
  tick for every enabled runtime, and before the next start (boros#1349). A start that finds a read of the runtime
  already under way (the tick's) waits for its answer instead of starting on the old reading; when that read began
  before the reset and still answered with the old window, the runtime is read once more before the start goes on. A
  reading's age is counted from when its windows were really read: clearing a window's use at its reset (or on
  `boros resume`) never makes it look current. The boot read is awaited; the tick's read
  runs in the background, one round at a time, so a slow reader never holds the tick up (the next tick plans on the
  reading as it stands). A read that has not answered after `feast.quotaReadTimeoutSeconds` (30) is abandoned; the
  reading stays as it was, the heart log warns once per cause, and the reader's last failure (cause, with secrets
  masked, and time) shows in `inspect_economy` and the status, beside when the kept reading was read, until a read
  succeeds.
- A refusal for quota names when the window resets. Claude names only a clock time ("resets 1:30pm"), so boros reads
  it as the reset happening now when that time passed less than `feast.quotaResetGraceMinutes` (15) ago, or lies
  within a window's length of the last reset the runtime reported: the work tries again a minute later, never the
  next day. Otherwise it is the next time the clock time comes round, if that is within one window's length; a reset
  further away is unknown. A refusal within 15 minutes of a `usage.reset` is the provider lagging behind its own
  reset: it is not stored as a reading (nothing pauses on it), and a minute later everything waiting on that window
  tries again; a second refusal after that pauses as usual. Work paused for quota tries again every `feast.quotaRetryMinutes` (15) whatever the reset
  time says, and continues as soon as a try is accepted.
  A card blocked with cause `quota_loop` (refused again within a minute of each of its last three resumes) is
  retried by itself: it goes back to Ready on its branch when the window resets (plus a minute), or after
  `feast.quotaRetryMinutes` when no reset ahead is known. A retry refused again waits for the next reset the same way,
  so it is retried at most once per reset, and the Waiting on a human detector leaves it alone while that retry is pending.
- A head chat's turn the runtime refused for quota (a project's chats, a card's chat and the global head) moves to
  the next eligible AI of the `head` routing chain at once (ADR 0031): the AI that refused rests until its reset, and
  the same message (kept once in the chat) goes to the next AI that is enabled, installed, passed the isolation test,
  is not resting and whose runtime's quota reading shows no used-up window, seeded with the chat's last messages. A
  model chosen for the chat by hand rests like any other. The new AI is told which tool calls the refused turn had
  already made, and an action it already ran is not run again. Each AI of the chain is tried at most once per turn,
  and the chat's log names every AI passed over and why. When none is left, the chat says that no AI of the chain
  can take the turn, and boros sends the message again by itself after the window resets (plus a minute) or at the
  next try (`feast.quotaRetryMinutes`), whichever comes first, also across a restart. In the Boros
  Head chat the pause is not a chat message (boros#1600): the narration of the quota refusal (boros#314) says it,
  with the reset time when the provider gave one, and its end is the narration of the window's reset
  (`quota.reset`), by the rules below. A free or a card chat is still told when its message is sent again. Claude's
  "Prompt is too long · automatic compaction failed: You've hit your … limit · resets …" is read as that quota
  refusal, not as a context overflow, and never shows as the head's answer.

  A window's refusal in the event log (per runtime and window; boros#1600, ADR 0112). The log holds the window as
  **clear** or **refused**: it is refused when its open-pause record exists, or (a refusal an earlier release
  recorded) when the last of its `quota.refused` and `quota.reset` events is a `quota.refused`. A restart and an
  event that could not be stored leave the state as it was. An accepted try is a turn of work that was paused for quota (a card, a review, a research,
  a judge or a head chat) and that the runtime took. It counts for the runtime that took the turn, and only that
  one: when the paused runtime refuses the try again and another AI answers it (a fallback), the window of the
  runtime that refused stays refused. It counts for every window of that runtime, since a turn the runtime took
  proves room on both: each window of it the log holds as refused ends, whichever refusal the work itself waited
  on.

  | State | Refusal | Announced reset (see below) | Reset time passed with no call of boros in the window | Accepted try | Failed try (an error that is not quota) | Limits changed |
  | --- | --- | --- | --- | --- | --- | --- |
  | clear | `quota.refused` → refused | `quota.reset` (the usual reset), stays clear | nothing | nothing (a **duplicate** of the try that ended the refusal, or one that is **late**, after the reset), unless the stored reading says the limits changed: then `quota.limits_changed` | nothing | `quota.limits_changed`, stays clear |
  | refused | nothing for the same reset time (a retry refused again, a replayed refusal); `quota.refused` again when the reset time differs | `quota.reset` → clear | nothing, stays refused: only an accepted try ends it | `quota.reset` → clear, once; when the stored reading says the limits changed, `quota.limits_changed` first and then `quota.reset`, so the narration says that the work resumed | nothing: the work stays paused and tries again | `quota.limits_changed`, stays refused: the readings are cleared, and the work that waited is not yet taken. Its next accepted try records the `quota.reset`; a refusal it meets is recorded as a new `quota.refused` |

  The clock alone never records a reset. A reset is **announced**, and recorded as `quota.reset`, in two cases, once
  per window and reset time. A reading of the runtime shows the window's next reset time: no call is needed. Or the
  reset time of the stored reading has passed, by less than the window's length, and boros made at least one call on
  that runtime since the window started (the tick's check, `checkResets`): boros can only say a window it consumed
  has reset. A window boros made no call on, a refusal that named no reset time and a reading whose reset passed
  more than a window's length ago record nothing when the time passes: a refused window then stays refused until an
  accepted try ends it, and the paused work still tries again every `feast.quotaRetryMinutes`.
  A change of limits never stands for the reset, whether it is recorded before the accepted try (a reading the try
  itself reports before its answer) or found by it, so the work's resumption is always narrated as `quota.reset`.
  A refusal that comes right after a window's reset is tried again a minute later (FIX-253): that retry is no reset
  (the tracker tells its reset listeners `retry`, not `reset`) and records none, so the window stays refused until the retry is accepted, and a retry that fails or is refused
  again changes nothing. A restart keeps the state: the first accepted try of the next heart ends a refusal the
  previous one recorded. The next heart records a refusal it meets again even with the same reset time (which
  refusals were already told is in memory). A `quota.reset` that could not be stored leaves the window refused,
  also after a stored `quota.limits_changed`, and the next accepted try records it. A try that ends accepted while
  another turn was refused meanwhile still clears the window: the work that waits tries again at once, and a
  refusal it meets is recorded as a new `quota.refused`, so the log ends on the provider's last answer. An open
  pause is current state, not log history: the heart keeps a small record per runtime and window (kv
  `quota.open:<runtime>/<window>`) from the refusal until its reset, so pruning system events
  (`disk.systemEventDays`) never decides whether the end of a pause is narrated: the accepted try after the refusal
  event was pruned still records one `quota.reset`, and a retry refused again against the same reset leaves the
  record as it is.
- A review or a rescue round the runtime refused for quota is a quota event, never a crash (boros#1298): the refusal
  is recorded once in the event log as `quota.refused` (its window, `session` or `weekly`, and its reset when known),
  (a runtime that replays the same refusal, or a retry refused again against the same reset, adds none) and the work
  moves at once to the next eligible AI of its role, the session's log saying it fell back for quota and naming the
  window. An AI whose runtime's quota reading shows a used-up window is not eligible. With no eligible AI left, the
  card pauses for quota like its fang, with the reset recorded, and resumes the same review by itself after it.
  Refused again within a minute of each of its last three resumes, it stops with cause `quota_loop`, retried after the
  reset of the window that refused last as above. A resume refused at once (no tokens, under 5 seconds) is not such a
  refusal: it backs off (1 minute doubling, 30 at most, plus up to a minute of jitter) and never counts toward
  `quota_loop` (ADR 0051). A rescue round parked for a reset more than a day away did no work and gives back the
  rescue level it recorded: the card's next run reaches it again after `quality.maxReviewRounds` rounds. None of this counts as a crash attempt. A review that failed for any other runtime error is run
  again. Neither is ever sent to the fang as review findings.

## Nightly grooming's guard

A grooming session (HEART-33, [ADR 0104](../adr/0104-ouroboros-loops.md)) acts through the head's card actions, each
audited with undo, but a guard (`apps/heart/src/loops/grooming-guard.ts`, boros#1187) lets only some of them run:

- `create_cards`, `update_card` and `cancel_card`, and only on Ready and backlog cards of its own project that no run
  holds (a card whose run is starting still reads Ready). A `promote_card`, a command, an action that waits for the
  user, any other action, or an action on a running, in-review or done card is refused before it runs or waits. While
  an allowed action runs it holds its cards in the heart's `editing` set: no run starts on a held card, and the user's
  edit, model pin or close of it, which take the same hold, are refused until it ends. Another chat's `update_card` or
  `cancel_card` does not take that hold, so it is not kept out.
- An `update_card` never changes `priority`, `rank` or `priorityCritical`: the order is the heart's critical path.
- An `update_card` never moves a long-term backlog card to the near-term lane: only the user releases a long-term card
  (ADR 0109), and the tick promotes near-term ones. Parking a near-term card in the long-term lane is allowed. The same
  holds outside grooming for every session's action the user did not ask for in its chat.
- An `update_card` may add acceptance criteria and write scope entries, never take them away. One that drops or
  replaces a criterion, or leaves out part of the write scope (an entry the new scope neither lists nor covers),
  narrows the card, however many criteria and entries it ends with, and is a split: the HEART-114 replan
  (`Heart.replan`) runs instead of the edit, with what grooming sent as its proposal for the card. The replan narrows
  the card in place and creates its remainder as new cards chained to it by `dependsOn`, each audited with undo. For
  grooming the replan is limited:
  - it makes at most as many new cards as the cap leaves: an answer with more pieces is refused and asked once more,
    and no card is created;
  - the pieces of a backlog card stay in the backlog, in its lane (a split never promotes);
  - of the cards that depended on the split card, only Ready and backlog ones no run holds are moved to wait for its
    last piece; a running, in-review or blocked dependent is left as it is, and the session is told;
  - a remainder created before a later step failed (the card could not be narrowed) is still counted and has its
    undo entry, and the failure names it.

  A narrowing is refused, with the reason, when it comes with changes other than title, description, acceptance and
  write scope, when the card is spec-backed (its scope and criteria are its spec's, ADR 0036) and when the card has no
  write scope yet (a backlog reminder: the replan splits by write scope, so there is nothing to split; no later step
  splits it by itself).
- A `cancel_card` only cancels a duplicate: its reason starts `duplicate of <ID>`, where `<ID>` is a card reference
  (`#12`, `web#12` or `WEB-3`) naming another card of the project that is neither done nor cancelled and that grooming
  did not create the same day. A card is never cancelled and recreated.
- `loops.dailyCardCap` (5): the cards grooming may create in one project in one day (the heart's local day), its own
  `create_cards` and its splits' remainders. Each card counts on the day it is created (its `createdAt`): kv
  `grooming.created:<project>:<day>` lists them. An action holds the place of the cards it may create before the
  first is created (kv `grooming.pending:<project>`) and gives back what it did not use when it ends; a card created
  after midnight moves its place to the new day, and is refused when that day has no room. A `create_cards` that would
  pass the cap, or a split with no room left, is refused with that reason. Every card grooming creates, a backlog card
  too, is audited with undo.
- A restart in the middle of an action loses nothing: what a stopped heart left in `grooming.pending` is settled
  against the board the next time grooming acts and when the interrupted action is resumed. The cards the action had
  made (a `create_cards` by repository and title, a split by its split record or the new cards chained to the card)
  are counted on the day they were created and given the undo entry they lack, and its place is freed. A split that
  had been saved is not run a second time.

A refusal fails the action with its reason, which the session hears, and is recorded as a note in the project's digest;
a duplicate reference that is no card reference is never quoted. A session is grooming once it is marked (kv
`grooming.session:<id>`, `markGroomingSession`): the nightly grooming runbook marks its session before it starts it,
once a night per project on the first tick inside the sleep period, and not at all while the kill switch covers the
project or its circuit breaker is open (the digest says why). The digests wait for a grooming run in progress, at most
two hours. The next digest lists what grooming did in its Grooming section: each action with its undo, each refusal
with its reason or why no session ran, then the ranked critical path of the project's Ready cards.

## The operator's budget

The operator (HEART-130, [ADR 0103](../adr/0103-operator-loop.md)) works within a budget, `feast.operator`
(boros#1455):

- `turnsPerHour` (12) and `tokensPerDay` (2,000,000): each operator turn is charged as it is sent, and its tokens
  once it ends. Past either one, over the last hour or the last 24 hours, an incident that would wake the operator
  waits in a queue (kv `operator.budget.queue`) instead; every tick looks at the queue, and once there is room the most
  severe waiting incident goes first (by the severity it has then), the oldest among equals. The spend ledger is kv
  `operator.budget.ledger`, so a restart forgets neither.
- `quotaGuard` (0.9): once the session or weekly quota window of the operator's runtime is used past this fraction,
  only flow-stopping (critical) incidents wake it; the others wait until the window has room. An unknown use never
  holds.

A new incident never takes a room that a waiting incident as severe or more could use: it queues behind it. A run asks
once more for a missing report only while the budget has room for that turn. The quota guard reads every runtime a
turn of the `operator` row may run on now: the AI a session would start on (one cooling down or resting is passed
over, as at a session's start) and each later usable link, since a turn its quota refuses fails over at once.

The blocked-card diagnosis (a card blocked for `review_exhausted` or for a stop boros could not diagnose, retried
once with the operator's instruction before the ladder's rewrite) is charged to the same budget, its turn as it is
sent, and waits for it like a warning: past the budget, or at the quota guard, no card is diagnosed, and the card is
kept from the ladder's rewrite until it is (the ladder takes it only once the diagnosis failed).
`incidents.operator.enabled` (false) turns the operator, and with it the diagnosis, on; while it is off, the ladder
takes such cards after its grace, as before.

The same switch starts the operator's schedule of analyses (HEART-83): while the operator may act (enabled, no kill
switch, no open breaker), each built-in analysis type starts by itself once its cadence has passed, one analysis per
project per tick: `backlog`, `throughput`, `incidents` and `open` every 24 hours, `messages` and `architecture` every
168 hours (the start of each is kept in the kv table, so a restart repeats none). A scheduled analysis runs in an
autonomous chat, so its proposals (a `cancel_card` among them) apply at once and are audited with undo. The API and
`boros analyze <project> <type>` start one on demand and return the measured cost of the last analysis of the type.

## Absence and the briefing

`notifications.absenceMinutes` (default 120, a whole number of at least 1) is how many minutes without a message or a
visit from you make boros count you as away. The next time you are here, and whenever you ask "how are we doing?",
the head answers from a briefing read from live state: the cards by status now, what merged and what blocked since
you were last here, and the events by kind, always with the time it was read. It never answers from what the chat
remembers. The briefing is built by `buildBriefing` in `packages/shared/src/briefing.ts`; the heart module that
gathers its events and the tool that serves it come with the sibling card boros#1708 and are not applied yet.

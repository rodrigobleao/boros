# Changelog

All notable changes to boros are documented in this file. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and boros follows
[Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

## [0.4.85] - 2026-12-21

### Added

- List every card and action that did not wait in the digest, and document the irreversible-only rule (boros#1594)

## [0.4.84] - 2026-12-21

### Added

- Apply accepted messages findings to memory and project cards (boros#795)
- Verify the irreversible merge rule against ADR 0113 and the shipped classifier (boros#1667)

### Fixed

- with no device subscribed, every notification routed to push leaves a push.undelivered:<id> kv entry that is never remov (boros#1759)

## [0.4.83] - 2026-12-21

### Fixed

- The post-reset retry timer records quota.reset without a reset (boros#1662)
- Quota recovery callers in the runner pass the first pause's window, not the refusal they waited on (boros#1699)
- One line of the new paragraph is much longer than the rest of the file's wrapped lines (boros#1748)
- update_heart and restart_heart interrupted by their own restart are replayed at boot (boros#1657)
- docs/architecture.md describes the other card.status_changed consumers (criteria-reconcile, blocked-triage) but not this (boros#1755)

## [0.4.82] - 2026-12-21

### Added

- Stop posting card, quota and operator events in the Boros Head chat (boros#1600)

### Fixed

- A restart never loses what the user asked the Head (boros#1717)
- Flaky test: src/heart/resume-merge-queue.test.ts > cards a restart interrupted resume through a full merge queue (FIX-24 (boros#1728)

## [0.4.81] - 2026-12-21

### Fixed

- A resumed head turn can restore quota for the wrong runtime after failover (boros#1706)
- The sidebar and the board tell the same story about what is running (boros#1709)
- A card paused for quota never holds the self-update or new cards (boros#1704)
- Phone notifications are readable at a glance (boros#1705)
- Spend less quota on upkeep and on late review rounds: daily upkeep cards, low-risk rescue, review round cap 5 (boros#1703)
- Pin the final clean round's session: strongest available AI, open findings only (boros#1723)

## [0.4.80] - 2026-12-20

### Fixed

- Resumed feature counts against slo.burnFeatureSlots once running, contrary to ADR 0099 (boros#1690)

## [0.4.79] - 2026-12-20

### Added

- Classify irreversible steps and wait for the user only on them (boros#156)

## [0.4.78] - 2026-12-20

### Fixed

- Session supervisor drops the rescue_history tool (boros#1652)

## [0.4.77] - 2026-12-20

### Added

- Narrate heart events from the event log through a consumer cursor (boros#314)

### Fixed

- Heart-made cards are not blocked by their placeholder token budget of 1 (boros#1622)
- Open heart-made cards drafted before the fix keep tokenBudget 1 (boros#1625)
- Low-battery notice counts cards awaiting approval as checkpointed (boros#1635)
- A reviewer's not-installed rest notice is sent only at the next fang turn (boros#1628)

## [0.4.76] - 2026-12-20

### Added

- boros handles running on battery (boros#1555)

### Fixed

- Check issue titles of sweep, lessons and docs cards for an id prefix (boros#1607)
- Lessons cards keep the id prefix in their issue title (boros#1616)

## [0.4.75] - 2026-12-20

### Added

- Grooming loops: Grooming section and critical path in the digest (boros#1190)
- Analysis report: apply and skip each proposal, with explicit proposal states (boros#1519)
- Cards with states or concurrent actions define their rules before code (boros#1524)

### Fixed

- Long-term backlog cards are never started or promoted automatically (boros#1553)
- A runtime that does not open counts as unavailable (boros#1554)
- The UI does not render the digest's Grooming section (boros#1572)
- Near-term backlog cards reach Ready by themselves, interviewed first when needed (boros#1558)

## [0.4.74] - 2026-12-20

### Fixed

- The shared review schema still documents POST /api/chats/:id/review/apply and /skip and says nothing changes until the u (boros#1552)
- No regression test covers the spec-backed over-cap skip in promoteBacklog and the pre-start check; add one in a follow-u (boros#1548)
- First review: one reviewer when only one model family is usable (boros#1533)

## [0.4.73] - 2026-12-20

### Added

- Analysis report in the UI (read-only) with the last analysis's measured cost; docs (boros#1185)

### Fixed

- The blocked-card diagnosis (operator-loop.ts:161 → blocked-retry.ts:323/348) still calls irreversibleStep(reason) withou (boros#1547)
- A fang's scope request is answered instead of echoed back as the same prompt (boros#1452)
- Review rounds continue while they make progress, then escalate or split (boros#1523)
- Fang brief says how to write files under .claude/ that the card's scope names (boros#1328)

## [0.4.72] - 2026-12-20

### Added

- Grooming loops: daily card cap setting and ADR (boros#164)
- Grooming loops: action guard for grooming head sessions (boros#1187)
- Grooming loops: nightly grooming session per project as an operator runbook (boros#1188)

### Fixed

- Triage does not stop a card just for reading the word secret (boros#1525)
- The first review finds everything before the fang fixes anything (boros#1522)
- The scheduler replans spec-backed cards, whose split is lost when GitHub reads them back (boros#1532)

## [0.4.71] - 2026-12-20

### Added

- Wire the watchdog incidents folder through its config and sandbox (boros#1501)
- Analysis sessions in the heart: analyze action, analyst chat, evidence check and proposals (boros#1181)
- Analyses from the operator, the API and the CLI; backlog type shared with nightly grooming (boros#1183)

### Fixed

- Operator sessions are stored as kind "head", so after a heart restart carryOn treats a live one as a head chat, and the (boros#1511)
- Head card action schemas live in heart code, so shared mirrors can drift (boros#1512)

## [0.4.70] - 2026-12-19

### Added

- Operator budgets, blocked-card diagnosis retry, ADR and docs (boros#1455)
- Describe the operator's budgets and blocked-card retry in the head rules and throughput runbook (boros#1495)
- Analysis sessions in boros: backlog, throughput, architecture, messages, incidents and open questions, with evidence and applicable proposals (boros#324)
- Watchdog writes an incident file at every ladder step (boros#982)

### Fixed

- The running operator is built without its shadow record, so shadow mode never applies (boros#1489)

## [0.4.69] - 2026-12-19

### Added

- Operator verification and shadow mode: quiet-check close, proposal scoring, promotion and GET /api/operator (boros#1454)

### Fixed

- Main infrastructure hold shows the red-main remedy 'its critical fix, being filed' (boros#1463)
- Infrastructure CI failures never feed the breaker or SLOs, and a main-red breaker closes when main is green (boros#1451)
- Operator does not use shadow mode or verification yet (boros#1478)
- OperatorShadow and OperatorVerifier are not built or registered in the heart (boros#1479)
- GET /api/operator is not mounted in createApp (boros#1481)
- A phase that repeats without a state change backs off, then blocks (boros#1425)

## [0.4.68] - 2026-12-19

### Added

- Operator role, incident wake-up, runbooks and four-step report acting through head tools (boros#793)

### Fixed

- The interview calls headTurn directly, skipping steps a typed chat message takes: it never records activity.last or refr (boros#1444)
- CI infrastructure failures are classified as infrastructure, with the ci.infraReruns setting (boros#1421)
- A card PR red on CI infrastructure reruns instead of looping merge sessions, then blocks with ci_infrastructure (boros#1450)
- An infrastructure failure on main reruns CI instead of filing a FIX card and holding the queue (boros#1449)

## [0.4.67] - 2026-12-19

### Added

- Save as idea: quick capture into an Ideas column, also offline (boros#73)

### Fixed

- Shared-file concurrency counts only cards writing, and docs markdown gets a higher limit (boros#1426)
- A half-open try that ends without a merge frees or closes the circuit breaker (boros#1428)
- A hold lifts when nothing is fixing its cause, and idle capacity with ready work is reported (boros#1424)
- The interview logic (create the chat, mark the idea, send the message, reopen the idea on failure) would fit better as a (boros#1445)

## [0.4.66] - 2026-12-18

### Added

- AI tab: model performance view (boros#1284)

## [0.4.65] - 2026-12-18

### Added

- Incidents, part 2c: heart problems file through the incidents service, and the docs (boros#1070)

### Fixed

- waiting-on-human quota test runs at the edge of its 60 s timeout (boros#1409)
- A burned error budget never leaves boros idle: features yield to fixes instead of stopping (boros#1399)
- ownAlertStored duplicates Notifier.sent's notifications query instead of the notifier exposing a body-aware lookup (boros#1413)
- Add the board.listed expression index migration (boros#1417)

## [0.4.64] - 2026-12-18

### Added

- Incidents, part 2b-3: postmortem rule for incidents (boros#1238)

### Fixed

- Update now: the batched update can be applied at once (boros#1390)

## [0.4.63] - 2026-12-18

### Added

- Incidents, part 2b-1: one notification per incident state change (boros#1069)
- Incidents, part 2b-2: non-critical incident notifications in the digest (boros#1237)

### Fixed

- The board SLO measures the 7-day window, not one sample at compute time (boros#1374)
- slo.board.maxStaleSeconds 60 burns the board SLO against a 60 s reconcile interval (boros#1379)
- Unchanged reconcile checks are not recorded as board listings (boros#1377)
- Features wait only while the error budget is burning now (multi-window burn) (boros#1375)
- Wire the Reconciler's listed dep to Heart.boardListed (boros#1378)

## [0.4.62] - 2026-12-18

### Fixed

- Add coverage for a severity increase while the detector signal remains continuously open. (boros#1368)

## [0.4.61] - 2026-12-18

### Fixed

- A quota event without utilization never erases a known reading of the same window (boros#1347)
- A fix merged after a release gets its own patch release (boros#1350)
- A card started by a named bite keeps its pass through its own automatic retries (boros#1351)
- Codex quota is read again while it matters (boros#1349)

## [0.4.60] - 2026-12-18

### Changed

- Reduce prompt context per round with measured deltas (boros#1283)

### Fixed

- Quota and tick-step tests assume the tick awaits the quota read (boros#1334)
- usage.weekly_reserve notification event is no longer sent (boros#1339)
- Make the system event retention age a user setting (boros#1338)

## [0.4.59] - 2026-12-18

### Fixed

- Local Git subprocesses can outlive a runner deadline (boros#1274)
- claude-tools.test.ts Codex inspector test fails inside the fang sandbox (boros#1288)
- A hung GitHub status write blocks every later write of the card and no deadline frees it (boros#1297)
- Runtime setup still directs users to Settings to enable a runtime (boros#1271)
- Refresh the acceptance-test map after review fixes and rescue rounds (boros#1273)

## [0.4.58] - 2026-12-18

### Added

- Blocked-card triage consumer: idempotent event cursor and retry on the card's branch (boros#1278)
- Read Claude plan quota with a read-only reader, and read quotas periodically while work runs (boros#1300)
- Blocked-card triage: retry limits, escalation, split/replan, irreversible guard and docs (boros#1296)

### Fixed

- Quota refusal during review is treated as quota, not crash (boros#1298)
- Splitting a card that already has work never destroys it (boros#1299)
- A card run whose fang never gets a turn is caught within minutes, not after hours (boros#1243)

## [0.4.57] - 2026-12-18

### Added

- Record and expose actual model performance from event history (boros#1282)
- Configurable review routing: prefer a stronger reviewer for medium-risk work (boros#1280)

### Fixed

- Reconcile contradictory acceptance criteria, write scope and required tests (boros#1277)

## [0.4.56] - 2026-12-18

### Added

- Start rescue rounds in a clean session with a consolidated brief (boros#1281)

### Fixed

- Head falls back to the next eligible runtime when Claude context compaction fails due to quota (boros#1285)
- Make review rounds converge with a stable findings ledger (boros#1279)

## [0.4.55] - 2026-12-16

### Fixed

- improve AI setup, guard routing saves and recover sandboxed Sweep commits (#1270)

## [0.4.54] - 2026-12-16

### Fixed

- pause Codex cards on usage limits and share quota recovery across models (#1267)

## [0.4.53] - 2026-12-16

### Added

- AI gets its own top-level page out of Settings (boros#1255)
- Codex runtime reports its real login state and the GPT models it offers, and passes model and effort through (boros#1253)
- GET /api/routing explains runtimes, models and AI states in plain English with setup steps (boros#1254)

## [0.4.52] - 2026-12-16

### Fixed

- resume interrupted cards and named bites with Codex fallback (#1258)

## [0.4.51] - 2026-12-13

### Fixed

- eat-lock test pokes the removed feastingActive field (boros#1234)

## [0.4.50] - 2026-12-13

### Added

- Head memory: inject memory into head, global, operator and judge sessions (boros#1184)
- Error budget policy: when an SLO is burned, boros fix cards go first and features wait (boros#1199)
- Head memory: memory API for the UI and CLI, and items proposed by the daily review (boros#1186)
- Show the SLOs in the digest and serve them to the UI (boros#1200)
- UI: SLO panel on the home and the digest page (boros#1201)
- Work without GitHub up to the merge: local merge queue, integration branch, field-level resync on return (boros#695)
- Error budget policy: a burned SLO puts boros fix cards first and makes features wait (boros#1191)

### Fixed

- bite refuses to start a card during the offline start window (boros#1221)
- cardHold still says nothing new starts offline (boros#1226)
- restoreSiblingFiles reverts main's merged work when a card started from a stale queue base (boros#1230)

## [0.4.49] - 2026-12-13

### Added

- Head memory: store and schema in the settings repository (boros#317)
- POST /api/cli/inspect runs the head inspector's tools for the CLI (boros#328)
- Head memory: remember, update and forget head actions with digest and undo (boros#1182)
- Activity and Incidents tabs; head chats without heart log lines, with streaming, stop and queued messages (boros#799)
- SLO module: compute boros's five SLOs over 7-day windows with an error budget (boros#372)
- `boros inspect <tool> [args]` in the CLI (boros#1180)

### Fixed

- waitInstead compares waitFor names with card ids literally, so an issue reference never frees or adds a dependency (boros#1196)
- create_cards, promote_card and the replan add implied files to a card's scope (boros#1103)
- promote_card and update_card leave id placeholders in write scopes (boros#1197)

## [0.4.48] - 2026-12-13

### Added

- A card that moves, splits or deletes a file others write takes that file exclusively (boros#968)

### Fixed

- Implied write-scope rules in settings, not counted by the scope cap (boros#920)
- Card creation replaces id placeholders in write scopes and refuses dependency cycles (boros#1102)

## [0.4.47] - 2026-12-13

### Added

- Bite split button with model dropdown in the UI (boros#1076)
- Card timeline: record runner phases and quota pauses (boros#1124)
- Resolve card references in the CLI and server endpoints (boros#891)
- Bite override, part 2: relative quota cost per model in the dropdown (boros#587)
- Card timeline: endpoint, heart wiring and heart tests (boros#955)
- Branches and pull requests named by issue number (boros#845)
- One read model per card: a single projection of the event log behind one endpoint (boros#987)
- Show cards as #number in status files, chats, digest and UI (boros#848)
- One thread per card: where it came from, every phase and attempt, and its logs (boros#217)
- Heart handles create_spec: docs pull request per repository and one card per phase (boros#869)
- Head operator actions, part 3: restart and update the heart, run doctor, change a setting (boros#923)
- Usage screen: working vs waiting time per card and median time per phase (boros#310)
- Phase cards wait until their spec is on the default branch (boros#870)
- Heads, interview and fangs work from Spec Kit specs (boros#241)
- Inspector: full card history tool (attempts, phases, review findings, block reasons) (boros#327)
- Create new cards identified by their GitHub issue number (boros#850)
- Head rules and protocols use issue references instead of AREA-N ids (boros#263)
- Show cards as #123 or repo#123 in the UI (boros#265)

### Fixed

- A card's run crashes when its branch is still checked out in the card's worktree under an older folder name (boros#1151)
- isCardBranch does not match issue-numbered branches (boros#1155)
- Splitting a card over the scope cap fails with a UNIQUE constraint on card_ids (boros#1152)
- the lessons pull request still builds its Closes line by hand (`Closes #?` without an issue, wrong form for an issue in (boros#1157)
- Worktree folder names contain '#', which breaks Vitest in every such worktree (boros#1148)
- A replan split fails validation when a piece's id is neither repo#number nor AREA-N (boros#1163)

## [0.4.46] - 2026-12-13

### Added

- Head action and CLI to set or remove a card's model override (boros#1075)
- Self-update safety net, part 2: alarm when the heart falls behind the newest release, and failed installs never touch the running release (boros#925)

## [0.4.45] - 2026-12-13

### Added

- Record each CI job's start, end and duration, and write card.merged on every merge (HEART-185)
- Card timeline: record status intervals from the card cache (HEART-165)
- Each session records the size of its fixed prompt, part by part (HEART-179)
- Lick all on the board asks for confirmation (UI-56)
- Chat inputs grow with the text up to three lines (UI-55)
- Incidents, part 2a: one GitHub issue per incident, its count and hourly comments, and the FIX card on the same issue (HEART-158)

### Fixed

- A half-open circuit breaker waits forever on a trial card that cannot pass, and holds the card that fixes it (FIX-265)
- A card filed by the circuit breaker names the failing test's path without its package folder (FIX-264)
- Biting a card the breaker lets through still answers that the breaker holds it (FIX-266)
- No permission level without file tools for tool-less sessions (FIX-267)

## [0.4.44] - 2026-12-13

### Added

- The board shows when a card in progress or review is not moving, and what it waits for (UI-54)
- Lessons load by area instead of all in every session (HEART-178)

### Fixed

- Breaker: a test fails on several cards: src/heart/quota-reset-boundary.test.ts > a quota refusal at the moment the window resets (FIX-253) > retries a refusal right after a usage.reset a minute later, (FIX-263)
- Turn on reading cards by issue reference (FIX-211)
- A head's batch stalls on one failure: set_priority is all-or-nothing, unrelated actions are chained to it, and nobody re-sends (FIX-242)
- Quota reset notifications show the quoted work's source: drop it from every phrase (FIX-262)
- A pending self-update never applies while some card is always in review (FIX-256)
- A card blocked for quota_loop is never retried by itself: someone must retry it after the window resets (FIX-261)
- The heart's recheck of a card runs on a half-installed node_modules and sends 'Cannot find module' to the fang as a code failure (FIX-260)

## [0.4.43] - 2026-12-12

### Added

- Heart API: model catalogue, in-use entry and override routes (UI-51)
- Watchdog: sandboxed repair agent as the last rung of the ladder (HEART-92)
- An open circuit breaker diagnoses and acts: grouped failures, main compared, scoped hold and a half-open trial that proves the fix (FIX-249)
- Registry files stop holding the queue, part 2: heart modules register themselves instead of being wired in heart.ts (HEART-176)

### Fixed

- A CI job that hits its timeout is read as cancelled and re-run forever instead of going to the fang as the card's failure (FIX-254)
- Spec-backed cards get no spec source in production (FIX-221)
- The spend-rate alarm pauses the reviews of cards under way, so nothing can merge (FIX-255)
- The price table is 5x off for claude-haiku-5-5 (FIX-257)

## [0.4.42] - 2026-12-12

### Added

- CLI: boros watchdog backups and boros watchdog restore <name> (HEART-182)
- Card modelOverride field and runtime model catalogue (UI-41)
- The circuit breaker opens on false red CI: count only code failures, once per card, and open only on a systemic signal (FIX-248)
- Fang runs with the card's model override (UI-50)
- Self-update safety net, part 1: revert a bad release's culprit card and run it again (HEART-96)

### Fixed

- A quota refusal at the moment the window resets is read as resetting tomorrow, and pauses boros for a day (FIX-253)

## [0.4.41] - 2026-12-12

### Fixed

- Heart-card checks in scheduling and card changes still test only the card id (FIX-251)

## [0.4.40] - 2026-12-12

### Added

- Updater: back up the state database before applying an update (HEART-180)
- Registry files stop holding the queue, part 1: settings schema and defaults assembled from one file per section (HEART-175)
- Watchdog: restore a corrupt state database from the newest good backup (HEART-181)

### Fixed

- Agent sandboxes can read the state database backups (FIX-252)

## [0.4.39] - 2026-12-12

### Added

- Watchdog: consistent state DB backups with daily schedule and retention (HEART-91)

### Fixed

- A real CI failure taken for a flaky job is re-run on every push and never reaches the fang, and the card waits in review with no next step (FIX-250)
- Card-id leftovers of the identity migration: kind regexes, related-cards check, worktree lookups and retry URL encoding (FIX-210)

## [0.4.38] - 2026-12-12

### Added

- One archive for analysis data that boros deletes today: transcripts, messages and system events (HEART-162)
- Watchdog, part 1: crash-loop rollback (HEART-90)
- Watchdog, part 3: missing data volume and the disk floor (HEART-173)

### Fixed

- Flaky test: src/heart/update-drain.test.ts > the drain of a self-update (FIX-75) > starts Ready cards again once a revie (FIX-245)

## [0.4.37] - 2026-12-12

### Added

- CI logs for agents: inspect_ci and the failed job's log in the CI-fix brief (HEART-131)
- Digest page: pinned decisions first, weekly summary of old provisional decisions with batch accept, expired items marked (UI-34)

### Fixed

- A conflict found in the merge lock stops the card instead of being resolved in its live run (FIX-238)

## [0.4.36] - 2026-12-12

### Added

- Open the pull request right after the criteria map holds, so CI, quick checks and review run at the same time (HEART-170)
- Lessons stay lean: a duplicate check when a lesson is written, and a consolidation card when they pile up (HEART-174)
- Head and operator actions run as tools in the same turn, with their result (HEART-133)
- The header says why nothing is running when In progress is empty (UI-49)

### Fixed

- A full merge queue keeps the cards in it from resuming after a restart: no card starts until a person raises the limit (FIX-247)
- A patch release is due from main itself, batched by release.patchBatchMinutes (FIX-230)
- 'CI is green' / 'the checks pass' as an acceptance criterion causes no_changes stops (FIX-239)
- Automatic promotion refuses a backlog dependency above the scope cap, so its dependent waits forever (FIX-225)
- llm_calls rows without a role (FIX-231)
- Eat-locked projects: boros resume reports a resumed eat, and the kill switch release throws (FIX-235)
- update-drain test races on the restart commit in CI (FIX-244)
- A release step that hangs blocks every later release until the heart restarts (FIX-246)

## [0.4.35] - 2026-12-12

### Added

- Review costs half of the fangs: route low-risk review and the verifier to a cheaper AI (HEART-171)

### Fixed

- boros say, reply and retry wait for a restarting heart instead of answering empty (FIX-228)

## [0.4.34] - 2026-12-12

### Fixed

- Scope narrowing opens one Opus judge per Ready card at once: 25 sessions, 6M tokens in 2 minutes after a quota reset (FIX-234)

## [0.4.33] - 2026-12-12

### Fixed

- Any agent text that quotes Claude's quota refusal pauses boros as if the quota were used up (FIX-243)

## [0.4.32] - 2026-12-12

### Added

- A spend-rate alarm pauses new non-fang sessions when the quota window or a role's spend climbs too fast (HEART-168)

### Fixed

- Health and the stuck-update/stuck-tick alert name the tick step in progress (FIX-240)
- Two open issues with one card id: keep one, comment once on the other (FIX-241)

## [0.4.31] - 2026-12-12

### Added

- Board cards: no Queued column, Ready in run order with #N, stacked risk and priority, reason icon, run timer, no project name (UI-47)
- One limiter admits every new agent session: at most N starts per minute and M non-fang sessions at once (HEART-167)

## [0.4.30] - 2026-12-12

### Added

- Incidents, part 1: one open problem is one deduplicated incident, opened from detector signals and resolved only when quiet (HEART-98)
- Card timeline: shared schema and phase read model (HEART-71)
- Card stops and merge outcomes keep their history (HEART-163)

### Fixed

- Card details request does not URL-encode the card id (FIX-213)
- Worktree folders are not found after a card's id changes (FIX-217)
- The waiting-on-a-human detector starts eating a project the user left off (FIX-232)

## [0.4.29] - 2026-12-11

### Added

- Head operator actions, part 1: eat, bite, bask, resume, and the interview queue, on one audited command path (HEART-77)
- A new release proves it can read and write the board before it is kept, and rolls back when errors burst (HEART-154)
- Ready cards queue behind a few shared files: narrow folder globs, count them toward the cap, and let aged reservations hold only what they could use (HEART-160)
- Status and the inspector show slots used against maxAgents and the files holding the queue (HEART-161)
- No state waits for a person without a deadline and an automatic next step (HEART-155)
- Head operator actions, part 2: reply to a reviewer, retry with an instruction, set a card's milestone, lane, priority and rank (HEART-156)

### Fixed

- A card issue that fails validation is ignored without a word (FIX-227)
- A split card's fang keeps doing its pieces' work and stops out of scope (FIX-222)
- A board write GitHub refuses is dropped, not kept for a retry (FIX-224)

## [0.4.28] - 2026-12-11

### Fixed

- A hung git ls-remote stops the heart's tick: only fetch has a timeout (FIX-223)

## [0.4.27] - 2026-12-11

### Added

- Resolve card references in head actions (HEART-152)

### Fixed

- name the board's type field Card type, not the reserved Type (#906) (github)

## [0.4.26] - 2026-12-11

### Added

- issueToCard reads spec-backed issues and legacy boros-card issues (HEART-149)
- Detector registry: system-level signals from the event log (throughput, bursts, shared causes, flapping) (HEART-129)
- Resolve card references in dependsOn and scheduler dependency checks (HEART-141)

### Fixed

- The head reads a project checkout nobody updates, so it plans on stale code (FIX-212)
- A fang's stop that names cards to wait for blocks the card instead of making them dependencies (FIX-218)
- Rerunning CI that is already running crashes the card's run (FIX-220)
- unit (heart) CI sometimes fails at teardown on a leftover e2e temp folder (FIX-219)

## [0.4.25] - 2026-12-11

### Added

- Chat keeps the unsent draft when the user leaves and comes back (UI-48)

### Fixed

- cardOfSubject only recognises AREA-N card ids (FIX-215)

## [0.4.24] - 2026-12-11

### Added

- Digest hygiene: pinned one-way decisions, weekly summary of old provisional decisions, batch accept (HEART-147)
- Spec action schema and spec writer validated by the HEART-44 reader (HEART-63)
- The heart promotes backlog cards that ready cards depend on, and the next wave when one is nearly done (HEART-148)
- Serve a card's run history and mark cards that have run on the board (HEART-146)

### Fixed

- Board actions do not URL-encode the card id (FIX-214)

## [0.4.23] - 2026-12-11

### Added

- Card references and old-id aliases (shared and db) (HEART-45)
- Digest hygiene: routine digest items expire after notifications.routineExpiryDays (HEART-80)
- Add the CardHistory schema and the attempts read model (HEART-69)
- Board storage reads cards by issue reference with old ids as aliases (HEART-140)
- Record every card attempt's outcome from the runner (HEART-145)

### Fixed

- A closed card's board status is rewritten to ready (FIX-131)
- A protected path is never widened by the heart, even when settings require no approval (FIX-208)
- The paths that make a boros card high risk are hardcoded instead of read from settings (FIX-209)

## [0.4.22] - 2026-12-11

### Fixed

- An eat ends while a card still waits for its automatic retry, which then never starts (FIX-207)

## [0.4.21] - 2026-12-11

### Fixed

- Flaky CI on boros's main: apps/heart/src/heart.test.ts (FIX-206)

## [0.4.20] - 2026-12-11

### Fixed

- Heart answers a deferred bite and persists the queue of cards waiting to start (FIX-69)
- Board shows a Queued column, handles a deferred bite and sorts Done by newest (FIX-205)

## [0.4.19] - 2026-12-11

### Added

- Event log: system events for heart lifecycle, eat and quota, holds, commands, user messages and notifications (HEART-138)
- Event log: paged API, live socket stream and documentation (HEART-139)
- Turn the heart's own failure cards into eval cases (HEART-62)

### Fixed

- Eval checks have no time limit, so a hung check blocks the run (FIX-204)

## [0.4.18] - 2026-12-11

### Added

- Event log: card status changes and stops write one event in their transaction (HEART-137)

### Fixed

- Optimistic edit compares only priorityCritical (FIX-201)

## [0.4.17] - 2026-12-11

### Added

- AI list: success rate and cost per merged card per model and role (UI-29)
- Event log foundation: events table, closed kind union, writer, named consumers and retention (HEART-97)
- Heart set_priority head action (HEART-136)

### Fixed

- A refused resume after a supervision restart crashes the card with 'session is not running' (FIX-202)
- Heart does not wire the CI fix protocol from paths.brain (FIX-95)
- A just-started agent is read as 'process gone' from a cached ps snapshot (FIX-203)
- The "boros is updating itself" line disappears once the heart is back after a self-update (FIX-116)

## [0.4.16] - 2026-12-11

### Added

- Accept priority and rank in card actions and the card edit (HEART-121)
- A card that changes behaviour updates the docs that describe it, in the same PR (BRAIN-6)

### Fixed

- A card awaiting approval is registered only after an async git check at boot, so an approve right after a restart is refused (FIX-161)
- A head message's actions run twice, and an already-done result counts as a failure (FIX-132)

## [0.4.15] - 2026-12-11

### Added

- A finding or card that duplicates an open one joins it instead of creating another (HEART-109)

### Fixed

- Flaky CI on boros's main: apps/heart/src/heart.test.ts (FIX-200)

## [0.4.14] - 2026-12-11

### Added

- Sweep cards: trigger batched sweeps per area and record each item's outcome (HEART-125)
- Durable resume: ADR superseding 0005 and the empirical record of a transcript after a quota refusal (HEART-119)
- Sweep in the Digest: open ledger with audited promote and drop, plus sweep metrics (HEART-126)
- Show attempt states on the board and in the card modal; document the supervision layer (HEART-124)
- Chew reviews in one batched, line-anchored review per round, with findings tracked open/resolved across rounds (HEART-103)
- Notify with a random dark phrase when a usage window resets (HEART-35)

### Fixed

- A Ready card whose start is in flight (leased, in heart.running, inside freshScope) can still be picked by the tick, whe (FIX-192)
- A reused cut-short worktree can keep a half-deleted node_modules (FIX-198)
- Eat ends while a Ready card waits on the judge's scope decision or a replan (FIX-170)
- updateDrainMinutes comment describes the old drain (FIX-193)
- Digest lists an already-satisfied card as merged (FIX-199)

## [0.4.13] - 2026-12-11

### Fixed

- A slow automatic retry sets a cancelled card back to Ready (FIX-191)
- A card whose goal already holds is blocked as no_changes instead of closing as done (FIX-176)

## [0.4.12] - 2026-12-11

### Added

- Card priority levels and rank in the shared schema and GitHub storage (HEART-82)
- Supervise fang, chew and judge attempts: replace HEART-66's timer and FIX-61's no-progress rule (HEART-122)
- Scheduler orders ready cards by priority level and rank, and exposes the queue (HEART-120)
- Supervise interview and rescue attempts with the same supervisor (HEART-123)

### Fixed

- Worktree removals outside branches.ts are not recorded, so a cut-short one can still be committed (FIX-194)
- CardRunner's removal record duplicates the one now in git.ts (FIX-197)
- Autopilot: stall pickup, pre-existing blocked cards and the nothing-running anomaly check (FIX-189)

## [0.4.11] - 2026-12-11

### Added

- Kill switch and circuit breakers for the orchestrator (HEART-36)
- Durable resume: checkpoint cards on shutdown and self-update; needs_decision no longer blocks updates (HEART-118)
- Sweep ledger: triage small fang findings into a sweep_items table (HEART-108)
- Supervision core: heartbeat sampling, attempt states, ladder decisions and settings (HEART-107)

### Fixed

- Autopilot: escalation ladder for blocked cards and the push_rejected cause (FIX-61)
- Judge refused for quota in a head chat outside lick all sends its questions to research (FIX-40)
- A wip commit after a restart recorded the deletion of tracked root files (FIX-146)

## [0.4.10] - 2026-12-11

### Fixed

- DRAIN_REASON is no longer used (FIX-187)
- main-health test flaky under a loaded parallel run (FIX-188)
- Waiting cards count each other as writers of a shared file and wait for each other (FIX-190)

## [0.4.9] - 2026-12-10

### Added

- Durable resume: resume cascade on boot from a card's stored session and worktree (HEART-22)

### Fixed

- Janitor over-budget sweep overstates what deleting a candidate frees (FIX-184)
- Union merge of a compact migration registry duplicates lines (FIX-185)
- An interview ends when it decides: promote, keep in backlog or drop all close its session and free its slot (FIX-51)
- The board reconcile spends the GraphQL budget every minute and hits the reserve each hour (FIX-186)
- Flaky self-update tests in cache-and-update.test.ts (FIX-168)

## [0.4.8] - 2026-12-10

### Fixed

- Flaky test: updater keeps the old version times out (FIX-125)
- Cache-read budget test fails under load on its 10 s deadline (FIX-140)
- Restart message says an unpushed card starts from the default branch (FIX-80)
- Dropping a cancelled card's worktree can lose work mid-rebase (FIX-152)
- The heart overwrites a card edited on GitHub with its cached copy (FIX-177)
- Migration renumbering duplicates a migration already merged from an inherited commit (FIX-179)
- A concurrent git fetch makes the release fail with 'cannot lock ref' (FIX-178)
- When the GitHub budget is in reserve the scheduler keeps starting cards that crash in a loop (FIX-181)
- Warm-cache test in heart.test.ts has a 300 ms wall-clock limit (FIX-100)
- The head cannot add to a card's description without its current text (FIX-93)
- The disk footprint counts every worktree's node_modules in full: pnpm clones files on APFS, not hard links (FIX-180)
- No regression test for migrations inherited from a squash-merged commit (FIX-182)
- Lessons cards stay awaiting_approval while they merge (FIX-89)
- inspect_scheduler does not show the GitHub read-budget hold (FIX-183)
- No regression test for closing a rescue whose work cannot be kept (FIX-153)

## [0.4.7] - 2026-12-10

### Added

- One GitHub client for the whole heart: serial queue, spaced writes, retry-after, rate budget from headers, write outbox (HEART-95)
- Write scope hygiene: expanded scopes are narrowed, a size cap is enforced and an oversized card is split before it starts (HEART-114)

### Fixed

- Module map does not list heart/head-batches.ts (FIX-174)

## [0.4.6] - 2026-12-10

### Changed

- CI under five minutes and off the agents' CPU: parallel jobs per check, hosted runners for pull requests (HEART-116)

### Fixed

- CI-fix guard rejects edits to the card's own lines in a test file that exists on main (FIX-167)
- A GitHub server error on a board write crashes and blocks the card instead of holding it until GitHub answers (FIX-171)
- Flaky-CI cards list passed test files as failing (FIX-144)
- boros upgrade runs launchctl bootstrap right after bootout, which can leave the heart's agent unloaded (FIX-151)
- Closing a rescue removes its worktree even when keeping the work failed (FIX-143)
- ADR numbers are unique: renumber the duplicates and number new ADRs at merge, like migrations (HEART-113)
- Pass the usage ledger's problem callback to SessionManager (FIX-45)
- Operations doc still says the heart runs from ~/Dev/boros until HEART-50 merges (FIX-105)
- CI-fix rejection message still says any change to a base test file is refused (FIX-172)
- A GitHub server error on an issue comment or a card listing is not treated as a GitHub outage (FIX-173)
- Operations doc says only a critical fix skips the update batch window (FIX-162)
- Watchdog install runs bootstrap right after bootout without retrying (FIX-175)
- HeartPlistOptions still declares the unused stateDir option (FIX-142)
- Crash suite quota-paused case times out under load (FIX-169)
- Every cancel_card gets a result: cancellations ran or were dropped without being reported (FIX-104)

## [0.4.5] - 2026-12-10

### Added

- A fang proves its work before the pull request: one test per acceptance criterion, scope, lint and typecheck checked by the heart (HEART-115)

### Changed

- A card's next run reuses its worktree and node_modules instead of deleting and re-checking it out (HEART-111)

### Fixed

- Every pull request CI run is recorded and a confirmed flaky test is quarantined with an owner and an expiry (FIX-139)
- ADR 0060 limits the batch-window exception to critical fixes (FIX-163)

## [0.4.4] - 2026-12-10

### Fixed

- A pending self-update holds every new card start for as long as a review runs, far past the drain deadline (FIX-160)
- until() in heart test setup times out silently (FIX-145)
- A card's branch is brought onto the default branch before its pull request and before every review round, by the same fang (FIX-138)
- A broken card worktree is recreated from the card's branch instead of crashing the run (FIX-130)
- The boros CLI uses the running heart's home and token, and its Release line says what the heart really runs (FIX-129)
- The heart test suite is not green on ubuntu-latest: the approval-crash retry test times out on Linux (FIX-164)

## [0.4.3] - 2026-12-10

### Added

- Merge queue for every card: each merge is tested on top of main and the cards ahead; high-risk cards join it only after a durable approval; a red batch drops the culprit by itself (FIX-57)

### Fixed

- An update's urgency survives a heart restart: a critical merge never falls back into the batch window (FIX-128)

## [0.4.2] - 2026-12-10

### Added

- Watchdog: own launchd agent, health poll, restart ladder and notifications (HEART-89)

### Fixed

- A glob with a wildcard in its file name overlaps the whole directory, serialising unrelated cards (FIX-150)
- Moving from main to the release checkout takes the heart down for minutes and restarts every running card (FIX-135)
- ADR 0058 lacks the back-link to ADR 0060 (FIX-141)

## [0.4.1] - 2026-12-10

### Fixed

- The heart's event loop is blocked by synchronous SQLite reads: health takes 50-100 s and ticks are minutes apart (FIX-120)
- ADR 0040 ci_failed remedy outdated by the in-run CI fix (FIX-96)
- ADR 0038 needs a superseding ADR for batched self-updates and drain backfill (FIX-82)
- Unused token budget logic in card edit (FIX-113)
- doctor.test.ts passes the obsolete stateDir option to heartPlist (FIX-103)
- Rescued cards merge without migration renumbering (FIX-114)
- Reattached API-key sessions keep a token the new heart's proxy does not know (FIX-118)
- Release numbers are MAJOR.STABLE.DAILY: daily releases bump the third, a proven release becomes stable, major only on the user's command (HEART-110)
- A running card's lease keeps a stale write scope that holds every existing migration, so every card that adds a migration waits (FIX-136)
- README still states version 1.0.0 (FIX-122)
- A run that ends blocked deletes its worktree with --force and loses the uncommitted work, including a conflict resolution (FIX-137)
- Flaky CI on boros's main: apps/heart/src/evals/cli.test.ts, apps/heart/src/release/version.test.ts, apps/heart/src/notifications/route.test.ts, apps/heart/src/cli/keys.test.ts, apps/heart/src/decision (FIX-127)

## [0.4.0] - 2026-12-10

### Added

- Inspector: machine, economy and heart tools (quota, disk, version, updater, logs) (HEART-85)

### Fixed

- SessionManager lets buildPolicy pick the state paths itself (FIX-78)
- The write scope refresh expands the migrations registry into every existing migration (FIX-134)
- Heart tests can read the machine's real boros config file (FIX-79)
- A card whose fang session is lost mid-run stays in_progress until the next restart (FIX-85)

## [0.3.1] - 2026-12-10

### Fixed

- CI that did not run is not a failed card: infrastructure failures pause the pipeline, one incident, automatic recovery (FIX-97)

## [0.3.0] - 2026-12-10

### Added

- Inspector: queue tools (scheduler picture, interview queue, merge queue, eat state) (HEART-84)

### Fixed

- a stopped status board writes no status files (#569) (heart)
- retry a failed release and install it without a terminal (#563) (update)
- Flaky test 'prey copies > cannot recognise an older version without the prey's history' fails CI at random (FIX-86)

## [0.2.0] - 2026-12-10

### Added

- Third review round by a stronger AI: a rescue role (Fable first) for review_exhausted (HEART-112)

### Fixed

- Flaky test: apps/ui icons.test.ts "referenced PNGs > have the size the manifest declares" times out under load (FIX-112)
- An existing install gets HEART-102's launchd settings: the heart refreshes its own plist so restarts keep the session supervisor (FIX-119)
- never merge before a pushed commit's CI has appeared (#558) (heart)

## [0.1.0] - 2026-12-09

### Added

- BOROS v1.0.0
- rescue sessions and self-update (ADR 0014) (#22)
- adopt catalog items without agents (ADR 0016) (#31)
- Rosé Pine Moon theme with the user's purple accent (#38) (ui)
- colour tokens in two layers, and the rest of Rosé Pine Moon (#39) (ui)
- always a project, Boros Head, rose on hover and focus (#40) (ui)
- Voice input in the chat with the browser's speech recognition (UI-1)
- Retry a blocked card from its existing branch: retry_card head action and retry endpoint (HEART-10)
- problems a fang finds outside its scope become FIX cards (#47)
- Retry button on blocked cards in the board (UI-4)
- Backlog with Near-term and Long-term lanes that the scheduler never picks (HEART-12)
- 'Lick this' button on backlog cards starts the interview in the chat (UI-22)
- Card details modal on the board (UI-11)
- Show the Long-term column right before Done on the board (UI-21)
- Endpoint for the user to edit backlog and Ready cards (HEART-18)
- Edit button on backlog and Ready cards (UI-23)
- control the running heart from this Mac with a local token (#109) (cli)
- Structured interview questions any AI can emit (HEART-13)
- Step-by-step pop-up form for interview questions (UI-24)
- Questions form starts at question 1 with recommended answers chosen (UI-25)
- create_cards waits for the user's tap (HEART-19)
- Claude-style chat rendered locally (UI-7)
- eat checks the Ready queue before starting (HEART-21)
- Optimistic board: cards move at once with a loader (UI-8)
- Settings in collapsible sections (UI-15)
- the fang that found a problem judges whether a card has it (#152) (runner)
- Decision ledger: researched autonomous decisions, a dependency graph and cheap swaps (HEART-34)
- Autonomous answers to fang and interview questions: a judge decides, nothing waits (HEART-26)
- Scope widening inside the repository needs no tap (HEART-27)
- Digest and notifications: audit, never unblock (HEART-38)
- Several head chats per project: card chats, free chats, results and confirmations where they belong (UI-26)
- lick all: an interview queue over the backlog, a few head chats at a time (HEART-39)
- Project switcher as tabs on wide screens (UI-14)
- Commands as composer chips: arm bite, strike or milk, send with text (UI-9)
- Chat extras: copy, jump to latest, timestamps, grouped tool calls (UI-20)
- Logo: snake with spots and a rattle, as proper PWA icons (UI-19)
- Prey adoption without metadata: files copied unchanged, recognised by content against the prey's history (HEART-48)
- End-to-end test of the main path in CI (HEART-51)
- Spec Kit reader: derive cards from specs/ folders (HEART-44)
- GitHub native fields instead of boros labels (HEART-46)
- Digest as a modal on the home; Inbox with filters; every notification opens as a modal (UI-27)
- Run summary: when an eat or a lick all ends, a modal tells what happened (UI-35)
- Blocked-card recovery: a remedy per cause for conflicts, CI, crashes and scope, with backoff and the digest (HEART-24)
- Prey lesson proposals keep the prey's plugin marketplace in sync (HEART-81)
- Settings: choose the model and the effort for each kind of action, Fable included (HEART-105)
- Crash-only test in CI: kill -9 the heart in every card state and prove nothing is lost (HEART-94)
- Card ids in chats are links that open the card's modal (UI-36)
- Flow metrics in the digest: merge rate, fix rounds, unattended share, lead time, approval wait, change fail rate (HEART-101)
- The Decisions list lives in the Digest, not under the Board (UI-37)
- The board hides empty columns, and an empty board offers 'Create new card' that opens the head (UI-39)
- A card's chat starts with the card's description (UI-40)
- Every card shows its risk on the board: high, medium and low, each with its own look (UI-42)
- Eval suite core: golden cases replayed at their base commit, outcome graders, pass@1 and pass^k (HEART-30)
- SQLite state is replicated continuously to another disk and restored by itself on boot (HEART-93)
- Undoing a cancel does not reopen the pull request, and a retry reuses a closed one (FIX-23)
- Reviewer findings send a card back only with evidence (HEART-32)
- AI list: routing by role, risk and capability, with fallback on availability failures (HEART-17)
- Eval cases from merged cards: boros eval extract and boros eval seed (HEART-60)
- Head inspector: read-only inspection tools for heads, judge and rescue (cards, session messages, notifications) (HEART-76)
- Quota without probes: signals ADR and the Codex read-only rate-limit reader (HEART-14)
- Install like a mature desktop tool: data location asked once, stored in a local config file (HEART-70)
- ACP runtime adapter, proven with OpenCode (HEART-55)
- Health contract: GET /api/health for the out-of-band watchdog (HEART-79)
- Wait for an unmounted data volume and report it instead of failing (HEART-73)
- Heart-side releases of boros: daily and patch-on-fix, semver from commits, Keep a Changelog, tag and GitHub release (HEART-64)
- boros move: relocate data and projects with verification and rollback (HEART-74)
- Persisted quota wake-ups instead of in-memory timers (HEART-23)
- Stable channel: the heart runs tagged releases from ~/.boros/release, development happens on main (HEART-50)
- Model routing as an explicit role × risk matrix the user sets exactly (UI-44)
- Learned window capacity, exhaustion forecast and reset at a stored resetsAt (HEART-53)
- Self-healing CI: per-job CI record with flaky detection and a verified fix for a red pull request (HEART-29)
- API keys in the macOS Keychain, reaching runtimes only through a loopback proxy (HEART-57)
- Usage screen: ledger metrics, quota forecast and cost per merged card (UI-13)
- Agent sessions run under a session supervisor outside the heart, so the heart can restart and update at any time (HEART-102)

### Fixed

- conclusive isolation test with reasons and a log (doctor)
- isolation evidence from files, not from the agent's words (doctor)
- drop cached cards whose issue is gone (#21) (heart)
- typed commands run in the heart; heads never read stale cards (#23) (heart)
- real memory pressure on macOS; eat says what started (#24) (scheduler)
- let executors write pnpm's fixed /tmp lock folders (#30) (sandbox)
- restart onto the checkout whenever it moves on main (#32) (update)
- boros in lowercase in the doctor's output (#35) (cli)
- rebuild the UI when boros updates itself (#36) (update)
- pushes reach iPhones; failures are kept; drop the old prey key (#37) (notifications)
- Projects instead of All projects; list dividers use the border role (#41) (ui)
- needs you only when a card waits for the user; reviewers stop running checks; card ids never reused (#44)
- Push-to-talk voice dictation with WhatsApp-style lock, live pt-BR text and reliable repeat use (UI-5)
- cancelling a card closes its open pull request (#56) (heart)
- tell the user when the checkout keeps boros from updating (#57) (update)
- run cancelled CI again instead of blocking the card (#58) (heart)
- a used-up quota pauses the card instead of blocking it (#59) (runner)
- Report results and validation errors of immediate head actions back to the head chat (HEART-11)
- a fang's wider write scope comes from the user's tap; no FIX for files main already changed (#62)
- show each card's write scope and acceptance criteria to the head (#63) (status)
- read object findings and never drop an unreadable review (#67) (review)
- Renaming a card loses the branch of its earlier work (FIX-2)
- tell agents which named cards are merged, fetched by the heart (#102) (runner)
- bite <id> waits for blockers; no dependency on dead cards (#103) (scheduler)
- read the card list twice before a card is missing; log failures (#91) (heart)
- review the current card; a done report past budget ends it (#107) (runner)
- Drop the retried-card rename guard in Heart.editCard (FIX-3)
- a cancelled card that is not running leaves no worktree (#108) (heart)
- Keep the sidebar fixed on Prey, Settings and Notifications (UI-6)
- Head rules still say create_cards runs without a tap (FIX-4)
- an eat paused for quota resumes once the window resets (#130) (feast)
- Architecture doc omits the create_cards tap (FIX-6)
- plan-cards skill does not mention the create_cards tap (FIX-5)
- keep the last usage reading across a heart restart (#135) (feast)
- Self-update off-main test can time out under load (FIX-9)
- A reply to a waiting fang is not stored as a user message (FIX-8)
- POST /api/chat reports success when delivery fails (FIX-7)
- Heart tests time out on a loaded machine (FIX-12)
- Real-git heart tests time out under load (FIX-10)
- Shed skill still waits for plain-text approval before release (FIX-11)
- a finding that repeats an open card becomes a comment on it (#151) (heart)
- Editing the protected path list does not require elevation (FIX-14)
- ADR 0012 still says card actions wait for a tap (FIX-17)
- heart problems become FIX cards; follow-ups wait for their card (#183) (heart)
- Stale lesson about confirmCards and ADR 0023 (FIX-16)
- Heart tests leave their temporary folders behind (FIX-21)
- runIsolationTest never removes its boros-isolation-* work folder (FIX-22)
- Environment errors become machine warnings; the heart guards the disk and cleans up (HEART-40)
- A card is fixed in place, never cancelled and recreated: contracts are checked at creation and editable (FIX-13)
- A card is never left in limbo: a crashed run blocks its card, and boot reconciles orphaned statuses (HEART-41)
- Detect an early quota reset: retry paused work, read resets from the provider, add boros resume (HEART-43)
- Disk hygiene: a temp folder per session, an hourly janitor and a disk budget (HEART-42)
- say what a fang does while its card is in review (#218) (ui)
- Tests leave no boros-e2e-* folders in the shared temp folder (FIX-27)
- lick all resumes by itself after a quota pause (FIX-24)
- README still shows the old boros logo (FIX-29)
- Fang protocol still says to keep the boros-prey metadata line (FIX-30)
- Research refused for quota records a fallback decision instead of waiting (FIX-28)
- An autonomous interview whose action fails hears the error and tries again (FIX-25)
- fold tool calls in the chat into one clickable word (#278) (ui)
- evolve skill finds adopted items by the removed metadata (FIX-31)
- Architecture doc describes the removed prey metadata (FIX-34)
- Judge refused for quota sends a fang's question to research instead of waiting (FIX-36)
- A budget overrun never hides the fang's real question, and does not stop the card for the user (FIX-35)
- Icon PNG render test times out under load (FIX-38)
- Spec says prey items carry their version in frontmatter (FIX-39)
- reply_fang comment still mentions waiting for a budget (FIX-42)
- Head instructions still say a fang can wait for a budget (FIX-41)
- interview skill still expects boros-prey metadata (FIX-32)
- Research quota wait ignores the retry setting, boros resume and early resets (FIX-37)
- accept a dependency link GitHub already holds (#319) (heart)
- The heart assigns new card ids, so concurrent chats never collide (FIX-26)
- Heads can close a card as done when its fix already landed on main (FIX-47)
- The heart never updates itself while eat keeps starting cards (FIX-46)
- Commands written inside a sentence are recognised, or the head runs them (FIX-50)
- The head can edit backlog cards in place (FIX-49)
- Bugs found mid-run: a card at once, the blocked fang yields its slot, an express slot for critical fixes (HEART-65)
- The heart's own lessons commit blocks a retried card as out of scope (FIX-55)
- An open PR is never overwritten: a card with an open PR always resumes on its branch, pushes use --force-with-lease only (FIX-63)
- A card awaiting the user's approval is not running: a restart keeps it, and it never blocks a self-update (FIX-56)
- a lesson the heart added in two runs does not block the retried card (#381) (heart)
- DecisionService keeps its own unused quota wait (FIX-44)
- The heart never starts without its state volume, and the volume mounts itself back with backoff and an alert (FIX-62)
- Lessons learned leave the card branch: stored by the heart and proposed in one periodic lessons PR (FIX-64)
- Heart's rebase discards a conflict resolution made by merging main (FIX-54)
- Approval notifications carry no project (FIX-53)
- Head rules still say lessons are added in each card's pull request (FIX-67)
- Heart problem in UI-35: Command failed with exit code 1: git push -u origin feat/UI-35-run-summary-when- (FIX-58)
- Architecture doc still says lessons travel in each card's PR (FIX-66)
- Record an ADR for the periodic lessons pull request (FIX-71)
- ADR needed: adoption by content supersedes the metadata key (FIX-33)
- Brain changelog lacks the FIX-67 head rules entry (FIX-70)
- Lesson schema comment describes the old lessons flow (FIX-68)
- A first run killed before its first push loses its work: the leftover branch is deleted (FIX-73)
- Spec decision 18b still puts project lessons in the card's PR (FIX-72)
- A long migration of card storage never blocks the board, status or eat (FIX-48)
- A card interrupted by a restart resumes its agent's own session, with its whole context (FIX-81)
- Watchdog for stuck fangs: no progress for N minutes frees the slot (HEART-66)
- update_card can change a card's priorityCritical (FIX-52)
- The board shows its last known cards instantly after a reload, and never waits on GitHub to render (FIX-59)
- Optimistic concurrency: overlapping write scopes no longer serialise the eat; conflicts are resolved at merge (FIX-87)
- The board shows its last known cards instantly after a reload, and never waits on GitHub to render (FIX-59)
- Approving a merge shows 'merging' at once, and a second approve is a no-op, never an error (FIX-60)
- Cards paused by a self-update drain resume by themselves after the restart (FIX-65)
- A merge GitHub reports as 'already in progress' crashes the card although the pull request merges (FIX-88)
- Modals show one scrollbar: the dialog itself never scrolls, only its body (UI-43)
- BoardBody timing test is flaky under load (FIX-92)
- A blocked card is retried without checking whether its pull request already merged (FIX-91)
- A restart puts a just-blocked card back to Ready when its lease was not released yet (FIX-74)
- A card blocked by failing CI carries the failing jobs' log to its retry and its block reason (FIX-94)
- A card waiting for exclusive files is never starved: no new card takes those files until it starts (FIX-99)
- Losing the internet pauses boros cleanly and resumes it by itself, never fails cards (FIX-77)
- Quota readings are normalised, expire when stale, and follow a plan change (FIX-90)
- shorten update notes in the middle so their conclusion stays (#524) (update)
- Critical priority applies to every card type, not only fixes (FIX-111)
- Self-updates are batched: running cards are not interrupted by every merge (FIX-75)
- Migrations never block parallel cards: numbered at merge, not at start (FIX-108)
- Write scopes follow the code: refresh every card's scope after files are split or moved (FIX-107)
- The scope refresh never holds up the tick: after FIX-107's first boot the heart did not tick for 20+ minutes (FIX-117)
- A red main stops the line: boros detects it, fixes main first, and never blames cards for it (FIX-110)
- Planner guidance should name new migrations as `migrations/*-what.ts` in write scopes (FIX-115)
- index hot ledger queries and stop stalls reading as offline (#546) (heart)

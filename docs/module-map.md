# Module map

Where the code of the heart's three largest files went when HEART-106 split them by subject, so that cards on
different subjects get write scopes that do not overlap and can run at once. Give a card the module of its subject
as write scope, not the whole of `heart.ts` or `runner.ts`.

`heart.ts` and `pipeline/runner.ts` keep only their class's fields, constructor (the wiring) and the few methods
other modules reach through a `Pick<…>`. Every other method lives in a *mixin*: a class of methods on one subject that
declare `this: Heart` (or `this: CardRunner`); `mixins()` in `heart/mixins.ts` copies them onto the class's base, so
a method still calls the others as `this.x()`. Add a method to its subject's mixin, never to `heart.ts` or
`runner.ts`. A new runner mixin is listed in `CardRunner`'s `extends mixins<…>(…)` and its `…Methods` interface.

A new heart module registers itself (HEART-176), so neither `heart.ts` nor `heart/support.ts` changes:

- in its own file, `registerHeartModule(HeartFoo)` and `declare module "./registry" { interface HeartMethods extends
  HeartFoo {} }` (`heart/registry.ts`). Its own wiring (hub subscriptions, listeners) goes in
  `registerHeartModule(HeartFoo, { init: (heart) => … })`, run at the end of the heart's constructor; its own state in
  `perHeart(() => …)`, not in a field of `heart.ts`;
- one import line, `import "./foo";`, in `heart/registry-modules.ts`, the list `heart.ts` loads before it builds the
  class. The scheduler never makes two cards wait for that file (`BOROS_REGISTRY_PATHS` in
  `scheduler/concurrency.ts`): cards that add different modules run at once, and the later one resolves the one-line
  conflict at merge.

A card adding a module names `heart/<module>.ts`, its test and `heart/registry-modules.ts` as write scope.

Paths are relative to `apps/heart/src/` unless they start with `apps/`, `brain/` or `scripts/`.

## `heart.ts` (4502 lines → 750)

| Module | Subject | Methods |
| --- | --- | --- |
| `heart/lifecycle.ts` (490) | Starting, recovering after a restart, stopping and draining the heart; its health and the connection. | `cardSessionProject`, `fangEvent`, `start`, `sweepDisk`, `removeEndedWorktree`, `keptWorktree`, `recover`, `recoverCards`, `resumeList`, `saveResumeList`, `rememberResume`, `stop`, `brainVersion`, `health`, `resumeHeld`, `connectivityState`, `afterBoot`, `checkpointRunning`, `runningCards`, `idle`, `leases`, `refreshScopesOnce`, `carryOn`, `finishTurn`, `drainFang` |
| `heart/cards.ts` (481) | The card cache and card status changes: what the tick reads and every write goes through. `boardView` adds what only the board shows: a queued Ready card's place and wait reason, a finished card's done time (FIX-69), `hasRun` on a card a fang or chew session worked on, and `waiting` on a card in progress or review that has not moved for `WAITING_MINUTES` (UI-54: why, since when and the fixing card, decided by `heart/card-waiting.ts`). `cardHistory` serves a card's attempts, and a blocked card's newest one always says why (HEART-146). `setCardStatus` is the one way a status changes, and records its `card.status_changed` event in the transaction that caches it (ADR 0072). | `cachedCard`, `cards`, `boardCards`, `boardView`, `cardsThatRan`, `cardHistory`, `withBlockReason`, `doneTimes`, `cachedCards`, `replaceCards`, `cardMigrations`, `resumeMigrations`, `migrationLines`, `wake`, `tickSoon`, `cardStatuses`, `cardDetails`, `cacheCard`, `setCardStatus`, `dropWorktree`, `writeCachedCard`, `syncLease`, `repairLeases` |
| `heart/backlog-pull.ts` | Near-term backlog cards reach Ready by themselves (#1558, ADR 0110): a near-term card the tick would promote but that has no write scope or criteria is pulled, its card chat opened in autonomous mode with a brief that checks it against main and the other cards and plans it; the outcome of each pull is a digest note, and a pull waiting for the user, failed after `PULL_ATTEMPTS` tries or kept is parked (no wave, no card held) and listed. Pulls live in kv (`backlog-pull.<project>`); `promoteBacklog` (`heart/scheduling.ts`) calls it, `answerForUser` (`heart/interviews.ts`) marks a pull that asked questions. | `pullBacklogCard`, `runPull`, `settlePull`, `followPulls`, `pullOutcome`, `pullAsked`, `parkedPulls`, `pullsRunning`, `pullsStuck`, `pullHeld`, `pullsOf`, `savePull`, `pullLastWords`, `pullBrief`, `needsPlanning`, `pullFingerprint` |
| `heart/blocked-triage.ts` | Triage of blocked cards (#1278): a consumer of `card.status_changed` that the module registers itself (`registerHeartModule`, its `init`; one import line in `heart/registry-modules.ts`), with no method on the heart. From the stop that blocked the card it escalates once a stop that needs an irreversible step (deleting data, credentials, publishing, read from the stop's own words, never from the review findings or the attributed evidence it quotes; #1296, #1525), splits a card too wide for one run with the replan routine (its first piece back to Ready on its branch; a replan of one piece sends the card back for its final clean round instead, never as an error, ADR 0117), leaves a card whose final round still asked for changes to the digest, schedules a retry on its branch with the open findings quoted (`review_exhausted`, through the card's automatic retry after a backoff), escalates once to the human past its bounds, or defers (to ADR 0040's retry, the rescue round, the ladder, or the criteria reconciler, which goes first). One `blocked_triage` row per occurrence keeps replays and restarts from acting twice. | `classify`, `irreversibleStep`, `scopeTooWide`, `retryBrief`, `splitBrief`, `escalationText`, `triageBlocked`, `triageRows`, `history`, `RETRIED_CAUSES` |
| `heart/operator-loop.ts` | The operator's budget and blocked-card diagnosis in the running heart (boros#1455, ADR 0103), registered by the module itself. Its `init` builds `OperatorBudget` (`operator/budget.ts`) and hands it to the operator (`Operator.useBudget`: the wake-up admits each incident through it, every turn is charged, and the tick's `operator.drain()` wakes it for what waited), and builds `BlockedRetry` (`operator/blocked-retry.ts`) from the recovery store, the review ledger, the CI log and the branch's diff. `diagnosedCards(project)` is what the tick hands the ladder's pass: the project's cards after the diagnosis retried the blocked ones it owns, without those whose diagnosis still waits (triage first, the budget's room). | `HeartOperatorLoop`, `operatorBudget`, `blockedRetry`, `diagnosedCards` |
| `heart/watchdog-incidents.ts` | Files the incidents the watchdog recorded in `~/.boros/watchdog/incidents` (HEART-172, boros#982). Not a mixin and not registered through `registerHeartModule`: `lifecycle.ts` starts its timer (`watchWatchdogIncidents`) and stops it (`stopWatchdogIncidents`) with the heart. | `watchWatchdogIncidents`, `stopWatchdogIncidents`, `fileWatchdogIncidents`, `WATCHDOG_INCIDENT` |
| `heart/criteria-reconcile.ts` | Reconciles a blocked card's acceptance criteria with its write scope (#1277): a consumer of `card.status_changed` that the module registers itself (`registerHeartModule`, its `init`), with no method on the heart. It widens the scope only for a stop with an automatic retry pending (ADR 0040) and escalates the rest to the head. | `reconcile`, `findContradiction`, `correctionText`, `escalationText`, `reconcileBlocked` |
| `heart/finished-card-sessions.ts` | Ends the open fang, chew, rescue, research and judge sessions of a card that became Done or Cancelled (boros#1709): a consumer of `card.status_changed` that the module registers itself (`registerHeartModule`, its `init`), plus a sweep at boot and on every tick for a card that finished while no consumer ran. It ignores events before `finished-card-sessions.since` and a card reopened since; chats are archived with their card, not ended. | `endCardSessions`, `endFinishedCardSessions` |
| `heart/heads.ts` (805) | Head chats: Boros Heads, card chats, their facts, inspector tools (also run for the CLI by `POST /api/cli/inspect`) and the messages boros adds to them. | `inspectorTools`, `head`, `spawnProjectHead`, `reviveChat`, `conversationOf`, `previousGlobalConversation`, `newBorosHead`, `createChat`, `openCardChat`, `renameChat`, `archiveChat`, `chat`, `setChatMode`, `refreshStatus`, `statusFacts`, `headFacts`, `noteForHead`, `borosHeadId`, `systemMessage`, `sessionMessage`, `switchModel`, `inspectorContext`, `cardHold`, `startGrooming` |
| `heart/idle-reason.ts` | Why nothing runs while a card is Ready: `idleReason` over the scheduler's own state, exposed as `idleReasons` in `GET /api/state` (UI-49). | `idleReason`, `IdleInput` |
| `heart/interviews.ts` (302) | Head turns and interviews: lick all, quota pauses and the judge answering for the user. | `resumeInterviews`, `continueInterview`, `inBackground`, `headTurn`, `pauseInterview`, `continuePausedInterviews`, `answerForUser`, `researchInterview`, `interviewGaveUp` |
| `heart/head-output.ts` (214) | Reading a head's reply: running the commands its actions name, confirming or rejecting the actions that wait for the user, and handing results back to the head. | `handleHeadOutput`, `runForHead`, `reportCommands`, `retryActions`, `listPendingActions`, `confirmation`, `approveAction`, `rejectAction`, `execute`, `serialized` |
| `heart/head-batches.ts` (618) | The actions of one head message, persisted (FIX-104): each ends done, failed or not run and says so in its chat, also across a restart. | `openBatch`, `settleBatch`, `runBatch`, `runAction`, `startAction`, `endAction`, `queueForUser`, `confirmedAction`, `unfinishedActions`, `resumeHeadBatches`, `resumeBatch`, `reviveForResult`, `effectOf` |
| `heart/actions.ts` (1316) | Running head card actions at once (ADR 0026), their audit and undo. | `executeNow`, `executeResolved`, `audit`, `cancelCard`, `closeCard`, `commitOnDefaultBranch`, `undo` |
| `heart/digest.ts` (587) | The digest the user audits and the summaries of eat and lick all runs; its last line shows the week's spend (cost per merged card by review rounds, the share of upkeep and rescue, ADR 0117). | `digestOf`, `digestAct`, `acknowledgeDigest`, `digestSources`, `runEnded`, `runFacts`, `spendLine` |
| `heart/card-changes.ts` (646) | Changing cards: scope widening, follow-ups, retries, edits, rescue, and the checks head actions share. | `widenScope`, `createFollowUps`, `makeCritical`, `retryCard`, `editCard`, `startRescue`, `shipRescue`, `abortRescue`, `unknownCards`, `newCard`, `ownProject`, `refuseDeadDependencies`, `refuseUnknownContracts`, `findCard`, `unfinishedCard`, `scopeRefresher`, `refreshScopes`, `refreshScopesInBackground`, `scopePass`, `freshScope`, `scopePending`, `replan` |
| `heart/commands.ts` (352) | Commands the user and the heads send: eat, bite, bask, rattle and the rest. A bite starts, refuses or defers its card into the persisted start queue (FIX-69); offline it still starts within `github.offlineStartHours` (boros#695). | `command`, `bite`, `biteCard`, `eatReply`, `rattle`, `rattleAll` |
| `heart/scheduling.ts` (1095) | The scheduler tick: which cards start, the express and urgent slots, and the merge lock. After the cards a restart interrupted, the cards bites deferred start in their queue's order (FIX-69). An eat stays on while a blocked card waits for its automatic retry (FIX-207). `mergeOutcome` keeps every merge with the files, runs and rebases the card needed (`pipeline/card-stops.ts`, HEART-163) and appends the merge's one `card.merged` event with its pull request number (`recordCardMerged`, HEART-185). An open circuit breaker holds only the cards that can touch its failing area once diagnosed (`safetyHoldCard`, FIX-249), and a bite checks the same card-level hold, so a card it lets through starts at once (FIX-266); the tick starts its diagnosis (`safety/breaker-diagnosis-heart.ts`). While one of boros's SLOs is burned over its long window and burning over its short one (boros#1375), `budgetOf` gives the boros project's error budget policy to `schedulingInput` and `startable` (fixes first, features yield to them and at most `slo.burnFeatureSlots` run at once; `scheduler/budget-policy.ts`, boros#1199, boros#1399), read from the heart's `errorBudget`; `budgetFor` adds the budget passes (`grantBudgetPass` on a named bite, `budgetPasses`, kv `budget-passes`): a bitten card keeps its pass through its automatic retries until a stop waits for a human or it is done (boros#1351). `dispatchable` is the tick's filter of the cards a project may start: the economy's eligibility, and for a start by self-consumption alone no card of a runtime waiting for a quota wake-up (`runtimeQuotaHold`, `cardRuntime`, boros#1203). `sweepLedgers` runs the sweep-card pass in the background. | `schedulingInput`, `budgetOf`, `budgetFor`, `grantBudgetPass`, `budgetPasses`, `dispatchable`, `runtimeQuotaHold`, `quotaHeldRuntimes`, `cardRuntime`, `mergeOutcome`, `recordCardMerged`, `pick`, `startable`, `safetyHoldCard`, `readyCached`, `reservedReason`, `resumeRecovered`, `startQueued`, `busyCards`, `resumeApproval`, `launch`, `withLatestEdits`, `mergeLock`, `signals`, `diskStatus`, `machineStatus`, `activeCount`, `expressBusy`, `resumeParked`, `startUrgent`, `startExpress`, `preemptForUrgent`, `markStarted`, `runningIn`, `tick`, `startDueRetries`, `reservationRound`, `releasedNow`, `testCombined`, `approveBatch`, `pruneQueue`, `lateTick`, `reconcileLeases`, `wakeDueQuota`, `quotaWaits`, `sweepLedgers` |
| `heart/update-drain.ts` (205) | A batched self-update and its drain (FIX-75): what the restart waits for (never a card at the turn gate or paused for quota, boros#1704) and what the board and status say, naming what an update past its drain deadline waits for, since when, and whether new cards start. | `inReview`, `restartBlockers`, `fitsBefore`, `overlapsRunning`, `noteBackfill`, `feastUpdate`, `drainWaitsFor`, `releaseWait`, `updateStatus` |
| `heart/quota.ts` (545) | Research sessions and waits for a runtime's quota, quota readings (read again once a window expired since the last read, readers' failures in the status, boros#1349), and waking what waited. | `researchSessions`, `researchTurn`, `waitForResearchQuota`, `tellResearch`, `wakeResearch`, `cancelResearch`, `quotaReset`, `quotaRestored`, `limitsChanged`, `readQuotas`, `readQuotasBeforeStart`, `readQuotaOf`, `staleQuota`, `wakeInterviews`, `resumeQuota` |
| `heart/problems.ts` (388) | Notifications and the problems the heart reports or files (each cause one `heart-problem` incident, boros#1070). | `notify`, `problem`, `reportProblem`, `raiseProblem`, `machineProblem`, `problemHome`, `fileProblem` |
| `heart/main-health.ts` (749) | Main's health (FIX-110): watching each default branch, holding new cards while it is red, and its fix or revert; re-running an infrastructure failure, then holding new cards once the re-runs are spent (boros#1449, ADR 0102). | `watchMain`, `observeMain`, `readMain`, `mainInfraFailure`, `rerunMainInfra`, `holdForMainInfra`, `suspectMain`, `mainFailure`, `openIncident`, `notifyIncident`, `fileMainFix`, `fileMainFixOnce`, `lastGreenBefore`, `fileFlaky`, `closeIncident`, `followIncidents`, `revertCulprit`, `mergeRevert`, `revertApproved`, `culpritOf`, `mainHold`, `mainFixes`, `startMainFixes`, `mainRedFor`, `mainKnownRedFor`, `mainGreenFor`, `runningWaits` |
| `heart/releases.ts` (75) | boros's own releases as the heart sees them (HEART-110): what it runs, the major command and the digest. | `runningRelease`, `recordRelease`, `requestMajorRelease`, `undoRelease`, `releaseNotices` |
| `heart/registry.ts`, `heart/registry-modules.ts` | The heart's module registry (HEART-176): `registerHeartModule`, the `HeartMethods` interface modules extend, `perHeart` state; and the list of modules `heart.ts` loads. `registry-modules.ts` also holds `HeartOperatorVerify` (#1479), which builds `OperatorShadow` (the operator's `shadow` dependency, set in `heart.ts`, reads it per call so shadow mode gates its action tools until the type is promoted) and `OperatorVerifier` and registers the `operator-verify` consumer of `incident.changed`: it scores a resolved incident's proposal against the head commands audited in `undo_log`, gives a mitigation that did not hold one more operator run, then asks the user once (`heart.notify('head.question')` plus `noteForHead`). | `registerHeartModule`, `heartModules`, `initHeartModules`, `perHeart` |
| `heart/support.ts` (376) | The file's types, constants and helper functions (re-exported from `heart.ts` where they were exported). | — |
| `heart.ts` | State, constructor and wiring and `now`, `scopeLabel`; its class is built from the registered modules. | — |

## `pipeline/runner.ts` (3452 lines → 170)

| Module | Subject | Methods |
| --- | --- | --- |
| `pipeline/runner/control.ts` (152) | What the heart asks of running cards: their fang, cancelling, replies, approvals and pending requests. | `fangOf`, `question`, `cancel`, `amend`, `current`, `cancelledWhy`, `deliverReply`, `waiterFor`, `approve`, `isMerging`, `pendingApprovals`, `pendingScopes`, `decideScope`, `pendingWrites`, `decideWrite`, `activeCards` |
| `pipeline/runner/parking.ts` (435) | Pausing cards for quota and parking them for other cards, and waking them again; `quotaPausedCards` lists the cards waiting for a quota reset (until the turn gate lets them go), which a restart checkpoints in the paused session (boros#1704); `quotaBack` reports the last refusal the session waited on (runtime and window), not the first pause's window (boros#1699). | `quotaPausedCards`, `quotaPause`, `wakeQuota`, `parkedCards`, `resumeParked`, `wakeParked`, `pausable`, `requestPause`, `pauseRequested`, `quotaBack`, `waitForQuota`, `takePause`, `park`, `catchUp` |
| `pipeline/runner/branches.ts` (406) | Card branches, worktrees, pull requests and retries. | `prepareRetry`, `prepareScratch`, `checkpoint`, `isRetry`, `retryOf`, `saveRetry`, `branchOf`, `blockedWhy`, `interrupted`, `runBranch`, `openWorktree`, `pullRequest`, `mergedPullRequest`, `finishMerged`, `keepWork`, `rebaseRetry` |
| `pipeline/runner/run.ts` (468) | Running a card from start to its outcome, and stopping it. | `run`, `blockCrashed`, `removeAgentTemp`, `execute`, `keepLessons`, `stop`, `cancelled` |
| `pipeline/runner/approval.ts` (290) | CI, the user's approval and the merge. | `parkedApproval`, `canResumeApproval`, `resumeApproval`, `startMerging`, `irreversibleStep`, `approvalKey`, `keepApproval`, `approvedBefore`, `forgetApproval`, `swallow` |
| `pipeline/runner/conversation.ts` (310) | The fang's conversation: its turns, facts and token budget. | `relatedFacts`, `converse`, `conversation`, `baseBudgetOf`, `budgetOf`, `extendBudget`, `overrun`, `heartStop`, `blockCause` |
| `pipeline/runner/decisions.ts` (264) | Questions the fang asks (the judge, research, the user) and its write requests. | `decide`, `research`, `recordDecisions`, `handleWrite`, `awaitWrite`, `writeApproved` |
| `pipeline/runner/scope.ts` (839) | Widening a card's write scope while its fang runs; a fang's scope request always ends in a grant, a refusal with a reason or a split, and a judge the spend alarm's pause or quota holds decides once it can, the fang told which (boros#1452); files outside it that sibling pieces of its split own are restored to the merge base with the default branch once a queued dependency has merged, never to the older queue base (boros#1230), and files only running cards hold wait for them (FIX-222). It adds relevant docs to the write scope and protects accepted ADRs. | `runningScopes`, `restoreSiblingFiles`, `waitForOverlap`, `grantScope`, `widen`, `askUserScope`, `judgeScope`, `judgeScopeNow`, `widenedFiles`, `askScope`, `widenForDocs`, `docsAdded`, `scopeSections`, `acceptedAdrs` |
| `pipeline/runner/findings.ts` (220) | Findings and bugs the fang reports, and the recovery plan of a blocked card (an `out_of_scope` stop widens the scope by the widening rule, protected paths included when high risk needs no approval). It sends documentation drift in the card's scope back to the fang to fix. | `followUp`, `reportBug`, `judgeDuplicates`, `planRecovery`, `planScopeRecovery`, `refuseDocDrift`, `takeDocDrift`, `fixDocDrift` |
| `pipeline/runner/reviewing.ts` (1315) | The reviewer, the review rounds of a card run (they continue while the open blocking findings fall, rescue rounds after `quality.maxReviewRounds` for medium and high risk and after a round without progress for low risk, a stop for a split after two rounds without progress or at `quality.reviewRoundCap`, one final clean round for a card that cannot be split, bounded by the token budget; ADR 0107, ADR 0117), the count of each card's review rounds, and the verifier of its findings (ADR 0048). | `chew`, `reviewRounds`, `reviewRound`, `verify`, `nextRoundStep`, `openBlocking`, `mergeBlockers`, `reviewRoundsOf` |
| `pipeline/runner/turns.ts` (455) | Preparation deadlines and progress before the first fang turn, the turn gate, supervised turns, offline holds and switching AI. | `prepareTurn`, `waitBeforeTurn`, `phaseWho`, `inPhase`, `watchedTurn`, `awaitAnswer`, `stallWatchedTurn`, `untilCancelled`, `checkpointAttempt`, `sendTracked`, `turnsRunning`, `parkTurns`, `atTurnGate`, `abortTurns`, `holdWhileGitHubFails`, `holdOffline`, `sendHeld`, `waitOnline`, `failOver` |
| `pipeline/runner/support.ts` (430) | The file's types, constants and helper functions (re-exported from `pipeline/runner.ts` where they were exported). | — |
| `pipeline/runner.ts` | State, constructor and wiring and `review`, `waitForChecks`, `awaitApproval`, `awaitingApproval`. | — |

`heart/mixins.ts` holds `mixins()`, which both classes use. `pipeline/runner/failover.ts` and `pipeline/runner/resume.ts`
(helpers, not mixins) came with HEART-17 and FIX-81 and stay as they are.

## Supporting modules

| Module | Subject |
| --- | --- |
| `sweep/` | Triage of findings (`triage.ts`), storage of sweep items (`ledger.ts`), selection of due batches (`trigger.ts`), settlement from reports and commits (`outcome.ts`), orchestration of the sweep pass (`service.ts`), and digest metrics (`metrics.ts`). |
| `docscope/` | Identifiers from card text and diffs (`identifiers.ts`), matching documentation references (`references.ts`), accepted ADR detection (`adr.ts`), and messages for fangs, reviewers, and the card issue (`messages.ts`). |

## `heart.test.ts` (9276 lines)

The shared setup (`setup`, `newCard`, `until`, `chatSays`, `createCards`, `report`, `approve`, `stopHeart`,
`replaceHeart`) moved to `apps/heart/test/heart-setup.ts`. The `describe` blocks moved, unchanged, to:

| Test file | Lines | `describe` blocks |
| --- | --- | --- |
| `heart.test.ts` | 1161 | heart end to end (fake agents, real git); run summaries (UI-35); scheduling safety; results of immediate head actions; write requests for protected paths |
| `heart/cache-and-update.test.ts` | 776 | card cache and reconcile with GitHub (HEART-54); self-update while eat keeps starting cards (FIX-46) |
| `heart/chats-and-machine.test.ts` | 391 | several head chats per project (ADR 0027); the machine (principles 7 and 9) |
| `heart/decisions.test.ts` | 688 | interview questions (ADR 0021); the decision ledger (ADR 0025); the judge |
| `heart/edits-and-audit.test.ts` | 519 | the user edits backlog and Ready cards; audit instead of approval (ADR 0026) |
| `heart/fang-reports.test.ts` | 940 | problems a fang finds outside its scope; findings the fang judges against the open cards; CI on the pull request; a fang asking to widen its write scope; a card whose fang finishes past its token budget; a card that passes its token budget while its fang still asks (the FIX-28 sequence); findings about a file that changed on main since the card started; bugs found mid-run (report_bug) |
| `heart/head-cards.test.ts` | 1102 | the head sees and acts on cards (ADR 0012); backlog cards (ADR 0020); a failed action stops the ones that depend on it (FIX-49) |
| `heart/heart-cards.test.ts` | 711 | the lessons pull request; rescue sessions (ADR 0014); adopting prey items without agents (ADR 0016); card ids; cancelling a card; card branches |
| `heart/lick-all.test.ts` | 519 | lick all: an interview queue over the backlog (ADR 0030); lick all when a head action fails (FIX-25) |
| `heart/quota.test.ts` | 1386 | a runtime quota exhausted while a card's question is researched; a runtime quota exhausted while a card runs; lick all across a quota pause (principle 5); quota without probes (HEART-14); quota readings that expire or belong to an old plan (FIX-90); codex quota read while it matters (boros#1349) |
| `heart/retries.test.ts` | 1075 | retrying a blocked card; blocked-card recovery (ADR 0040) |
| `heart/turns.test.ts` | 600 | a fang that makes no progress (HEART-66); losing the internet (FIX-77); routing on the AI list (ADR 0031) |
| `heart/board-storage.test.ts` | 229 | a card storage migration under way (FIX-48); the board's cards never wait on GitHub (FIX-59) |

## `db/migrations.ts` (435 lines)

Each migration is its own file `db/migrations/NNNN-what.ts` exporting `migration` (version `NNNN`). `db/migrations.ts`
lists them in the order they are applied, with the same versions as before; `db/migrations/migrations.test.ts` checks
that the files and the list agree. A new migration is a new file with the next number, appended to the list.

| Version | File |
| --- | --- |
| 1 | `db/migrations/0001-initial-schema.ts` |
| 2 | `db/migrations/0002-catalog-becomes-prey.ts` |
| 3 | `db/migrations/0003-decision-ledger.ts` |
| 4 | `db/migrations/0004-audit-instead-of-approval.ts` |
| 5 | `db/migrations/0005-head-chats.ts` |
| 6 | `db/migrations/0006-interview-queue.ts` |
| 7 | `db/migrations/0007-interview-quota-pause.ts` |
| 8 | `db/migrations/0008-interview-retries.ts` |
| 9 | `db/migrations/0009-usage-ledger.ts` |
| 10 | `db/migrations/0010-card-ids.ts` |
| 11 | `db/migrations/0011-runs.ts` |
| 12 | `db/migrations/0012-card-recovery.ts` |
| 13 | `db/migrations/0013-pending-lessons.ts` |
| 14 | `db/migrations/0014-request-effort.ts` |
| 15 | `db/migrations/0015-card-migrations.ts` |
| 16 | `db/migrations/0016-merge-outcomes.ts` |
| 17 | `db/migrations/0017-quota-fractions.ts` |

## `brain/CHANGELOG.md`

Unreleased entries are fragments, one file per card, under `brain/changelog.d/` (the `[Unreleased]` section moved
there, one fragment per card it named). `scripts/changelog.mjs release <x.y.z>` assembles them into a version section
of `brain/CHANGELOG.md`; the brain version is still the newest `## [x.y.z]` there.

## What it changes for parallel cards

The scheduler lets at most `scheduler.sharedFileConcurrency` (2) writing cards share a file (4 for a Markdown file
under `docs/`, `scheduler.sharedDocsConcurrency`; a card in CI, in the merge or waiting for review never counts,
boros#1426), and every shared file
is a conflict to resolve at merge (FIX-87), except a file a card moves, splits or deletes, which that card holds alone
until it merges (HEART-169). Before the split, every card that changed the heart's behaviour named
`heart.ts`, `heart.test.ts` or `runner.ts` (and brain cards `brain/CHANGELOG.md`), so among startable cards at most
one such card could run without overlap, and at most two at all. After it, a card names the module of its
subject: up to 12 heart subjects, 11 runner subjects and 13 heart test files can be worked on at once, and brain
cards each write their own fragment.

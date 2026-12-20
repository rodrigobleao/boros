---
paths:
  - "apps/heart/src/pipeline/**"
---

# Lessons learned: runner

Short rules learned while working on this area of the project. Keep each one specific and actionable; remove it
when it is no longer true.

- A card's branch name derives from its title (branchName) and is recorded per run by the runner (kv `branch:<project>/<card>`): for an existing run or retry read it from there, and any feature that changes titles must account for retried cards that continue on their existing branch (HEART-18, FIX-2)
- A card awaiting approval keeps its run promise in heart.running (CardRunner waits in process): use runner.awaitingApproval to tell it apart from cards doing work (FIX-56)
- A retried card's fang always adds a commit (`chore(<card>): retry`) to its branch, even when it changes nothing: compare `<ref>^{tree}` rather than the commit sha to tell whether the branch's content changed (FIX-56)
- On a retry the fang may merge or rebase on origin/main: any runner check comparing the branch with its own start commit (startSha) sees other cards' changes; compare against the merge base (`base...HEAD`) instead (FIX-55)
- Every run of a card continues on its branch when it exists on the remote (pipeline/recovery.ts cardStart); only a retry with from: "scratch" starts over, so tests that expect a fresh branch after a restart must delete the remote branch (FIX-63)
- rebaseOnto (pipeline/recovery.ts) squashes the branch into one commit when a plain rebase conflicts: any check that finds the heart's commits by subject (e.g. lessonsCommit) must save what it needs before the rebase (HEART-24)
- CardRunner's active map entry gains fields over time (conversing, pauseFor from HEART-65): every place that calls active.set must set all of them, not only run() (FIX-56)
- A method of Heart or CardRunner that other modules reach through Pick<…> must stay in the class itself; a CiGate method used by CardRunner must be in the Pick in pipeline/runner/support.ts, which is rarely in scope: add a new reaction to CiHealth.report (called once per verdict) instead of a new method (HEART-106, FIX-254)
- A card retried after a merge error may already be merged: compare `HEAD^{tree}` with its `(<ID>):` squash commit on origin/main before changing anything (FIX-59)
- Runner.execute's finally removes the card's worktree on any throw: a path that must keep work in progress needs to skip that removal explicitly (FIX-77)
- CardRunner.review() is also called by rescue.ts, adopt.ts and project/lessons.ts and must keep its { verdict, findings: string[] } shape; card runs use reviewRound() (with pr number and fang id), and per-review routing options belong on the private chew() both call (HEART-32, HEART-17)
- Every agent turn the runner sends (fang conversation, reviewer review, retries) must handle offline turns: a turn error text without a report or verdict is otherwise read as the agent's answer (FIX-77)
- Notification bodies are capped at 300 characters: put the essential part (what boros does next) where truncation cannot drop it, since temp paths on the CI runner are ~125 characters each (FIX-75)
- The merge lock loop lives in pipeline/ci-heal.ts (RunnerCi.mergeHealing rebases before the merge; RunnerCi.resolveLockConflict is the live-fang resolution path) and calls runner.waitForChecks: a card changing how CI is judged on merge needs runner.ts waitForChecks or ci-heal.ts in its write scope, and resolutionChanges in runner/merging.ts tells whether a resolution needs a second review (HEART-29, FIX-97, FIX-108, FIX-238)
- CardRunner stamps leases.started_at with the real clock (pipeline/runner/run.ts), so drain tests with an injected fixed clock see cards as never ending in time: start the fake clock at Date.now() (HEART-102)
- A card returned to Ready mid-run continues on its branch only when the runner recorded it with keepStopped (kv `kept:<project>/<card>`); restWorktree alone commits locally and the next run starts fresh from main (HEART-36)
- Code run before the fang's first turn must not call baseOf() (pipeline/runner/support.ts), which fetches: pass the run's own base, since worktree-reuse.test.ts expects one fetch (BRAIN-6)
- A card's run has two entry points, CardRunner.run and resumeApproval (after a restart): anything that must happen per attempt goes through CardRunner.recorded (HEART-145)
- RunnerParking.park must check cancelledWhy before it waits: runner.cancel only wakes cards already in `parked`, so a cancel during park's awaits left the run hanging (FIX-222)
- pipeline/adopt.ts is the model for a heart-written pull request without a fang (card, worktree, review, mergeLock, merge); its tests live in src/heart/heart-cards.test.ts (HEART-150)
- No reviewer (chew) session waits for an answer by default: runner.replyWaiters/questions only hold fangs unless a reviewer asked with a boros-question block (pipeline/runner/reviewing.ts reviewerAnswer) (HEART-156)
- Card rebases happen only in CardRunner.rebaseRetry (pipeline/runner/branches.ts); a card that records rebase history needs that file in its write scope (HEART-163)
- A squash rebase drops a card's change to a file another card rewrote meanwhile (manager.ts after HEART-167): rerun the card's own tests after the rebase and re-add only what the card still needs (FIX-234)
- When a split leaves a retried card with only library files, keep the module wiring-free (inject the card store as a parameter) so it is testable without the heart files that moved to sibling pieces (boros#924)
- ci-gate.test.ts calls RunnerCiGate.prototype.watchCi on a fake `this`: never call another mixin method from watchCi; wrap it at its caller (waitForChecks in runner.ts) (boros#1124)
- The kv key pr:<project>/<card> holds a JSON SavedPullRequest ({branch, number, url}, pipeline/runner/support.ts), not a bare number: parse it with the schema (boros#695)
- When a retried branch carries wip and restore commits that keep conflicting with origin/main, squash it (`git reset --soft $(git merge-base HEAD origin/main)` then one commit) before rebasing: only the card's net diff has to be resolved (boros#1069)
- A review turn the runtime failed with an error result leaves no message in the session: only the resent heart message shows it (apps/heart/src/pipeline/runner/reviewing.ts reviewAccepted); record the error text there if a reader needs the reason (boros#1281)
- CellResolution.sameFamily drives the 'same-family review' card comment (pipeline/runner/reviewing.ts via failover.ts sameFamilyComment): any routing change that picks a same-family reviewer on purpose must leave it false (boros#1280)
- A scope widening that outlives the pre-turn bound records its own plan late (planScopeRecovery in findings.ts), so run.ts widenInBound puts the stalled record back; cancel paths before the first turn must be bounded like stop() (apps/heart/src/pipeline/runner/run.ts) (boros#1243)
- An event consumer that waits for another consumer's cursor makes eventConsumers.idle() wait through that consumer's retry backoff: tests asserting the state between a failed handler and its retry must wait on their own condition instead of idle() (boros#1278)
- RecoveryStore.nextReset reads the quota_loop retry's window from the card's quota_wakeups row, which waitForQuota does not update on the refusal that returns 'loop': point it at the last refusal (QuotaWakeups.refusedOn) before stopping (boros#1298)
- A fang's review-fix turn is built in pipeline/runner/reviewing.ts and the first-turn brief goes in the session's instructions (run.ts), so related-cards facts reach a session's turn text only on its first fix turn; per-turn changes that must cover every caller belong in RunnerConversation.conversation (conversation.ts) (boros#1283)
- RunnerCiGate.watchCi's return type is shared by waitForChecks callers outside the merge path (culprit.ts, adopt.ts, lessons.ts, rescue.ts, main-health.ts): pass a new merge outcome through a kv record read in swallow (pipeline/runner/approval.ts) instead of widening the return union (boros#1450)
- A guard that delays card merge rounds must exempt rounds that follow an outside wait: swallow (pipeline/runner/approval.ts) calls mergeHealing again after waitForMain/holdForCi and after restarts or offline holds on the same commit; main-health.test.ts, cache-and-update.test.ts and test/crash/crash-only.crash.ts time out otherwise (boros#1425)
- runner.prepareRetry (apps/heart/src/pipeline/runner/branches.ts) saves the retry record before it returns: code that may drop its retry after preparation must write the record itself with runner.saveRetry after its last check, or it overwrites a concurrent user retry (boros#1455)
- In apps/heart/src/pipeline/runner/reviewing.ts, concurrent reviewer sessions must be awaited with Promise.allSettled before rethrowing: Promise.all lets the run's cleanup remove the worktree under a reviewer that is still running (boros#1533)
- blocked-retry.ts (operator diagnosis) only owns review_exhausted and unrecorded stops; its irreversible dep is wired in heart/operator-loop.ts as irreversibleStep directly, so a signature change of irreversibleStep flows through without editing operator-loop.ts (boros#1547)
- A fail-over notification must be sent from the shared CardRunner.failOver (pipeline/runner/turns.ts), never from the fang conversation only: the reviewer in reviewing.ts uses the same method (boros#1554)
- To test the review loop's merge guard through a run, wrap env.heart.runner.reviewRound and save an open essential finding with new ReviewLedger(env.db).save after the original call; settle otherwise resolves every open finding of a review that sends none (apps/heart/src/pipeline/runner/reviewing.test.ts) (boros#1575)
- The card's token budget is checked in two places that must agree, pipeline/runner/conversation.ts (each turn, with the one extension) and pipeline/runner/reviewing.ts nextRoundStep (between rounds), and reviewRounds runs again from ci-heal.ts fixCi and resolveLockConflict: a change to what the budget counts touches all of them and ADR 0107 (boros#1575)
- The runner has a single turn gate (CardRunner.turnGate, parkTurns): a new reason to pause fangs must go through heart/power-watch.ts TurnGateHolders, never call runner.parkTurns directly, or the updater's parkTurns(null) opens it on every tick (boros#1555)

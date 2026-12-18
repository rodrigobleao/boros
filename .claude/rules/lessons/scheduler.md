---
paths:
  - "apps/heart/src/scheduler/**"
  - "apps/heart/src/heart/scheduling.ts"
---

# Lessons learned: scheduler

Short rules learned while working on this area of the project. Keep each one specific and actionable; remove it
when it is no longer true.

- In heart.test.ts a card's lease is updated after backend.updateCard in widenScope: observe widened leases from the widening's backend.comment instead (HEART-27)
- DigestService only sends at sleep end after it has seen a tick in the sleep period: in tests call maybeSend once while asleep before moving the clock (HEART-38)
- Consumed contracts that no open card produces count as frozen in select.ts frozenContracts: the heart skips such cards with unproducedContracts (scheduler/preflight.ts) in pick and tick, not in select.ts (FIX-13)
- In heart.test.ts, drive automatic retries (card_recovery due times) with setup's injected `now` clock, then heart.tick(): tick moves due cards to Ready but does not start them unless the project is eating, so call command('app','bite',id) next (HEART-24)
- CardRunner releases a card's lease after it sets the final status and posts its comment: a test that kills or restarts the heart after a status change must wait for the lease row to be gone, or hang the comment on purpose (HEART-94)
- A 'critical fix' in boros is isCriticalFix(card) (scheduler/express.ts: type fix and priorityCritical), never priorityCritical alone (FIX-75)
- Write scopes are optimistic since FIX-87: use planBatch(...).waiting (scheduler/select.ts) for why a card waits, and STRICT_RULES to reproduce the old any-overlap-waits behaviour in tests (FIX-87)
- In heart.test.ts, two overlapping cards now run at once by default: tests that need serialisation set settings.update({ scheduler: { sharedFileConcurrency: 1 } }) (FIX-87)
- A card is `needs_decision` only while its run waits in memory for the reply (holding its lease): recover() must requeue it, unlike `blocked`, which is set when a run ends (FIX-74)
- The heart leases a card's scope before CardRunner.run: an early return in execute() that skips its try/finally must delete the lease itself (FIX-91)
- In heart.test.ts a card seeded as in_progress with only a lease row is not in heart.running, so an eat with nothing else startable ends at once: eat again after simulating that card's end instead of calling tick() (FIX-99)
- A lease blocks a start only when it belongs to a known card and scheduler.sharedFileConcurrency is 1: leases of unknown card ids, or overlaps under the default shared limit, never make a card wait (HEART-23) (HEART-23)
- Since FIX-87, pick() lets up to sharedFileConcurrency cards share files: code that must never overlap a running card checks leases with anyOverlap itself (FIX-75)
- In concurrency tests, the `kind(a, b)` helper compares only each card's first write scope; use planBatch (plan) to test a card's whole scope (FIX-108)
- Every way a card starts (tick, bite, resume, express) goes through Heart.launch in heart/scheduling.ts: per-start checks belong there (FIX-107)
- heart.start(tickMs) ticks for the first time only after tickMs: tests that need the first tick soon must start the heart with a short interval (e.g. start(20)) (FIX-117)
- To make a project eat in heart tests without running a tick, call t.heart.economy.setEat("app", "eating", null); command("app", "eat") ticks at once (FIX-117)
- pickBatch only plans cards with status ready: to apply scope and reservation rules to a card in another status, plan a copy with status 'ready' (Heart.asPlanned) (HEART-22)
- A read-only caller of CI state must use this.d.backend.checks: Heart's cached backend wakes the scheduler on every finished state it reads (HEART-84)
- A new condition in HeartScheduling.startable or tick that holds a Ready card also needs a line in Heart.cardHold (heart/heads.ts), or inspect_scheduler says the card starts (HEART-84)
- A card's lease is kept equal to its write scope by cacheCard (heart/cards.ts): change the card, never leases.scopes, when a running card's scope changes (FIX-136)
- Heart.command(project, 'bite', id) returns a reason and starts nothing when the card cannot start (update holding, offline, reserved files): assert its reply starts with `Next:` in tests that then wait for the card (FIX-164)
- Work done inside freshScope keeps the card in heart.running, so the project's eat stays busy; work moved to the background after it returns null lets the eat end (HEART-114)
- A heart test that bites a card whose write scope the judge must narrow first needs a second bite: freshScope returns null while the judge decides, and a project that is not eating never restarts it (HEART-114)
- A Ready card can hold a lease row (launch leases before freshScope; recover keeps reattached fangs' leases): planBatch must not count a competing card's lease as a running writer (FIX-190) (FIX-190)
- mainHealth.incident() reads null before closeIncident finishes when a background tick observed green: wait for the closing's effect (the fix card cancelled) before asserting on it (FIX-188)
- A Ready card can hold a lease row (launch leases before freshScope; recover keeps reattached fangs' leases; startMainFixes launches whatever the write scopes): planBatch must neither count such leases between competing cards nor drop them for cards without a lease (FIX-190) (FIX-190)
- Anything the heart's tick runs over every card must not issue a statement per card: test/hot-queries.test.ts caps a tick at 150 statements over 600 cards; read per-card state for a project in one query (FIX-61)
- Work the autopilot does in a background pass after a tick can see cards the same tick changed: one-time seeding of 'old' state belongs in a constructor before the first tick, not in the first pass (FIX-189)
- Any path that starts a card outside the tick's start loop must check decideParallelism against the global activeCount itself: pick() and launch() enforce no slot or load ceiling (FIX-189)
- In heart tests, a launched card's fang session appears only after freshScope resolves: assert heart.running.has(key) right after a tick instead of counting fake sessions (FIX-189)
- Heart ticks can overlap (commands and quota call tick() directly): in tick work, claim a due item with a synchronous re-check after the last await, and re-read a card's status after any slow await before setting it (FIX-191)
- A heart test that holds a card in freshScope must stop the eat before releasing it, or the still-Ready card is started again in an endless loop and the test times out (FIX-192)
- The bite path also lives in Heart.bite/biteCard (heart/commands.ts) since FIX-69: a new reason a bite can't start must choose refused or deferred there, and a deferred card enters the persisted start queue (heart.biteQueue) that the tick drains (FIX-69)
- Code run after the tick's starts that queues a resume (rememberResume) must call resumeRecovered with a fresh decideParallelism: the tick's `decision.allowed` was computed before the resume existed and is often 0 (HEART-129)
- Reservation behaviour of planBatch is pinned in concurrency.test.ts and scheduler.test.ts as well as select.test.ts: ask for those test files up front when changing the reservation rule (HEART-160)
- The heart's tick puts only eating (hungry) projects in cardsBy: a detector that must see every project's cards needs the stored cards (heart.cachedCards) for the others (HEART-155)
- detectors/tick.test.ts builds TickDetectorDeps by hand and pins the detector names: a card adding a detector or a dep needs that file in its write scope (HEART-155)
- The kill switch leaves eat rows as they are (Safety.engage only remembers which projects were eating): test a release by what resumes and by hunger, not by an eat state change (FIX-232)
- Heart.tick releases lease rows of cards not in heart.running (reconcileLeases): a heart test that fakes a card under way with a leases row must also set t.heart.running.set(`app/<card>`, Promise.resolve()) (FIX-255)
- A new card hold must be checked before launch (HeartScheduling.startable and the tick's runnableIn): freshScope returning null makes launch's finally call tickSoon, which picks the same Ready card again in a loop (boros#1152)
- A new hold in HeartScheduling.startable also needs the eat kept (economy.finish in heart/scheduling.ts tick) when nothing else would restart the held card: an eat with nothing running ends and strands it (boros#870)
- When merging origin/main into a branch that appends a describe block to apps/heart/src/scheduler/concurrency.test.ts, git's conflict hunk can swallow the closing ` });\n});` of your block: check the braces after removing the markers (boros#968)
- Never put a card held for a non-file reason into planBatch's `waiting` (scheduler/select.ts): Heart.tick feeds it to scopeWaits.round, which ages the card into a file reservation; leave it out of the competing cards instead (boros#1199)
- Heart.fitsBefore (heart/update-drain.ts) always returns false, so update-drain backfill is off: a drain already holds every new start in the tick (boros#1203)
- readQuotas(false) is fire-and-forget since boros#1332 (heart/quota.ts backgroundReads WeakMap): tests that need a quota reading after tick() must wait for the usage reading to change, or call readQuotaOf directly (boros#1332)
- Heart.tick calls Safety.enforce() first on every tick (apps/heart/src/heart/scheduling.ts): per-tick safety work fits there without touching scheduling.ts (boros#1428)

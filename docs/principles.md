# Operating principles

How boros runs, as decided by its user (ADR 0028). They bind every card that changes how boros plans, schedules,
runs, reviews, merges, notifies or recovers, in boros itself and in the projects it works on. A card that cannot
follow one says so and asks for a decision; it never quietly drops it. New principles the user states in a chat are
added here (see ADR 0028). Each one cites when it was set and the cards that carry it out.

## Autonomy

1. **The operation never stops for the user.** Work waits only for an irreversible final step (a data migration
   applied, a public API published, money spent, data deleted, something published outside); that step is prepared
   and only it waits, while every other card keeps running. Risk is not a reason to wait: a card or an action that
   is not irreversible never waits for the user, whatever its risk level, and the digest lists it (an action with its
   undo, a merged card with the risk it merged at) for the user to audit. (2026-12-05; ADR 0025, ADR 0026, HEART-34,
   HEART-26; 2026-12-21, ADR 0113, boros#156, boros#1594)
2. **The user is needed only for what is indispensable:** direction, priorities and irreducible decisions, audited
   afterwards in a batch, never approved before. Everything reversible is decided and done, then audited.
   (2026-12-05; ADR 0026, HEART-28)
3. **Decisions are autonomous, researched and recorded.** A non-obvious decision is taken the way established
   software takes it, after research when needed, and recorded with options, sources and confidence for the audit.
   Correcting a simple decision is a new card. (2026-12-05; ADR 0025, HEART-26)
4. **Important decisions in projects open a decision branch;** dependent work continues there and everything else
   keeps merging into main; accepting merges the branch, swapping discards it. boros itself stays on its trunk (it
   develops on main and runs its latest release) and is conservative about its own control plane (the protected
   list). (2026-12-06; HEART-25; releases 2026-12-08, ADR 0042, HEART-50, HEART-64)
5. **boros starts work by itself** and resumes it by itself: nobody has to type `eat`, and a card interrupted by
   the quota, a restart or an update continues where it stopped once it can. Work paused for quota tries again
   every few minutes (a refused try costs nothing) and resumes at once when a provider reading shows the window
   reset early; `boros resume` ends every quota pause of a project by hand. (2026-12-06; HEART-15, HEART-22,
   HEART-23, HEART-43) Starting work by itself stays inside the eat the user set: see principle 16.

## Recovery

6. **A blocked card recovers by itself.** Every cause has a remedy: a conflict is rebased and resolved, a quota
   refusal waits and resumes, a card too large is split, a card waiting for an unmerged card runs after it, a review
   loop goes to a judge, a red CI gets a verified fix. A wrong field is fixed in place on the same card, never by
   cancelling and recreating it; a card that cannot start (a contract nobody produces) is skipped alone while every
   other card runs. The user never comes back to find the flow stuck. Blocked-card triage (ADR 0093, ADR 0095) acts on
   each blocked card from its stop: it retries, within a bound per card and per cause, or splits a card too wide for
   one run, and asks the user once, with the cause, the attempts and the options, only when the bound is reached or
   the next step is irreversible (deleting data, credentials, publishing), which boros never takes by itself.
   (2026-12-06; HEART-24, HEART-29, FIX-13; 2026-12-18, #1296) While the operator is on
   (`incidents.operator.enabled`, off by default) and no kill switch or breaker stops it, someone reads why a blocked
   card stopped before its brief is rewritten: a card blocked for `review_exhausted`, or for a stop boros could not
   diagnose, is first retried once with the operator's instruction, written from the stop reason, the findings, the
   CI log and the diff, after triage has acted; while that diagnosis waits for its budget the card waits too, and only
   a failed diagnosis, or a second stop, climbs to the rewrite. With the operator off or stopped, the ladder takes the
   card as before. The operator works within a budget of turns and tokens, and near the end of a quota window wakes
   only for what stops the flow (ADR 0103; 2026-12-19, boros#1455).
7. **Errors are fixed proactively.** An error in boros's own code becomes a FIX card and runs unattended; an
   environment problem (disk, memory, network) becomes a machine warning, and the heart protects itself (it stops
   starting cards, cleans what it can). Nothing repeats silently. (2026-12-06; PR #183, HEART-36, HEART-40)
8. **A follow-up depends on the card that found it,** and a finding that repeats an open card becomes a comment on
   it, judged by the fang that found it. (2026-12-05/06; PR #151, PR #152, PR #183)
9. **What a session creates, it cleans up.** Temporary folders, worktrees and test files are removed when they are
   no longer needed; nothing accumulates until the disk fills. Each session has its own temporary folder, removed
   when it ends; an hourly janitor removes leftovers and keeps boros under a disk budget. (2026-12-06; FIX-21,
   HEART-40, HEART-42)

## Quality and measurement

10. **Quality comes from skills, evals and tests, not from human confirmation.** Changes to boros's own brain,
    skills, prompts or models pass the eval suite; autonomy shrinks by itself when the orchestrator's SLOs or error
    budgets are spent, and there is a kill switch. (2026-12-05; HEART-30, HEART-36) **boros never merges a known
    defect to fix it later:** a confirmed correctness, security, acceptance or docs finding still open holds the merge
    and goes back to the fixer; review rounds continue while they make progress, a card that stops making progress is
    split, and only polish (tests beyond the criteria, refactors, style) is deferred to later work. (2026-12-20; ADR
    0106, boros#1523)
11. **Measure what happened, never estimate before.** Usage is recorded per model call in a vendor-neutral shape,
    with API-equivalent cost. A card's token budget is a bound, never an estimate to plan by: a run past it is
    extended once by itself, a second overrun stops the card for `budget_exhausted`, and the budget also ends its
    review rounds (ADR 0107); otherwise only stalls and anomalies change its strategy. (2026-12-05; HEART-16,
    HEART-14; 2026-12-20, boros#1523)
12. **Any AI model can play any role it is capable of.** Nothing outside a runtime adapter assumes one vendor; the
    review uses a different model family than the author when one is available. (2026-12-03, ADR 0009; HEART-17)
13. **Plans follow professional practice:** cards are specified from research on how established software does it,
    with acceptance criteria a test can check. (2026-12-05)

## Communication

14. **Notifications inform; they do not ask.** The digest is an audit notification shown as a modal on the home;
    push is for time-sensitive events only; every notification opens in full, and confirmations happen where they
    arise (a fang's request in that fang's chat). (2026-12-06; HEART-38, UI-27, UI-26)
15. **The user's standing rules become project text.** A principle or lasting preference the user states in any chat
    is written here (and in an ADR when it is a decision), so it outlives the conversation. (2026-12-06; ADR 0028)

## The user's controls

16. **An eat state the user set is never changed by an automatic action.** Whether a project eats is the user's:
    an eat they left idle, finished or basked stays so, and nothing waits on a person for it. No detector, wake-up or
    head turn boros starts eats, basks or resumes a project; a head does it only when the user asks in that chat.
    boros keeps running the eats the user turned on (the quota auto-resume, Feast, Always Feasting), and a project
    eat-locked in settings (`feast.eatLocked`) is turned on by no one until the user lifts the lock. (2026-12-11;
    FIX-232)
17. **A long-term backlog card moves only when the user moves it.** No automatic path promotes it to Ready or starts
    it: not a Ready card that depends on it, a wave, self-consumption, an eat, triage, an operator or grooming. The
    user's `promote_card`, or moving it to the near-term lane, does: asked by the user in the chat or done on the
    board, never an action a session takes in a turn the user did not start. A Ready card it holds, directly or
    through other unfinished cards, says so (the card and its lane) wherever its wait is told (a bite's answer and
    queued reason, the digest once, the head once, `inspect_scheduler`), keeps no eat alive and holds no other card:
    no wave, no file and no circuit breaker's try. (2026-12-20; ADR 0109,
    boros#1553)
18. **Near-term backlog cards reach Ready by themselves.** While a project eats or self-consumes (never basked or
    eat-locked), boros promotes its near-term backlog wave after wave, in version order, until none is left, the last
    milestone included. A card that already has a write scope and criteria is promoted as it is; any other is planned
    first by a session of its own that checks it against main and the other cards (already done: closed with the
    commit; a duplicate: merged into the other card; stale: refreshed) and promotes it, with no interview when only a
    write scope, criteria or a split is missing. An open product or design decision goes through the existing
    interview in autonomous mode: the judge answers what is reversible as provisional decisions the user may swap,
    and only an irreducible decision (principle 2) waits for the user, as one question with options and a
    recommendation. A card waiting for that answer holds no other card and no wave, the digest lists it, and it is
    promoted once answered with no other command; a failed planning is tried again within a bound, then listed with
    its reason. Planning never spends the quota running cards need. (2026-12-20;
    [ADR 0110](adr/0110-near-term-backlog-pulled-by-boros.md), boros#1558)

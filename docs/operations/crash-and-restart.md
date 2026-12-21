# Crash and restart

The heart is meant to be safe to kill at any moment (`kill -9`, crash, reboot, power cut):

| Killed while | After the restart |
| --- | --- |
| a fang works | the fang keeps running in the session supervisor and finishes its turn (at most 30 minutes); then the card goes back to Ready and runs again, on its branch with the work it had, and on its pull request when it had one |
| a reviewer works | the card goes back to Ready and runs again, as above |
| a chat's head answers | the same head keeps answering in the session supervisor; an inspector call it made is answered by the new heart, and its answer reaches the chat and its actions run |
| a user message's Head turn is cut | the message is marked interrupted at boot and the chat is told at once; once its stored action batches finish, it is answered again in the same chat. Cut again during its second take-up, it is not answered: it ends failed and the chat says to send it again ([ADR 0118](../adr/0118-head-message-state.md)) |
| a card waits for the runtime's quota | the same; if the quota is still used up, it pauses again |
| a card is held because boros is offline | it stays In progress and resumes in its own session once the internet answers |
| a card awaits your approval | it still waits, with the same pull request; no agent runs |
| an approved card merges | it merges without asking again |
| a card is blocked, even if its run has not let go of it yet | it stays blocked; an automatic retry still happens at the stored time |
| a rescue round works, or its review | the card runs again on its branch at the rescue level it reached: its fixes stay on the rescue AI (ADR 0107) |
| a `lick all` interview runs | the same chat and queue; an autonomous interview is told to continue |

Agent sessions run in the **session supervisor** (ADR 0058), not in the heart, which is why they outlive it. If the
supervisor itself dies (its log is `logs/supervisor.log`), the sessions it ran are **lost**: each one's chat says so, a
`heart.problem` notification tells you, a card whose fang was lost stops its run with that error (its work stays
on its branch), and the next session starts a new supervisor. A self-update that changes the supervisor's code
(`apps/supervisor`, the runtime adapters in `apps/heart/src/runtimes`) or the dependencies (`pnpm-lock.yaml`, a
`package.json`) replaces it by itself after the drain before a
supervisor update (see [releases](releases-and-rollback.md)): its sessions end cleanly, never lost, and the next heart
starts the new supervisor. When the heart attaches, both agree on a protocol version: a heart one version ahead speaks
the older supervisor's, and a heart that cannot speak it refuses it with the reason in its log. An update that ends
Head sessions also waits up to `scheduler.updateHeadTurnMinutes` for a Head turn under way ([settings](settings.md)).

**A restart on purpose.** A head or the operator restarts the heart with `restart_heart` (HEART-157), without Face
ID: the heart restarts through its launchd agent on the code it runs, the sessions keep running in the supervisor and
the new heart reattaches them (without a supervisor, running cards are checkpointed first and resume after it), and
the new heart posts the result in the chat that asked. It is refused, changing nothing, while a merge, a review, a
rescue or an adoption would be cut, and within `operator.restartMinIntervalMinutes` (default 60) of the last one, with
the next allowed time. Each restart is in the digest with its reason.

`restart_heart` and `update_heart` end the process they run in, so their `head_actions` row stays `running`. At the next
boot the batch's resume asks `effectOf` (`heart/head-batches.ts`) first. When the action starts, its row saves in
`head_actions.result` the ids of the undo-log entries the chat's project already had since the batch opened
(`stampAudit`). An entry of the action's summary that is not among them was made by this action, so it ran: the
action ends `done` without running again, and posts nothing in the chat. A card action (`cancel_card`, `close_card`,
`retry_card`, `update_card`, `promote_card`, `reply_fang`) is recognised the same way. The announcement of the restart
(`announceRestart`) is the only message about how a heart action went.

| Row state at boot | Audit entry of the batch | Outcome |
| --- | --- | --- |
| `running` | present | `done`, not run again: no second restart, no second `updateNow` ("already current") |
| `running` | absent, or only entries its row saw at its start (the heart stopped before the action audited) | runs once, as a fresh action |
| `done`, `failed`, `not_run` | any | left as it ended; its result is told to the head again |
| `waiting` or confirmed by a tap | any | never repeated: ended `not_run` or `failed` with a note |

A duplicate of the action sent later is a new action and runs on its own (`restartMinIntervalMinutes` still
refuses a second restart); a late one, after the restart, finds `isRestarting` false and runs normally.

**The crash-only suite** (`pnpm test:crash`, part of `pnpm check` and a CI job on every pull request) proves this:
each test of `apps/heart/test/crash` runs a heart in a process of its own, on the fake agents and a local GitHub,
sends it SIGKILL in one of these states and starts another on the same folders. It has no case for a cut Head
message: that row is proved by `apps/heart/src/heart/head-resume.test.ts`, which restarts the heart on the same
database.

## The rescue round

Rounds converge (ADR 0092): each finding keeps one number across rounds, matched by its file and the code it quotes
even when the reviewer rewords it, and an earlier finding whose quoted code is gone from its committed file is
resolved. After a pull request's first review, a new finding that is not essential (a nit, or blocking but classed
`tests`, `refactor` or `style`) is deferred: it joins the open card or unfinished sweep item that already tracks it, or
becomes a sweep item linked to the card, and the round's review lists it with where it went. One the sweep cannot take
(the ledger off or full, a detail over `sweep.maxDetailChars`, no literal file) is not deferred and blocks as before.
New `correctness`, `security`, `acceptance` and `docs` findings, or ones without a class, still send the card back.

Review rounds continue while they make progress (ADR 0107): the open blocking findings, counted by their number in the
review ledger, fall from one round to the next. The fang fixes the first `quality.maxReviewRounds` reviews of a medium
or high risk card; every later fix is a **rescue round** by a stronger AI (ADR 0053). A low-risk card's fang fixes
every round that made progress; from that level on, a rescue round fixes only a round that made none (ADR 0117). A
rescue round runs on the `rescue` role of the AI page (by default Fable, then Opus), briefed with every review's
findings. There is no limit of one per card, and the card's rescue level is kept (kv `rescue-round:<project>/<card>`),
so a retry or a restart starts at it again. Each rescue round starts in a clean session that resumes none of the card's
earlier ones and is given no transcript. Its brief holds the card (write scope and criteria), the branch, pull request
and head commit, every unresolved finding with its evidence, the recorded decisions with their rationale, the earlier
attempts with why they failed, and the CI evidence. Past its size limit only the history sections are cut, each cut
replaced by the `rescue_history` call that returns the omitted text. That tool is the session's only one of boros's (a
supervisor-hosted round is offered it too, answered by the heart): read-only and paged, it reads the recorded history
of its own card (decisions, attempts, reviews, CI, sessions, their messages, events) with secrets masked, and refuses
any other card or data. When the round ends, its outcome, duration, brief size, tokens and number of history reads are
recorded (kv `usage.rescue:<project>/<card>`); a value that could not be measured is recorded as unknown, never as 0.
If the branch's head commit cannot be read, the round does not start and records no rescue level. A normal review
follows. Two rounds in a row without progress, or `quality.reviewRoundCap` rounds (default 5) whatever the progress,
block the card for `review_exhausted` with a reason that asks for smaller cards: blocked-card triage (ADR 0093) splits
it with the replan routine, each piece a card with its own review rounds (ADR 0117). A card that cannot be split (it
writes one file or is already a piece of a split) gets one **final round** instead, in the same run: a clean rescue
session with only the open findings (kv `final-round:<project>/<card>` records it before it starts, so a restart never
gives a second one). A replan that gives one piece is no error: triage, or the autopilot's ladder, records the final
round as due and sends the card back to Ready on its branch, where its next review that asks for changes is fixed by
that round. When the review after the final round still asks for changes, the card is blocked for `review_exhausted`
and left to the digest with its reason: triage, the operator's diagnosis and the ladder neither retry, split nor
cancel it. The fixing sessions reaching the card's `tokenBudget` block it for
`budget_exhausted`. Another `review_exhausted` stop (a rescue round that could not start) is retried by triage on its
branch, keeping its pull request, with the open findings quoted in its brief: at most 2 such retries per cause, then it
escalates to the user once, and takes no further automatic retry for that cause. Triage never acts on a stop that needs
an irreversible step (deleting data, credentials, publishing): it drops any pending automatic retry and asks the user
(ADR 0095). A retried card starts at the rescue level it reached, also after a restart. Before the escalation ladder
rewrites its brief (ADR 0069), the operator's diagnosis (ADR 0103, boros#1455; only while `incidents.operator.enabled`
is true) retries such a card once more with an instruction written from its stop reason, findings, CI log and diff; a
diagnosis that fails leaves it to the rewrite. Cards blocked for `review_exhausted` before ADR 0053, with no rescue
round, are retried once automatically to get one. Reorder the rescue row to change which AI goes first.

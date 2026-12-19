# Crash and restart

The heart is meant to be safe to kill at any moment (`kill -9`, crash, reboot, power cut):

| Killed while | After the restart |
| --- | --- |
| a fang works | the fang keeps running in the session supervisor and finishes its turn (at most 30 minutes); then the card goes back to Ready and runs again, on its branch with the work it had, and on its pull request when it had one |
| a reviewer works | the card goes back to Ready and runs again, as above |
| a chat's head answers | the same head keeps answering in the session supervisor; an inspector call it made is answered by the new heart, and its answer reaches the chat and its actions run |
| a card waits for the runtime's quota | the same; if the quota is still used up, it pauses again |
| a card is held because boros is offline | it stays In progress and resumes in its own session once the internet answers |
| a card awaits your approval | it still waits, with the same pull request; no agent runs |
| an approved card merges | it merges without asking again |
| a card is blocked, even if its run has not let go of it yet | it stays blocked; an automatic retry still happens at the stored time |
| a rescue round works, or its review | the card runs again on its branch; its rescue round is spent, so it never gets another one (ADR 0053) |
| a `lick all` interview runs | the same chat and queue; an autonomous interview is told to continue |

Agent sessions run in the **session supervisor** (ADR 0058), not in the heart, which is why they outlive it. If the
supervisor itself dies (its log is `logs/supervisor.log`), the sessions it ran are **lost**: each one's chat says so, a
`heart.problem` notification tells you, a card whose fang was lost stops its run with that error (its work stays
on its branch), and the next session starts a new supervisor. A self-update that changes the supervisor's code
(`apps/supervisor`, the runtime adapters in `apps/heart/src/runtimes`) or the dependencies (`pnpm-lock.yaml`, a
`package.json`) replaces it by itself after the drain before a
supervisor update (see [releases](releases-and-rollback.md)): its sessions end cleanly, never lost, and the next heart
starts the new supervisor. When the heart attaches, both agree on a protocol version: a heart one version ahead speaks
the older supervisor's, and a heart that cannot speak it refuses it with the reason in its log.

**A restart on purpose.** A head or the operator restarts the heart with `restart_heart` (HEART-157), without Face
ID: the heart restarts through its launchd agent on the code it runs, the sessions keep running in the supervisor and
the new heart reattaches them (without a supervisor, running cards are checkpointed first and resume after it), and
the new heart posts the result in the chat that asked. It is refused, changing nothing, while a merge, a review, a
rescue or an adoption would be cut, and within `operator.restartMinIntervalMinutes` (default 60) of the last one, with
the next allowed time. Each restart is in the digest with its reason.

**The crash-only suite** (`pnpm test:crash`, part of `pnpm check` and a CI job on every pull request) proves this:
each test of `apps/heart/test/crash` runs a heart in a process of its own, on the fake agents and a local GitHub,
sends it SIGKILL in one of these states and starts another on the same folders.

## The rescue round

Rounds converge (ADR 0092): each finding keeps one number across rounds, matched by its file and the code it quotes
even when the reviewer rewords it, and an earlier finding whose quoted code is gone from its committed file is
resolved. After a pull request's first review, a new finding that is not essential (a nit, or blocking but classed
`tests`, `refactor` or `style`) is deferred: it joins the open card or unfinished sweep item that already tracks it, or
becomes a sweep item linked to the card, and the round's review lists it with where it went. One the sweep cannot take
(the ledger off or full, a detail over `sweep.maxDetailChars`, no literal file) is not deferred and blocks as before.
New `correctness`, `security`, `acceptance` and `docs` findings, or ones without a class, still send the card back.

When the review still requests changes after `quality.maxReviewRounds` rounds, a stronger AI takes **one** third round
(ADR 0053): the `rescue` role of the AI page (by default Fable, then Opus), briefed with every review's findings. It
starts in a clean session that resumes none of the card's earlier ones and is given no transcript. Its brief holds the
card (write scope and criteria), the branch, pull request and head commit, every unresolved finding with its evidence,
the recorded decisions with their rationale, the earlier attempts with why they failed, and the CI evidence. Past its
size limit only the history sections are cut, each cut replaced by the `rescue_history` call that returns the omitted
text. That tool is the session's only one of boros's: read-only and paged, it reads the recorded history of its own
card (decisions, attempts, reviews, CI, sessions, their messages, events) with secrets masked, and refuses any other
card or data. When the round ends, its outcome, duration, brief size, tokens and number of history reads are recorded
(kv `usage.rescue:<project>/<card>`); a value that could not be measured is recorded as unknown, never as 0. If the
branch's head commit cannot be read, the round does not start and stays unspent. A normal review follows. If it still requests changes the card is blocked for `review_exhausted`, with the three rounds
summed up in its stop, and blocked-card triage (ADR 0093) retries it on its branch, keeping its pull request, with the
open findings quoted in its brief: at most 2 such retries per cause, then it escalates to the user once, and takes
no further automatic retry for that cause. Triage never acts on a stop that needs an irreversible step (deleting
data, credentials, publishing): it drops any pending automatic retry and asks the user (ADR 0095). A retried
card gets the fang's review rounds again but never a second rescue round, also after a restart. Before the
escalation ladder rewrites its brief (ADR 0069), the operator's diagnosis (ADR 0103, boros#1455; only while
`incidents.operator.enabled` is true) retries such a card once more with an instruction written from its stop reason, findings, CI log and diff; a
diagnosis that fails leaves it to the rewrite. Cards already blocked
for `review_exhausted` when this arrived are retried once automatically to get their rescue round. Reorder the rescue
row to change which AI goes first.

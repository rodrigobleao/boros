# Losing the internet

boros copes cleanly when the Mac loses its connection, and resumes by itself (FIX-77). Since boros#695 (ADR 0089) it
keeps working without GitHub up to the merge: see [working without GitHub](#working-without-github) below, which
replaces "nothing new starts" and "held" where they differ. A failed call to GitHub or a
runtime that looks like a lost connection (`ENOTFOUND`, `ECONNRESET`, `fetch failed`, "Connection error"…) makes the
heart probe the internet (`HEAD https://api.github.com`); only when that fails too is boros **offline**:

- running cards are **held**, never blocked: a fang waits in its turn with its session open, or its run stops with
  its worktree and session kept; the card stays In progress;
- nothing new starts (the scheduler, `bite`, automatic retries, lessons, interviews and self-updates wait), except
  cards started from the card cache during `github.offlineStartHours` (see below);
- GitHub card writes (status, edits, comments) go to an ordered outbox in the state database; the card cache takes
  them at once and reconciles with GitHub stop until they are applied;
- one `machine.problem` notification says `boros is offline since HH:MM`; failed reconciles notify nothing more;
- the board, `boros status` and the head's facts show `Offline since HH:MM`.

The heart probes every 30 seconds. When the internet answers, it applies the queued writes in order, sends one
`boros is back online` notification saying how long the outage lasted, and resumes each held card in its own session
(on its branch, in its worktree). The offline state, the held cards and the outbox are kept in the state database: a
restart during the outage keeps the held cards In progress (never back to Ready) and resumes them once online. Quota
windows are not touched by an outage.

A write GitHub refuses is never lost silently (FIX-224). A refusal that passes (a rate limit, 429, a timeout) is the
same kind of outage as a server error: the write stays in the outbox, in order, and is sent again after the cause
clears or after a restart. A refusal that would never succeed (404, 422…) is reported once, with the write's kind,
card and content, and dropped. Each cause of a heart problem is one incident (boros#1070): you are told when it
opens and when it resolves (it stayed away for `incidents.quietMinutes`), and a repeat in between only raises its
count. A cause that comes back after it resolved is told again, even within the hour. The repeats still count for the burst rollback
([proving a new release](releases-and-rollback.md), ADR 0076).

A network error while the probe answers is a blip: it is handled as before (a `machine.problem` at most once per hour).

A remote that never answers cannot stop the heart either (FIX-223): every git command that talks to a remote (`fetch`,
`push`, `pull`, `ls-remote`, `remote update`…) runs with a timeout, 10 minutes for one that moves commits and 1 minute
for one that only asks what the remote holds, unless its caller sets a shorter one. Past it, git is killed with the
process group it started (ssh included) and its output streams are closed, so a detached child that kept them open
cannot hold the caller; the command counts as failed and the caller goes on.

## Working without GitHub

While GitHub cannot be reached (ADR 0089):

- cards keep running; new ones start from the card cache for `github.offlineStartHours` hours (default 4) after the
  outage began, then only the cards under way continue (while GitHub answers board writes with server errors, a
  starting card is held until a write succeeds instead);
- a card that finishes joins the **local merge queue** (its run ends held, its branch kept) and pushes nothing; a card
  that depends on a queued card, or writes its files, starts from the local `boros/integration` branch (the default
  branch plus the queued cards, never pushed);
- nothing merges. The status line reads `working without GitHub: N card(s) queued for merge`.

When GitHub answers, a **resync** runs before the queued writes are applied: a card closed, deleted or cancelled on
GitHub stops (branch kept, writes dropped); a status the user set wins; a field changed on one side takes it, on both
keeps GitHub's (a changed write scope or criterion goes back to the fang); a dependency added on GitHub makes the queued
card wait; a closed pull request stops the card. Writes carry an idempotency key, so one applied before a restart is
never sent twice. The back-online notification summarises the resync. Queued cards then open their pull requests in
queue order and merge only after hosted CI passes; a failing card makes the cards stacked on it rebase on main.

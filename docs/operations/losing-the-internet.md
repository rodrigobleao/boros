# Losing the internet

boros pauses cleanly when the Mac loses its connection, and resumes by itself (FIX-77). A failed call to GitHub or a
runtime that looks like a lost connection (`ENOTFOUND`, `ECONNRESET`, `fetch failed`, "Connection error"…) makes the
heart probe the internet (`HEAD https://api.github.com`); only when that fails too is boros **offline**:

- running cards are **held**, never blocked: a fang waits in its turn with its session open, or its run stops with
  its worktree and session kept; the card stays In progress;
- nothing new starts (the scheduler, `bite`, automatic retries, lessons, interviews and self-updates wait);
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
card and content, and dropped. Repeats of one `heart.problem` cause are one incident (ADR 0081): it notifies when it
opens and when it resolves, and a repeat only raises its count (its issue gets at most one comment an hour). The
repeats still count for the burst rollback
([proving a new release](releases-and-rollback.md), ADR 0076).

A network error while the probe answers is a blip: it is handled as before (a `machine.problem` at most once per hour).

A remote that never answers cannot stop the heart either (FIX-223): every git command that talks to a remote (`fetch`,
`push`, `pull`, `ls-remote`, `remote update`…) runs with a timeout, 10 minutes for one that moves commits and 1 minute
for one that only asks what the remote holds, unless its caller sets a shorter one. Past it, git is killed with every
process it started (ssh included, so nothing is left holding its output), the command counts as failed and the caller
goes on.

# 0118. A user message to a Head has a stored state, and a restart takes it up again

- Status: accepted
- Date: 2026-12-21
- Refines: [0058](0058-session-supervisor.md) (the drain before an update that replaces the session supervisor now
  also waits for Head turns), [0112](0112-state-rules-before-code.md) (this is the state-rules table of a user message)

## Context

A message the user sends a Head lived only in the running turn. An update that replaces the session supervisor ended
every Head session without waiting for them, so did a crash, and the turn was simply gone: no answer, nothing in the
database saying it was owed one. Actions the turn had started were finished by the boot (FIX-104), but nobody told
the Head and nobody answered the user. `boros say` printed `fetch failed` when the heart restarted under it (boros#1717).

## Decision

Every message the user sends a Head is a row of `head_messages` (migration 0046) before its turn starts. Its state
says whether it is still owed an answer, and only the transitions below are allowed (`moveHeadMessage` updates a row
only from a state the table allows, so a duplicate or late move changes nothing).

| State | Meaning | Allowed next |
| --- | --- | --- |
| `stored` | Arrived while an update that ends Head sessions held new Head turns; no turn was sent | `resumed` |
| `running` | Its turn runs | `answered`, `failed`, `interrupted` |
| `interrupted` | Its turn did not finish (update, crash, supervisor replaced); set at boot | `resumed` |
| `resumed` | Being taken up again, claimed by one process | `answered`, `failed`, `interrupted` |
| `answered` | Its turn ended and the Head's answer reached the chat | — |
| `failed` | Ended without an answer: the turn failed, a quota pause took it over, its chat was archived, or it was cut again after its last take-up | — |

What happens to a duplicate, a late and a failed request in each state:

| State | Duplicate (a second take-up or settle) | Late (a turn result arriving after another move) | Failed |
| --- | --- | --- | --- |
| `stored` | The second claim finds it `resumed`: nothing runs | — | The take-up throws: `failed`, the chat says to send it again |
| `running` | — | A cut turn's error while Head turns are held or the heart restarts leaves it `running` for the boot | The turn fails: `failed` |
| `interrupted` | The second claim finds it `resumed`: nothing runs | — | The take-up throws: `failed`, the chat says so |
| `resumed` | — | A result after it was settled finds no allowed move | Cut again: `interrupted` while it has taken fewer than `MAX_RESUMES` (2) take-ups, otherwise `failed` and the chat says to send it again |
| `answered`, `failed` | Final: every move is refused | Refused | — |

**The update waits for Head turns.** An update that ends Head sessions (one that replaces the supervisor, or any
update without one) first lets the cards' drain end. Then it holds new Head turns and waits for the Head turns under
way, at most `scheduler.updateHeadTurnMinutes` (default 5, at most 30). While Head turns are held, `Heart.headTurn`
starts none: a user's message is stored (`stored`, the chat says the answer comes after the restart), and so is a
turn of the heart's own (with origin `heart`). A quota pause's retry stays paused. Head turns are never held while
the update waits for work a restart cannot checkpoint. When the update does not restart after all, the hold ends
and what was stored is answered at once.

**Boot takes cut messages up again.** Right after the supervisor's sessions are attached again, and before any card is
recovered, every `running` or `resumed` message whose Head turn is not still running in the kept supervisor becomes
`interrupted`. The chat says at once that boros restarted and is resuming the request. A turn the kept supervisor
still runs is finished by `carryOn`: it counts as a Head turn under way (an update that ends Head sessions waits
for it), only the messages it answered are settled when it ends, and ending a hold never takes them up again. Each
`interrupted` or `stored` message is then claimed (`resumed`, once) and taken up in its own chat, revived from its
history:

1. The batches its chat left unfinished are claimed first, so the boot's own batch resumption leaves them alone. They
   are finished through `resumeBatch`, which never repeats an action that took effect (`effectOf`). A batch waits for
   card recovery only when an action left in it names a card or runs a command.
2. The Head gets one heart message: the user's message, and whether the turn's actions ran, with the instruction not
   to send them again. What each action did reaches it in the turn's facts ("Results of your actions"), so the chat,
   which already shows each result, does not show them twice. It answers from those results. A stored message is
   handed over the same way.

**`boros say`** prints the answer. When the heart's connection is cut after the request reached it (the heart
restarted mid-answer) or the answer is empty, it says the message is stored and that the answer will come in the
chat it wrote to. It never prints `fetch failed` for that case and never sends the message again.

## Consequences

- A restart costs the user at most a delay: the answer comes in the same chat, and actions are never run twice.
- The take-up turn is the heart's, not the user's, so it does not count as the user asking (FIX-232). An action
  that only the user may ask for (changing the eat state) waits for the user to ask again.
- A Head turn can hold an update up to `scheduler.updateHeadTurnMinutes`, on top of the cards' drain.
- A message cut more than twice ends `failed`, and the chat says so: it is never retried forever.

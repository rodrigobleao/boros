# Watches and goals: state rules (ADR 0112)

A watch (wakes a chat once) or a goal (a pinned checklist, no wake) is one row of `watches`, evaluated by the
`watches` consumer of the event log. Only `active` moves; every move is one guarded `UPDATE … WHERE state = 'active'`.

| State       | Transition                                                     | Duplicate request                               | Late request                                                                 | Failed request                                                           |
| ----------- | -------------------------------------------------------------- | ----------------------------------------------- | ---------------------------------------------------------------------------- | ------------------------------------------------------------------------ |
| (none)      | register → `active`, or `fired` at once when already true (the head is then told it fired at once or is already done, never that it is watched or pinned) | same chat, kind, title and condition (cards compared by the id they have today) answers the existing id: while it is active, and once it fired for as long as its condition still holds, so a replayed call adds no watch, no second turn and no second line; a call the turn already made is not run again by the AI that carries the turn on after a quota refusal | -                                                          | an unknown condition or card, a bad title or duration: refused with why, nothing stored |
| `active`    | condition holds → `fired`; deadline passes → `expired`; cancel → `cancelled` | a repeated event changes nothing (progress is a set) | an event recorded after the deadline expires it; one recorded before it still fires it, however late it is read; a deadline is applied only once every earlier event was read; a cancel after the deadline cancels nothing: the watch expires, or, while earlier events are unread, is left to them and the caller is told so | a row that does not read is skipped and told |
| `fired`     | none                                                           | a second event, a cancel: no change             | cancel answers "no active watch"                                             | delivery (one chat turn for a watch, one chat line for a goal) is retried by the timer until the chat holds it, so a crash never loses it and never repeats it; a turn the chat took is the one turn even when it then fails or its heart stops (the next try finds its message in the chat and only marks it); a turn that ends with no message of it in the chat (the runtime refused to resume the session before anything was recorded) was not taken, and is sent again; a turn the runtime refuses for quota joins what the chat waits to send again and stays undelivered until that pause sent it and was answered: a pause dropped unsent (its chat was archived or is gone) sends it anew, to the project's Boros Head; a chat whose pause is being sent right now, or whose interview waits for quota, is tried again by the timer with nothing written, and neither wait counts as a failure; a chat archived or gone hands it to the project's Boros Head, created when none is left; one whose tries kept failing for a day (the project is gone) is given up and logged |
| `expired`   | none                                                           | no change                                       | a later merge never fires it; its chat line is retried like a delivery        | as `fired`                                                               |
| `cancelled` | none                                                           | a repeated cancel answers "already cancelled"   | a later event never fires it                                                 | -                                                                        |

A `cards_done` watch fires when every card is done at once. A card's own events add it to the progress (a merge, a
move to done) and remove it (any other move). A board listing levels the progress with the board, since a card can
change there with no event of its own: a card the board shows done is added; one it shows open, one inside a run
whose last recorded event is not its merge, and one it no longer holds are removed. A card whose merge was recorded
before the watch was registered counts as done from the start, even while the board still shows it inside its run.
The board is read as it is now, so a listing read late (a replay after a restart) takes from it only what no later
record tells: it is left to a later listing of the project when there is one, and a card with a later event of its
own is left to that event. A merge recorded in time therefore ends a goal even when the card was reopened since. The
one case this cannot tell apart is a card changed with no event between two listings that are both read late: the
last listing decides.

A `card_status` watch fires on the card's own status change, and also on a board listing that shows the card in the
awaited status: a status can reach the board with no event of its own. A listing read late is trusted by the same
rule as above (the project's last recorded listing, and no later status change of the card).

A registration that is already true is stored `fired` in its one insert: no row is ever `active` while its condition
holds and no event is left to say so.

Delivery is exactly once, for a line and for a turn:

- A chat line (a goal's end, an expiry) is written in the same transaction as its delivered mark, and the live
  clients are told only after that transaction commits.
- A watch's turn belongs to the chat from the moment the chat records its message. Before the turn the row stores
  when and to which chat it is sent (`sending_at`, `sending_chat`); a try that finds the watch's message in that chat
  from that time on marks the row delivered and sends nothing. So a heart that stops between the turn and its mark
  sends no second turn. The chat records the message before its runtime answers: a heart with a session supervisor
  finishes that turn after a restart (ADR 0058); without one, the message stays in the chat as its one record.
- A turn that resolves is delivered only when the chat holds its message from that try on: a session whose runtime
  refused to resume it answers before recording anything, and that turn is sent again by the timer.
- A turn the runtime refuses for quota is marked on the row (`paused_at`) before the chat's quota pause takes it,
  and the row stays undelivered. Each timer step then asks the chat (`Heart.watchPaused`): while the pause still
  holds the watch's text it waits; once it does not, the chat's history tells which way it went. A later message of
  the heart's that repeats the text is the pause sending it again (answered: delivered); none means the pause was
  dropped unsent, as `continuePausedHeads` does for a chat archived or gone, and the turn is sent anew to the chat
  the watch speaks in now. A heart that stops between the mark and the pause sends it anew too.
- The watch's message is looked for in the chat both as written and with its secrets masked, whatever
  `transcripts.maskSecrets` says today: the setting can change between the turn and the check.
- A failed try is retried by the timer. A delivery is given up only after a day of failed tries
  (`DELIVERY_GIVE_UP_MS`), counted from the first failed try of the stretch (`failing_since`), never from when the
  watch resolved: a watch that resolved while the heart was down, or whose turn waited long for quota, gets its
  whole day. Two failed tries more than an hour apart (`DELIVERY_RETRY_GAP_MS`: the heart was down in between)
  start the day again.
- After a restart nothing is delivered until the heart has its sessions back (`Heart.recovering`): a turn sent
  earlier would start a second head for a chat whose session is about to be attached again.

The timer sends the chats their lists before it waits for any delivery: a slow turn never holds a checklist back.
It sends a project its list while it has an active row, an undelivered one, or one that ended in the last ten
minutes (`RECENT_END_MS`): a chat that read an entry just before it ended and was not listening yet when the list
dropped it is corrected by the next timer step. The list is also sent again right after a chat line is stored, so a
list always follows the line it explains, even when the line had to wait for a delivery.

A goal's checklist asks the scheduler for each card's own start hold and for the cards waiting in the merge queue
(`GoalBoard` in goal-view.ts): the board's `startHold` is the first queued card's and is never shown for another
card, and a card whose one open dependency waits in the merge queue starts from that branch and shows its place.
Only an `active` row is listed and pinned: one that ended leaves the chat's pinned list, and its turn or line is the
one thing that tells its end.

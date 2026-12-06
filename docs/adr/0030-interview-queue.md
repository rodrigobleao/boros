# 0030. lick all: an interview queue over the backlog

- Status: accepted
- Date: 2026-12-06
- Builds on: [0020](0020-backlog-cards.md) (backlog cards), [0025](0025-decision-ledger.md) (the judge and
  provisional decisions), [0027](0027-several-head-chats-per-project.md) (card chats)

## Context

A backlog card becomes Ready only through an interview (`lick <ID>`), one card chat at a time, started by hand. A long
backlog therefore waited for the user to open each interview. Opening them all at once would flood the sidebar,
spend the session window and leave the user with more questions than they can answer.

## Decision

`lick all` (near-term lane) and `lick all long-term` start a persistent queue of backlog interviews per project,
handled by the heart (`interviews/queue.ts`), never by a head. `lick stop` ends it.

- The queue is a snapshot taken when it starts: the lane's backlog cards ordered by their "Order N of the backlog
  sequence" line, then by age. Cards that already have an open chat are left out; cards created later are never added.
- At most `interview.maxParallel` interviews are open at once: by default 5 when the queue is autonomous (the
  default: the judge answers the questions and records provisional decisions) and 3 when it is manual. Each opens as
  a card chat seeded with `lick <ID>: <title>`. The user may switch one interview, or the whole queue, to manual.
- An interview ends when its card is promoted or cancelled, or the user drops it: its chat is archived and the next
  card opens. An interview waiting for a question only the user can answer frees its slot; its chat stays open and the
  header counts it.
- Skipping a card moves it to the end of the queue once; a second skip takes it out of the queue.
- `lick stop` opens no new interview; the queue ends when the open ones end.
- No new interview opens while the session window is at or above `feast.stopAtUsage`; an unknown reading does not
  block. The heart's tick opens the next ones once the window allows it.
- The queue, its order, skips and open interviews are stored (migration 6, `interview_queues` and
  `interview_entries`) and survive a restart; autonomous interviews are told to continue.

Commands: `lick all [long-term]` and `lick stop` typed in a chat; the board's Interviews panel; `boros lick-all
<project> [--long-term]` and `boros lick-stop <project>`. API: `GET/POST /api/projects/:slug/interviews`,
`…/interviews/stop`, `…/interviews/mode` and `…/interviews/:card/skip|drop`.

## Consequences

The backlog is shaped without the user starting each interview, at a pace the quota and the user can follow.
The judge decides more on its own, so the digest's audit of provisional decisions matters more. An interview whose
head neither promotes nor cancels its card keeps its slot until the user drops it.

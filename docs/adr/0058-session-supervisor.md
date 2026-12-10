# 0058. Agent sessions run under a session supervisor

- Status: accepted
- Date: 2026-12-08
- Supersedes in part: [0038](0038-self-update-drains-and-checkpoints.md) (the drain before every self-update: it now
  happens only before an update that replaces the supervisor)
- Superseded in part by: [0060](0060-batched-self-updates-and-drain-backfill.md) (no new card starts while a supervisor update drains)

## Context

Every agent session ran inside the heart's process. A restart (a self-update, a crash, `boros upgrade`) killed every
fang and head mid-turn: their output after the last stored message was lost, cards went back to Ready and started a
new agent, and a self-update had to drain running cards first. The heart could not restart or update at any time.

## Decision

Agent sessions run in the **session supervisor** (`apps/supervisor`), a small process of its own that the heart starts
detached (its own process group; the heart's launchd job has `AbandonProcessGroup`) and talks to over a Unix socket in
the state folder (`supervisor.sock`, owner only), one JSON object per line.

- The supervisor hosts the runtime adapters (`apps/heart/src/runtimes/supervisor-process.ts`) and journals every
  output event of every session, numbered per session, until the heart acknowledges it. The heart acknowledges an
  event once it has stored it (asking for the next one).
- A heart that starts attaches again to every session the supervisor still runs (`SessionManager.reattach`), by the
  heart's own session id: it first receives what the previous heart did not store, then the rest as it comes. Nothing
  is lost; an event the previous heart stored without acknowledging may be stored twice.
- After a restart, chats go on (a turn they were taking is handled like any head turn when it ends). A card's fang
  finishes the turn it was taking (at most 30 minutes) while its card keeps its lease; then the session ends and the
  card goes back to Ready, continuing on its branch with what the fang wrote. The card runner itself lives in the heart
  and is not resumed mid-card. Other sessions (reviews, judges, research) finish their turn and end.
- When the supervisor goes away while the heart runs (crash, kill), every session it ran is **lost**: its transcript
  says so, `SessionManager.isLost` is true, whoever awaited its turn gets an error saying so, and the user gets a
  `heart.problem` notification. A supervised session the supervisor no longer has when the heart starts is lost the
  same way. Lost is never a silent end. The next session starts a new supervisor.
- Without a supervisor (tests, `--demo`) sessions run in the heart's process as before.
- Sessions given boros's inspector tools (heads, the judge, rescue; ADR 0049) run in the supervisor too. The tools
  read the heart's state, so they stay in the heart: only their names cross at `start`, the supervisor offers the
  agent the tools its own code describes under those names, and relays each call (`tool_call`) to the attached heart,
  which answers with `tool_result`. A call still waiting when the heart stops is sent again to the next heart that
  attaches, which answers it: a restart delays an inspector call, it never loses it. A tool a newer heart names that
  the supervisor's code does not know is left out until the supervisor is replaced.
- **The protocol is versioned.** The heart sends the newest protocol version it speaks in `hello`, the attach
  handshake, and the supervisor answers with the one it speaks (`PROTOCOL_VERSION`). The heart speaks every version
  from `OLDEST_PROTOCOL` up, so a heart one version ahead speaks the older supervisor's and attaches to it; a
  supervisor it cannot speak to is refused before any session, with the reason.
- **Self-update without a drain.** An update of the heart alone restarts it within one tick, with running cards: no
  session is paused or checkpointed, and the new heart attaches to all of them with no lost output. Only an update
  that **replaces the supervisor** drains, the drain before a supervisor update of ADR 0038: its code changed
  (`apps/supervisor`, the runtime adapters in `apps/heart/src/runtimes` it hosts, `paths.ts`, and every module its
  entry loads at run time, followed from its imports at both commits: `@boros/shared`, the sandbox policy, settings,
  the inspector…; a protocol change is one of them), its dependencies changed (the update's `pnpm install` replaces `node_modules` under it, the runtimes'
  SDKs and CLIs included), or the new heart no longer speaks the running supervisor's protocol. No new card or interview starts;
  past `scheduler.updateDrainMinutes` (default 10) the cards still running are checkpointed and resume in their own
  runtime session after the restart (FIX-81). Right before that restart the heart ends every supervised session and
  tells the supervisor to shut down; the next heart starts the new one. This supersedes ADR 0038's drain for
  heart-only updates; its drain, checkpoint and waiting for merges, rescues and adoptions stand for supervisor updates.
  On the release channel (ADR 0042) the same rule compares the running commit with the new release tag's commit.

## Consequences

- A heart restart no longer cuts an agent's turn, and its output reaches the transcript in full.
- The supervisor runs the code it started with: a release reaches it only when it replaces it (after the drain) or the
  supervisor restarts (a reboot, a crash). A heart update never forces a supervisor restart: the heart keeps speaking
  older protocol versions until `OLDEST_PROTOCOL` moves past them, and moving it is itself a supervisor update.
- A change to the runtime adapters or to the dependencies drains like a supervisor change, since the supervisor runs
  them; most releases change neither and restart the heart alone.
- The journal lives in the supervisor's memory: it grows while no heart is attached and goes if the supervisor dies.
- Resuming a card's runner mid-card (review, merge, CI wait) is still a restart of the card; making the runner
  resumable is a later step.

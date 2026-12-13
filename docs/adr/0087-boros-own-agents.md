# 0087. One shape for boros's own agents

- Status: accepted
- Date: 2026-12-12
- Extends: [0043](0043-head-operator.md), [0077](0077-head-action-tools.md) and [0041](0041-out-of-band-watchdog.md)
  (what exists today); it changes none of them.

## Context

boros is about to run several agents of its own, none of them a card's fang: the operator that handles incidents
(HEART-130), nightly backlog grooming (HEART-33), analysis sessions (HEART-83), the learning loop (HEART-132) and the
watchdog's repair agent (HEART-92, already merged). Each would otherwise invent its own way to say what it does, when it
wakes, what it may spend, which model it uses and how the user audits it. That means five budgets, five gates and five
audit trails.

## Decision

A boros agent is defined by seven parts. A new agent fills all seven, or says in its card why a part does not apply.

1. **Runbook.** A file in the repository, `brain/runbooks/<agent>.md` (a checklist for a recurring job): the steps,
   what to read, what counts as done, and what it must never do. Brain rules are versioned and released like the rest
   of the brain, so changing an agent's behaviour is a reviewed change, not a settings edit.
2. **Trigger.** One of three: an **incident** (a detector's signal, ADR 0043's wake-up), a **schedule** (the heart's
   tick, at the time the agent's setting names), or the **user** (a chat message or command). The trigger is recorded
   in the event log with the run, and a trigger is deduplicated per cause.
3. **Budget.** Every agent has a setting section with `enabled`, a cap on runs per period, and a cap on turns,
   tokens or wall-clock time per run. A run that hits the cap stops and says so. The kill switch, the breaker and
   `enabled: false` stop every agent (ADR 0043, 0068). Its quota use is charged to its role, so the user sees it.
4. **Routing role.** The agent's sessions have a role of the routing matrix (ADR 0056), never an ad hoc model.
   A new agent needs a new role only when no existing one has its permission level.
5. **Actions as tools.** What the agent does to boros, it does through tools that run in the same turn and return their
   result (ADR 0077, HEART-133): inspector tools to read, action tools to act. An agent never writes boros's state
   by editing files. The tool set is fixed per agent, and a tool an agent lacks cannot be called.
6. **Audit.** Every action is recorded as an audited action (ADR 0026): the digest lists it with its undo when it has
   one, and the run's events (trigger, start, each action, end, cost) are in the event log. A run ends with a report
   in the place the user already reads (the Boros Head chat or the digest), and it pushes only when the user is needed.
7. **Gating.** Nothing waits for the user in advance (principles 1 and 2). A reversible action runs at once and is
   audited. An action that cannot be undone, or that ADR 0026 still gates, waits for the user. A new agent starts in
   **shadow mode**: it records what it would do, and acts only once the user, or a decision the user approved, turns
   it on.

An agent that cannot use these tools because it must run when the heart is down (the watchdog's repair agent) keeps
parts 1, 3, 6 and 7 and replaces 5 with an operating-system sandbox that limits what it can touch; its actions
reach boros only as a pull request.

### The five agents on this shape

| | Runbook | Trigger | Budget | Role | Actions | Gating |
| --- | --- | --- | --- | --- | --- | --- |
| HEART-130 Operator | incident runbook: diagnose, mitigate, fix, verify | incident | per incident and per project | head | inspector tools and the operator actions of ADR 0043, cards for fixes | shadow mode first; reversible acts at once, audited |
| HEART-33 Nightly grooming | grooming checklist | schedule (sleep window) | one run a night, capped turns | planning | card actions (`update_card`, `set_priority`, `cancel_card`) | all run at once and are audited with undo (ADR 0026); nothing waits for the user |
| HEART-83 Analysis sessions | one runbook per analysis (backlog, throughput, architecture, messages, incidents, open questions) | user, or schedule | per analysis, capped tokens | planning | inspector tools only; proposals are applied by a separate, audited action | read-only until a proposal is applied |
| HEART-132 Learning loop | daily and weekly review, postmortem | schedule, and incident closing | one run a day, one a week | planning | inspector tools; writes lessons and proposals as pending items | proposals go through the lessons flow, never straight to rules |
| HEART-92 Watchdog repair | the brief the watchdog builds ([watchdog](../operations/watchdog.md)) | incident (heart unhealthy 15 minutes) | one agent per incident, 60 minutes | none (outside the heart) | none: it pushes a branch and a pull request | sandboxed; CI and review gate the merge |

HEART-92 is the proof that the shape holds outside the heart. The other four cards adopt it as they are built, and a
card that builds an agent follows this table.

## Consequences

A new agent is a runbook, a settings section, a role and a tool list, not a new subsystem, and the user audits all of
them in one place. Budgets are explicit before an agent runs, which fits boros's quota limits. The cost is that an
agent's judgement cannot grow past its tools: a capability it lacks needs a new tool, which is a reviewed change.
Shadow mode delays the benefit of each agent until its first runs are read.

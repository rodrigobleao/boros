# Agent supervision

Every attempt of a fang, a reviewer (chew), the judge, a rescue or an interview runs under the **supervision**
(HEART-107, HEART-122, HEART-123). Its state shows as a dot and a label on each card of the board and in the card
modal's **Live state** (from `GET /api/projects/:slug/attempts`, refreshed every 15 seconds; hover for what it
means):

| State | Shown as | Meaning |
| --- | --- | --- |
| `working` | working | the agent produces events |
| `running-tool` | running a tool | a command or tool of the agent runs; its CPU and output are progress |
| `waiting-model` | thinking | the agent waits for its model's answer |
| `waiting-quota` | waiting for quota | the runtime waits for its quota window to reset |
| `waiting-network` | waiting for the network | the agent waits for the network (a state of the supervision core; no session reports it yet) |
| `waiting-user` | waiting for you / between turns | an interview or rescue waits for your answer; any other agent waits for boros's next turn |
| `stalled` | stalled | no progress for too long: the ladder steps in |

When a card has several sessions at once, the stalled one shows first, then one at work, then one that waits. The
waiting states never count toward a stall or the cap.

**Ladder.** A stalled agent is (a) interrupted and nudged in its own session, (b) if it stalls again, killed and its
session resumed in place with its history, (c) if it stalls once more, given up (escalated). A tool with no CPU and no
new output is killed with its processes and the agent goes on. An agent whose process exited is killed and resumed
at once. An attempt that reaches the cap is checkpointed (a fang's work is committed on its branch) and resumes with
a wrap-up brief; a second cap escalates. An escalated fang blocks its card as `stalled` or `attempt_cap`, with no
automatic retry of that cause; blocked-card triage (ADR 0093) then retries a `stalled` card on its branch after a
backoff (at most twice) and splits an `attempt_cap` card with the replan routine, and tells you only once those are
spent. An escalated interview leaves its `lick all` slot, says why in its chat and is listed in the digest.
Each step is written to the `supervision_steps` table of `state.db` before it is taken, and each one is a system
line in the session's transcript.

**Settings** (`supervision` in **Settings**; `0` turns a limit off):

| Setting | Default | What it does |
| --- | --- | --- |
| `supervision.stallMinutes` | 20 | Minutes with no event from the agent before its attempt is stalled |
| `supervision.toolStallMinutes` | 15 | Minutes a running tool may show no CPU and no new output before it is killed |
| `supervision.attemptCapMinutes` | 240 | Active minutes (waits excluded) one attempt may take before it must wrap up |

Raise `stallMinutes` when a project's agents legitimately think long without events; raise `toolStallMinutes` for
long silent builds or tests. A card blocked as `stalled` or `attempt_cap` is usually too large: triage splits an
`attempt_cap` card and retries a `stalled` one by itself. When it escalates one to you, split it, or retry it after
raising the limit.

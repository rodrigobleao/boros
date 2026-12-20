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
at once. If the runtime refuses to resume the session, boros starts it fresh under the same ID without its earlier
history and sends it the message it was working on.

An attempt that reaches the cap is checkpointed (a fang's work is committed on its branch) and resumes with
a wrap-up brief; a second cap escalates. An escalated fang blocks its card as `stalled` or `attempt_cap`, with no
automatic retry; an escalated interview leaves its `lick all` slot, says why in its chat and is listed in the digest.
Each step is written to the `supervision_steps` table of `state.db` before it is taken, and each one is a system
line in the session's transcript.

**Settings** (`supervision` in **Settings**; `0` turns a limit off):

| Setting | Default | What it does |
| --- | --- | --- |
| `supervision.stallMinutes` | 20 | Minutes with no event from the agent before its attempt is stalled |
| `supervision.toolStallMinutes` | 15 | Minutes a running tool may show no CPU and no new output before it is killed |
| `supervision.attemptCapMinutes` | 240 | Active minutes (waits excluded) one attempt may take before it must wrap up |

Raise `stallMinutes` when a project's agents legitimately think long without events; raise `toolStallMinutes` for
long silent builds or tests. A card blocked as `attempt_cap` is usually too large: blocked-card triage (ADR 0095) splits
it by itself with the replan routine, its first piece continuing on its branch, and asks you only if the split fails
or a piece is too large again. A card blocked as `stalled` can be split by hand, or retried after raising the limit.

**Files under `.claude/`.** Claude Code refuses its Write and Edit tools under `.claude/` in a fang's `dontAsk`
session, even for a file in the card's write scope, and boros grants no `.claude/` path rule (boros#1328). When a
card's write scope names `.claude/` files (a lessons file such as `.claude/rules/lessons/heart.md`), its brief lists
exactly those paths and tells the fang to write them with a sandboxed shell command inside its worktree; a `.claude/`
path outside the scope is never named. `.claude/skills/**`, `.claude/agents/**`, `.claude/commands/**` and
`.claude/hooks/**` still go through `write_request`, and `.claude/settings*.json` is never written.

# 0111. Analysis proposals have explicit states

- Status: accepted
- Date: 2026-12-20
- Extends: [0106](0106-backlog-review.md), and supersedes its decision "The report is read-only in the UI": the
  user can now apply or skip each proposal. The rest of 0106 stands.

## Context

A report's proposals are head actions. Some run at once, some wait for the user's tap or Face ID, and some fail. A
first version marked a finding applied when its action was merely queued, let a queued proposal be queued or skipped
again, and never updated the report when the user confirmed it later. Apply and Skip need rules before code.

## Decision

Every proposal of a report (finding position and proposal position) is in exactly one **state**:

| State | Meaning |
| --- | --- |
| `pending` | Nothing was done with it yet (the default). |
| `running` | Its action is being executed now. |
| `waiting_confirmation` | Its action is queued in the chat for the user's tap or Face ID. |
| `applied` | Its action ran. Final. |
| `failed` | Its action failed, was rejected, or its confirmation was lost; the reason is kept. |
| `skipped` | The user does not want it. Final. |

Allowed transitions (anything else is refused):

- `pending` → `running`, `skipped`
- `running` → `applied`, `failed`, `waiting_confirmation`
- `waiting_confirmation` → `running` (the user confirmed it), `failed` (the user rejected it, or the confirmation is gone)
- `failed` → `running` (Apply again retries it), `skipped`
- `applied` and `skipped` have none.

Rules that follow:

- **Apply** moves a `pending` or `failed` proposal to `running`; on any other state nothing runs and the answer says
  why. The move is made before the action starts, so two requests never run the same proposal.
- **Skip** moves a `pending` or `failed` proposal to `skipped`. A proposal that is `running` or
  `waiting_confirmation` cannot be skipped: its confirmation is still actionable. One already `applied` stays so.
- A confirmation in the chat settles the proposal: `applied` when the action succeeds, `failed` (with the reason)
  when it fails or the user rejects it. Each change publishes `review.updated`.
- A finding is `applied` when all its proposals are, and `skipped` when none is left to do and one was skipped.
- A restart of the heart leaves no proposal in a state nothing can leave. A `running` proposal records the batch of
  head actions it runs as, and the heart finishes or ends that action after its restart: when the report is next
  read, applied or skipped, the proposal follows the action (`applied` when it was done, `failed` with the reason when
  it failed or its record is gone, `waiting_confirmation` when it now waits for the user), and stays `running` only
  while the heart is still finishing it. A `waiting_confirmation` proposal whose queued confirmation the restart
  lost becomes `failed`, so Apply retries it.
- A request names the report it saw (`at`); when a newer analysis replaced it, the route answers 409 and nothing
  runs, also for proposals still to run when the replacement happens.
- Autonomous analyses attempt every proposal on acceptance through the same states and the unchanged action gates;
  a gated one ends `waiting_confirmation`, not `applied`.

## Consequences

The report shows what really happened to each proposal, a retry is one more Apply, and a confirmation made later
is reflected. A restart loses queued confirmations and interrupts confirmed actions: those proposals show as
`failed` when the report is next read, and one more Apply retries them. A proposal's state is brought in step with
its action when the report is read, not when the heart starts.

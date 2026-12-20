# 0113. Only an irreversible merge waits for the user

- Status: accepted
- Date: 2026-12-20
- Supersedes the risk-based merge approval rules in [0026](0026-audit-instead-of-approval.md),
  [0033](0033-self-consumption.md), [0034](0034-eval-suite.md) and [0046](0046-lessons-pull-request.md).

## Context

A reversible change can be high risk. Conversely, a low-risk card can publish a package. Using risk to
request approval can both stall routine work and let an irreversible step through without a decision.

## Decision

After review, check the card's actual changes for `brain/constitution.md` and its instructions for data deletion,
spending money or publishing outside the project. Name the step when asking for approval. Before a diff exists,
the inspector can only predict the result from the write scope and instructions. A description of a safeguard
or a prohibition alone does not order the step. Text matching cannot recognise every wording, so the fang must
still escalate an irreversible action before performing it.

Risk still guides scheduling, review and protected path grants. The heart's lessons PR only appends rules and
goes through review and CI without an approval. The existing biometric check, queue, and approval of a particular
branch tree still apply. All other transitions are refused.

| State | Allowed transition | Duplicate | Late request | Failure |
| --- | --- | --- | --- | --- |
| In review | After review, queue reversible work or an already approved tree. Otherwise wait and release the agent slot. | One wait per card. | An approval before a wait has no effect. | A failed review stays in the review or recovery flow. |
| Awaiting approval | Approve to merge, drop to Ready, or cancel. Restore the wait on restart if still irreversible. | The first answer consumes the wait. | A drop after approval cannot undo it. | Failed authentication leaves the wait open. |
| Merging | Merge after checks. Reassess a CI fix or reviewed conflict resolution before trying again. | A repeat approval is a no-op. | Approval of a previous tree does not cover a changed one. | Recover or block with the cause. A failed lessons PR closes and keeps its lessons. |
| Done, cancelled, dropped or blocked | No approval transition. A retry goes through review again. | No second merge. | No pending approval to accept. | The result is unchanged. |

## Consequences

The setting `quality.approvalRisks` no longer controls merge approval. Keep it for protected path grants.
Card actions and incident recovery have their own workflows. This decision changes the card merge gate.

# 0043. The head operates boros

- Status: accepted
- Extends: [0026](0026-audit-instead-of-approval.md) (from card actions to operating boros)
- Date: 2026-12-08

## Context

The head answers when the user writes, and cannot restart the heart. A failure with a known remedy therefore waits
until the user notices it and acts, against principles 1 (the operation never stops for the user), 2 (the user is
needed only for what is indispensable), 5 (boros resumes work by itself), 6 (a blocked card recovers by itself) and
7 (errors are fixed proactively) of [the operating principles](../principles.md).

## Decision

**The head operates boros: heart events wake it, and it acts without waiting for the user.**

- **Operator actions run at once** and are audited in the digest (ADR 0026), not approved in advance. One that
  cannot be undone is listed without undo.
- **Restart and update of the heart are operator actions:** no Face ID, but rate-limited. An update keeps the
  guarantees of ADR 0038 and [0042](0042-boros-runs-tagged-releases.md): drain, checkpoint, load check, rollback.
- **Wake-ups:** a heart event wakes the head in its own **operator turn**, using the head's model. It acts, then
  reports in the Boros Head chat and the digest. It pushes only when the user is needed.
- **Limits:** wake-ups are deduplicated per cause and rate-limited per project. The kill switch, the breaker and the
  `operator.enabled` setting each stop all wake-ups.
- **Unchanged:** what ADR 0026 still gates stays gated, and an irreversible final step still waits for the user.

## Rejected

- **Face ID for restart and update:** recovery would wait for the user, for a step that is rate-limited and guarded.
- **Propose-only wake-ups:** a proposal waiting for a tap still stops the work (ADR 0026).
- **A cheaper triage model:** the turn acts on the running system, so it gets the head's judgement, not a second one.
- **A separate Operator chat:** one more place to read; the user already follows the Boros Head chat.
- **Waiting for HEART-75 and HEART-76:** narration and inspection tools improve the operator but are not required.

## Consequences

Known failures are handled while the user is away, and the digest shows what was done. Operator turns spend quota
without a user message. A wrong judgement can restart the heart or change cards before anyone looks, so the rate
limits, the deduplication and the three stops are part of the feature, not later hardening. A cause that keeps
returning after its remedy, or a rising veto rate (ADR 0026), is a reason to revisit this decision.

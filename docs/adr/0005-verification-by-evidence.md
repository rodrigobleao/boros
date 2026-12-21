# 0005. Verification by evidence

Status: accepted, phase 0.

## Context

In version 0.4 a model reading the change decided whether it was ready. Of 695 review findings, 58% were
about the paperwork around the change, not a defect in the code, and 31% appeared after the first round.
Reviews ran for up to eight rounds without converging. 57% of all sessions were reviews.

## Decision

Work moves on when gates pass, and the gates a change needs come from its risk tier.

| Gate | Checks                                                         | Nature        |
| ---- | -------------------------------------------------------------- | ------------- |
| G0   | Format, lint, types, boundaries, secrets, size, weakened tests | Deterministic |
| G1   | Affected tests; an acceptance test seen failing, then passing  | Deterministic |
| G2   | The application runs and a real scenario passes                | Deterministic |
| G3   | One review by a model of another family, with no prior context | Model         |
| G4   | The class of an irreversible step is authorized in policy      | Deterministic |

A finding blocks only with executable evidence: a failing test or a command that reproduces the problem.
Without it, the finding is a note. The reviewer rechecks only its own findings. Review runs once per
stream, when the stream ends.

The agent that implements runs G0 and G1 itself before it hands over, with the same commands.

## Consequences

- "Known defect" means demonstrated. boros never merges one.
- A real defect that nobody could demonstrate may pass. That is the price of not blocking on suspicion.
- Small changes are proven by gates and get no model review. A nightly sample of them is reviewed to
  measure what escaped, and the default tier rises if the number does.

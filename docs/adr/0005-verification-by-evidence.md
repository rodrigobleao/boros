# 0005. Verification by evidence

Status: accepted, phase 0.

## Context

In version 0.4 a model reading the change decided whether it was ready. Of 695 review findings, 58% were
about the paperwork around the change, not a defect in the code, and 31% appeared after the first round.
Reviews ran for up to eight rounds without converging. 57% of all sessions were reviews.

## Decision

Work moves on when gates pass, and the gates a change needs come from its risk tier.

| Gate | Checks                                                                                                                         | Nature        |
| ---- | ------------------------------------------------------------------------------------------------------------------------------ | ------------- |
| G0   | Marks of a conflict left by a replanting, a candidate that can be taken, keys in added lines; then the gates the project names | Deterministic |
| G1   | Affected tests; an acceptance test seen failing, then passing                                                                  | Deterministic |
| G2   | The application runs and a real scenario passes                                                                                | Deterministic |
| G3   | One review by a clean session, with no prior context                                                                           | Model         |
| G4   | The class of an irreversible step is authorized in policy                                                                      | Deterministic |

A finding blocks only with executable evidence: a failing test or a command that reproduces the problem.
Without it, the finding is a note. The reviewer rechecks only its own findings. Review runs once per
stream, when the stream ends.

The agent that implements runs G0 and G1 itself before it hands over, with the same commands.

## Consequences

- "Known defect" means demonstrated. boros never merges one.
- A real defect that nobody could demonstrate may pass. That is the price of not blocking on suspicion.
- Small changes are proven by gates and get no model review. A nightly sample of them is reviewed to
  measure what escaped, and the default tier rises if the number does.

Corrected on 2026-12-25: G0 names the checks boros makes itself and then the gates the project names, since format, lint, types, boundaries and size are only what a project names and no gate refuses weakened tests; G3 is read by a clean session, not by a model of another family.

### Changed

- The head's rules (`brain/head.md`) and the `plan-cards` skill say what blocked-card triage does by itself (#1296,
  ADR 0095): it splits a card too wide for one run with the replan routine, retries within a bound per card and
  cause, and escalates once to the user when the bound is reached, a split fails, or the stop needs an irreversible
  step (deleting data, credentials, publishing), which boros never takes. The head never retries such a card as it is.

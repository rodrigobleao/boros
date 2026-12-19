### Added

- The operator (boros#793, HEART-130): an incident's opening wakes it. A mechanical type (breakers, heart problems,
  stalls, the spend alarm, the release lag, a release's culprit) keeps its remedy in code and starts no session; any
  other type starts one operator session with its runbook (`brain/runbooks/<type>.md`, else `incident.md`) and the
  operator protocol (`brain/protocols/operator.md`). It acts only through the head's action tools, with the incident
  as reason (so each action is in the digest with its undo), and ends with a four-step report (diagnose, mitigate,
  fix, verify) in the project's Boros Head chat. A verified report marks the incident mitigated.
- The `operator` role in the routing matrix (default: `claude-opus`, then `codex`).
- `incidents.operator.enabled` (default false: the operator acts only once turned on, until its shadow mode and budget
  arrive): false stops every wake-up, as the kill switch and an open circuit breaker do for their projects, which also
  refuse every tool the operator calls. One operator run per project at a time, of at most two turns.

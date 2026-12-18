# 0096. Notifications follow the incident

- Status: accepted
- Date: 2026-12-18
- Extends: [0026](0026-audit-instead-of-approval.md) (notification levels),
  [0072](0072-event-driven-core.md) (consumers of the event log) and [0082](0082-self-update-culprit.md) (the
  culprit's one notification); it changes none of them.

## Context

On 2026-12-10 a start-crash loop sent 68 notifications in two minutes, one for each occurrence of the same problem.
Since HEART-98, one open problem is one incident. A repeat raises the incident's count. Each state change is an
`incident.changed` event. The notifications did not follow that model yet. Before this, a notification's level came
from its event alone (ADR 0026), so the same event pushed whether the problem held work or not.

## Decision

Notifications follow the incident: one per incident change, none for a repeat.

- **One per change.** A consumer of the event log (`incident-notifications`) sends one notification for each
  `incident.changed` event, whoever made the change: a detector's tick or an operator. That covers the opening,
  `mitigating`, `mitigated`, `resolved`, and the incident getting worse. A repeat only raises the count and records
  no event, so it sends nothing. A severity that rises records a change from the state to itself (`from` equal to
  `to`). The 68-occurrence burst becomes two notifications.
- **At least once, told once.** Delivery stays at least once (ADR 0072), so the handler is idempotent: the
  notification's id is derived from the event's `seq` (`Notifier.emit(…, { key })`), and an id already stored is
  neither stored nor pushed again.
- **Only what happens from now on.** The consumer is registered when the heart is built, before any producer runs,
  and reads every retained event like any new consumer (ADR 0072). The first time it runs on a database it records
  its start (kv `incident-notifications.since`), and it tells only the changes made from then on: those recorded by a
  release without it are read and passed over.
- **One alert, not two.** A detector that already alerts on its own keeps its alert, and the consumer does not
  repeat it. The spend alarm (`spend-rate`, critical, `time_sensitive`) and the prompt growth (`prompt-growth`, now
  `passive` like its warning incident) send their incident's opening themselves; the consumer tells only the later
  changes. The culprit of a broken release (`self-update.culprit`) keeps the one passive `card.handoff` notification
  that ADR 0082 gives it for the whole incident, so the consumer tells none of its changes. The list is
  `TOLD_BY_DETECTOR` in `heart/incidents.ts`.
- **Only critical pushes.** Incident notifications use the `heart.problem` event with a level set for each
  notification: `Notifier.emit(…, { level })`, from `incidentLevel` in `notifications/route.ts`. A critical incident
  holds work and gets `time_sensitive`, which pushes in every period. Any other severity gets `passive`: it is stored
  in the inbox and never pushed. No new event name exists, so neither the settings schema nor the event vocabulary
  changes (decision D-1768).

## Consequences

- The user hears about a problem once when it starts and once when it ends, however often it repeats in between.
- Detectors that notify on their own stay single alerts: a new detector of that kind is added to
  `TOLD_BY_DETECTOR`, or its alert retired in favour of the incident's. The spend alarm's escalation (spend still
  rising through the pause) stays a notification of its own, since it is no incident change.
- Incident notifications are `heart.problem` notifications. The boot probe's burst watch counts them too. With at most
  one notification per change, a crash loop no longer floods it.
- A non-critical incident reaches the user only through the inbox. Its digest note and the postmortem a resolved
  incident may need are later work (boros#1237, boros#1238).

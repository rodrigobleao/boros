# 0089. Notifications follow the incident

- Status: accepted
- Date: 2026-12-12
- Extends: [0026](0026-audit-instead-of-approval.md) (notification levels and the digest) and
  [0072](0072-event-driven-core.md) (consumers of the event log); it changes neither.

## Context

On 2026-12-10 a start-crash loop sent 68 notifications in two minutes, one for each occurrence of the same problem.
Since HEART-98, one open problem is one incident. A repeat raises the incident's count. Each state change is an
`incident.changed` event. The notifications did not follow that model yet. Before this, a notification's level came
from its event alone (ADR 0026), so the same event pushed whether the problem held work or not.

## Decision

Notifications follow the incident: one per incident change, none for a repeat.

- **One per change.** A consumer of the event log (`incident-notifications`) sends one notification for each
  `incident.changed` event, whoever made the change: a detector's tick, an operator, or the culprit service. That
  covers the opening, `mitigating`, `mitigated`, `resolved`, and the incident getting worse. A repeat only raises the
  count and records no event, so it sends nothing. A severity that rises records a change from the state to itself
  (`from` equal to `to`). The 68-occurrence burst becomes two notifications. The first time the consumer ever runs, it
  starts at the log's end, so older incidents are never notified.
- **Only critical pushes.** Incident notifications use the `heart.problem` event with a level set for each
  notification: `Notifier.emit(…, { level })`, from `incidentLevel` in `notifications/route.ts`. A critical incident
  holds work and gets `time_sensitive`, which pushes in every period. Any other severity gets `passive`, which never
  pushes. No new event name exists, so neither the settings schema nor the event vocabulary changes (decision D-1768).
- **The digest carries the rest.** Each notification that does not push becomes a note in its project's digest (boros's
  own for incidents of no project). The note is keyed `incident:<id>:<event seq>`, so a replayed event adds nothing.
- **Postmortems.** An incident that resolves needs a postmortem when any of these holds: it was critical at any point,
  it lost data (evidence fact `dataLost: true`), it lasted over an hour, or the user found it before boros (evidence
  fact `foundBy: "user"`). The rule lives in `incidents/postmortem.ts`. When it holds, the head is woken once with a
  brief that asks for a postmortem card.

## Consequences

- The user hears about a problem once when it starts and once when it ends, however often it repeats in between.
- Detectors that already notify on their own, such as the circuit breaker (`breaker.opened` and its digest notes),
  now also notify through their incident. Retiring those notifications is later work, once each detector's incident
  says everything its notification says.
- Incident notifications are `heart.problem` notifications. The boot probe's burst watch counts them too. With at most
  one notification per change, a crash loop no longer floods it.
- A reporter must set the `dataLost` and `foundBy` facts for those postmortem triggers to work. Nothing sets them yet.

# 0096. Notifications follow the incident

- Status: accepted
- Date: 2026-12-18
- Extends: [0026](0026-audit-instead-of-approval.md) (notification levels),
  [0072](0072-event-driven-core.md) (consumers of the event log), [0068](0068-kill-switch-and-circuit-breakers.md)
  (the breaker's notification) and [0082](0082-self-update-culprit.md) (the culprit's one notification); it changes
  none of them.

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
- **One alert, not two.** Some producers already alert for a problem that is also an incident. Such an alert stays,
  with its own event and level, and it is that change's one notification. The consumer does not assume it was sent:
  for a problem raised (opened, worse, or open again) it looks the alert up among the stored notifications, by event
  and title, within two minutes of the change (`OWN_ALERTS` in `heart/incidents.ts`), and sends its own only when
  there is none. So a change is never told twice, and never left untold because the producer held its alert back
  (a repeat within the hour, FIX-224) or never sent it. The alerts are the circuit breaker's `breaker.opened`
  (ADR 0068), the release lag's Needs you alert, the `heart.problem` of an idle anomaly or a waiting case the heart
  files as its own bug, and the spend alarm's (also its escalation, when the incident opens during the pause).
  Changes no producer alerts for (`mitigating`, `mitigated`, `resolved`) are always the consumer's.
- **A producer's alert never repeats an open incident.** The spend alarm's alert is sent as its incident's opening
  notification (`tellOpening`): `time_sensitive` whatever `heart.problem` is set to, and not at all while that
  incident is open, when the alarm firing again only raises the count. The prompt growth sends no alert of its own
  any more: its warning incident tells it, one `passive` notification per role, and a role that grows again while
  its incident is open is a repeat.
- **The culprit keeps ADR 0082.** The culprit of a broken release (`self-update.culprit`) keeps the one passive
  `card.handoff` notification that ADR 0082 gives it for the whole incident, so the consumer tells none of its
  changes (`TOLD_ELSEWHERE`).
- **Only critical pushes.** Incident notifications use the `heart.problem` event with a level set for each
  notification: `Notifier.emit(…, { level })`, from `incidentLevel` in `notifications/route.ts`. A critical incident
  holds work and gets `time_sensitive`, which pushes in every period. Any other severity gets `passive`: it is stored
  in the inbox and never pushed. No new event name exists, so neither the settings schema nor the event vocabulary
  changes (decision D-1768).

## Consequences

- The user hears about a problem once when it starts and once when it ends, however often it repeats in between.
- A producer that alerts on its own for an incident is listed in `OWN_ALERTS` with that alert's event and title;
  a new one is added there, or its alert retired in favour of the incident's. An alert stored more than two minutes
  from the change (a restart between a breaker opening and the next tick) is not found, and the change is told a
  second time: the doubt is settled by telling.
- The spend alarm's escalation (spend still rising through the pause) and a breaker's diagnosis stay notifications of
  their own, since they are no incident change. So does a card's own stop (`card.blocked`).
- The `heart.problem` of an idle anomaly or of a waiting case can still come again, an hour later, while its incident
  is open (FIX-224 holds it for an hour only). Retiring those alerts in favour of the incident's is later work.
- Incident notifications are `heart.problem` notifications. The boot probe's burst watch counts them too. With at most
  one notification per change, a crash loop no longer floods it.
- A non-critical incident reaches the user only through the inbox. Its digest note and the postmortem a resolved
  incident may need are later work (boros#1237, boros#1238).

# 0116. An incident's resolution follows its push

- Status: accepted
- Date: 2026-12-21
- Extends: [0096](0096-incident-notifications.md): it replaces only 0096's "only critical pushes" rule for the
  resolution of an incident; the opening, worsening and every other change keep 0096's severity rule.

## Context

0096 gives every incident notification the level of the incident's severity: critical is `time_sensitive` and pushes,
any other severity is `passive` and never pushes. That also applied to the resolution. An incident that was critical
when it pushed and had dropped to a warning by the time it resolved ended silently, and one whose severity was
critical at the end but whose push never reached a device (no subscription, a failed send) or whose own alert stayed
in the inbox still pushed its resolution. The user is told that something ended only if they were told that it began.

## Decision

The resolution of an incident is pushed (`time_sensitive`) only when a push about that incident reached a device
since it opened; otherwise it is stored as `passive`, in the inbox. Severity at the end does not decide it.

"A push reached a device" is read from the stored notifications, not from a mark kept per incident: a notification
of the incident (`Incident (<severity>): …`, `Incident worse (…)`, `Incident mitigated: …`) or its producer's own
alert (`OWN_ALERTS`) that was routed to push (`pushed`) and has no record of a failed delivery.

That record is `push.undelivered:<id>` in kv. `Notifier.emit` writes it with every notification it routes to push and
removes it once at least one device received the push, so it stays for a send that failed, a heart with no
subscription and a heart that stopped in between. A notification stored by a release before this rule has no such
record: its `pushed` is believed, as it was then, so an incident those releases pushed still has its resolution
pushed. The record of a failure is kept, not the record of a delivery, exactly so that older rows need no backfill.

## Consequences

- The user is pushed an end only for a beginning they were pushed; a quiet incident resolves quietly.
- `Notifier.sent` and `Notifier.sentBodies` can ask for pushes a device received (`{ pushed: true }`).
- A push from before this rule that no device received cannot be told apart and counts as received: at worst one
  resolution is pushed for an incident whose opening was lost.
- The opening, worsening and mitigation keep 0096's severity rule.

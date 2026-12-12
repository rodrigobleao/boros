# 0081. Notifications, issues and postmortems follow incidents

- Status: accepted
- Date: 2026-12-12
- Supersedes: the `heart.problem` part of [ADR 0026](0026-audit-instead-of-approval.md) (time sensitive by default)

## Context

ADR 0026 made `heart.problem` time sensitive, so every heart problem pushed in every period. With incidents
(HEART-98) one open problem is one deduplicated record, but notifications still followed occurrences: a burst of the
same failure sent a notification per cause and hour (FIX-224) and woke the user for warnings. Problems found by
detectors had no notification, no issue and no follow-up at all, and heart problems were deduplicated twice (the
alert map and the filed-card key) apart from incidents.

## Decision

Notifications follow an incident's state, not its occurrences (HEART-158):

- Every heart problem (`Heart.notify("heart.problem", …)` and `reportProblem`) is reported to the incidents service,
  the one dedup: the same cause (title and text with paths and numbers left out) is one incident while it keeps
  occurring. Its quiet time starts at each occurrence; it resolves after `incidents.quietMinutes` without one.
- Each state change of an incident (open, mitigating, mitigated, reopened, resolved) sends exactly one notification;
  a repeat of an open incident sends none and raises its count.
- Only critical incidents push (`time_sensitive`); every other incident notification is `passive`, whatever level
  the settings give `heart.problem`. This replaces ADR 0026's "heart.problem is time sensitive by default".
- Each incident has one GitHub issue, titled with its severity, in its project's repository (boros's own for boros as
  a whole). Later occurrences get at most one comment per hour with the new count; the issue closes when the incident
  resolves. When the incident needs a fix, the card's block is written onto that same issue: the issue becomes the
  FIX card, and no second issue is opened for the problem.
- A resolved incident needs a postmortem when it was critical, lost data (`facts.lostData`), stayed open over an hour
  or was found by the user first (`facts.foundBy: user`): the postmortem template is posted on its issue, which stays
  open, and its notification and digest item say so.
- Each incident is one note in its project's digest, updated at each state change.

## Consequences

- A burst of one failure is two notifications (opened, resolved) instead of one per hour, and warnings no longer wake
  the user: they wait in the Inbox and the digest. A critical incident still pushes at any hour.
- The update burst watch (ADR 0076) still sees every repeat, through the held-problem watch.
- Issue state lives in the `kv` table (`incident.issue.<id>`, `incident.commented.<id>`, `incident.card.<id>`); without
  GitHub (demo, tests) incidents have no issue and a fix is filed as a new card as before.

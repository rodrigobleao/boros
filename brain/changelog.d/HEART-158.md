### Changed

- Incident notifications (ADR 0096): one `heart.problem` notification per incident change (opened, worse, mitigating,
  mitigated, resolved), none for a repeat that only raises the count, and never twice for one change. By default only
  a critical incident pushes (`time_sensitive`, in every period); any other is recorded in the inbox as `passive`,
  never pushed, whatever `notifications.events.heart.problem` says. A producer's own alert for the same change (a
  breaker opening, the release lag, an idle anomaly or a waiting case the heart caused, the spend alarm) stays its one
  notification: the incident sends a second one only when that alert was not stored. The spend alarm's alert is
  `time_sensitive` whatever `heart.problem` is set to and is not sent again while its incident is open; the prompt
  growth is told by its incident alone, as `passive`; the culprit of a broken release keeps its one `card.handoff`.
  No setting changes.
- A problem of the heart itself is an incident (boros#1070): each cause is one incident, so a burst of the same
  problem is one issue (the FIX card, filed once on the incident's own issue) and only the notifications of its state
  changes: its `Problem in …` alert when it opens, none for a repeat, and one passive notification when it resolves.
  A cause that comes back after it resolved is told again, even within the hour, and so is one whose alert was held
  back while another problem in the same place was alerted. No setting changes.

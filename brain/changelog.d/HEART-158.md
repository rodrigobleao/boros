### Changed

- Incident notifications (ADR 0096): one `heart.problem` notification per incident change (opened, worse, mitigating,
  mitigated, resolved), none for a repeat that only raises the count, and never twice for one change. By default only
  a critical incident pushes (`time_sensitive`, in every period); any other is recorded in the inbox as `passive`,
  never pushed, whatever `notifications.events.heart.problem` says. The spend alarm and the prompt growth send their
  incident's opening themselves (the prompt growth's is now `passive`), and the culprit of a broken release keeps its
  one `card.handoff`. No setting changes.

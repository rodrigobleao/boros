### Changed

- Incident notifications (ADR 0096): one `heart.problem` notification per incident change (opened, worse, mitigating,
  mitigated, resolved), none for a repeat that only raises the count. By default only a critical incident pushes
  (`time_sensitive`, in every period); any other is recorded in the inbox as `passive`, never pushed, whatever
  `notifications.events.heart.problem` says. No setting changes.

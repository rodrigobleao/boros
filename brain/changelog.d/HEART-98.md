### Added

- Incidents (HEART-98): a detector's signal opens one incident per open problem, deduplicated by its key, and later
  occurrences raise its count. An incident is resolved only once its detector stayed quiet for
  `incidents.quietMinutes` (default 30), and each state change (open, mitigating, mitigated, resolved) is an
  `incident.changed` event in the log.

### Changed

- The head's rules on analyses (boros#1519, ADR 0111): a report is no longer read-only text. The user applies or skips
  each proposal in the report (**Apply** and **Skip**), the report shows each proposal's state (`pending`, `running`,
  `waiting_confirmation`, `applied`, `failed` with the reason, or `skipped`), and Apply on a failed one retries it. The
  head checks a proposal's state before acting on it for the user, and never sends again one applied or running.

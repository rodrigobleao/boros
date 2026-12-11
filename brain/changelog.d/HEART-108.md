### Added

- Sweep ledger: a fang's small findings (documentation drift, cleanups) are recorded in the project's sweep ledger
  instead of becoming FIX cards. A bug, or a finding that blocks anything, still becomes a card; a finding in a
  documentation file is swept by rule, and one no rule settles goes to the judge, whose reason is recorded. Fangs
  give each finding a `kind` (`bug`, `docs` or `cleanup`); the thresholds are the new `sweep` settings.

### Changed
- Review rounds converge: findings keep their number across rounds (matched by file and quoted code), an earlier
  finding whose quoted code is gone is resolved, and after a pull request's first review new findings that are nits
  or classed tests, refactor or style are filed in the sweep ledger instead of sending the card back (a stale document,
  class docs, still blocks). Reviewers
  give each finding a `class` (brain/protocols/chew.md).

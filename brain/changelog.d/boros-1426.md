### Added

- Defaults: `scheduler.sharedDocsConcurrency` (4), the shared-file limit for Markdown files under `docs/`, whose
  conflicts are cheap to resolve at merge (boros#1426).

### Changed

- Defaults: `scheduler.sharedFileConcurrency` counts only cards that write: a card in CI, in the merge or waiting for
  its review no longer holds a place on its files (boros#1426). A file a card moves, splits or deletes stays its
  alone whatever its phase or path, a mergeable path included.

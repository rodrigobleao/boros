### Changed

- Replan protocol (#1299): each file goes to exactly one piece; a file two pieces must write is marked `shared` with
  its owner, and a split that repeats a file without it is refused. When the card's branch already changes files, the
  first piece (which keeps the branch) owns them and its brief says that work is kept and what the later pieces add.

### Fixed

- Splitting a card that already has work never destroys it (#1299): the kept piece is never told to restore or delete
  files its branch changed, and a run that deletes a file an earlier run added on the branch, when the card does not
  say so, stops as `deleted_work` with the files put back instead of going to review.

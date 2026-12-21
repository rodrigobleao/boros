### Changed

- The head's rules on the operator's scheduled analyses (boros#1185): an autonomous run attempts its proposals through
  the usual action gates, which may queue or refuse them, audited with undo, instead of applying them at once
  (boros#1763).

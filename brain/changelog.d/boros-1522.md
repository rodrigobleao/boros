### Added

- A medium or high risk pull request's first review has two reviewers of different model families (by the routing
  matrix), each on the whole diff; their findings are merged, deduplicated and verified, and reach the fang as one
  list. With one usable family, two independent sessions review and the review says they share it
  (`quality.dualReviewRisks`, boros#1522).
- Review findings list their siblings: the other places or variants with the same error. The fang fixes the whole
  class with a test that covers the set, and the next review checks the class (chew, fang and verify protocols).
- The digest and the usage metrics report the share of review findings opened after the first review, split into
  code unchanged since an earlier review and code a fix changed.

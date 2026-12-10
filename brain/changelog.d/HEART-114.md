### Added
- `scheduler.scopeCap` (default 20): a Ready card's write scope holds at most this many entries. `create_cards` and
  `promote_card` refuse a card above it, naming the cap and the count; the head and the plan-cards skill split wider
  work into cards chained by `dependsOn` (HEART-114).
- Replan protocol (`brain/protocols/replan.md`): a Ready card above the cap is split by a replan session before it
  starts. The card's issue keeps the first piece, the next pieces are new cards chained by `dependsOn`, and the cards
  that depended on it depend on the last piece (HEART-114).

### Changed
- A merge that splits a file into several in one folder gives the scopes that held it `<dir>/**`, never the list of
  its successors; the scope is narrowed to the successors the card names, or by the judge when the card starts.
  Scopes an earlier refresh expanded with every successor are narrowed once the same way (HEART-114).

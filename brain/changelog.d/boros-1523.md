### Added

- `quality.reviewRoundCap` (default 8, 1 to 50): the absolute bound on a card run's review rounds, whatever their
  progress (ADR 0107).

### Changed

- Review rounds continue past `quality.maxReviewRounds` while each round lowers the open blocking findings; from then
  on every fix runs on the rescue role's model, and a retry after `review_exhausted` starts at that level. Two rounds
  in a row without progress stop the card so blocked-card triage splits it; the card's token budget and
  `quality.reviewRoundCap` always end the loop (`defaults.d/quality.yaml`, ADR 0107).

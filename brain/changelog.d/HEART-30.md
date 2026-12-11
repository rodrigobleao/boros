### Added
- Defaults: `evals.dir` (`~/Dev/boros-evals`), `evals.k` (3) and `evals.checks`: the eval suite of golden cases,
  replayed at their base commit and graded by outcome; no agent session can read or write `evals.dir`
  (ADR 0034, HEART-30).

### Added

- `routing.reviewRules` (#1280): named review routing rules that prefer a given reviewer (runtime, model, effort) for
  work by a matching implementer at the given card risks, falling back down the review chain when that AI is missing
  or cannot take the work. The routing note of the review session names the rule, the override that won or the
  fallback reason. The defaults ship `astra-high-for-sol` (medium-risk work by `sol` is reviewed by `astra` at high
  effort); set it to `null` to remove it.

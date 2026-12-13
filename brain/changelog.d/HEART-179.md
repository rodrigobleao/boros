### Added

- Each session records the size of its fixed prompt, part by part (boros instruction pieces, project rule files,
  skill and plugin listings, inspector tools), and its first call's real input tokens: `inspect_prompt_sizes` and the
  status file show each role's 7-day average and heaviest parts, and a role whose fixed prompt grows more than
  `detectors.promptGrowth.pct` (default 20%) over its 7-day average raises one heart.problem.

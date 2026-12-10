### Changed
- Fang protocol and global head rules: the heart and the card runner are split into modules by subject
  (`apps/heart/src/heart/`, `apps/heart/src/pipeline/runner/`); code goes into its subject's module and never grows
  `heart.ts` or `runner.ts` back. Brain changes add a changelog fragment under `brain/changelog.d/` instead of
  editing `brain/CHANGELOG.md` (HEART-106).

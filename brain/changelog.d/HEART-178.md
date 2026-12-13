### Added

- Settings: a `lessons` section (`brain/defaults.d/lessons.yaml`) with the area rules that place each project lesson
  in its area file, per project (`projects.<slug>`, boros's own areas included) or by default, plus
  `consolidateAfter` and `maxLines` for per-file consolidation cards (HEART-178, ADR 0085).

### Changed

- Project lessons live in `.claude/rules/lessons/<area>.md` (loaded for the area's `paths:`) and an always-loaded
  `general.md` instead of one `.claude/rules/lessons.md`; the fang, chew and judge protocols tell agents to read an
  area's file when their work concerns it without touching its paths, and `head.md` and `skills/plan-cards` keep
  the lesson files out of write scopes (HEART-178).

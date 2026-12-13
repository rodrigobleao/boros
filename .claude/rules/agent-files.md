---
metadata:
  boros-prey: agent-files@1.0.0
---

# Instructions for AI agents

- `AGENTS.md` holds what every agent needs in every session: build, test and lint commands, project layout, conventions
  and gotchas. Keep it short; link to docs instead of copying them.
- `CLAUDE.md` only imports it (`@AGENTS.md`) plus anything specific to Claude Code.
- Topic or path-specific rules go in `.claude/rules/<topic>.md` (use `paths:` frontmatter to scope them).
- Lessons learned go in `.claude/rules/lessons/`: `<area>.md` with the area's `paths:` frontmatter, or `general.md`
  (no frontmatter, loaded in every session) for what every session needs. boros's lessons pull request picks the file
  by the area rules of the `lessons` setting; read an area's file yourself when your work concerns it without touching
  its paths.
- Multi-step procedures go in skills (`.claude/skills/<name>/SKILL.md`), not in `AGENTS.md`.
- When you learn something that would have prevented a mistake, propose it as one specific line in the right file.
  Remove rules that are no longer true.

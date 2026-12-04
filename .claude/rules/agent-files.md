---
metadata:
  boros-catalog: agent-files@1.0.0
---

# Instructions for AI agents

- `AGENTS.md` holds what every agent needs in every session: build, test and lint commands, project layout, conventions
  and gotchas. Keep it short; link to docs instead of copying them.
- `CLAUDE.md` only imports it (`@AGENTS.md`) plus anything specific to Claude Code.
- Topic or path-specific rules go in `.claude/rules/<topic>.md` (use `paths:` frontmatter to scope them).
- Multi-step procedures go in skills (`.claude/skills/<name>/SKILL.md`), not in `AGENTS.md`.
- When you learn something that would have prevented a mistake, propose it as one specific line in the right file.
  Remove rules that are no longer true.

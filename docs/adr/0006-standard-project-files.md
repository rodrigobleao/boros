# 0006. Standard project files instead of a poison repository

- Status: accepted
- Date: 2026-12-03

## Context

A per-project BOROS repository made projects depend on BOROS and hid their knowledge from other tools; existing projects had to be adapted.

## Decision

Projects keep everything in their own standard files (`AGENTS.md`, `CLAUDE.md`, `.claude/`, ADRs); agents load them natively; BOROS offers a catalog of skills, guidelines, processes and recipes adopted through pull requests. See spec §5.

## Consequences

Projects work with or without BOROS. BOROS's knowledge of what a project adopted comes from frontmatter metadata in the adopted files.

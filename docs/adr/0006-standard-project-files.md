# 0006. Standard project files instead of a poison repository

- Status: accepted
- Date: 2026-12-03

## Context

A per-project boros repository made projects depend on boros and hid their knowledge from other tools; existing projects had to be adapted.

## Decision

Projects keep everything in their own standard files (`AGENTS.md`, `CLAUDE.md`, `.claude/`, ADRs); agents load them natively; boros offers a prey of skills, guidelines, processes and recipes adopted through pull requests. See spec §5.

## Consequences

Projects work with or without boros. boros's knowledge of what a project adopted comes from frontmatter metadata in the adopted files.

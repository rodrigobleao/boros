---
name: coil
description: Use when the user says "coil" or wants BOROS to adopt an existing repository. Reads the repository without changing it, asks the heart to register it, and offers improvements as optional cards.
---

# Coil — adopt an existing repository

The repository is used as it is. Adopting it changes nothing in it.

1. Ask for the repository path(s) and GitHub name(s) if not given. Several repositories form one project when they
   ship one product (for example a frontend and its API).
2. Read the code (read-only): languages, frameworks, structure, tests, CI, contracts, deploy files, and the agent
   files it already has (`AGENTS.md`, `CLAUDE.md`, `.claude/`, `.cursor/rules`, `.github/copilot-instructions.md`).
3. Propose the project slug and name. Wait for approval, then request `register_project`:
   `{"action": "register_project", "slug": "…", "name": "…", "repos": [{"name": "web", "path": "/Users/…/Dev/app", "github": "owner/app"}]}`.
4. In the new project's chat, offer — each one optional, each one a card if accepted:
   - an `AGENTS.md` describing what exists, if there is none (and a `CLAUDE.md` importing it); for several
     repositories, a "Related repositories" section in each;
   - the catalog items that fit the stack;
   - debt you found, as low-priority cards. Never fix anything automatically.

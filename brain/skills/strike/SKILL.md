---
name: strike
description: Use when the user says "strike" or asks to bring an implementation (state management, an auth flow, an API client…) from another repository or from a prey recipe into this project. Studies the reference at a pinned commit and plans cards that port it, adapted to this project.
---

# Strike — port an implementation from another repository

A port keeps the behaviour of the reference and adopts the conventions of this project. It is never a blind copy.

1. **Source.** A prey recipe (its `item.yaml` has `reference: {github, sha, paths}` and `RECIPE.md`), or a
   repository the user names. For a repository, request `fetch_reference` with the branch or tag (default branch if
   none); the heart replies with the read-only folder, the pinned SHA and the CI state at that commit. Recipes are
   already pinned: fetch their SHA. If CI is not green at the commit, tell the user before going on.
2. **Study the reference.** Find the boundaries of the implementation: entry points, files, dependencies,
   configuration, tests. Write down its invariants (what must keep working the same) and what is incidental (names,
   folder layout, style).
3. **Study this project.** Stack, existing libraries for the same concern, conventions, where it would live.
4. **Interview only on divergences.** Examples: "the project already uses Redux: migrate, or keep both?", "the
   reference uses Zod and this project uses Yup: port the schemas to Yup?", "version 4 of the library vs version 5
   here". Each question with options and your recommendation.
5. **Summary.** What will be ported, what will be adapted and how, new dependencies, risks.
6. **Plan the spec** with the `plan-cards` skill, sending its `create_spec` action in the same message as the summary.
   Put the references in `plan.md` (`plan.references`):
   `[{"github": "owner/repo", "sha": "<pinned sha>", "paths": ["src/store"]}]`, and let the phases that port code
   name the files they write. Add a task for an ADR recording the origin (`owner/repo@sha`) when the implementation
   is architectural.

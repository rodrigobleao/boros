# 0036. Specs in the Spec Kit format in every project's repository

- Status: accepted
- Date: 2026-12-07

## Context

What a request asks for and how it will be built live only in card issues, mostly in a `boros-card` block that no
other tool reads. Projects must work without boros ([0006](0006-standard-project-files.md)), so this belongs in their
repositories, in a format others already use. GitHub Spec Kit is one.

## Decision

**Every request is written as a Spec Kit spec in the repository it changes, and its cards come from that spec.**

- **Layout:** `specs/<NNN>-<name>/` with `spec.md`, `plan.md`, `tasks.md` and, when needed, `contracts/`,
  `data-model.md` and `research.md`, in the format of github/spec-kit at commit `be0c8d65066b`.
- **Only the files:** no `.specify/` folder; `AGENTS.md` stays the project's constitution.
- **Always the trio:** every request, whatever its size, gets `spec.md`, `plan.md` and `tasks.md`.
- **One spec per repository:** a request that changes several repositories has one in each.
- **Writing:** the heart writes specs from a head action, through one docs pull request per repository, reviewed and
  CI-gated like a card's and merged without a tap ([0026](0026-audit-instead-of-approval.md)).

**One card per phase of `tasks.md`**, started only once the spec is on main:

| Card field | Comes from |
| --- | --- |
| Write scope | The file paths in the phase's tasks |
| Dependencies | Phase order: Setup, Foundational, user stories, Polish; stories sharing a file run by priority |
| Acceptance criteria | The story's acceptance scenarios in `spec.md` |
| Contracts | `contracts/` |
| Skills and references | `plan.md` |

- **Checkboxes:** fangs do not tick the tasks in `tasks.md`.
- **No migration:** the heart keeps reading the legacy `boros-card` block of old cards, open and closed.
- **Left to other cards:** ids to HEART-45 ([0035](0035-card-identity-is-the-github-issue.md)), labels to HEART-46,
  budgets to HEART-14 and HEART-16.

## Rejected alternatives

- **A full Spec Kit install:** its `.specify/` scripts, templates and constitution would duplicate the heart and
  `AGENTS.md`.
- **A lighter format for bugs:** two formats to write and read, and a judgement on which a request is.
- **Keeping the `boros-card` block:** the plan would stay out of the repository, readable only by boros.

## Consequences

- A project's specs are versioned with its code and usable with or without boros.
- Even a one-line fix costs three documents and a merged pull request before its work starts.
- A docs pull request that does not merge holds that spec's cards, so it must recover by itself like any card's
  ([principles](../principles.md)).
- Unticked checkboxes say nothing about progress: the board does.
- Setup, Foundational and Polish have no user story, so their cards' acceptance criteria are still to be defined.
- Moving to a newer Spec Kit format is a new decision.

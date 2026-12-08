# 0037. GitHub native fields instead of boros labels

- Status: accepted
- Date: 2026-12-07

## Context

A card's status, type, risk, version, backlog lane and critical priority were mirrored as labels (`status:ready`,
`version:v1`…) on its issue. Labels fill every project's repository with boros-specific names, which goes against
"projects must never depend on boros". People cannot filter or group them the way GitHub's own tools allow, and they
duplicate what the issue body already says. GitHub now has native places for most of this: Projects (v2)
single-select fields, milestones, closing reasons, issue dependencies and organization issue types.

## Decision

Store card fields where GitHub has a native place for them, and no labels:

- **Status, priority, backlog lane**: single-select fields (`Card status`, `Priority`, `Lane`) on one private
  Projects (v2) board per boros project, owned by the owner of the project's first repository and spanning all its
  repositories. boros creates the board and its fields on first use and adds missing options later.
- **Done / cancelled**: the issue is closed with the reason `completed` or `not_planned`; the closing reason wins
  over the board when they disagree.
- **Version**: the issue's milestone, named after the version and created if missing.
- **Dependencies**: native "blocked by" issue dependencies. A dependency whose card has no issue yet stays in the
  body block until it has one.
- **Type**: the organization issue type (fix → Bug, feat → Feature, others → Task) when the owner is an organization
  with issue types; nothing for a personal account. Type and risk also stay in the body block.

A project still on labels is migrated the first time its cards are listed with the scope available: every card is
moved, then its labels are deleted from the repositories (last, so a run that fails halfway is finished by the next
one), and one digest entry records it. Running it again changes nothing.

It requires the `project` OAuth scope on the GitHub CLI's token (`gh auth refresh -s project`). Without it, projects
not migrated keep working on labels and the user gets one `heart.problem` notification. A migrated project cannot
be read without the scope, so boros reports an error rather than guessing statuses.

## Alternatives rejected

- **The heart's database only**: the status would no longer be visible on GitHub, and the local cache (ADR 0032)
  would stop being a cache of GitHub, the source of truth.
- **One neutral status label**: still writes boros vocabulary into every repository, and leaves priority, version
  and dependencies without a native home.

## Consequences

- Repositories carry no boros labels; people see and edit status on a GitHub board, with milestones and dependency
  links GitHub understands.
- Listing a repository uses one GraphQL query that also reads board items and dependencies; writes take a few more
  calls (board fields, milestone, dependencies).
- The token needs the `project` scope; `boros doctor` and the setup checklist already mention it.
- Board fields are matched by name: renaming them on GitHub makes boros create them again.

# GitHub token scope (one time)

boros keeps each card's status, priority and backlog lane as fields on one private GitHub Projects board per
project, its version as a milestone and its dependencies as GitHub issue dependencies (ADR 0037). That needs the
`project` scope on the GitHub CLI's token, granted once on the Mac:

```sh
gh auth refresh -s project
```

Until then boros keeps working on its old labels for projects not migrated yet and sends one notification asking
for the scope. Once the scope is there, the first time boros lists a project's cards it moves them to the board,
milestones and dependencies, deletes its `status:*`, `type:*`, `risk:*`, `version:*`, `backlog:*` and
`priority:critical` labels, and adds one entry to the project's digest.

A closed issue's closing reason wins over its board status: when boros lists the cards and finds a closed issue whose
board still says `ready`, `in_progress` or another status, it sets the board to `done` (closed as completed) or
`cancelled` (closed as not planned) (FIX-131).

The heart and the operator share that token, so they share its GitHub rate limits: 5,000 GraphQL points an hour and
a secondary limit on bursts of calls. Scripts and agents that loop over `gh` on the same account (reading many
issues, editing many board fields) can push the heart past the secondary limit; the card reconcile then fails every
minute with "API rate limit already exceeded" until GitHub lets the account through again, and the heart works from
its last cached cards meanwhile (seen on 2026-12-10). Space bulk `gh` work out, check `gh api rate_limit` first, and
prefer the heart's CLI (`boros status`, `boros bite`, `boros retry`) over raw `gh` calls when the heart is running.

## An issue that is not a valid card

An open issue with a `boros-card` block or a spec line that does not become a card (a missing version, a type or risk
outside its allowed values, a runnable card with no write scope, a block that is not valid YAML) is not ignored
silently: boros comments once on the issue, naming each failing field and its allowed values, and sends one
`heart.problem`. It says nothing more for the same problems, across restarts. Edit the issue: once it is valid the
card is listed; a different problem is said again.

## What reading the cards costs

Every minute (`github.reconcileSeconds`), and right after boros changes a card, the heart asks GitHub whether a
project's cards changed:

- one GraphQL query of 1 point (each repository's issue count);
- REST requests, which spend no GraphQL points: a conditional one per repository, and the board's items, one per 100
  items (from the 5,000 `core` requests an hour).

Only when something changed does it read the issues updated since the last listing and the issues of the board items
that changed. Once an hour, after a restart, and when an issue was deleted or transferred, it reads every issue again:
4 points per 50 issues. The hourly read covers a change GitHub reports through none of the above.

Expected GraphQL points an hour for one project with one repository and 600 issues:

| Board | Checks | Listings | Full read | Total |
| --- | --- | --- | --- | --- |
| Idle | 60 × 1 | none | 48 | about 110 |
| Busy: 500 reconciles with a few changed cards each | 500 × 1 | 500 × 2 to 5 | 48 | about 1,500 to 3,000 |

These are estimates from GitHub's cost rules. The heart log has the real figures, one line per check and per listing:

```text
GitHub card check of boros: 1 GraphQL point (unchanged)
GitHub card listing of boros: 2 GraphQL points (3 changed issues)
```

If GitHub's REST API refuses the board's items (the heart logs `GitHub REST refuses the items of board …`), they are
read through GraphQL, which adds 1 point per 100 items to every check and listing: about 420 points an hour for an
idle board of 600 items.

# 0035. A card is identified by its GitHub issue

- Status: accepted
- Date: 2026-12-07

## Context

A card has two identifiers: an `AREA-N` id chosen when it is planned, and the number of its GitHub issue. The first
means nothing on GitHub, and concurrent chats can choose the same one (FIX-26). The second is already unique within a
repository, assigned by GitHub, and linked from pull requests and history.

## Decision

**A card's identity is its GitHub issue, canonically `<repo>#<number>`.**

- **Display:** `#<number>` within the card's own repository or in a single-repo project; `repo#<number>` elsewhere.
- **New cards:** the ids in a `create_cards` batch ([0020](0020-backlog-cards.md), run at once since
  [0026](0026-audit-instead-of-approval.md)) are placeholders local to that batch. The heart resolves them to issue
  references, building on FIX-26, where the heart rather than the head assigns new ids.
- **Old ids:** an `AREA-N` id stays as an alias, read from the issue's legacy `boros-card` block, and still resolves.
- **Branches:** `<type>/<number>-<slug>`.
- **Pull requests:** a Conventional Commits title and `Closes #<number>` in the body, or
  `Closes owner/repo#<number>` when the issue is in another repository.
- **Titles:** open issues lose the old `AREA-N` prefix; closed issues are left as they are.

## Rejected alternatives

- **One issues repository per project:** numbers would be unique across the project, but issues would live apart from
  the code and pull requests they describe, in one more repository to create and keep.
- **Always `repo#<number>`:** unambiguous everywhere, but the repository name is noise where there is only one.
- **A `(#123)` suffix on commit subjects:** GitHub uses that form for the pull request of a squash merge, and issues
  and pull requests share one numbering, so a reader could not tell which is meant.

## Consequences

- One reference works on the board, in chat and on GitHub, and two chats can no longer give two cards the same
  identity.
- A card has no identity until its issue exists, so anything that refers to a new card waits for the heart to resolve
  the placeholder.
- Everything that reads `AREA-N` must resolve aliases: dependencies, the heart's stored keys, card references in
  briefs, and the detection of merged cards by `(<ID>):` in commit subjects.
- A card that already has a branch keeps it on retry; only new branches take the new form.
- Short `#<number>` references are ambiguous once copied out of their repository: stored references use the canonical
  form.

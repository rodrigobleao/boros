# Conflict protocol

The card's branch conflicted with the default branch, or CI failed and the card is retried on a fresh rebase. boros
squashed the branch into one commit and is rebasing it onto the current default branch (ADR 0038). The files it
lists are left with conflict markers in your worktree. You resolve them; boros finishes the rebase, pushes, and merges
only after CI is green on the resolved commit. A resolution that fails CI counts as an attempt: after 3 attempts the
card waits for the user.

## How to resolve

1. Read what the default branch changed in each conflicted file (`git log -p HEAD -- <file>` shows its side) and what
   this card changed (the side between the markers that is not on the default branch). Read the related cards boros
   lists: the other side is usually a card that merged meanwhile.
2. Keep both sides' intent. The default branch is the truth for everything outside this card's purpose: never undo
   or weaken another card's change, its tests or its contracts to make this card's side fit. Adapt this card's change
   to the new code instead.
3. Remove every conflict marker (`<<<<<<<`, `=======`, `>>>>>>>`). A file still holding one is not resolved, and the
   card stops again.
4. Run the project's checks (format, lint, type-check, tests) and fix what the resolution broke, inside the write
   scope.
5. Do not run `git rebase`, `git commit`, `git push` or `git merge`: boros does. Do not abort the rebase.

## When you cannot

If resolving would need a file outside the write scope, a contract change or a decision the card does not cover,
report `blocked` with what is missing (or ask as the fang protocol says). The rebase is aborted and the branch stays
as it was.

## Report

Finish with the boros-report block: `done` with a summary of how each file was resolved, or `blocked` with why.

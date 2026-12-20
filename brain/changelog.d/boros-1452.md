### Fixed

- A fang's scope request is always answered: a grant, a refusal with a reason, or a split. A report's `scope` is no
  longer capped at 10 paths (a longer list voided the whole report, and the fang only got its own prompt back), and a
  report block that does not parse is answered with what is wrong in it. A judge held by the spend alarm's pause or by
  quota decides once it can, and the fang is told which (`protocols/judge.md`: a fang's scope request).
- A card's own changelog fragment (`brain/changelog.d/<card id>.md`) is always in its write scope, so writing it no
  longer stops the card `out_of_scope`; another card's fragment still does.

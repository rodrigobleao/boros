### Changed

- Heads and fangs refer to cards by their GitHub issue (`#12`, `repo#12`) instead of `AREA-N` ids: `create_cards` ids
  are batch placeholders, `lick <ref>` accepts `#<number>`, `repo#<number>` and an old id, and the fang, chew, judge
  and rescue protocols use a Conventional PR title without a card id and `Closes #<number>` in the PR body
  (`head.md`, `skills/plan-cards`, `protocols/*`).

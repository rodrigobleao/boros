---
paths:
  - "docs/**"
  - "brain/**"
---

# Lessons learned: docs

Short rules learned while working on this area of the project. Keep each one specific and actionable; remove it
when it is no longer true.

- Chew instructions include brain/protocols/chew.md, so assert on a brief heading (`## …`) rather than a phrase the protocol may also contain (HEART-27)
- A card whose scope names brain/CHANGELOG.md must still write a fragment brain/changelog.d/<card>.md: ask for that path with a scope request (HEART-50)
- Main's state-replication ADR is 0047 and ADR numbers already repeat: check `ls docs/adr` for the next free number right before a card that adds an ADR merges (HEART-102)
- On a retried card whose branch predates HEART-106, take main's runner.ts, migrations.ts and brain/CHANGELOG.md when merging and re-add the work as runner/* changes, a migrations/NNNN file and a brain/changelog.d fragment: never resolve those conflicts by keeping the old single-file side (HEART-29)
- ADR numbers are not renumbered at merge like migrations: on a retry, merge origin/main and check docs/adr for a duplicate number before finishing (HEART-110)
- Check `git ls-tree --name-only origin/main docs/adr/` before numbering a new ADR, even when the card's write scope names a number: the scope may predate another card's merge (FIX-138)
- docs/adr numbers 0065-0067 were taken on main before HEART-36: a card whose write scope names an ADR number must check `ls docs/adr` and ask for the next free path (HEART-36)
- A card's write scope may name its changelog fragment with a `?` glob (brain/changelog.d/HEART-?1.md) that cannot match the card's id: check the fragment path early and ask for brain/changelog.d/<card>.md with a scope request (HEART-148)
- A new board field or other native GitHub storage place goes beyond ADR 0037: ask for a docs/adr scope up front so the extending ADR ships with the card (HEART-149)
- A card that changes who narrows write scopes must update docs/architecture.md's scope-refresh paragraph (scheduler section) as well as docs/operations/settings.md (FIX-234)
- A card that adds a setting to brain/defaults.yaml must ask for brain/changelog.d/<card>.md up front when its write scope lacks it: the reviewer rejects a brain change without its fragment (FIX-246)
- A card that moves where settings or defaults live must also update docs/architecture.md (Settings bullet, detector thresholds, the 'everything tunable' rule), not only docs/operations/settings.md (HEART-175)

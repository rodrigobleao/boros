### Changed
- boros's own release numbers are MAJOR.STABLE.DAILY (ADR 0060, superseding ADR 0042's versioning): a daily or patch
  release bumps the third number whatever its commits; a daily the heart ran `release.stableAfterHours` (default 96)
  without a rollback, rescue, failed boot or red main is promoted on the same commit to the next stable version,
  recorded in the digest and undoable there; two consecutive failing dailies roll back to the newest stable release;
  major moves only on the user's command (`boros release major` or Settings → Releases, Face ID). The head relays a
  major only when the user asks for it in chat (HEART-110).
- Defaults: `release.stableAfterHours` (96) (HEART-110).
- Migrations are additive: a migration that drops or renames a table or column needs the user's decision id, backs up
  `state.db` first and sets the schema floor no rollback goes below (HEART-110).

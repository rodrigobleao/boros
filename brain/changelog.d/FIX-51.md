### Added

- `keep_card`: the head ends a backlog card's interview without promoting it; the reason is recorded on the card and
  listed in the digest.

### Fixed

- An interview ends when it decides (promote, keep or drop), also outside `lick all`: its session ends, its chat is
  archived and linked from the card. Chats left open that way are closed on the first boot.

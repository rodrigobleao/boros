### Changed

- A near-term backlog card without a write scope or criteria is pulled by boros when its wave comes (ADR 0110): its
  card chat opens in autonomous mode, the head checks it against main and the other cards (`close_card`, merge a
  duplicate, refresh stale fields), plans and promotes it, and asks questions only for an open product or design
  decision (`head.md`, "Backlog cards").

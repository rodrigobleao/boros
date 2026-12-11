### Added

- Head operator actions, part 1 (ADR 0043): `eat`, `bite`, `bask`, `resume_quota`, `pause_interviews`,
  `resume_interviews`, `skip_interview` and `requeue_interview`. Each runs at once on the CLI's command path, takes a
  reason, is refused with the reason when its preconditions fail, and is audited in the digest; eat and bask, the
  queue's pause and resume, and skip and requeue undo each other (`head.md`).

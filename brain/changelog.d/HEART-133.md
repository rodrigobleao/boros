### Added

- Heads whose runtime supports tools get every action as a tool (`boros_<action>`): the action runs in the same turn and
  its result, refusal or failure reason comes back to the head, so it can call a second tool that builds on the first
  (for example `boros_create_cards`, then `boros_update_card` with the id it returned). An action that needs the user's
  confirmation says so and runs when they confirm. Tool actions go through the same persisted batch as blocks, so the
  undo log, the digest and restart recovery are unchanged. Runtimes without tools keep the `boros-action` blocks.

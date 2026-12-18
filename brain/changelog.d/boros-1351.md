### Fixed

- A feature card started by a named bite keeps a budget pass through its own automatic retries (boros#1351): a burned
  error budget no longer holds its retry. The pass survives a restart and ends once a stop waits for a human, or the
  card is done or cancelled.

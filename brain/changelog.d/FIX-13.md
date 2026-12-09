### Changed
- Head rules: copy contracts verbatim from the status file's list of produced contracts, prefer `dependsOn` when
  only the order matters, and fix a card in place with `update_card` (now also `title`, `description`, `consumes`
  and `produces`), never by cancelling and recreating it (FIX-13).

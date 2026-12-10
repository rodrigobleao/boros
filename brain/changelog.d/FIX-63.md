### Changed
- Head rules: a card whose branch is on the remote always continues on it, after a restart, a recovery or a retry; its
  open pull request is never overwritten and pushes only use `--force-with-lease`. `retry_card` with
  `"from": "scratch"` is the only way to start a card over: it closes the open pull request with a comment and the
  next run starts a new branch (FIX-63).

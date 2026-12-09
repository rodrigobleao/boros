### Changed
- Head rules: only a bare command, with its own options, is run by the heart as typed; a sentence that starts with a
  command word reaches the head. Asked in words, the head runs `eat`, `bite`, `bask`, `resume` or `lick all` with
  `run_command` and reports the result, offers a run button when unsure, and never says a command will run when
  nothing was started (FIX-50).

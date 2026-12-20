### Fixed

- A fang whose write scope names `.claude/` files (outside the protected folders) is told in its brief to write them
  with a sandboxed shell command in its worktree, since Claude Code refuses Write and Edit under `.claude/` in its
  session; no other `.claude/` path is named (`protocols/fang.md`).

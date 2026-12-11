### Changed
- Defaults: an `acp` runtime (HEART-55) for any agent that speaks the Agent Client Protocol over stdio, OpenCode
  by default (`command: [opencode, acp]`), off until enabled, with its `stateDirs`, provider `domains` and `env`; and
  an `opencode` AI list entry on it (family `opencode`, tool use, sandbox, web and resume, roles fang, handoff, chew
  and mechanical, risk ceiling medium). The agent and its terminals run under Seatbelt with network only through a
  local proxy limited to allowed domains; its file, terminal and permission requests follow the session's policy and
  level. Like Codex, it plays fang or handoff only after `boros doctor --isolation` passes for acp.

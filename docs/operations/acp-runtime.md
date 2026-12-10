# ACP runtime (OpenCode)

The `acp` runtime runs any coding agent that speaks the [Agent Client Protocol](https://agentclientprotocol.com) over
stdio. OpenCode (`opencode acp`) is the agent boros ships settings for. It is off by default.

## Enable it

1. Install the agent and log in with its own command (OpenCode: `brew install opencode`, then `opencode auth login`).
2. In Settings, turn on `runtimes.acp`. Check `runtimes.acp.domains`: it must list your model provider's API domain.
3. Run `boros doctor --isolation`. Until the `acp` test passes, the `opencode` entry of the AI list still plans,
   reviews and answers mechanical work, but it never plays fang or handoff.
4. To use a model other than OpenCode's default, set the entry's `model` to the agent's model id (`provider/model`)
   and `family` to the model's maker, so reviews still go to another family than the author's.

## How a session runs

- boros starts `runtimes.acp.command` and speaks JSON-RPC over its stdin and stdout: `initialize`, then `session/new`
  (or `session/load` to resume), one `session/prompt` per message, and `session/cancel` on interrupt.
- Message chunks become text events and tool calls become tool events; the prompt's stop reason ends the turn.
  Usage is counted only when the agent reports it with its answer; otherwise it is zero, never estimated.
- The agent process and every terminal it opens run under macOS Seatbelt (`sandbox-exec`): writes only to the
  session's writable folders, the agent's `stateDirs` and the session's temp folder, and no read of the sensitive
  paths. Network goes only to the loopback, where a proxy of the heart lets through the session's allowed domains plus
  `runtimes.acp.domains`. On a system without Seatbelt the session does not start.
- File, terminal and permission requests follow the session's level: planners and investigators read but never write
  or open a terminal; executors write only inside their writable folders. Any other request is answered with an
  error. `runtimes.acp.env` makes OpenCode ask before it edits, runs a command or fetches, so these answers apply.

## When it fails

| Symptom | What to do |
|---|---|
| `boros doctor` says the ACP agent is not found | Install it, or fix `runtimes.acp.command` |
| A session ends with `unavailable: auth` | Log in again with the agent's own command |
| The agent cannot reach its model | Add the provider's API domain to `runtimes.acp.domains` |
| The agent fails to write its own files | Add its state folder to `runtimes.acp.stateDirs` |
| The isolation test fails | Read `~/.boros/logs/isolation-acp.log`; the entry stays out of fang and handoff |

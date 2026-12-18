# First run verification

These depend on your accounts and your Mac, so they could not be proven when boros was built. Check them once:

| # | What | How to check | If it fails |
| --- | --- | --- | --- |
| S1 | Claude usage (5-hour and weekly, with reset) is read from sessions | After one chat answer, the usage chip shows a percentage | Usage falls back to "unknown"; Feast stops planning ahead |
| S2 | The sandbox holds for each runtime | `boros doctor --isolation` passes | Fallback: a dedicated macOS user for agents |
| S3 | Sessions load the project's own `CLAUDE.md`, rules and skills, and heads get boros's control skills | In a project with a `.claude/skills` folder, ask the head "which skills and rules do you have?" | Inject the project's instruction files into the system prompt |
| S4 | Codex runs headless with your ChatGPT login (or an API key) and reports its limits, its login state and its models | Enable Codex in Settings, then `boros doctor --isolation`; after a Codex session, its usage appears in the usage chip | Keep Codex disabled; Claude plays every role |
| S5 | Web Push reaches the iPhone through `tailscale serve` | Inbox → Enable push, then trigger any event | Use the Inbox only |

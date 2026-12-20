# CI runners

CI runs on GitHub-hosted runners (`ubuntu-latest`), never on the machine that runs the heart: agent sessions and CI
jobs competing for the same CPU and memory starved the scheduler (2026-12-10: load above 90 with six self-hosted
runners, no card could start). macOS-only tools (launchctl, hdiutil, diskutil, Keychain) are stubbed in the tests, as
they were before the self-hosted period (2026-12-08 to 2026-12-10).

Each check is its own job, in parallel (ADR 0064): `lint + typecheck`, `unit (shared, ui, supervisor, watchdog)`,
`unit (heart)`, `integration (heart) (1/2)` and `(2/2)`, `e2e` and `crash`. The `CI passed` job needs all of them and
is the one check branch protection requires (Settings → Branches → `main` → required status checks: `CI passed` only).
Locally, `pnpm check` still runs every check in one command; each job also has its own script (`pnpm test:packages`,
`test:heart-unit`, `test:heart`, `test:e2e`, `test:crash`) to run one part alone.

- **The Mac runs no CI job** (zero, so never more than one at a time): its CPU belongs to the card sessions. When CI
  ran there, the tests and the agents slowed each other down and timeouts under load became the main source of
  flaky tests.
- A public repository has unlimited hosted minutes. If a job ever needs real macOS, use `runs-on: macos-latest` for
  that job only.
- No workflow may use the `self-hosted` label: on a public repository a pull request from a fork would run on the
  operator's machine. `gh api repos/<owner>/<repo>/actions/runners` must list no runner; the LaunchAgents
  `actions.runner.rodrigobleao-boros.boros-mac-N` that existed until 2026-12-10 are retired.
- Hosted runners have 4 cores: a test that passes on the Mac and fails there has a timing race (FIX-164 found one in
  the updater). Fix the race, never the timeout.

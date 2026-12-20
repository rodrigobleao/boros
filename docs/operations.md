# Operations

Setup is in the [README](../README.md). This page covers running, updating and fixing boros.

Each topic has its own page in [operations/](operations/):

- [Everyday commands](operations/everyday-commands.md)
- [Config file](operations/config-file.md): [Moving the data or projects folder](operations/config-file.md#moving-the-data-or-projects-folder)
- [State volume](operations/state-volume.md)
- [GitHub token scope (one time)](operations/github-token-scope-one-time.md): [An issue that is not a valid card](operations/github-token-scope-one-time.md#an-issue-that-is-not-a-valid-card), [What reading the cards costs](operations/github-token-scope-one-time.md#what-reading-the-cards-costs)
- [The checkouts the heads read](operations/the-checkouts-the-heads-read.md)
- [Releases and rollback](operations/releases-and-rollback.md)
- [Updating](operations/updating.md)
- [Crash and restart](operations/crash-and-restart.md): [The rescue round](operations/crash-and-restart.md#the-rescue-round)
- [Agent supervision](operations/agent-supervision.md)
- Nothing waits for a person without a deadline (HEART-155): the `waiting-on-human` signal of the [detector registry](architecture.md#detector-registry) wakes the project's head after `detectors.waitingOnHuman.minutes` (15), once per case, files a FIX card when the heart is the cause and lists what the head did in the digest
- An eat state the user set is never changed by an automatic action ([principle 16](principles.md)): the waiting-on-human detector watches only an eat the user turned on, and a head eats, basks or resumes only when the user asks in its chat (FIX-232). See [Eat-locking a project](#eat-locking-a-project)
- [Watchdog](operations/watchdog.md): its last rung, when restarts did not help for 15 minutes after the ladder gave up, is a [repair agent](operations/watchdog.md#repair-agent-the-last-rung) in a sandbox without GitHub credentials, once per incident; the watchdog pushes its fix branch and opens a pull request that the heart reviews and merges once healthy
- [Losing the internet](operations/losing-the-internet.md): without GitHub boros works on up to the merge (ADR 0089): cards keep running, new ones start for `github.offlineStartHours` (4), finished ones wait in a local merge queue and a card depending on one starts from the local `boros/integration` branch; on return a field-level resync reconciles the queued writes with GitHub before they are applied, and the queued cards open their pull requests in order and merge only after hosted CI
- [State replica and snapshots](operations/state-replica-and-snapshots.md)
- [Settings](operations/settings.md): [Cards that share files](operations/settings.md#cards-that-share-files), [Quota readings](operations/settings.md#quota-readings)
- [Disk](operations/disk.md)
- [Kill switch and circuit breakers](operations/kill-switch-and-circuit-breakers.md)
- The operator (HEART-130, [ADR 0103](adr/0103-operator-loop.md)): an incident whose remedy is not code wakes it (shadow mode is recorded and scored, but not applied to the running operator's tools yet: once enabled it acts at once); the kill switch, an open breaker and `incidents.operator.enabled: false` stop it, and [its budget](operations/settings.md#the-operators-budget) (`feast.operator`: turns per hour, tokens per day, a quota guard) queues incidents by severity. Before the ladder rewrites a card blocked for `review_exhausted` or a stop boros could not diagnose, it retries the card once with the operator's instruction (boros#1455), unless the stop needs an irreversible step. While it may act, it also starts each built-in analysis type on a fixed cadence (24 hours for backlog, throughput, incidents and open; 168 hours for messages and architecture), and those analyses run autonomous, so their proposals are attempted through the unchanged action gates, which may queue or refuse them ([schedule](operations/settings.md#the-operators-budget)); `boros analyze <project> <type>` and the API start one on demand
- [A red main](operations/a-red-main.md)
- [CI runners](operations/ci-runners.md)
- [CI that did not run](operations/ci-that-did-not-run.md)
- [Flaky tests in quarantine](operations/flaky-tests-in-quarantine.md): [Self-hosted runner for a project (optional)](operations/flaky-tests-in-quarantine.md#self-hosted-runner-for-a-project-optional)
- [Troubleshooting](operations/troubleshooting.md)
- [Development](operations/development.md)
- [First run verification](operations/first-run-verification.md)

Runtimes and keys: [ACP runtime (OpenCode)](operations/acp-runtime.md), [API keys](operations/api-keys.md).

## Eat-locking a project

To keep a project's eat off until you say otherwise, add its slug to `feast.eatLocked` in
`boros-settings/settings.yaml`:

```yaml
feast:
  eatLocked: [boros-prey]
```

While it is locked nothing turns its eat on: not `boros eat`, a head's `eat` or `run_command`, Feast, Always Feasting,
the quota auto-resume, `boros resume` (for an eat paused for quota) or a kill switch's release, which gives every
other project its eat back. Each refusal says that the lock must be lifted first. An eat left on when you lock it starts
no new card and ends once its running cards finish; `bask` still works. To lift the lock, remove the slug from the list.

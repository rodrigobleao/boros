# Operations

Setup is in the [README](../README.md). This page covers running, updating and fixing boros.

## Everyday commands

| Command | What it does |
| --- | --- |
| `boros install [--data-dir <dir>] [--dev-root <dir>] [--yes]` | First install (and reinstall): asks where data and projects live, writes the config file, state folder and its identity, `boros-settings`, boros project, launchd services, pairing code, doctor |
| `boros start` / `boros stop` | Start or stop the background service |
| `boros pair` | New pairing code for another device (valid 10 minutes) |
| `boros doctor` | Checks the state volume (mounted, writable, identity file, free space), git, GitHub CLI and its scopes, Tailscale, settings, Claude Code, Codex |
| `boros doctor --isolation` | Also proves each runtime's sandbox (spends a few tokens) |
| `boros upgrade` | Moves the heart to the newest [release](#releases-and-rollback) and restarts it; the database migrates on start. With no release yet (or when the move fails): pull, install, build and restart, moving the locations an older install kept in the heart's plist to the config file |
| `boros move [--data-dir <dir>] [--dev-root <dir>]` | Moves the data and/or projects folder, with verification and rollback ([moving folders](#moving-the-data-or-projects-folder)) |
| `boros kill [project]` / `boros revive [project]` | Engage or release the [kill switch](#kill-switch-and-circuit-breakers), of a project or global |
| `boros watchdog status` / `restart` / `install` | The [watchdog](#watchdog)'s last health reading, last ladder steps and the heart's crash count; ask it to restart the heart; reinstall its copy and agent |

The service is `dev.boros.heart` (launchd). It listens on `127.0.0.1:7414`; `tailscale serve --bg 7414` publishes it
to your tailnet over HTTPS.

## Config file

`~/.config/boros/config.yaml` says where boros keeps its data and where your projects are:

```yaml
dataDir: /Volumes/Env/boros-home   # the data folder (state.db, worktrees, transcripts); default ~/.boros
devRoot: /Volumes/Env/Dev          # the projects folder (projects, boros-settings, boros-prey); default ~/Dev
```

- **Written by `boros install`.** In a terminal it asks for both folders, offering the ones in effect now (the
  environment, then the config file, then the defaults); Enter keeps them. `--data-dir` and `--dev-root` answer
  without asking; `--yes`, or a stdin that is not a terminal, asks nothing and keeps what is in effect.
- **Read by the heart and every `boros` command** when they start. A `BOROS_HOME` or `BOROS_DEV_ROOT` variable
  overrides its key (`BOROS_SETTINGS_DIR` and `BOROS_PREY_DIR` still override the folders derived from `devRoot`;
  `BOROS_CONFIG` points at another config file). Paths are absolute or start with `~/`.
- **Invalid means stop.** Bad YAML, an unknown key or a relative path stops the heart and the CLI at start with the
  file and the problem; nothing falls back to the defaults.
- **Not in the plist.** The heart's launchd plist holds no `BOROS_HOME`, `BOROS_DEV_ROOT`, `BOROS_SETTINGS_DIR` or
  `BOROS_PREY_DIR`: the heart reads the config file like the CLI, so they always agree. `boros upgrade` (or a
  reinstall) moves the locations an older plist held to the config file and removes them from the plist. The config
  file holds no settings or prey folder: when an older plist sets `BOROS_SETTINGS_DIR` or `BOROS_PREY_DIR` to a folder
  other than `<devRoot>/boros-settings` or `<devRoot>/boros-prey`, `boros upgrade` leaves the plist as it is with a
  warning, and `boros install` stops. Move the folder there (or link it), then run the command again.
- **Logs** of the heart go to `~/Library/Logs/boros` (`heart.log`, `heart.err.log`), outside the data folder and its
  volume, so a refused boot is still logged.
- **Sandboxes** get the real path of every folder (a data or projects folder reached through a symbolic link is
  resolved), and no agent may read `state.db` (with `-wal` and `-shm`), `vapid.json`, `cli-token`, `transcripts`
  and the logs at their configured locations.

**The CLI and the running heart.** A control command (`boros status`, `eat`, `say`, `release major`, …) reads the
CLI token from the data folder the installed heart uses (the `BOROS_HOME` of an older heart plist, else the config
file's, else `~/.boros`). With a `BOROS_HOME` that is missing or is another folder, it sends nothing and names the
heart's folder; `boros doctor` reports the same. A missing token names where its folder came from (the environment,
the plist, the config file or the default).

To move the data or projects folder, use [`boros move`](#moving-the-data-or-projects-folder).

### Moving the data or projects folder

`boros move --data-dir <dir>` and/or `--dev-root <dir>` relocates the folders, for example to an external volume:

1. **Checks, changing nothing.** It refuses while a card is in progress (a card `in_progress` or holding a lease in
   the database) and lists those cards: wait for them, or `bask`, then run it again. It also refuses, before
   stopping anything, a target that already holds files, overlaps a moved folder, lies on a volume
   (`/Volumes/<name>`) that is not mounted, is not writable or has too little free space, and a folder that a
   `BOROS_HOME`, `BOROS_DEV_ROOT`, `BOROS_SETTINGS_DIR` or `BOROS_PREY_DIR` variable sets (the config file would not
   take effect: unset it first).
2. **Copy and verify.** It stops the heart (`launchctl bootout`), copies each folder to its target (an APFS clone
   where possible; sockets and pipes are skipped) and compares the copy's file count and total size with the
   original, and runs SQLite's `integrity_check` on the copied `state.db`.
3. **Switch.** The config file gets the new folders; the repository paths in `projects.yaml` are rewritten and
   committed in `boros-settings` (`chore: move boros folders`); absolute paths stored in the database (its key-value
   store, such as the folders of resumable sessions) are rewritten; `git worktree repair` runs in every project
   repository so its card worktrees and itself point at each other again; and the heart's launchd plist (its
   repository and entry point, when they lived in a moved folder) is rewritten. Then the heart starts and
   `boros doctor` runs on the new locations.
4. **Rollback.** When a step before the switch fails, the partial copy is removed, nothing else changes and the heart
   starts again on the old locations. When a step of the switch fails (the heart's start included), every switched
   file is restored from its previous content (the `boros-settings` commit is reset, the database values put back),
   the copies are removed and the heart starts again on the old locations.
5. **The old folders are kept.** The command prints the `rm -rf` lines to delete them; it never deletes them itself.
   Check that boros works from the new locations first.

`boros move` does not reinstall the `dev.boros.volume` agent: when the data folder moves to a volume other than the
one that agent mounts, run `boros install` once afterwards.

## State volume

The state folder (the data folder of the [config file](#config-file), `~/.boros` by default) may live on its own volume, such as an APFS disk image on an
external disk (`/Volumes/<name>/…`). The heart then never starts without it:

- **Identity file.** `boros install` writes `<BOROS_HOME>/.boros-home.json` with a random id and pins the heart to
  it (`BOROS_HOME_ID` in its launchd plist). A state folder from before identity files gets one at its next boot.
- **Boot guard.** Before it writes anything, the heart checks that the state folder exists, that its volume is
  mounted (a stray folder left under `/Volumes` does not count), that it is writable and that its identity is the
  pinned one. Otherwise it logs the reason to `heart.err.log`, shows a macOS notification (once an hour for the same
  problem) and exits: it never creates empty state elsewhere.
- **Waiting for the volume.** The heart's launchd agent (`dev.boros.heart`, always kept alive) runs the boot step,
  `apps/heart/src/boot.ts`. When the data folder or the projects folder lies on a volume (`/Volumes/<name>`) that is
  not mounted, the boot step creates no folder and opens no database: it logs the wait to
  `~/Library/Logs/boros/heart.log`, shows one macOS notification naming the missing volume, writes
  `~/Library/Application Support/boros/volume-wait.json` (the volume, the folder and since when) and checks again
  every 10 seconds. Once the volume is mounted it removes that file and starts the heart in the same process: no
  restart of the service is needed. On the local disk the heart starts at once. While it waits, `boros status`
  prints that boros is waiting for the volume, its path and since when, instead of a connection error. The boot
  step's own code must be readable: the repository the agent runs (`ProgramArguments`) cannot be on that volume.
  `boros install` (and `boros upgrade`, for an older plist) sets the boot step as the entry point.
- **`dev.boros.volume`** (installed when the state folder is under `/Volumes`) runs
  `~/Library/Application Support/boros/mount-volume.sh` at login and whenever a disk mounts (`StartOnMount`). It
  attaches the disk image (found with `hdiutil info` at install, or `BOROS_VOLUME_IMAGE`); when a plain attach
  fails, it attaches with `-nomount` and mounts the volume with `diskutil mount`. It retries with exponential
  backoff (5 s, doubling, at most 5 minutes) and sends a critical notification after 3 failed attempts. Its log
  is `~/Library/Logs/boros-volume.log`. The script lives outside the volume because the repository may be on it.

`boros doctor` reports a missing, unmounted, read-only or foreign state volume, the identity file and the free
space left on the volume. To put the data folder on another volume, use `boros move --data-dir <dir>`; after changing
the volume itself, run `boros install` again.

## GitHub token scope (one time)

boros keeps each card's status, priority and backlog lane as fields on one private GitHub Projects board per
project, its version as a milestone and its dependencies as GitHub issue dependencies (ADR 0037). That needs the
`project` scope on the GitHub CLI's token, granted once on the Mac:

```sh
gh auth refresh -s project
```

Until then boros keeps working on its old labels for projects not migrated yet and sends one notification asking
for the scope. Once the scope is there, the first time boros lists a project's cards it moves them to the board,
milestones and dependencies, deletes its `status:*`, `type:*`, `risk:*`, `version:*`, `backlog:*` and
`priority:critical` labels, and adds one entry to the project's digest.

A closed issue's closing reason wins over its board status: when boros lists the cards and finds a closed issue whose
board still says `ready`, `in_progress` or another status, it sets the board to `done` (closed as completed) or
`cancelled` (closed as not planned) (FIX-131).

The heart and the operator share that token, so they share its GitHub rate limits: 5,000 GraphQL points an hour and
a secondary limit on bursts of calls. Scripts and agents that loop over `gh` on the same account (reading many
issues, editing many board fields) can push the heart past the secondary limit; the card reconcile then fails every
minute with "API rate limit already exceeded" until GitHub lets the account through again, and the heart works from
its last cached cards meanwhile (seen on 2026-12-10). Space bulk `gh` work out, check `gh api rate_limit` first, and
prefer the heart's CLI (`boros status`, `boros bite`, `boros retry`) over raw `gh` calls when the heart is running.

### An issue that is not a valid card

An open issue with a `boros-card` block or a spec line that does not become a card (a missing version, a type or risk
outside its allowed values, a runnable card with no write scope, a block that is not valid YAML) is not ignored
silently: boros comments once on the issue, naming each failing field and its allowed values, and sends one
`heart.problem`. It says nothing more for the same problems, across restarts. Edit the issue: once it is valid the
card is listed; a different problem is said again.

### What reading the cards costs

Every minute (`github.reconcileSeconds`), and right after boros changes a card, the heart asks GitHub whether a
project's cards changed:

- one GraphQL query of 1 point (each repository's issue count);
- REST requests, which spend no GraphQL points: a conditional one per repository, and the board's items, one per 100
  items (from the 5,000 `core` requests an hour).

Only when something changed does it read the issues updated since the last listing and the issues of the board items
that changed. Once an hour, after a restart, and when an issue was deleted or transferred, it reads every issue again:
4 points per 50 issues. The hourly read covers a change GitHub reports through none of the above.

Expected GraphQL points an hour for one project with one repository and 600 issues:

| Board | Checks | Listings | Full read | Total |
| --- | --- | --- | --- | --- |
| Idle | 60 × 1 | none | 48 | about 110 |
| Busy: 500 reconciles with a few changed cards each | 500 × 1 | 500 × 2 to 5 | 48 | about 1,500 to 3,000 |

These are estimates from GitHub's cost rules. The heart log has the real figures, one line per check and per listing:

```text
GitHub card check of boros: 1 GraphQL point (unchanged)
GitHub card listing of boros: 2 GraphQL points (3 changed issues)
```

If GitHub's REST API refuses the board's items (the heart logs `GitHub REST refuses the items of board …`), they are
read through GraphQL, which adds 1 point per 100 items to every check and listing: about 420 points an hour for an
idle board of 600 items.

## The checkouts the heads read

A head runs in the project's own checkout (read-only), so before every head turn the heart brings that checkout to
origin's default branch: it fetches and runs `git merge --ff-only`. A project's head does this for its project's
repositories, the global head for every project's.

The heart moves the checkout instead of giving the head a worktree of its own at `origin/<default>`: the head keeps the
paths it already knows and sees the user's local files, and there is no second copy per repository to create, refresh
and clean up. The price is that a checkout the heart may not move stays behind, which the head is then told.

The heart only moves a checkout that is on the default branch and clean (no changed or untracked files). It never
switches branches, never overwrites a file (ignored files included) and never runs the repository's git hooks. A
checkout it cannot move is left as it is, and the head's facts say why and how far behind origin it is. The head is
told once per chat, and again only when the reason changes or the checkout gets stuck again after having been current.
A fetch that fails or takes more than 30 seconds is told the same way, and the turn goes on; offline, nothing is
fetched.

## Releases and rollback

The heart runs the newest `vX.Y.Z` tag from its own checkout, `~/.boros/release` (`release/` in the state folder).
`~/Dev/boros` stays on `main` for development, and merging into `main` does not restart the heart (ADR 0042).

`boros upgrade` moves the heart to the newest release by hand (never one that was refused or rolled back) and leaves
`~/Dev/boros` as it is; `boros status` prints the release line.

**What the heart runs.** `boros status` asks the running heart (`GET /api/health`) which build it booted on and
from which checkout: a release tag from the release checkout, or `main at <commit>` from the development checkout,
with the newest release and any refused one. When the heart does not answer, the line says it is a guess made from
the checkouts.

**A release** is cut by boros itself, once a day and at once (a patch release) when a rescue merges, or a `FIX` card or
a `priority:critical` card of any type merges into boros:

1. It starts only from a `main` commit whose checks are all green.
2. It needs a `feat`, `fix` or `perf` commit (breaking or not) since the last tag; the version is
   **MAJOR.STABLE.DAILY** (below).
3. A `chore(release)` pull request updates `CHANGELOG.md` (Keep a Changelog) and merges after green CI. It runs
   `pnpm changelog release <x.y.z>`, which turns the fragments in `brain/changelog.d/` into the brain's version
   section of `brain/CHANGELOG.md` and removes them.
4. boros tags it and publishes a GitHub release, whose notes include the `brain/CHANGELOG.md` section.
5. The heart moves `~/.boros/release` to the tag and restarts. A release that changes only the heart restarts at once:
   agent sessions keep running in the session supervisor and the new heart attaches to them (ADR 0058). A release
   that replaces the supervisor first drains, the **drain before a supervisor update**: no new card starts, and cards
   still running after `scheduler.updateDrainMinutes` (default 10) are checkpointed and resume in their own runtime
   session after the restart (ADR 0038).

**The move from main to the release checkout.** With the first release, a heart on main prepares
`~/.boros/release` while it keeps running, points its launchd agent there and has launchd reload it, so it is down only
as long as an ordinary self-update restart. Running agent sessions keep running in the session supervisor and the new
heart attaches to them; they are restarted (after the usual drain) only when it cannot speak the running supervisor's
protocol, and the notification says why. Every step is logged with its time in `logs/release-move.log` in the state
folder: preparation, the plist switch, `bootout`, each `bootstrap` try, the first boot and the heart serving again. A
long gap shows there. The reload retries `bootstrap` until the agent is loaded (a macOS notification after 5
failures), and the old heart exits by itself only if the reload has not stopped it after a minute.

**Release numbers: MAJOR.STABLE.DAILY (ADR 0061).**

- **DAILY:** every daily or patch release bumps the third number, whatever its commits contain (`v0.3.2` → `v0.3.3`).
  Daily releases are GitHub pre-releases. The first release ever is `v0.1.0`. `GET /api/health` reports the running
  release's tag (without `v`), or `<latest tag>-dev+<short sha>` when the heart runs from `main`; every
  `package.json` says `0.0.0`.
- **STABLE:** a daily the heart ran for `release.stableAfterHours` (default 96) without a strike is promoted: boros
  tags the same commit with the next stable version (`v0.3.5` → `v0.4.0`), publishes a GitHub release marked stable
  (the latest) whose notes collect the entries of every daily since the previous stable, and records it in the
  boros digest. A strike is any of: the release was rolled back, a rescue merged, a boot of it did not become healthy,
  or `main` was red. Undo it from the digest (`boros digest boros undo <item>`) while no newer release exists: the tag
  and its GitHub release are deleted and that daily is not promoted again. The next daily continues from the stable
  one (`v0.4.1`), and its pull request adds the stable section to `CHANGELOG.md`.
- **MAJOR:** only on your command: `boros release major` on this Mac, or **Settings → Releases → Release major**
  (Face ID). boros releases `vN+1.0.0` once `main` is green, even with no new commit, and records it in the digest.
  Breaking commits (`feat!`, `BREAKING CHANGE:`) never move it.

**Batched self-updates (FIX-75).** While the heart still follows `main`, merges into boros are collected for
`scheduler.updateBatchMinutes` (default 45) before the update applies, so merges every few minutes cost one restart
per window and eat keeps starting cards meanwhile. Once the window closes, a heart-only update restarts at once; only
one that replaces the supervisor drains (ADR 0058). The board and the head show `update batched: applies at HH:MM
(N merges)`. A `priority:critical` card of any type, a rescue, or a change to `apps/heart/src/update/**` or
`apps/heart/src/pipeline/recovery.ts` applies at the next safe point instead, also when the heart restarts before the
update applied (FIX-128). A heart running releases is not batched: a new tag (already a batch, or a patch release for a
`FIX` card, a critical card or a rescue) applies at the next safe point. During the drain before a supervisor update:

- the restart waits for running cards expected to end before the deadline (from their start and the p80 duration of
  the project's past runs of the same type and risk, falling back to the same type, the whole project, then 60
  minutes); the others are checkpointed at once;
- a card in review or merging is never checkpointed: the restart waits for it, even past the deadline;
- that wait holds new cards for at most `scheduler.updateDrainMinutes`: past the deadline Ready cards start again
  while the update stays pending (the same for a heart-only update, and while a rescue or an adoption runs). When what
  it waited for ends, the update applies as usual and its notification says how long it waited and for what. If other
  cards reached review meanwhile, new starts are held again for one more window (at least a minute);
- free slots take small Ready cards whose p80 fits before the deadline, never one whose write scope overlaps a running
  card's; each says `backfill: fits before the update at HH:MM` on its issue;
- after the restart, the checkpointed cards start again on the first tick, whether or not the project is eating.

`updateBatchMinutes: 0` applies the update at once.

**A rollback** returns to the previous tag by itself: a release that does not load is never started, and one that
does not become healthy after the restart is undone by the boot guard (ADR 0014). A release that fails to install,
load or build is tried again an hour later and blocked only after three failed tries (ADR 0059); one the boot guard
undid is not tried again. Blocked tags are listed in `~/.boros/release-blocked.json`. To correct a release that runs
but misbehaves, merge a `FIX` card or ship a rescue: it is released at once.

**Proving a new release** (ADR 0076): after a self-update the boot counts as healthy only once every project listed its
cards from GitHub, wrote and read back a harmless value (an outbox entry, removed in the same transaction) and the
heart ran one full tick, and no burst of identical `heart.problem` came in the first 5 minutes (5 of the same). A
probe that fails three times while the network is up, or a burst, checkpoints the running cards and restarts the heart;
the boot guard then rolls back exactly as for a release that did not stay up, and the rolled-back heart sends one
`heart.problem` naming the reason. During an outage the probe waits for the connection. `boros updated itself` comes
after those 5 minutes.

**GitHub contract suite:** `.github/workflows/github-contract.yml` runs `pnpm test:contract` daily (or by hand): the
same scenario on the GitHub fake the tests use and on GitHub, against the sandbox repository named by the
`BOROS_CONTRACT_REPO` variable, with the `BOROS_CONTRACT_TOKEN` secret (scopes `repo` and `project`). Without the
secret the run is skipped with a notice. When the fake and GitHub disagree it files one FIX card on boros's board (or
comments on the one still open) and fails.

- **Two consecutive failing dailies** (the failing release and the one before it were both rolled back) send the heart
  back to the newest stable release instead, and it takes no daily older than the failing one again.
- **Migrations are additive** (ADR 0061): they add tables, columns and indexes, so an older release runs on the newer
  database and a rollback just works. A migration that drops or renames a table or column fails CI
  (`apps/heart/src/db/additive.test.ts`) unless it is marked `breaking: { decision: "D-n" }` with your decision.
- **The schema floor:** before a breaking migration runs, the heart backs up `state.db` next to it
  (`state.before-NNNN.<time>.db`, the path in a notification and in the `schema.backup` kv key) and records the
  migration as the database's schema floor. A rollback never goes to a release that lacks that migration: it takes the
  newest older release that has it, and with none the heart stays on the failing release and sends a `heart.problem`
  (time sensitive). **To restore the backup:** stop the heart (`boros stop`), copy the backup over `state.db` in the
  state folder (remove `state.db-wal` and `state.db-shm` next to it), check out a release older than the breaking
  migration in `~/.boros/release` if needed, and start the heart again.

## Updating

- **boros itself:** releases reach the heart without you. By hand: `boros upgrade`. Best done when no card is running (`bask` first): cards that were running go
  back to Ready after the restart (see [crash and restart](#crash-and-restart)). The same happens after a crash or a
  reboot.
- **The prey:** `git pull` in `~/Dev/boros-prey` (or let boros change it through `boros-prey` cards, which
  always need your approval). `boros doctor` validates it.
- **A project's prey items:** `evolve` in the project chat. boros shows what changed in each adopted item and
  plans a card per update you accept.

## Crash and restart

The heart is meant to be safe to kill at any moment (`kill -9`, crash, reboot, power cut):

| Killed while | After the restart |
| --- | --- |
| a fang works | the fang keeps running in the session supervisor and finishes its turn (at most 30 minutes); then the card goes back to Ready and runs again, on its branch with the work it had, and on its pull request when it had one |
| a reviewer works | the card goes back to Ready and runs again, as above |
| a chat's head answers | the same head keeps answering in the session supervisor; an inspector call it made is answered by the new heart, and its answer reaches the chat and its actions run |
| a card waits for the runtime's quota | the same; if the quota is still used up, it pauses again |
| a card is held because boros is offline | it stays In progress and resumes in its own session once the internet answers |
| a card awaits your approval | it still waits, with the same pull request; no agent runs |
| an approved card merges | it merges without asking again |
| a card is blocked, even if its run has not let go of it yet | it stays blocked; an automatic retry still happens at the stored time |
| a rescue round works, or its review | the card runs again on its branch; its rescue round is spent, so it never gets another one (ADR 0053) |
| a `lick all` interview runs | the same chat and queue; an autonomous interview is told to continue |

Agent sessions run in the **session supervisor** (ADR 0058), not in the heart, which is why they outlive it. If the
supervisor itself dies (its log is `logs/supervisor.log`), the sessions it ran are **lost**: each one's chat says so, a
`heart.problem` notification tells you, a card whose fang was lost stops its run with that error (its work stays
on its branch), and the next session starts a new supervisor. A self-update that changes the supervisor's code
(`apps/supervisor`, the runtime adapters in `apps/heart/src/runtimes`) or the dependencies (`pnpm-lock.yaml`, a
`package.json`) replaces it by itself after the drain before a
supervisor update (see [releases](#releases-and-rollback)): its sessions end cleanly, never lost, and the next heart
starts the new supervisor. When the heart attaches, both agree on a protocol version: a heart one version ahead speaks
the older supervisor's, and a heart that cannot speak it refuses it with the reason in its log.

**The crash-only suite** (`pnpm test:crash`, part of `pnpm check` and a CI job on every pull request) proves this:
each test of `apps/heart/test/crash` runs a heart in a process of its own, on the fake agents and a local GitHub,
sends it SIGKILL in one of these states and starts another on the same folders.

### The rescue round

When the review still requests changes after `quality.maxReviewRounds` rounds, a stronger AI takes **one** third round
(ADR 0053): the `rescue` role of Settings > AI (by default Fable, then Opus), briefed with every review's findings. A
normal review follows. If it still requests changes the card is blocked for `review_exhausted` and the digest lists it
with the three rounds summed up; there is never a fourth round, also after a restart or a retry. Cards already blocked
for `review_exhausted` when this arrived are retried once automatically to get their rescue round. Reorder the rescue
row to change which AI goes first.

## Agent supervision

Every attempt of a fang, a reviewer (chew), the judge, a rescue or an interview runs under the **supervision**
(HEART-107, HEART-122, HEART-123). Its state shows as a dot and a label on each card of the board and in the card
modal's **Live state** (from `GET /api/projects/:slug/attempts`, refreshed every 15 seconds; hover for what it
means):

| State | Shown as | Meaning |
| --- | --- | --- |
| `working` | working | the agent produces events |
| `running-tool` | running a tool | a command or tool of the agent runs; its CPU and output are progress |
| `waiting-model` | thinking | the agent waits for its model's answer |
| `waiting-quota` | waiting for quota | the runtime waits for its quota window to reset |
| `waiting-network` | waiting for the network | the agent waits for the network (a state of the supervision core; no session reports it yet) |
| `waiting-user` | waiting for you / between turns | an interview or rescue waits for your answer; any other agent waits for boros's next turn |
| `stalled` | stalled | no progress for too long: the ladder steps in |

When a card has several sessions at once, the stalled one shows first, then one at work, then one that waits. The
waiting states never count toward a stall or the cap.

**Ladder.** A stalled agent is (a) interrupted and nudged in its own session, (b) if it stalls again, killed and its
session resumed in place with its history, (c) if it stalls once more, given up (escalated). A tool with no CPU and no
new output is killed with its processes and the agent goes on. An agent whose process exited is killed and resumed
at once. An attempt that reaches the cap is checkpointed (a fang's work is committed on its branch) and resumes with
a wrap-up brief; a second cap escalates. An escalated fang blocks its card as `stalled` or `attempt_cap`, with no
automatic retry; an escalated interview leaves its `lick all` slot, says why in its chat and is listed in the digest.
Each step is written to the `supervision_steps` table of `state.db` before it is taken, and each one is a system
line in the session's transcript.

**Settings** (`supervision` in **Settings**; `0` turns a limit off):

| Setting | Default | What it does |
| --- | --- | --- |
| `supervision.stallMinutes` | 20 | Minutes with no event from the agent before its attempt is stalled |
| `supervision.toolStallMinutes` | 15 | Minutes a running tool may show no CPU and no new output before it is killed |
| `supervision.attemptCapMinutes` | 240 | Active minutes (waits excluded) one attempt may take before it must wrap up |

Raise `stallMinutes` when a project's agents legitimately think long without events; raise `toolStallMinutes` for
long silent builds or tests. A card blocked as `stalled` or `attempt_cap` is usually too large: split it, or retry it
after raising the limit.

## Watchdog

A separate program, `apps/watchdog`, supervises the heart from outside it (ADR 0041). It imports no heart code and
uses only Node built-ins, `web-push` and the types of `@boros/shared` (a test fails on any other import).

**Install.** `boros install` on macOS (or `boros watchdog install` later) bundles it into one self-contained file,
checks that the file runs on its own, and installs it with its config in `<data folder>/watchdog/`
(`watchdog.cjs`, `config.json`). The launchd agent `dev.boros.watchdog` (RunAtLoad, KeepAlive) runs that copy with
the node binary of the install, so the watchdog keeps running when the boros checkout is broken or missing. It does
not follow releases: reinstall it to update it. The config holds the heart's port at install time; run
`boros watchdog install` again after changing `web.port`. Like the heart, the copy lives on the data folder's
volume: while that volume is not mounted, launchd retries the agent until it is.

**Health poll.** Every 30 seconds it reads `GET /api/health` with the CLI token. The heart is unhealthy when the
endpoint does not answer within 10 seconds, or reports no completed tick for 5 minutes. It is left alone while it
drains for an update, while its boot step waits for an unmounted volume (the wait-status file of HEART-73), and for
up to a minute while it refuses connections (it may be restarting by itself).

**Restart ladder.** For an unhealthy heart, mildest first:

1. Graceful restart: `launchctl kill SIGTERM` (the heart checkpoints and exits; launchd starts it again) and
   `launchctl kickstart gui/<uid>/dev.boros.heart` (starts it when it is not running).
2. Still unhealthy 2 minutes later: forced restart, `launchctl kickstart -k`.
3. Still unhealthy 2 minutes after that: it says it gives up, and starts again from step 1 after 30 minutes.

Each step, and the heart becoming healthy again, is written to `~/Library/Logs/boros/watchdog.log` and notified:
Web Push to the heart's devices, signed with the heart's VAPID keys, and a macOS notification. The heart writes its
push subscriptions to `push-subscriptions.json` next to `vapid.json` whenever they change. A failed push is logged
and never stops the ladder.

**Crash count.** A heart process the watchdog did not restart whose previous exit was an error (launchd's last exit
code or terminating signal) counts as a crash.

**Commands.** `boros watchdog status` reads `<data folder>/watchdog/status.json`, so it works while the heart is
down. `boros watchdog restart` leaves a request the watchdog takes within 5 seconds: a graceful restart, followed by
the forced one if the heart is still unhealthy 2 minutes later. To stop the watchdog:
`launchctl bootout gui/$(id -u)/dev.boros.watchdog`.

## Losing the internet

boros pauses cleanly when the Mac loses its connection, and resumes by itself (FIX-77). A failed call to GitHub or a
runtime that looks like a lost connection (`ENOTFOUND`, `ECONNRESET`, `fetch failed`, "Connection error"…) makes the
heart probe the internet (`HEAD https://api.github.com`); only when that fails too is boros **offline**:

- running cards are **held**, never blocked: a fang waits in its turn with its session open, or its run stops with
  its worktree and session kept; the card stays In progress;
- nothing new starts (the scheduler, `bite`, automatic retries, lessons, interviews and self-updates wait);
- GitHub card writes (status, edits, comments) go to an ordered outbox in the state database; the card cache takes
  them at once and reconciles with GitHub stop until they are applied;
- one `machine.problem` notification says `boros is offline since HH:MM`; failed reconciles notify nothing more;
- the board, `boros status` and the head's facts show `Offline since HH:MM`.

The heart probes every 30 seconds. When the internet answers, it applies the queued writes in order, sends one
`boros is back online` notification saying how long the outage lasted, and resumes each held card in its own session
(on its branch, in its worktree). The offline state, the held cards and the outbox are kept in the state database: a
restart during the outage keeps the held cards In progress (never back to Ready) and resumes them once online. Quota
windows are not touched by an outage.

A write GitHub refuses is never lost silently (FIX-224). A refusal that passes (a rate limit, 429, a timeout) is the
same kind of outage as a server error: the write stays in the outbox, in order, and is sent again after the cause
clears or after a restart. A refusal that would never succeed (404, 422…) is reported once, with the write's kind,
card and content, and dropped. Repeats of one `heart.problem` cause collapse into one notification per hour; the next
one says how many times it happened since. The collapsed repeats still count for the burst rollback above (ADR 0076).

A network error while the probe answers is a blip: it is handled as before (a `machine.problem` at most once per hour).

A remote that never answers cannot stop the heart either (FIX-223): every git command that talks to a remote (`fetch`,
`push`, `pull`, `ls-remote`, `remote update`…) runs with a timeout, 10 minutes for one that moves commits and 1 minute
for one that only asks what the remote holds, unless its caller sets a shorter one. Past it, git is killed with every
process it started (ssh included, so nothing is left holding its output), the command counts as failed and the caller
goes on.

## State replica and snapshots

The state database (`state.db`) is copied continuously to another disk (ADR 0047), by the heart itself:

- **Replica**: a few seconds (`state.replicaSeconds`, default 5) after any change, the heart writes a whole,
  consistent copy to `state.replicaDir` (default `~/Library/Application Support/boros/replica`, on the Mac's internal
  disk while the state lives on the borosEnv volume), and once more at a clean stop. `replica.json` there records when.
- **Restore**: when the heart starts and `state.db` is missing, it copies the replica back before opening the
  database (or the newest snapshot, when the replica is unusable) and logs it. Leftover `state.db-wal`/`-shm` files are
  moved aside as `*.orphan-<time>`, never applied. To start over with an empty database on purpose, stop the heart
  and remove the replica folder too.
- **Snapshots**: once a day (at boot and when the day changes) a `VACUUM INTO` copy is written to
  `snapshots/state-YYYY-MM-DD.db`; snapshots older than `state.snapshotDays` (default 7) are deleted. To go back to
  one, stop the heart, move `state.db` (and its `-wal`/`-shm`) away, copy the snapshot over the replica's
  `state.db`, and start the heart.

`boros doctor` shows the replica's lag (how much newer the database is than its last copy), warns when it is over a
minute or three intervals, when the replica is on the same disk as the state folder, and when no snapshot is fresh.
`BOROS_REPLICA_DIR` overrides the folder (tests, unusual setups).

## Settings

Every value is in **Settings** in the app. Only the values you change are stored, in `boros-settings/settings.yaml`,
committed automatically a few minutes after the last change. To go back to a default, use **Reset** next to the
value. The change log is at the bottom of the page and in `changelog.jsonl`.

A change made in **Settings** applies at once. A hand edit of `boros-settings/settings.yaml` is read only when the
heart starts: restart the heart (or let the next self-update do it) for it to apply.

`scheduler.maxAgents` caps the cards that eat starts; `boros bite <project> <card>` starts a card beside that cap
(never past a reserved or overlapping write scope, which it reports instead). Each fang runs its own checks, so on an
8 GB machine every card above the cap costs about a gigabyte of memory and fills swap quickly: bite a few cards past
the cap only to push a priority through, and watch `sysctl vm.swapusage`.

An eating project promotes backlog cards by itself (ADR 0073): a backlog card a Ready card depends on, and the next
milestone's near-term backlog once the lowest milestone with open work has fewer open cards than
`scheduler.wavePromoteAt` (default 3; 0 never promotes a wave). Each promotion comments on the issue why and is in the
digest's undo log. To hold a card back from its wave, move it to the `long-term` lane or a later milestone.

**AI** has two tabs. **Tools** lists each runtime (enabled, installed, logged in, isolated, the models it offers) and
the AIs of the catalogue with their health and quota; **Add AI** offers installed subscription or local runtimes only,
and removing an AI names the cells that use it. **Routing** is the role × risk matrix: tap a cell to edit its chain; a
cell says whether it is set here or inherited from the row default, and shows every rule that passed over its first
choice (resting, not installed, not isolated, a missing capability, a runtime that is off, the author's family).
Saving asks for Face ID and warns when a role is left with no usable AI. **Who takes this?** shows each role's chain
for a card (`project/CARD-1`) or a risk. Settings files of the AI list or the older roles matrix still load: they are
converted to the matrix with the same picks.

### Cards that share files

Two Ready cards whose write scopes overlap may run at once: the later one to merge resolves the conflict in its
conflict remedy, where a conflicted lockfile (`pnpm-lock.yaml`, `package-lock.json`, `yarn.lock`) is regenerated by the
package manager before the fang sees what is left. A card that changed files outside its own write scope that only a
running card's scope holds is not stopped `out_of_scope`: it waits, its slot free, until that card ends, then its scope
is widened with them and it goes on (FIX-222). It never reaches the digest for that, and of two cards that changed
each other's files only one waits.

- `scheduler.sharedFileConcurrency` (default 2): how many cards may write the same file at once; 1 makes every
  overlap wait, as before.
- `scheduler.mergeablePaths`: globs whose overlaps never block, besides lockfiles and changelogs (`CHANGELOG.md`,
  `changelog.d/`, `.changeset/`).
- `scheduler.exclusivePaths`: globs two cards never write at once, besides existing migrations (`migrations/`,
  `migrations.*`). Adding a numbered migration never waits (ADR 0057): a scope naming a file that does not exist yet
  (`db/migrations/0020-what.ts`, or `db/migrations/*-what.ts` for whichever number is free) and the registry next to
  the folder (`db/migrations.ts`) are shared by any number of cards. When a card merges, the heart renumbers its new
  migrations after the highest on the default branch (in merge order, their `version` and every reference with
  them) and merges the registry keeping both sides' lines; a scope over the whole migrations folder, or one that
  names an existing migration, still waits. Two folder scopes overlap on an exclusive path when the repository tracks a matching file under
  the shared folder (read with `git ls-files`, every 5 minutes and after each merge; if it cannot be read, every
  folder overlap waits). Two cards whose plans name the same code symbol in backticks, and refactor cards, also wait.
- `scheduler.maxConflictShare` (default 0.3): when more than this share of the project's last 20 merges needed
  conflict rework, the shared-file limit drops by one; it goes back once the share falls under half of it. Each move
  is a note in the digest.

`rattle` lists each Ready card that waits for a file (`- waits: …`) with why and how many rounds it waited, and the
digest's "Did not run" says the same. A card that waited more than 2 rounds goes ahead of later cards that would take
the same file, and its whole write scope (except lockfiles, changelogs and `scheduler.mergeablePaths`) is reserved for
it until it starts: no later card takes any of those files, so cards that keep taking its other files cannot starve
it (FIX-99). The reservation holds only while the aged card could start once the files it waits for are free: it is
next for all its files and waits only for running cards. An aged card that waits behind another aged card's
reservation holds nothing, and smaller cards take its other files meanwhile (HEART-160); it reserves again once it is
next. The cards held back say so: `src/heart.ts is reserved for HEART-106 until FIX-23 ends`. Every path that
starts a card respects reservations: eat, Self-consumption, a resumed card, an urgent or critical fix, and
`bite <id>`, which answers with the reservation instead of starting the card. Cards that touch no reserved file keep
filling free slots, and two aged cards on the same files start in their priority order.

To see where the queue is stuck, `boros status <project>` (rattle), the project's status file (`cards.md`, under
`## Queue`) and the inspector's `inspect_scheduler` show the agent slots the project uses against
`scheduler.maxAgents` (and how many every project uses), then the files that hold the most Ready cards, up to five,
each with the cards waiting on it and the card holding it: a running card whose end frees it, or an aged card the file
is reserved for (`src/heart.ts: held by FIX-23; waiting: HEART-106, HEART-110`). The holders are the scheduler's own
planBatch decision over every Ready card it could pick, whether the project eats or not (HEART-161).

Write scopes follow the code (FIX-107). Before each tick plans, and again whenever a card starts (eat, `bite <id>`
on a project that is not eating, a resume after a restart, an express fix), a Ready card's plain paths (never globs, never other repositories' paths) are read against the project's default
branch, counting only merges since the card was planned or last refreshed:

- a file a merge split into modules, keeping the file, adds the modules; a file a merge renamed or split and deleted
  is replaced by where its content went (git's rename, or new files holding at least half of its lines);
- a changelog a release assembles from `changelog.d/` fragments (such as `brain/CHANGELOG.md`) is dropped;
- a file deleted with no successor is dropped; a path never on the default branch is a file the card creates and stays.

Each change is a comment on the card ("Write scope refreshed") and an `update_card` entry in the undo log. When a
deleted file's content went nowhere clearly, or the refresh would leave the card with no path, boros's judge decides
(replace, drop or keep the path; keep the old scope or block the card) and the card does not start until it has;
nothing is added to a scope without that decision. On the first boot with FIX-107, every backlog and Ready card of
each project is refreshed once (kv `scope-refresh.once:<project>`); a backlog card's unclear paths are dropped
instead of asked about, since it is planned again when promoted.

A Ready card's folder glob (`dir/**`) over a folder that other Ready or running cards write is narrowed by the same
refresh (HEART-160): to the folder's tracked files the card's text names, or else by the judge, and the card does not
start (so it reserves nothing) until the judge has decided. Folders of migrations, changelogs and lockfiles stay
whole; each folder glob is narrowed once, and a folder the judge keeps stays. Before a card starts, a folder glob
counts toward `scheduler.scopeCap` as the files it matches on the default branch, so a card whose folders hold more
files than the cap is split by a replan session first.

A refresh changes only the write scope of the card as boros knows it when it saves, never its status: a card that
was closed (done or cancelled) while the refresh read git or waited for the judge is left untouched, issue and board
alike, and a card whose scope was edited meanwhile is refreshed again at the next pass (FIX-131).

### Quota readings

boros never calls a model only to read quota. It reads the quota from the work agents already do: Claude's rate limit
events and its refusals, and Codex's rate limits. Each reading is stored as a fraction of the window (0..1), with its
time and its source.

- A window's reading expires at its reset time, or once it is older than the window. With no newer reading, the
  window shows "unknown since <time>" in the app, the digest and the head's status file. Eats then resume as after
  a reset, and Always Feasting does not run while the weekly window is unknown that way.
- `runtimes.<runtime>.plan`: your subscription plan, e.g. `max-20x`. Change it when you switch plans: boros
  clears that runtime's readings and notes "plan or limits changed" in every project's digest. boros does the same
  when the runtime's use drops without a reset, or when it accepts work while its window is stored as used up.

## Disk

boros keeps everything it creates in its own folders and cleans them deterministically (principle 9, HEART-42):

| Folder | Holds | Removed |
| --- | --- | --- |
| `~/.boros/worktrees/<project>/<card>` | a card's git worktree | when the card is merged or cancelled (a cancelled card's work stays on its branch) |
| `~/.boros/stores/<project>/<tool>` | the project's package stores (pnpm, npm, yarn) | only over the disk budget, never while a card of the project runs |
| `~/.boros/tmp/<session-id>` | each session's own temporary folder: `TMPDIR`, `TMP`, `TEMP` and `CLAUDE_CODE_TMPDIR` point there | when the session ends, and at the next sweep after a crash or restart |
| `/tmp/claude-<uid>` (agent temp root) | the agent runtime's per-working-directory folders and agents' `mktemp` leftovers | a card's folder when the card ends; `mktemp` leftovers untouched for a day |
| `~/.boros/transcripts` | session transcripts (and their stored messages) | after `transcripts.retentionDays`, by the janitor |
| `~/.boros/logs` | logs boros writes itself (isolation tests) | rotated over `disk.logMaxMb` into `<name>.1` (one previous copy) |
| `~/Library/Logs/boros` | the heart's own `heart.log` and `heart.err.log` (launchd's output, outside the data folder and its volume) | rotated over `disk.logMaxMb` into `<name>.1` (one previous copy) |

**The janitor** sweeps these folders when the heart starts and every hour. It never touches anything outside
`~/.boros`, the heart's logs folder and the agent temp root, and never what a running session or card uses. It then measures boros's
footprint; over **`disk.budgetGb`** (default 10 GB) it deletes the oldest removable items first (`mktemp`
leftovers older than an hour, transcripts of ended sessions, rotated logs, package stores of projects with no running
card) until boros is under the budget, and sends one `disk.cleaned` notification listing what it removed.

**How worktrees and stores are measured.** pnpm does not copy packages into a worktree's `node_modules`: on APFS it
clones them from the project's store, elsewhere it hard-links them. Neither takes new space, but a clone has its own
inode and reports its full size (also to `du`). So the stores are measured first, and each file counts once:

- a hard link counts once, wherever it is first met (the store, for a package file);
- in any `node_modules` folder, a file with the same size and modification time (to the nanosecond) as a store file is
  a clone and adds nothing;
- everything else counts where it is: the worktree's own files, files written or changed in `node_modules` after the
  install, and packages whose store copy was pruned.

The match errs towards counting: a file dated before 2000 (package archives set such a date on every file) is never
taken for a clone, and clones of a pruned package count in each worktree. Deleting a store frees less than its size
while worktrees hold clones of it: they count in full from the next measurement.

`boros status` and each project's digest show the footprint by category (worktrees, stores, temp, transcripts, logs)
as of the last sweep, and the machine's free space. Under `scheduler.minFreeDiskGb` (default 5 GB) free, no new card
starts, the janitor sweeps at once, and a time-sensitive `disk.low` push is sent (at most once an hour; ADR 0029).
Other machine problems (the network, memory) stay `machine.problem`, which is `active`.

## Kill switch and circuit breakers

Two brakes on the orchestrator (HEART-36). Both are kept in the state database (`kv` keys `safety.kill` and
`safety.breaker.<project>`), survive a restart, and each engage, release, opening and closing is a note in the
project's digest. `GET /api/safety` returns the global and per-project kill switches and each project's breaker
(state, cause, opened at, half-open at).

**Kill switch** (the user's brake):

- `boros kill <project>` engages a project's kill switch: its running cards' agent turns are interrupted within one
  tick and each card goes back to Ready, its work committed on its branch and its worktree kept. No card of the
  project starts (tick, bite, retries, resumes), and the head's card actions in that project are refused with the
  reason in the chat.
- `boros kill` (no project) engages the global one: the same for every project, and every remote write is refused
  with `kill switch engaged`: no push, pull request, merge, comment, issue write, CI rerun or release reaches GitHub or
  a git remote. Board status moves still go through, so stopped cards show as Ready.
- `boros revive [project]` releases it: the next tick starts the stopped cards again on their existing branches (a
  project that was eating keeps eating).
- From the app: `POST /api/safety/kill` with `{ "project"?: "<slug>", "engaged": true | false, "reason"?: "…" }`.

**Circuit breakers** (boros's own brake, thresholds in `safety.breakers` of the settings):

- A project's breaker opens after 3 consecutive red CI runs on its cards, 2 consecutive cards blocked by exhausted
  review rounds, or 3 consecutive cards blocked for `ci_failed`, `review_exhausted` or `crash` (conflict, quota,
  `ci_cancelled`, infrastructure and `out_of_scope` stops never count). A merge ends every streak.
- Open: no new card of the project starts; running cards go on and may merge. A `breaker.opened` notification (level
  `active`) names the cause.
- After the cool-down (30 minutes) the breaker is half-open: exactly one card starts. Its merge closes the breaker;
  its failure opens it again with double the cool-down, up to 4 hours.
- `POST /api/safety/breakers/<project>/close` closes it by hand.
- An open or half-open breaker is also a signal of the [detector registry](architecture.md#detector-registry): the
  heart's log names it once when it opens and once when it closes.

## A red main

A red default branch stops the line (FIX-110). The heart reads CI on each repository's default branch every two
minutes, after each merge and whenever a card's CI fails. Where that branch is comes from `git ls-remote` inside the
tick: an origin that does not answer within 30 seconds makes that reading fail, and the tick goes on (FIX-223).

- A failure is first suspected: its failed jobs run again. If they pass, it was a flaky test: a non-critical
  `Flaky CI …` card is filed (Ready with the test files the log names, otherwise in the near-term backlog) and no
  incident opens.
- If they fail again (or no re-run shows up within 15 minutes), the incident opens: one time-sensitive `main.red`
  push, no new card starts on that repository (automatic retries wait too), and a critical fix card is filed with the
  failing jobs' log (on its issue and in its fang's brief) and the commits since the last green main. It starts first,
  by an eat or a bite, beside the slots and past any reservation or shared-file limit.
- A card whose CI fails while main is red is not blocked and is charged no attempt: it waits, then CI runs again on its
  branch rebased on the fixed main.
- If the fix card ends blocked or cancelled, boros reverts the culprit merge (the first commit since the last green
  main whose CI failed) in a pull request `fix/<FIX>-revert-<sha>`. Once its CI passes it waits in the approvals
  panel as the fix card's high-risk merge (`card.high_risk_approval`): it merges only after the user reviews and
  approves it (Face ID), and stays open if main turns green first.
- When main is green again the incident closes: cards blocked during it for `ci_failed` or `conflict` are retried at
  once without spending an attempt, a fix card that had not finished is cancelled, and the digest notes the incident.
- The incident is kept in the state database (`kv` keys `main-health:<project>/<repo>`): it survives a restart.

The scheduler also never lets a reservation (FIX-99) stall the line: one held more than an hour is released, and a
reservation that waits on a card which itself waits on the card held back (a cycle) is broken; both are logged.

## CI runners

CI runs on GitHub-hosted runners (`ubuntu-latest`), never on the machine that runs the heart: agent sessions and CI
jobs competing for the same CPU and memory starved the scheduler (2026-12-10: load above 90 with six self-hosted
runners, no card could start). macOS-only tools (launchctl, hdiutil, diskutil, Keychain) are stubbed in the tests, as
they were before the self-hosted period (2026-12-08 to 2026-12-10).

Each check is its own job, in parallel (ADR 0064): `lint + typecheck`, `unit (shared, ui, supervisor, watchdog)`,
`unit (heart)`, `heart.test.ts (1/2)` and `(2/2)`, `e2e` and `crash`. The `CI passed` job needs all of them and is the
one check branch protection requires (Settings → Branches → `main` → required status checks: `CI passed` only).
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

## CI that did not run

boros tells CI that did not run apart from CI that failed (FIX-97), from GitHub Actions' own records of the jobs. A
job that ran no step (GitHub billing or the Actions spending limit, no runner for its `runs-on` label, an outage) is
an **infrastructure** failure: no card is blocked for it. The first one opens a CI incident for the project with one
`machine.problem` notification naming the cause and what to do; the card waits with its pull request and frees its
agent slot. When the same infrastructure failure or the same failing test hits 2 or more cards within 30 minutes,
the incident is **systemic**: merges and retries that only re-run CI pause, while other cards keep coding up to their
pull request. A red default branch is handled as [a red main](#a-red-main) above.

Nothing needs a command to recover. Every 5 minutes the heart looks at the default branch and, while an
infrastructure incident is open, asks a waiting pull request's CI to run again. As soon as jobs start, the incident
closes, every waiting pull request runs CI again and cards blocked because CI never ran retry by themselves. A
failing-test incident with no new occurrence for 30 minutes closes by itself. The incident is kept in the state
database (`kv` key `ci.incident.<project>`): it survives a restart.

## Flaky tests in quarantine

Every CI run of a card's pull request the heart reads is kept in the state database (`ci_runs`), with the tests the
failed jobs name (from GitHub's annotations, or from the job's log): also a run the card then waits on or runs again
(FIX-139). A test that failed and then passed on the same commit is flaky, on evidence only, and is **quarantined**:

- It stays in quarantine for `quality.flakyQuarantineDays` (default 14; 0 turns quarantine off), kept in the
  `ci_quarantine` table.
- It gets one owner FIX card, `Flaky test: <test>`, filed as a follow-up of the card that saw it and deduplicated
  against the open cards: the owner makes the test deterministic, never by skipping or weakening it. A test whose name
  carries no file (jest, go, cargo) is quarantined without an owner.
- A CI failure whose failed tests are all quarantined runs the failed jobs once more on the same commit. A green re-run
  counts as green; a second failure of only those tests does not block the card (it merges) and is appended to the
  owner card with the count of flaky failures so far.
- A failure that includes any test outside quarantine is handled as before: the fang fixes it, and the card is
  blocked for `ci_failed` after the failed attempts.
- When the expiry passes the test leaves quarantine and counts again. Its next flaky failure quarantines it again,
  with the same owner card, which hears that it is back with the counts (flaky failures, times quarantined).
- The digest lists each quarantined test as a note (owner, expiry, flaky failures) until it leaves quarantine.

### Self-hosted runner for a project (optional)

Projects run CI on GitHub-hosted runners (`runs-on: ubuntu-latest`), and that stays the default, as for boros's own
repository ([CI runners](#ci-runners)). When hosted minutes are not available to a project (billing, spending limit) a
self-hosted runner on the Mac keeps its CI going:

1. In the repository on GitHub: **Settings → Actions → Runners → New self-hosted runner**, choose macOS and follow the
   download and `./config.sh --url https://github.com/<owner>/<repo> --token <token>` steps it shows, in a folder
   outside `~/Dev` (for example `~/Library/Application Support/actions-runner`).
2. Run it as a service so it survives a restart: `./svc.sh install && ./svc.sh start`.
3. Point the workflow's jobs at it in a pull request: `runs-on: [self-hosted, macOS]` instead of `ubuntu-latest`.
   Revert that line to go back to hosted runners.

A self-hosted runner runs the repository's workflow code on the Mac with your user's rights: use it only for private
repositories you own. If it goes offline, jobs wait for a runner and boros reports a `no runner` incident.

## Troubleshooting

| Symptom | Check |
| --- | --- |
| The app does not open on the phone | Tailscale is on in both devices; `tailscale serve status` on the Mac; the Mac is awake |
| "Usage unknown" | Usage appears after the first answer of a Claude session in the current window |
| A runtime never executes cards | `boros doctor --isolation`: a runtime that failed the test only plans and reviews |
| Cards stay in Ready | **Feast**: the project may be paused, at 90% of the window, or limited by CPU or memory |
| No push on iPhone | boros must be opened from the Home Screen icon; then Inbox → Enable push on this device |
| A "CI did not run" notification | Do what it says (billing, runner); boros re-runs CI and continues by itself when jobs start again ([CI incidents](#ci-incidents-and-runners)) |
| GitHub errors | `gh auth status`; the token needs the `project` scope (`gh auth refresh -s project`) |
| Cloning a private repository fails (new project, strike) | `gh auth setup-git` (done by `boros install`) |
| The disk fills up | `boros status` shows boros's footprint by category; lower `disk.budgetGb` or `transcripts.retentionDays` |
| A notification says boros is waiting for its volume; `boros status` says so too | Mount the volume it names (the `dev.boros.volume` agent retries by itself): the heart starts within 10 seconds |
| The heart does not start, a notification says boros heart is stopped | The state volume is missing or not the right one: `boros doctor`, then mount it or run `boros install` |
| Anything else | `~/Library/Logs/boros/heart.err.log` and `heart.log` |
| The heart or `boros` stops with `invalid boros config …` | Fix the file it names (`~/.config/boros/config.yaml`) or delete it and run `boros install` |

## Development

```sh
pnpm install
pnpm check                      # lint, typecheck, tests
pnpm test:crash                 # only the crash-only suite (see crash and restart)
pnpm dev                        # heart (reload) + UI dev server on http://localhost:5173
```

For a local demo without GitHub and without passkeys:

```sh
BOROS_HOME=/tmp/boros-demo BOROS_SETTINGS_DIR=/tmp/boros-demo-settings BOROS_AUTH=off \
  pnpm --filter @boros/heart exec tsx src/main.ts --demo
```

`--demo` uses the in-memory card store. `BOROS_AUTH=off` must never be used outside your own machine.

## First run verification

These depend on your accounts and your Mac, so they could not be proven when boros was built. Check them once:

| # | What | How to check | If it fails |
| --- | --- | --- | --- |
| S1 | Claude usage (5-hour and weekly, with reset) is read from sessions | After one chat answer, the usage chip shows a percentage | Usage falls back to "unknown"; Feast stops planning ahead |
| S2 | The sandbox holds for each runtime | `boros doctor --isolation` passes | Fallback: a dedicated macOS user for agents |
| S3 | Sessions load the project's own `CLAUDE.md`, rules and skills, and heads get boros's control skills | In a project with a `.claude/skills` folder, ask the head "which skills and rules do you have?" | Inject the project's instruction files into the system prompt |
| S4 | Codex runs headless with your ChatGPT login and reports its limits | Enable Codex in Settings, then `boros doctor --isolation`; after a Codex session, its usage appears in the usage chip | Keep Codex disabled; Claude plays every role |
| S5 | Web Push reaches the iPhone through `tailscale serve` | Inbox → Enable push, then trigger any event | Use the Inbox only |

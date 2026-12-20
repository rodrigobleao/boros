# Watchdog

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
4. Still unhealthy 15 minutes after it gave up: the [repair agent](#repair-agent-the-last-rung), once per incident.

Each step, and the heart becoming healthy again, is written to `~/Library/Logs/boros/watchdog.log` and notified:
Web Push to the heart's devices, signed with the heart's VAPID keys, and a macOS notification. The heart writes its
push subscriptions to `push-subscriptions.json` next to `vapid.json` whenever they change. A failed push is logged
and never stops the ladder.

### Repair agent (the last rung)

An incident is one unhealthy stretch: it opens when the ladder leaves idle and closes when the heart is healthy
again (a restarted watchdog keeps it in `status.json`). When the heart is still unhealthy 15 minutes after the ladder
gave up, the watchdog writes the incident to `<data folder>/watchdog/incidents/<time>-heart-unhealthy.json` and starts
one repair agent for it: never a second one for the same incident, and never two at once. The incident file is
marked `repairing` while the agent works, and the heart leaves it alone until the agent's report replaces the mark.

- **Working copy.** A clone of the release checkout sharing its objects (`git clone --shared`, so its commits never
  land in the checkout's own `.git`), under `<data folder>/watchdog/repair/<time>/worktree`, its origin pointed at
  GitHub, on a fresh branch `fix/watchdog-repair-<time>` from `main` (fetched, or the checkout's `origin/main`).
- **Brief.** On the agent's standard input and in `$BOROS_REPAIR_BRIEF`: what it may do, the watchdog's status (its
  readings, ladder and steps), the incident, the version history (the versions the watchdog saw, blocked releases,
  release tags, main's last commits) and the last 200 lines of the heart's launchd logs and of the watchdog's log,
  with secrets masked (GitHub and model tokens, bearer headers, URL passwords, the CLI token, the VAPID key).
- **Command.** `repairCommand` in the watchdog's `config.json` (a list: program and arguments); without it, Claude
  Code headless (`claude -p --permission-mode bypassPermissions`). It runs in the working copy for at most 60
  minutes, then it is killed with everything it started.
- **Sandbox.** `sandbox-exec` with a profile that writes only to the working copy, the repair's temporary folder
  (`$TMPDIR`, `<data folder>/watchdog/repair/<time>/tmp`) and a configured incidents folder (`incidentsDir`); denies reading `~/.ssh`, `~/.config/gh`, `~/.netrc`,
  git's stored credentials, the CLI token, the VAPID keys and the push subscriptions; denies the keychain and the
  SSH agent. Seatbelt cannot filter what a process says to launchd, so the profile limits which code runs: no file
  in the writable folders can be executed or loaded as native code (a copy of `launchctl`, a program the agent
  built or downloaded), and `launchctl`, `security`, `osascript`, `open`, `shortcuts` and `automator` cannot run. The
  agent can signal and inspect only its own processes (never the heart or the watchdog), start no launchd job, and
  send no Apple Event or LaunchServices request, which would run something outside the sandbox. The cost: scripts
  in the working copy run only through their interpreter (`sh x.sh`, `node x.mjs`) and tools with native binaries
  installed there do not start, so the fix is tested by CI on its pull request. What is left is an interpreter
  already on the Mac that can call the system's libraries by itself (a foreign-function interface): it could still
  speak to launchd, with no more reach than restarting or unloading the heart's job, and no credentials. Its
  environment is a short allow-list (no `GH_TOKEN`,
  `GITHUB_TOKEN` or `SSH_AUTH_SOCK`): it has no GitHub credentials (ADR 0004). Claude Code keeps its own files in the
  temporary folder (`CLAUDE_CONFIG_DIR`), so it cannot read its keychain login: give it `ANTHROPIC_API_KEY` or
  `CLAUDE_CODE_OAUTH_TOKEN` (from `claude setup-token`) as a `KEY=value` line in
  `<data folder>/watchdog/repair-agent.env`; no other key of that file is read.
- **Operations.** The agent acts on the heart only through `$BOROS_WATCHDOG status|restart|rollback|restore
  <backup>|cleanup`: the command (kept outside the writable folders, so the agent cannot change it) leaves a request
  in its temporary folder, the watchdog runs it on its next poll (the
  same restart, rollback and restore as the `boros watchdog` commands; cleanup deletes the temporary folders of ended
  sessions) and prints the answer. Anything else is refused. The watchdog reads only regular files from the agent's
  folders (never through a link it left) and writes its answers as new files inside them.
- **When it ends.** Its report (`$BOROS_REPAIR_REPORT`, or its output when it wrote none), masked, is added to the
  incident file as `repair` (clearing `repairing`), so it reaches the FIX card the heart files for the incident: its
  ending, branch, commits, pull request, problem, report and patch go in the card's evidence comment. When it left
  commits on its branch, the watchdog copies the branch into a bare repository of its own (`push.git`, outside the
  agent's writable paths; the copy reads the agent's clone under `sandbox-exec`, without credentials, and the watchdog
  then replaces that repository's hooks and config with its own). From there, with hooks off, it pushes the branch with
  the user's own git credentials to the origin it read before the agent ran, and opens a pull request with
  `gh pr create`, never in the agent's clone: no hook, config or remote the agent wrote ever runs with credentials. It
  never merges it: boros reviews and merges it through the normal gate once the heart is healthy. A push that fails
  keeps the commits as a patch in the incident. The outcome is notified, and the working copy and the temporary folder
  are deleted. A watchdog restarted while its agent ran stops what is left of it and finishes it the same way.

**Crash count.** A heart process the watchdog did not restart whose previous exit was an error (launchd's last exit
code or terminating signal) counts as a crash.

**Crash-loop rollback.** 3 crashes within 10 minutes of a release deployed less than an hour ago (since the watchdog
first saw that version answer; a version already running when the watchdog had no record of it is never taken for
fresh) roll it back to the previous good tag through the release mechanism ([releases and
rollback](releases-and-rollback.md)): the watchdog writes `deploy.json` as a release that used up its boot attempts,
going back to the release it saw before (or else the newest older tag that is not blocked), adds the tag to
`release-blocked.json`, restarts the heart gracefully and notifies. The deploy guard does the rest at the next boot,
with its own rules (schema floor, two failing dailies), and the older heart tells the user why it was rolled back. For
10 minutes after, the restart ladder leaves the heart alone so no restart kills the guard while it installs the older
release. Nothing happens when the deploy guard already rolled the release back, the tag is already blocked, the heart
runs `main` rather than a release, or no older release is left: the log says why.

**Missing data volume.** When the data folder lives on a volume (`/Volumes/<name>`, see [state volume](state-volume.md))
that is no longer mounted, the watchdog notifies once, tries to mount it (the disk image `boros install` recorded as
`BOROS_VOLUME_IMAGE` in the `dev.boros.volume` agent, or else the volume by name with `diskutil mount`) at once and
every 5 minutes, and does nothing else until the volume is back: no health check, no restart or rollback, no
request taken and no status written, so it never creates a folder on the missing path. Its log says when the volume
is mounted again, and the ladder resumes. A watchdog that is not running when the volume goes (its copy lives on the
volume) leaves this to the volume agent and the heart's boot step.

**Disk floor.** At each health check the watchdog reads the free space of the data folder's disk. Under the hard
floor of 2 GB (below `scheduler.minFreeDiskGb`, where the heart already stops starting cards and its janitor
sweeps) it deletes the temporary folders (`<data folder>/tmp/<session-id>`) of sessions the heart's database records
as ended, and nothing else: a live session's folder, a folder the database does not know and anything that is not a
real folder stay, and with an unreadable database nothing is deleted. It notifies what it freed and cleans again at
most every 10 minutes while the disk stays under the floor; with nothing to free it says once that the disk is full.

**Corrupt state database.** When the health report says the heart cannot write its state database
(`database.writable: false`), the watchdog stops the heart and keeps it stopped (`launchctl bootout`, then it waits
until launchd no longer knows the job), and runs `PRAGMA integrity_check` on a copy of the stopped database with its
`-wal` and `-shm` (the files themselves stay as they are). When the check passes, it starts the heart again
(`launchctl bootstrap gui/<uid> ~/Library/LaunchAgents/dev.boros.heart.plist`) and notifies that the database was
not writable but intact. When it fails, it moves `state.db`, `state.db-wal` and `state.db-shm` aside as
`state.corrupt-<time>.db` (with the same suffixes), copies in the newest backup of `<data folder>/backups` that
passes the integrity check, starts the heart and notifies which backup it used. When no backup passes, it leaves the
database untouched, writes an incident file to `<data folder>/watchdog/incidents/`, starts the heart again and
notifies. It tries this again at most every 30 minutes.

**Incidents.** Every step the ladder takes for an unhealthy heart (a restart, a forced restart, giving up, a crash, an
automatic rollback) goes in the incident file of its episode, `<data
folder>/watchdog/incidents/episodes/<episode>.json`, rewritten at each step with when the episode began, the steps
taken, the last 40 lines of each heart log its plist names (tokens, secrets and e-mail addresses masked) and the
versions (the heart's, the one before it, the watchdog's Node). A step the user asked for (`boros watchdog restart`, a
rollback by hand) only joins an episode under way; the episode ends once the heart stayed healthy 30 minutes after its
last step. Once the heart ticks again it looks at the incidents folder and its episodes every minute: each episode or
incident is filed once through the incidents service (detector `watchdog`, critical), its issue becomes a critical FIX
card in boros's own project with the steps and log tail as a comment, and the file is removed. A file written again
for the same episode only raises the incident's count, so one incident never yields two issues; a file whose card
could not be filed stays for the next round, and a file that is no incident is kept as `<file>.invalid`. A file still
marked `repairing` waits for the repair agent's report; a mark older than 2 hours (a watchdog that never finished its
agent) is filed without it.

**Incidents folder.** `incidentsDir` in the watchdog's `config.json` (an absolute path; optional) moves the incident
files elsewhere. At start the watchdog creates that folder, moves into it what a previous run left in
`<data folder>/watchdog/incidents/` and replaces that folder with a link to it, so every writer (the ladder's episodes,
the database repair, the repair agent's report) and the heart's reader keep using `<data folder>/watchdog/incidents/`.
The repair agent's sandbox may also write to the folder's real path, and nothing in it may run. Without the setting
nothing changes. When the link cannot be made, the watchdog logs why and keeps the incidents in its own folder.

**Commands.** `boros watchdog status` reads `<data folder>/watchdog/status.json`, so it works while the heart is
down. `boros watchdog restart` leaves a request the watchdog takes within 5 seconds: a graceful restart, followed by
the forced one if the heart is still unhealthy 2 minutes later. `boros watchdog rollback` rolls the running release
back the same way at once, whatever its age and crash count, and prints where it goes back to or why it would not.
`boros watchdog backups` lists the backups in `<data folder>/backups` (daily and pre-update), newest first, with
their time and size. `boros watchdog restore <name>` restores one of them by hand: the watchdog checks the backup
with `PRAGMA integrity_check` (a missing or failing one is refused before anything stops), stops the heart, moves
`state.db` with its `-wal` and `-shm` aside as `state.replaced-<time>.db`, copies the backup in, starts the heart
again and notifies. The command waits up to 2 minutes and prints what the watchdog did or why it refused.
To stop the watchdog:
`launchctl bootout gui/$(id -u)/dev.boros.watchdog`. Without the watchdog, restart the heart yourself with
`launchctl kickstart -k gui/$(id -u)/dev.boros.heart` (`$(id -u)` is your `<uid>`).

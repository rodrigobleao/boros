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

Each step, and the heart becoming healthy again, is written to `~/Library/Logs/boros/watchdog.log` and notified:
Web Push to the heart's devices, signed with the heart's VAPID keys, and a macOS notification. The heart writes its
push subscriptions to `push-subscriptions.json` next to `vapid.json` whenever they change. A failed push is logged
and never stops the ladder.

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

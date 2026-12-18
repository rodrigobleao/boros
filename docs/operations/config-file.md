# Config file

`~/.config/boros/config.yaml` says where boros keeps its data and where your projects are:

```yaml
dataDir: /Volumes/Env/boros-home   # the data folder (state.db, backups, worktrees, transcripts); default ~/.boros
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
- **Database backups** live in `<dataDir>/backups`. The watchdog writes a consistent copy of `state.db` there once a
  day (SQLite's `VACUUM INTO`, safe while the heart writes) and keeps the last 7 daily copies; copies made before an
  update are kept 3 at a time. Files are named `state.<daily|pre-update>.<time>.db`; a failed daily backup is logged
  in the watchdog's log and tried again an hour later.
- **Logs** of the heart go to `~/Library/Logs/boros` (`heart.log`, `heart.err.log`), outside the data folder and its
  volume, so a refused boot is still logged.
- **Sandboxes** get the real path of every folder (a data or projects folder reached through a symbolic link is
  resolved), and no agent may read `state.db` (with `-wal` and `-shm`), its `backups` folder next to it, `vapid.json`,
  `cli-token`, `transcripts` and the logs at their configured locations.

**The CLI and the running heart.** A control command (`boros status`, `eat`, `say`, `release major`, …) reads the
CLI token from the data folder the installed heart uses (the `BOROS_HOME` of an older heart plist, else the config
file's, else `~/.boros`). With a `BOROS_HOME` that is missing or is another folder, it sends nothing and names the
heart's folder; `boros doctor` reports the same. A missing token names where its folder came from (the environment,
the plist, the config file or the default).

To move the data or projects folder, use [`boros move`](#moving-the-data-or-projects-folder).

## Card runs before the first fang turn

The heart gives each preparation step three minutes. This includes fetching origin, opening a worktree and
rebasing a conflict retry. A cancelled CI run can restart without a fang turn, so the same limit covers its
empty commit and push. Once a fang session exists, its chat names the current step. During intentional waits
for a self-update, an overlapping write scope or the local merge queue, the chat repeats the reason every
three minutes.

When a step times out, the heart blocks the card as `stalled`, names the step and schedules an automatic
retry under the usual [recovery policy](../adr/0040-blocked-card-recovery.md). It kills the Git or package
manager process group and leaves the worktree for the next run to recover. That run continues the pending
conflict or CI remedy and regenerates any lockfile interrupted before staging.

## Moving the data or projects folder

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

# Everyday commands

| Command | What it does |
| --- | --- |
| `boros install [--data-dir <dir>] [--dev-root <dir>] [--yes]` | First install (and reinstall): asks where data and projects live, writes the config file, state folder and its identity, `boros-settings`, boros project, launchd services, pairing code, doctor |
| `boros start` / `boros stop` | Start or stop the background service |
| `boros pair` | New pairing code for another device (valid 10 minutes) |
| `boros doctor` | Checks the state volume (mounted, writable, identity file, free space), git, GitHub CLI and its scopes, Tailscale, settings, Claude Code, Codex |
| `boros doctor --isolation` | Also proves each runtime's sandbox (spends a few tokens) |
| `boros upgrade` | Moves the heart to the newest [release](releases-and-rollback.md) and restarts it; the database migrates on start. With no release yet (or when the move fails): pull, install, build and restart, moving the locations an older install kept in the heart's plist to the config file |
| `boros move [--data-dir <dir>] [--dev-root <dir>]` | Moves the data and/or projects folder, with verification and rollback ([moving folders](config-file.md#moving-the-data-or-projects-folder)) |
| `boros kill [project]` / `boros revive [project]` | Engage or release the [kill switch](kill-switch-and-circuit-breakers.md), of a project or global |
| `boros breaker close <project>` | Close a project's [circuit breaker](kill-switch-and-circuit-breakers.md) by hand, recorded in its digest; its cards start again |
| `boros archive cat <session>` / `boros archive events <from> <to>` | Print an archived session's messages, or the archived system events between two dates (`YYYY-MM-DD` or ISO, both days included, one JSON line each), from the [archive](disk.md) |
| `boros watchdog status` / `restart` / `install` / `rollback` / `backups` / `restore <name>` | The [watchdog](watchdog.md)'s last health reading, last ladder steps and the heart's crash count; ask it to restart the heart; reinstall its copy and agent; roll the running release back by hand; list the state backups; restore one of them |

The commands that control the running heart (`boros status|eat|bite|bask|resume|say|reply|retry|model|decisions …`)
name a card by its id, `#12`, `repo#12` or its old `AREA-N` id. A bare `12` is `#12`: bash
reads an unquoted `#12` as a comment, so quote it there (`'#12'`). An unknown card, or a `#12` that two repositories
of the project have, is refused with the reason.

The service is `dev.boros.heart` (launchd). It listens on `127.0.0.1:7414`; `tailscale serve --bg 7414` publishes it
to your tailnet over HTTPS.

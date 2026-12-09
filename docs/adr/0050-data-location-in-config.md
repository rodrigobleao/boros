# 0050. Data location chosen at install, stored in a local config file

- Status: accepted
- Date: 2026-12-07

## Context

Requested on 2026-12-07, after boros was moved by hand to `/Volumes/borosEnv`: the data folder and the projects folder
were fixed at `~/.boros` and `~/Dev`, and moving them meant editing environment variables that a reinstall undid. The
work is split into HEART-70 (install and config file), HEART-73 (waiting for an unmounted volume) and HEART-74
(`boros move`).

## Decision

One config file, `~/.config/boros/config.yaml`, always on the Mac's local disk and validated with a schema, holds
`dataDir` and `devRoot`.

- **Precedence:** a `BOROS_*` environment variable, then the config file, then the defaults `~/.boros` and `~/Dev`.
- **Logs** stay fixed at `~/Library/Logs/boros`, so they exist while the volume is unmounted.
- **launchd:** the plist carries no `BOROS_*` variable; the heart reads the config file at start.
- **Install:** `boros install` asks once, with the effective paths as defaults, and accepts `--data-dir`,
  `--dev-root` and `--yes` (no questions).
- **Unmounted volume:** a boot step waits for the volume without creating folders, and reports the wait by macOS
  notification, by log and in `boros status` (HEART-73).
- **Move:** `boros move` relocates data and projects with verification and rollback (HEART-74).
- **Sandboxes** receive resolved paths, never the config file or a link.

## Rejected alternatives

- `~/Library/Application Support`: a space in the path breaks tools and scripts.
- Environment variables only: a reinstall rewrites the plist and undoes them.
- TOML: a new dependency; YAML is already parsed.
- A config file inside the data folder: unreadable while the volume is unmounted, when it is needed most.
- A `~/.boros` link to the volume: sandboxes resolve links, so policies would see other paths.

## Consequences

Moving boros is one command and survives reinstalls; a missing volume is a visible wait, not a failure. The cost is a
second place (the config file) to check when paths look wrong, and tests must point `BOROS_CONFIG` at a temporary
file to stay hermetic.

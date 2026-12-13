# State volume

The state folder (the data folder of the [config file](config-file.md), `~/.boros` by default) may live on its own volume, such as an APFS disk image on an
external disk (`/Volumes/<name>/…`). The heart then never starts without it:

- **Identity file.** `boros install` writes `<BOROS_HOME>/.boros-home.json` with a random id and pins the heart to
  it (`BOROS_HOME_ID` in its launchd plist). A state folder from before identity files gets one at its next boot.
- **Boot guard.** Before it writes anything, the heart checks that the state folder exists, that its volume is
  mounted (a stray folder left under `/Volumes` does not count), that it is writable and that its identity is the
  pinned one. Otherwise it logs the reason to its error log (`~/Library/Logs/boros-heart.err.log`; `boros doctor` prints the path), shows a macOS notification (once an hour for the same
  problem) and exits: it never creates empty state elsewhere.
- **Waiting for the volume.** The heart's launchd agent (`dev.boros.heart`, always kept alive) runs the boot step,
  `apps/heart/src/boot.ts`. When the data folder or the projects folder lies on a volume (`/Volumes/<name>`) that is
  not mounted, the boot step creates no folder and opens no database: it logs the wait to
  its log (`~/Library/Logs/boros-heart.log`), shows one macOS notification naming the missing volume, writes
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

`boros doctor` reports a missing, unmounted, read-only or foreign state volume, the identity file, the free
space left on the volume and the heart's log files (read from its launchd plist). To put the data folder on another volume, use `boros move --data-dir <dir>`; after changing
the volume itself, run `boros install` again.

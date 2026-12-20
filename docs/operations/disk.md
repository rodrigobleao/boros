# Disk

boros keeps everything it creates in its own folders and cleans them deterministically (principle 9, HEART-42):

| Folder | Holds | Removed |
| --- | --- | --- |
| `~/.boros/worktrees/<project>/<card>` | a card's git worktree | when the card is merged or cancelled (a cancelled card's work stays on its branch) |
| `~/.boros/stores/<project>/<tool>` | the project's package stores (pnpm, npm, yarn) | only over the disk budget, never while a card of the project runs |
| `~/.boros/tmp/<session-id>` | each session's own temporary folder: `TMPDIR`, `TMP`, `TEMP` and `CLAUDE_CODE_TMPDIR` point there | when the session ends, and at the next sweep after a crash or restart |
| `/tmp/claude-<uid>` (agent temp root) | the agent runtime's per-working-directory folders and agents' `mktemp` leftovers | a card's folder when the card ends; `mktemp` leftovers untouched for a day |
| `~/.boros/transcripts` | session transcripts (and their stored messages) | after `transcripts.retentionDays`, by the janitor, once appended to the archive |
| `~/.boros/archive` | the analysis archive: one `<YYYY-MM>.jsonl` per month of old sessions (row, messages, transcript) and old system events | never |
| `~/.boros/logs` | logs boros writes itself (isolation tests) | rotated over `disk.logMaxMb` into `<name>.1` (one previous copy) |
| `~/Library/Logs/boros` | the heart's own `heart.log` and `heart.err.log` (launchd's output, outside the data folder and its volume) | rotated over `disk.logMaxMb` into `<name>.1` (one previous copy) |

**The janitor** sweeps these folders when the heart starts and every hour. It never touches anything outside
`~/.boros`, the heart's logs folder and the agent temp root, and never what a running session or card uses. It then measures boros's
footprint; over **`disk.budgetGb`** (default 10 GB) it deletes the oldest removable items first (`mktemp`
leftovers older than an hour, transcripts of ended sessions, rotated logs, package stores of projects with no running
card) until boros is under the budget, and sends one `disk.cleaned` notification listing what it removed.

**A half-installed `node_modules`.** The heart's quick re-run of a card (lint and typecheck) reads TS2307 "Cannot find
module" for package specifiers (`vitest`) as a broken install, not a code failure: it is never sent to the fang as a
finding, a repair runs at most once per re-run, and the fang is warned to reinstall with
`CI=true npx -y pnpm@10.28.0 install --frozen-lockfile --force`. A relative import that is missing is still a code
failure.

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

**The archive** (HEART-162) keeps for analysis what the retention removes from the live tables and folders. Before the
hourly sweep deletes a session's messages and transcript past `transcripts.retentionDays`, or system events past
`disk.systemEventDays` (default 90, read at each sweep, so a change applies without a restart), it appends them to the
month's file in `~/.boros/archive` (a session by when it ended, an event by when it happened) and syncs it to disk.
When the append fails, nothing is deleted and one `heart.problem` says so (again only after an append has worked).
`archive.enabled: false` deletes as before. The janitor never deletes the archive and it counts outside
`disk.budgetGb`: remove old months by hand when you no longer need them. Read it with `boros archive cat <session>` and
`boros archive events <from> <to>`.

`boros status` and each project's digest show the footprint by category (worktrees, stores, temp, transcripts, logs),
the archive's size (outside the budget) as of the last sweep, and the machine's free space. Under `scheduler.minFreeDiskGb` (default 5 GB) free, no new card
starts, the janitor sweeps at once, and a time-sensitive `disk.low` push is sent (at most once an hour; ADR 0029).
Other machine problems (the network, memory) stay `machine.problem`, which is `active`.

Under a hard floor of 2 GB free, the [watchdog](watchdog.md) frees space itself, also while the heart is
down: it deletes only the temporary folders of sessions the heart's database records as ended, and notifies what it
freed.

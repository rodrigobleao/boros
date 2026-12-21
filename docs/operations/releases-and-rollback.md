# Releases and rollback

The heart runs the newest `vX.Y.Z` tag from its own checkout, `~/.boros/release` (`release/` in the state folder).
`~/Dev/boros` stays on `main` for development, and merging into `main` does not restart the heart (ADR 0042).

`boros upgrade` moves the heart to the newest release by hand (never one that was refused or rolled back) and leaves
`~/Dev/boros` as it is; `boros status` prints the release line. A head or the operator does the same with
`update_heart` (HEART-157): the self-updater looks for the newest release at once (fetching its tags), skips the batch
window and applies it on its usual path (proof in the staging checkout, then the restart), still waiting for work a
restart cannot cut. Its result says `restarting` and onto which release, `current` when the newest already runs,
`waiting`, or `failed` and why; after the restart the new heart tells the chat that asked which version it runs.

**What the heart runs.** `boros status` asks the running heart (`GET /api/health`) which build it booted on and
from which checkout: a release tag from the release checkout, or `main at <commit>` from the development checkout,
with the newest release and any refused one. When the heart does not answer, the line says it is a guess made from
the checkouts.

**A release** is cut by boros itself, once a day, and as a **patch release** when boros's `main` has a `fix` or `perf`
commit, or one touching `apps/heart/`, since the last tag, whether a card merged it or not (ADR 0078). The heart looks
at `main` after every card merge into boros and every few minutes. A due patch release waits
`release.patchBatchMinutes` (default 60) from the first such commit it saw, then goes out once for every merge in the
window; the board and `boros status` show `patch release batched: goes out at HH:MM (N merges)`. The batch state lives
in the database, so it survives a restart with its time. A release drops from the batch every commit its tagged commit
contains, as soon as it goes out (the status line then disappears, even if the heart restarted while it ran or someone
else merged the release pull request); a fix merged after that commit stays batched from the time the heart first saw
it. The time shown is never earlier than the last release: a fix a release left out whose
window already closed goes out right after it, and one whose window is still open keeps its time (boros#1350). A rescue, a
`priority:critical` card of any type, or a change to `apps/heart/src/update/**` or `apps/heart/src/pipeline/recovery.ts`
releases at once instead. Commits already released, or only `chore`/`docs` commits, make none due.

**Update now** (boros#1390): next to the `update batched` line, the board offers **Update now**; `boros release now`
on this Mac (`POST /api/cli/release/now`, the app's `POST /api/release/now`) does the same. It closes the batch window at
once, through the same path as when the window closes by itself: main's CI must still be green, the release pull request
still merges only after green CI, and the updater still applies the new tag at its safe drain. Once asked for, the button
reads `updating…` and is disabled until the release goes out; asking again (button, CLI or endpoint) opens no other
release and answers that the batch is already going out. The button names the batch it was shown (the commit of its
oldest merge, `release.batch` in the board's update): when that batch already went out or another replaced it by the
time the tap reaches the heart, it answers `This batch already went out or changed` and starts nothing, so a late tap
never closes the window of a newer batch (a merge joining the batch keeps it the same batch). `boros release now` names
no batch: it acts on what is batched when it runs. The request is for the commits batched when it was asked
for, and ends once they are released. Its release is cut from main as it is when the release pull request is prepared,
like every release, so a fix merged after the request but before that goes out with it; a fix that is not in the
released commit keeps its own batch window, also when someone else released the requested commits first (then boros
opens no release for the request). With no patch release waiting for its batch window, it answers
`Nothing is batched` and starts nothing: that includes a patch release due at once (a rescue, a critical card, a
change to the update or recovery code), which is no batch and already goes out by itself (ADR 0098).

Once the batch's time has passed (or Update now was asked for) and the release has not gone out, the line no longer
shows a past time: it says why it waits, `update batched (N merges): …` on the board and `patch release batched
(N merges): …` in `boros status boros` (the bare `boros status` prints only the release the heart runs):

- `waiting for main's CI to be green (next try at HH:MM)`: main's last commit was not green; boros looks again then.
- `waiting for a retry after a failed step (next try at HH:MM)`: a release step failed (its CI, its merge, a git or
  GitHub call); boros tries again then.
- `waiting for the release in progress`: a release pull request is open and boros waits for its CI and merge.
- `held by the kill switch`: the global kill switch is engaged, so no release reaches GitHub; `boros revive` releases it.
- `waiting for boros to be back online`: boros is offline; the release starts once it is back.
- `going out now`: nothing holds it; the next tick starts the release.

Every release:

1. It starts only from a `main` commit whose checks are all green.
2. It needs a `feat`, `fix` or `perf` commit (breaking or not), or a change to `apps/heart/`, since the last tag; the version is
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

**A release step that hangs (FIX-246).** Every git or GitHub call of a release, and its wait for the merge lock, has
a deadline: `release.stepTimeoutMinutes` (default 20). A step past it is abandoned: its calls stop (a merge-lock holder
lets the lock go, so cards merge again), a `heart.problem` names the step, and the release is tried again on the next
tick. A release pull request that merged meanwhile (its merge went through without an answer, or someone merged it) is
then tagged once, never twice. Until a release goes through again, the "boros's update is stuck" alert also names the
abandoned step, or a release step under way for a minute or more.

To restart the heart without the watchdog (it is not installed, or you want it now):
`launchctl kickstart -k gui/$(id -u)/dev.boros.heart`. Running cards resume after the restart (ADR 0031).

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
update applied (FIX-128). A heart running releases is not batched: a new tag (already a batch, or a patch release, itself
batched by `release.patchBatchMinutes` unless urgent) applies at the next safe point. During the drain before a supervisor update:

- no new card starts, small or not (no backfill, ADR 0115). While nothing a restart cannot checkpoint runs, no agent
  starts a new turn (the turn gate is closed) and the restart waits only for the agent turns under way, at most until
  the deadline, never for cards to end (HEART-118): running cards are checkpointed and resume their sessions after
  the restart. While a merge or a review round holds the restart (below), turns go on until the wait limit;
- a card merging, or in the middle of a review round, is never checkpointed: the restart waits for it, even past the
  deadline. A card in review that waits at the turn gate between rounds runs nothing, so it is checkpointed like any
  other and resumes after the restart (ADR 0084);
- a card paused for a quota reset (a fix turn, a review or its rescue round refused for quota) runs nothing either,
  also once woken while the turn gate is closed: it never holds the update nor, through it, new cards. It is
  checkpointed in the session that was paused (its rescue session for a rescue round), keeps its stored wake-up, and
  resumes from its checkpoint once the window resets (boros#1704, ADR 0115);
- that wait holds new cards for at most `scheduler.updateDrainMinutes`: past the deadline Ready cards start again
  while the update stays pending (the same for a heart-only update, and while a rescue or an adoption runs). When what
  it waited for ends, the update applies as usual and its notification says how long it waited and for what. If other
  cards reached review meanwhile, new starts are held again for one more window (at least a minute);
- that goes on at most `scheduler.updateMaxWaitMinutes` (default 60, FIX-256) from the moment the update was due: past
  it no new card and no new review round or fix turn starts until the update applies: the turn gate stays closed, so
  a card in review stops at it after its round, is checkpointed, and resumes after the restart. Cards entering
  review one after another can no longer keep boros on old code;
- the board says `boros is updating itself: new cards wait; cards still running at HH:MM are checkpointed`. Past the
  deadline it names what the update waits for and since when, and whether new cards start meanwhile (`update
  pending: since HH:MM it waits for boros/BOR-1; new cards start meanwhile`, or `boros is updating itself: new cards
  wait; since HH:MM it waits for boros/BOR-1, a merge` past the wait limit); `boros status` says the same. A time on
  another day shows its day (`Tue 22 Dec 09:05`);
- after the restart, the checkpointed cards start again on the first tick, whether or not the project is eating,
  except a card paused for quota: its stored wake-up holds it until the window resets, then it resumes ahead of new
  cards.

`updateBatchMinutes: 0` applies the update at once.

**A rollback** returns to the previous tag by itself: a release that does not load is never started, and one that
does not become healthy after the restart is undone by the boot guard (ADR 0014). A release that fails to install,
load or build is tried again an hour later and blocked only after three failed tries (ADR 0059); one the boot guard
undid is not tried again. Blocked tags are listed in `~/.boros/release-blocked.json`. A newer release is first
installed and load-checked in a staging checkout, `~/.boros/release-next` (HEART-159): one that fails to install or
load never touches `~/.boros/release`, the checkout the heart runs from. Only a proven release is checked out there,
its UI built and the heart restarted. A version boros refused or rolled back (kv `update.blocked`) is a state of the
update until a newer version runs: `boros status` says `Update blocked: <tag> was refused (<why>); boros keeps running
<tag> …`, and `/api/health` has it as `update.blocked` (name, commit, running, why, since). A heart that still runs
an older release than the newest tag (blocked or not) more than an hour after it appeared, with no drain under way,
opens one incident for that tag (`release-lag`) and alerts once, in Needs you. The incident gets its one issue on
boros's repository (HEART-158's incident issues), and that issue becomes the incident's FIX card: no second issue is
opened for the problem, and a FIX card a restart cut short is filed at the next check. The incident goes quiet once the
heart runs the tag or a newer one. To correct a release that runs
but misbehaves, ship a rescue or merge a `priority:critical` card: it is released at once. A plain `FIX` card is
released with the next patch batch, `release.patchBatchMinutes` (default 60) after the first unreleased fix (ADR 0078).

**The culprit card is reverted (HEART-96, ADR 0082).** A release that was rolled back, or refused for good because it
did not install, load or build, is traced to the cards merged between it and the release that ran before (their
`type(<ID>): …` squash commits). With exactly one, boros reverts that squash commit on `main` (a `Revert "…"` pull
request that merges once CI is green, with no review round), reopens the card as blocked with cause
`broke_self_update` (its stop comment holds the failing step, the load check's output and the revert link) and, once
the revert merged, runs it again from scratch from the new `main` with the failure as its brief. With several cards,
or none, nothing is reverted and the incident lists them. A card that broke two releases is not run again
automatically: the digest lists it. Each broken release is one incident (`self-update.culprit`, resolved by itself
once quiet), one passive notification and a note in boros's digest, replacing the rolled-back heart's notice or the
updater's refusal (the updater hands the refused release over with its output); nothing waits for you. A revert that
conflicts or whose CI is red is not merged, and its incident says the change stays on `main`.

**Proving a new release** (ADR 0076): after a self-update the boot counts as healthy only once every project listed its
cards from GitHub, wrote and read back a harmless value (an outbox entry, removed in the same transaction) and the
heart ran one full tick, and no burst of identical `heart.problem` came in the first 5 minutes (5 of the same). A
probe that fails three times while the network is up, or a burst, checkpoints the running cards and restarts the heart;
the boot guard then rolls back exactly as for a release that did not stay up, and the rolled-back heart sends one
`heart.problem` naming the reason (or, in boros's own project, the culprit's notice above). During an outage the
probe waits for the connection. `boros updated itself` comes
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

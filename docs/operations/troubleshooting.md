# Troubleshooting

The heart's logs are where its launchd agent sends them: `~/Library/Logs/boros-heart.log` and
`~/Library/Logs/boros-heart.err.log` on the running boros heart. A plist that `boros install` writes afresh uses
`~/Library/Logs/boros/heart.log` and `heart.err.log` instead, so `boros doctor` prints the two paths it reads from
the installed plist (`heart logs: …`).

| Symptom | Check |
| --- | --- |
| The app does not open on the phone | Tailscale is on in both devices; `tailscale serve status` on the Mac; the Mac is awake |
| "Usage unknown" | Usage appears after the first answer of a Claude session in the current window |
| A runtime never executes cards | `boros doctor --isolation`: a runtime that failed the test only plans and reviews |
| Cards stay in Ready | **Feast**: the project may be paused, at 90% of the window, or limited by CPU or memory |
| No push on iPhone | boros must be opened from the Home Screen icon; then Inbox → Enable push on this device |
| A "CI did not run" notification | Do what it says (billing, runner); boros re-runs CI and continues by itself when jobs start again ([CI incidents](ci-that-did-not-run.md)) |
| GitHub errors | `gh auth status`; the token needs the `project` scope (`gh auth refresh -s project`) |
| Cloning a private repository fails (new project, strike) | `gh auth setup-git` (done by `boros install`) |
| The disk fills up | `boros status` shows boros's footprint by category; lower `disk.budgetGb` or `transcripts.retentionDays`; the archive (`~/.boros/archive`) is never deleted by boros: remove old months by hand |
| A notification says boros is waiting for its volume; `boros status` says so too | Mount the volume it names (the `dev.boros.volume` agent retries by itself): the heart starts within 10 seconds |
| The heart does not start, a notification says boros heart is stopped | The state volume is missing or not the right one: `boros doctor`, then mount it or run `boros install` |
| "boros's update is stuck", or `lastTickAt` in `GET /api/health` is old | The alert and the health report's `tick` (`step`, `since`, `seconds`) name the tick step under way and for how long; the alert also names the step the last tick failed on. Look for that step's error in the heart's error log (`boros-heart.err.log`). It also names a release step running too long (abandoned after `release.stepTimeoutMinutes`, then retried) |
| The heart must restart and the watchdog is not there | `launchctl kickstart -k gui/$(id -u)/dev.boros.heart` (the `<uid>` is `id -u`); launchd starts it again at once |
| A "Spend alarm" notification; scope questions, research and other background sessions wait to start | Sessions that are not fangs spent too fast (HEART-168): the notification and the head name the roles and cards, and the background spend per hour the pause holds. Reviews, rescues and judge answers of cards under way still start (FIX-255); if spend keeps rising during the pause, a second notification says new card starts wait too. The pause lifts by itself after `spend.alarm.coolMinutes`; set `spend.alarm.keep: true` to hold it while you look ([settings](settings.md)) |
| `boros say`, `reply` or `retry` prints "the heart is not answering (restarting?)" | The heart is restarting (an update) or stopped: the command waits up to 3 minutes for it and resends only a request that never reached it. After that it fails with a non-zero exit naming the heart's logs; run it again once `boros status` answers |
| `boros say` fails with "the head gave no answer" | The heart restarted during the head's turn: the message was delivered, read the answer in the boros chat |
| A "<runtime> does not open" notification | A runtime whose command is missing or cannot start, or that exits before any model turn with an error that says it is not installed or unreachable, counts as unreachable, not as a crash of the card: the AI rests (`routing.cooldownMinutes`) and the card continues on the next eligible AI without using a crash attempt. The notification carries the runtime's real stderr and is sent once per rest (a runtime missing from this Mac, which routing passes over as not installed, is told once while the heart runs, not at every rest); it links to the page of the project whose session found it. Fix the install or login it shows. When the rest ends the runtime is tried again by the next session that routes to it and becomes eligible once it opens. A failure after a model turn started is still a crash of the card |
| Anything else | The heart's logs: `~/Library/Logs/boros-heart.err.log` and `boros-heart.log` (`boros doctor` prints them) |
| The heart or `boros` stops with `invalid boros config …` | Fix the file it names (`~/.config/boros/config.yaml`) or delete it and run `boros install` |

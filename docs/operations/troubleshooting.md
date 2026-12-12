# Troubleshooting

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
| The disk fills up | `boros status` shows boros's footprint by category; lower `disk.budgetGb` or `transcripts.retentionDays` |
| A notification says boros is waiting for its volume; `boros status` says so too | Mount the volume it names (the `dev.boros.volume` agent retries by itself): the heart starts within 10 seconds |
| The heart does not start, a notification says boros heart is stopped | The state volume is missing or not the right one: `boros doctor`, then mount it or run `boros install` |
| "boros's update is stuck", or `lastTickAt` in `GET /api/health` is old | The alert and the health report's `tick` (`step`, `since`, `seconds`) name the tick step under way and for how long; the alert also names the step the last tick failed on. Look for that step's error in `heart.err.log` |
| A "Spend alarm" notification; judges, research and reviews wait to start | Sessions that are not fangs spent too fast (HEART-168): the notification and the head name the roles and cards. The pause lifts by itself after `spend.alarm.coolMinutes`; set `spend.alarm.keep: true` to hold it while you look ([settings](settings.md)) |
| Anything else | `~/Library/Logs/boros/heart.err.log` and `heart.log` |
| The heart or `boros` stops with `invalid boros config …` | Fix the file it names (`~/.config/boros/config.yaml`) or delete it and run `boros install` |

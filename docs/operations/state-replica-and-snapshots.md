# State replica and snapshots

The state database (`state.db`) is copied continuously to another disk (ADR 0047), by the heart itself:

- **Replica**: a few seconds (`state.replicaSeconds`, default 5) after any change, the heart writes a whole,
  consistent copy to `state.replicaDir` (default `~/Library/Application Support/boros/replica`, on the Mac's internal
  disk while the state lives on the borosEnv volume), and once more at a clean stop. `replica.json` there records when.
- **Restore**: when the heart starts and `state.db` is missing, it copies the replica back before opening the
  database (or the newest snapshot, when the replica is unusable) and logs it. Leftover `state.db-wal`/`-shm` files are
  moved aside as `*.orphan-<time>`, never applied. To start over with an empty database on purpose, stop the heart
  and remove the replica folder too.
- **Snapshots**: once a day (at boot and when the day changes) a `VACUUM INTO` copy is written to
  `snapshots/state-YYYY-MM-DD.db`; snapshots older than `state.snapshotDays` (default 7) are deleted. To go back to
  one, stop the heart, move `state.db` (and its `-wal`/`-shm`) away, copy the snapshot over the replica's
  `state.db`, and start the heart.

`boros doctor` shows the replica's lag (how much newer the database is than its last copy), warns when it is over a
minute or three intervals, when the replica is on the same disk as the state folder, and when no snapshot is fresh.
`BOROS_REPLICA_DIR` overrides the folder (tests, unusual setups).

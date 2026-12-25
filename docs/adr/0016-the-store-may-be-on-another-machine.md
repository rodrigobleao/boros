# 0016. The store may be on another machine, and a backup is rehearsed

Status: the PostgreSQL store was set aside by record 0022 and is kept on the branch `newBoros-later`.
The store that is waited for and the rehearsed backup stand.

## Context

The work was kept in one file, read and written by calls that answer at once. That is right for one
person on one machine. A company keeps its data in a database server, which is backed up, watched and
replicated by people whose job that is. And a backup that nobody ever restored is a hope.

## Decision

- **Every operation of the store may be waited for.** The port of the store is asynchronous, so a
  database on another machine is an adapter like the file. A store gives its transactions turns: one
  never overlaps another, whatever each waits for in the middle.
- **Two adapters, one contract.** The store in a file and the store in PostgreSQL pass the same suite,
  and the suite of PostgreSQL runs against the real program, brought by a development dependency.
  Which one boros uses is said by a variable of the environment, because the address carries a
  password.
- **The tables have versions.** Each change of the tables is applied once, with its version, in one
  transaction. A database written by a newer program is refused. Before the tables of a file that
  holds work are changed, the file is copied, and the copy is the way back to the older program.
- **A backup is the database and the repositories, and it is rehearsed.** It is made while boros works.
  The rehearsal restores it aside and checks it as a whole: the files are the ones that were backed up,
  this program reads the database, every stream can be replayed, and every stream that the database
  says is in the trunk is in the trunk of the restored repository. A restore runs the rehearsal first
  and overwrites nothing.

## Consequences

- One boros writes to a database at a time. The store in PostgreSQL uses one connection and does not
  stop a second boros from writing to the same database: the lock that prevents it is a file in the
  data folder, which two machines do not share. Several control processes need a lock in the database
  and an order of events that does not depend on one writer.
- The backup covers the store in a file. A database in PostgreSQL is backed up with its own tools, and
  the repositories still have to be.
- What boros kept of uncommitted work, in a candidate or a shelf, is in a backup and is restored. What
  lies loose in a folder that was not shelved, and in no candidate, is not. After a restore the stream
  of such a folder is parked, saying that its workspace is missing, and is never taken for done.
- The runs, the workspaces and the evidence stay on the machine of boros. Runners on other machines,
  a container for each run, a vault for secrets and a chart to deploy boros are not built.

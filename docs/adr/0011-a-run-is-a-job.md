# 0011. A run is a job: a process group of its own that outlives boros

Status: accepted, phase 2.

## Context

A run of a real agent takes minutes and costs money. Record 0009 makes every effect safe to repeat, but
repeating a run is the one repetition that is not free: if boros dies while an agent works, starting the
agent again pays twice and throws away what the first one did.

Phase 1 also left a limit: a killed boros could leave a child running, such as the command of a gate,
and the next boros had to wait a moment before touching the same workspace.

## Decision

- A run and each command of a gate is a job: a process started in a process group of its own, with its
  output in a file, that goes on if boros dies. A job names itself in its folder, keeps saying that it
  is alive, and leaves its result there in one write.
- A job is named after the effect that asked for it. The same effect asked again finds the same folder:
  a result that is there is the answer, a job still running is waited for, and only a job that is gone
  without a result starts again.
- The port of a runtime has two operations: `resume`, which answers the report of a run that already
  started, and `start`. The application asks `resume` first and prepares the workspace only when the
  run has to start, so a run under way never has its workspace cleaned under it.
- A job ends with everything it started. It kills its own group when it exits, and whoever waits for it
  or stops it then ends the processes that left the group, found by a mark handed down to them and by a
  list that the job keeps. That is done from outside the job, because a run may not list the processes
  of the machine, and after the result is written, so it never costs a run. Before a job starts,
  whatever an earlier job left in its folder is ended.
- A process is known by its id together with the time it started, never by the id alone. The start is
  read from what the system keeps for the process and never works out again: on Linux a count of
  ticks, because the time that `ps` prints there can differ by a second from one call to the next, and
  a living job was taken for a lost one. Processes that a dead job left behind are ended one by one,
  and only those that started while it was alive.
- A run that passes its time limit is told to stop, and ended anyway if it does not listen.

## Consequences

- Killing boros while an agent works costs nothing: the next boros waits for the same run.
- Nothing is left running, so the wait that record 0009 asked for is gone. One pause remains, of a
  fraction of a second, when the lock of a dead boros is taken over: a git command it had started is
  given the time to finish.
- Stopping the work is a command of its own. It ends boros first and then the jobs, so that boros does
  not take the end of a job for a failure.
- Every run and every round of gates keeps a folder with what was asked, what was printed and how it
  ended. That is the evidence a review reads, and it grows until something removes it.
- The identity of a process is read with `ps`. A system without it needs another way to tell.

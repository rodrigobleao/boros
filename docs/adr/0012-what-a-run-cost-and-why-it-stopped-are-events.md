# 0012. What a run cost and why it stopped are events

Status: accepted, phase 2.

## Context

Version 0.4 kept quota and spending outside its log, in tables and in memory that several parts of the
code read and wrote. It spent 47% of its wall-clock time waiting for quota, and the rules about that
wait were the largest source of its incidents. A refusal for quota also counted as a failed attempt in
some paths and not in others.

## Decision

- Every event about a run that ended carries what the run consumed: four token counts that do not
  overlap, an estimated cost in millionths of a dollar, the time and the turns. The cost of a stream is
  the sum over its events. Nothing else keeps a total.
- A runtime that cannot take work ends the run as `postponed`, with the instant it takes work again when
  it knows it. That is not a failure: the attempt is not spent, and the next run of the step goes on
  from what the postponed one left.
- The stream that was refused holds the runtime until that instant, or only the model it asked when
  the runtime refused for the limit of that model. The scheduler starts nothing on a runtime, or on a
  model of a runtime, that any stream holds. So a runtime is asked again once, at the instant it gave,
  and not once per waiting stream.
- A route of the policy may name, in `whileHeld`, one other route to use while it is held. The work of
  that role then goes there, and the event that starts it, or that moves an ask there, names the held
  route it stands in for. When both are held, the work waits for the first of the two to take work
  again. A role that names none waits for its own route. A stream that went on without its route still
  tells the scheduler of that hold until its instant passes.
- There is one rule about low quota: none. boros works until a runtime refuses, and waits for exactly
  what the runtime said. When it said nothing, it asks again after an interval set in policy.
- The budget of a stream is a rule of the kernel: when a run would be needed and the stream has spent
  what it may, it is parked with what it proved on its branch.
- Which runtime and model carry out a run is a route in policy, recorded in the event that starts the
  run.

## Consequences

- Cost, tokens and time per stream, per run and per model come from the log alone, and so does the
  comparison with version 0.4.
- The wait for quota is a state that a property test covers, with a clock that the test moves.
- A runtime that gives a wrong instant makes boros wait for the wrong time. An instant that is already
  past becomes a pause of one minute, so a mistake never becomes a loop.
- The cost is the estimate of the runtime at list prices. On a subscription it measures use, not money.
- Parallel streams started before the first refusal each get their own refusal. That is one wasted
  request per stream in flight, at most as many as the policy allows at once.

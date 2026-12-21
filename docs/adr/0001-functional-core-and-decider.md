# 0001. Functional core and the decider pattern

Status: accepted, phase 0.

## Context

In version 0.4 one object held 347 methods across 26 files, and the lifecycle of a card depended on dozens
of loose key prefixes in a key-value table. Each mechanism read a piece of the state. A circuit breaker
waited for a card that had already finished, and an update stayed held for four hours, because three parts
of the code disagreed about what "running" meant.

## Decision

The rules of boros are pure functions in a kernel that does no I/O. Each unit of work is an explicit state
machine written as a decider:

- `decide(state, command, policy)` returns the events that happened, or a rejection.
- `evolve(state, event)` returns the next state.

States are discriminated unions. The kernel takes the clock, ids and random values as parameters.

## Consequences

- A test passes values and checks values. Property tests can cover every sequence of events.
- The compiler demands that every pair of state and event is handled.
- Code that needs the outside world cannot live in the kernel. The linter refuses the clock, the
  environment, timers, logging and every import other than `zod`.
- Writing a rule takes more thought up front than adding a method to a shared object.

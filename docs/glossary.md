# Glossary

The fifteen words of boros. Everything else uses common words.

## Intent

One paragraph: the result someone wants, why, and the constraints. It names no file and no
implementation, so it does not go stale. It has a horizon: now, later or someday. A someday intent never
starts by itself.

## Spec

What an intent becomes when it is pulled for work: examples of behavior that turn into tests, a risk tier
and the steps. It is written against the current code and stamped with the commit. A small task has no
spec.

## Stream

The unit of execution: one branch, one workspace, one line of sessions, one writer at a time.

## Step

One part of a stream. It ends in a commit that passes the local gates. Only the next step is detailed.

## Run

One attempt to carry out a step.

## Gate

A check that decides, with evidence, whether work may move on: static checks, behavior, a real scenario,
a review by another model, or an authorization in policy.

## Risk tier

How much proof a change needs, from T0 to T3. It comes from policy: the paths touched, the size of the
change, a mark on the intent.

## Policy

Values the owner may tune without programming, in validated files with declared ranges: risk, gates,
routing, budgets, autonomy.

## Kernel

The pure core. It holds the states and the rules, and does no I/O.

## Port

An interface the core defines for something it needs from outside: a store, an agent runtime, version
control.

## Adapter

An implementation of a port for one technology. Every adapter of a port passes the same contract suite.

## Runtime

An adapter that runs agent sessions for one vendor, or the scripted one used in tests and replays.

## Event

A fact about the work, recorded once and never changed. The log of events is the source of truth.

## Effect

A request for something outside the core, such as running a session or pushing a branch. The core emits
it as data, and a dispatcher carries it out.

## Projection

A view derived from the event log: a list of work, a report, a metric. It can be rebuilt at any time.

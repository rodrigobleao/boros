# Glossary

The fifteen words of boros. Everything else uses common words.

## Intent

One paragraph: the result someone wants, why, and the constraints. It names no file and no
implementation, so it does not go stale. A request carries it, with a name for its stream, its steps when
whoever asks already knows them, and up to which tier its change enters the trunk by itself.

## Spec

What an intent becomes when its stream is about to start: the steps, and what the planner took for
granted where the request did not say. It is written against the current code, and the code calls it the
plan. A request that brings its steps has none written for it.

## Stream

The work of one request, or of one part of it, from its plan to the trunk, side by side with others: one
workspace and one branch.

### Place

The room for one stream to be at work on this machine. `maxConcurrentStreams` in the policy sets how many
places there are. Work under way keeps its place. A place that is left goes first to an urgent stream, then
to one already going, then to one that gave its place, then to the rest, and among equals to the one asked first.

## Step

One part of a stream. It ends in a commit that passes the gates. What is left may be planned again.

## Run

One attempt to carry out a step.

## Gate

A check that decides, with evidence, whether work may move on: a command of the project, held in a
sandbox or a container, or a check of its forge. The review by a clean session comes after the gates.
A command that the project says is unheld runs with nothing around it, last, after the review.

## Risk tier

How much proof a change needs, from T0 to T3. It comes from policy: the paths touched, the size of the
change, and whether it touches what judges it.

## Policy

Values the owner may tune without programming, in one validated file with declared ranges: risk, gates,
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

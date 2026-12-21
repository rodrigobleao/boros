# 0003. Ports and adapters, with one contract suite per port

Status: accepted, phase 0.

## Context

boros talks to things it does not control: model vendors, git, a forge, a database, a sandbox. In version
0.4 that knowledge was spread through the core. It was also the most expensive knowledge to obtain: how a
vendor reports quota, what a CI failure caused by infrastructure looks like, how a worktree breaks.

## Decision

The core defines a small interface, a port, for each thing it needs from outside. An adapter implements
one port for one technology. Each port has one contract suite, and every adapter of that port passes it,
including the real ones, which run on demand with a minimal budget.

For the two boundaries that cost money or need the network, a model and a forge, a substitute implements
the same port: a scripted runtime and a local git repository. The substitute passes the same suite, so a
divergence from the real thing shows up as a failing test.

A port is real when it has two adapters. One adapter is a guess about where the seam is.

## Consequences

- A new vendor, store or forge is a new adapter. The kernel does not change.
- What 0.4 learned about the outside world is ported as adapter code and as rows of the contract suites.
- Tests of the core never need a paid call.
- Each port costs an interface, two adapters and a suite. A port is not created before it is needed.

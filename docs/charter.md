# Charter of boros 0.5

## What boros is

boros is a thin, deterministic control plane over coding agents. It takes what the owner wants, plans the work when it is about to start, runs it in isolation, proves that it works and
delivers it to the trunk, inside a budget and with an audit trail.

What boros owns, because nothing else provides it:

1. The work model: intent, spec, stream, step, run.
2. Autonomy governed by policy: risk, budget, gates.
3. Verification by evidence.
4. Routing between models and economy of quota.
5. An operation that is simple to understand.
6. Improvement of itself, a bounded number of changes at a time and with proof.

## Versions

Version 0.4 is the prototype on the `main` branch. Version 0.5 is this rewrite. Version 1.0 is the release
the owner declares stable, by hand. boros never gives itself that number, and neither does anyone working
in this repository.

## What boros is not

It is not a framework for building agents, an IDE, a CI system or a task manager. A better product exists
for each of these, and version 0.4 rebuilt parts of all of them.

## Why a rewrite

Version 0.4 was a prototype, built in eighteen days to learn what the product is. Measured over two weeks
of its own telemetry:

| Measure                                    | 0.4                          |
| ------------------------------------------ | ---------------------------- |
| Tokens processed per merged change, median | 2.8 million, to write 22,000 |
| Agent sessions per merged change           | 6.5                          |
| Changes approved at the first review       | 41%                          |
| Hours idle because the quota was exhausted | 47%                          |
| Work that was maintenance of boros itself  | 67%                          |
| Core code, settings, decision records      | 102,000 lines, 254, 119      |

The causes are in the central model: one object that does everything, state with no owner, and work cut
into isolated cards. Changing that is not a refactor, so the kernel is rewritten. The knowledge is
carried over. See "What comes from 0.4".

## Scope of 0.5

boros has one owner, runs on that owner's machine and works with one vendor of agents. Everything below
is delivered through the command line and the API. Screens are a separate track.

- **Core.** Streams of work, an event log, a scheduler, a limit on what a run may spend, a forecast of
  what a stream costs, gates by risk tier, merge by risk tier.
- **Agents.** Claude under a contract that another vendor could meet, and a scripted runtime for tests
  and replays.
- **Context.** Code intelligence behind one port: a built-in map of modules, and graphify as a second
  adapter. It serves planning, navigation, scheduling by area and the choice of tests to run.
- **Autonomy.** Decisions without consultation, a resolution ladder for stuck work, an active search for
  bugs, and improvement of itself, a bounded number of changes at a time.
- **Operation.** The work in one file, backup with rehearsed restore, the gates of a project in a
  container, boros as a service that starts by itself.
- **Integrations.** The repository of a project in a remote, requests through the issues of a forge,
  pull requests and its checks, notices by message.
- **Security.** A threat model, a list of dependencies, a check of them on every push.

## What waits

These were in the first scope. The owner set them aside until boros is stable for one person, and what
was already written for them is kept on the branch `newBoros-later`: several people with roles and
sign-in, organizations kept apart, an exported trail, a second vendor of agents, models through an
enterprise cloud, the work in a database server, remote runners and an API open to a network, a
secrets vault, signed releases, the session of an agent in a container, and screens.
`docs/adr/0022-boros-has-one-owner.md` has the reasons.

Some of what this document states as an aim is not built either. Of the scope: graphify as a second
adapter, which the measure of the map decided against, scheduling by area, the choice of tests to run,
and an active search for bugs. Of how boros decides: the irreversible step, with its classes in policy,
its copy, its rehearsal and its rollback, and three things of the ladder, which are attempts in
parallel, delivering what is proven, and revisiting a stream for a reason that is in its work. Of how
this repository is built: a review of the kernel by a model of another family, while boros has one
vendor. They stay aims. "Where the work stands" says what each phase still owes.

## Non-goals

- Screens and user experience. They come in their own track.
- Certification. SOC 2 and ISO 27001 are audits of an organization, done by third parties over months.
  Version 0.5 delivers a product that is ready to be audited.
- Scale that was never measured. Several nodes are implemented and tested with two.
- Many shallow integrations. One reference adapter per port, and a second to prove the port.
- A vocabulary of its own. Common words, and a glossary of at most fifteen terms.

## Principles

1. **Functional core, imperative shell.** Rules are pure functions. Input and output stay at the edges.
2. **One explicit state machine per unit of work.** A function takes the state and a command and returns
   the events that happened. Another applies each event to the state.
3. **The event log is the single source of truth.** Boards, reports and metrics are derived from it.
4. **Effects are data.** The kernel calls neither git nor a model. It emits a request, stored in the same
   transaction as the events, and a dispatcher carries it out.
5. **Ports and adapters.** The kernel defines interfaces. Every adapter of a port passes the same contract
   suite.
6. **Every command is recorded before it is processed.** A restart never loses a request.
7. **Every reason to wait is a type, with a declared way out.**
8. **The control process may restart at any moment.** Agent sessions live in separate processes.
9. **A modular monolith.** One control process, one node, with boundaries between modules kept by lint.
10. **What is not measured does not get in.** Every skill, gate and mechanism has a number that justifies
    it, and what stops paying is removed.

## Targets

Each target has a measured baseline in 0.4 and is checked with the same scripts.

| Indicator                                | 0.4, measured | 0.5 target     |
| ---------------------------------------- | ------------- | -------------- |
| Tokens per merged unit, median           | 2.8 million   | at most 0.3    |
| Agent sessions per merged unit           | 6.5           | at most 2      |
| Approved at the first pass               | 41%           | 80% or more    |
| Start to merge for a small task, median  | 23 minutes    | 5 minutes      |
| Context read before a session starts     | 42,000 tokens | at most 10,000 |
| Work that is maintenance of boros itself | 67%           | less than 15%  |
| Code without tests                       | 102,000 lines | at most 45,000 |
| Settings, decision records, own terms    | 254, 119, 50  | 40, 25, 15     |

There is a stopping point. If a small task does not cost at least five times fewer tokens than in 0.4 by
the end of phase 2, the design is reviewed before anything else is built.

What was measured in each phase, and the review that the stopping point asked for, are in
`docs/measurements.md`.

## How boros decides

boros does not ask. It decides, records the reason and keeps the decision cheap to undo. It consults, in
this order: policy, earlier decisions of the owner on a similar case, the principles of the project, and
the option that is cheapest to undo.

- An irreversible step runs only when policy authorizes its class, and then with a copy, a rehearsal and
  an automatic rollback. Otherwise it is prepared, recorded as pending and not executed.
- Work that gets stuck climbs a resolution ladder: fix in the session, diagnose, rescue by the strongest
  model, independent attempts in parallel, replan, deliver what is proven and park the rest, revisit when
  something changes. No rung ends in a person.
- boros may tighten its own limits by itself. It never loosens them. A change that touches what
  evaluates a behavior is read, not refused: it is at least of the tier that is reviewed, and the
  reviewer is told which files those are. In work that boros asked of itself, one that touches the
  checks or what guides an agent enters only by its owner, and a test that loses lines is read at the
  tier the owner set for that and does not wait.

## What comes from 0.4

The kernel starts from zero. The knowledge does not.

- `docs/parity/capabilities.yaml` lists what 0.4 does and what happens to each capability. Nothing is
  dropped in silence.
- Every test, fix and incident of 0.4 gets a line in a catalogue with one of four destinies: impossible
  by construction, covered by a property, a scenario of its own, or not applicable. The catalogue is
  filled area by area, with the phase that implements the area.
- The code that talks to vendors, quota, git and CI is ported behind the ports, with its tests.

## Plan

| Phase                        | Delivers                                                                                 |
| ---------------------------- | ---------------------------------------------------------------------------------------- |
| 0. Foundation                | This repository: harness, first kernel types, founding documents                         |
| 1. Kernel skeleton           | Stream, event log, outbox, scheduler, scripted runtime, local gates                      |
| 2. Real agents and fast lane | Claude and Codex adapters under contract, budgets, routing, telemetry                    |
| 3. Streams and verification  | Planning with code intelligence, risk tiers, review with evidence, the resolution ladder |
| 4. API and governance        | OpenAPI, CLI, organizations, roles, OIDC, audit trail                                    |
| 5. Scale and operation       | Postgres, remote runners, containers, secrets, deployment                                |
| 6. Integrations              | GitHub App, a second forge, a tracker, notices, enterprise models                        |
| 7. Security and cutover      | Threat model, signed releases, this branch becomes the trunk                             |
| 8. Self-improvement          | boros works on itself, a few changes at a time, with a metric per change                 |

Each phase ends with a demonstration and a measurement. boros works on itself only in phase 8. Until
then, the real test is building another project, which is what it is for.

## Where the work stands

A slice of every phase is built and verified. No phase after the second is complete, and this table
says what each one still owes. "Built" means that it passes `pnpm verify`, and that what could be
checked against the real thing was: a real agent, a real git, a real container.

| Phase | Built                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             | Not built                                                                                                                                                                                                                                                                                                                                                 |
| ----- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 0 – 2 | Kernel, event log, effects, jobs, sandboxed gates, the Claude runtime, budgets, routes, waiting for quota, ports of the machine opened by policy                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  | Nothing that is wanted now. A second vendor waits                                                                                                                                                                                                                                                                                                         |
| 3     | Risk tiers, review with evidence by a clean session, the resolution ladder: the same hands again, a diagnosis, the rescue from the last commit that passed, contenders one after the other, a new plan once. A tier up to which a change enters the trunk by itself, which a request may name, and a planner that records what it assumes. Orders to stop a stream, take it up again and let in afterwards a change that ended above that tier. A change that touches what judges it is read by a clean session that is told so. Gates that refuse the work are asked again before the refusal counts, and a refusal that did not repeat is shown to the reviewer. Every gate is told what the stream changes, and a gate of this repository makes a wrong change to each of those lines and refuses the work unless a test notices; the same tool runs on another project in TypeScript whose tests vitest runs. A map of the project for the planner, made by a program from the files that git tracks, behind a port, and a measure of what it saves a planner | Of the ladder: contenders side by side, delivering what is proven, and taking a stream up again by itself for a reason that is in its work. Code intelligence beyond that map: scheduling by area and the choice of tests. Graphify as a second adapter was decided against, on that measure. A proof that the checks of the trunk still hold on a change |
| 4     | The HTTP API and its document, and tokens that may stop working at a date. What a front reads there: the projects, the streams as cards, the quota, a look at the installation, and a live feed of the events of a project. Three roles and one organization at a time were built and then set aside                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              | Rotation of tokens. Sign-in, roles and limits of calls wait                                                                                                                                                                                                                                                                                               |
| 5     | A store that is waited for, versions of the tables, a backup that is rehearsed. The gates of a project in a container of their own, in which boros checked itself until its checks moved to the forge. boros as a service of macOS, which starts when its owner signs in and again when it ends. A command that looks at an installation and says what is wrong there. A PostgreSQL store was built and then set aside                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            | A service on a system that is not macOS. What is not on this machine waits                                                                                                                                                                                                                                                                                |
| 6     | The repository of a project in a remote, where boros reads the trunk and writes to it. The notice that a stream is over, signed, to an address of the project, as JSON or as a chat message. The issues of a repository of GitHub as the place where work is asked, and told how it ended. The checks that a forge runs on a commit, taken for gates. A pull request for each stream, as the record of what entered the trunk, which nobody approves                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              | A tracker as a source of intents. A forge that is not GitHub. Models through an enterprise cloud wait                                                                                                                                                                                                                                                     |
| 7     | A threat model with the proof of each control, a check of the dependencies on every push, the list of what a build holds                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          | The cutover: this branch is still `newBoros`, and version 0.4 is still on `main`. Signed releases wait                                                                                                                                                                                                                                                    |
| 8     | A report of the numbers that the targets are about, read from the events. The history of one stream and a summary of what boros did, with what its planners took for granted. Requests about its own repository that boros carried out by itself, outside its rules, each read by another model: the first five gated in a container, four then checked by hand and the fifth by the gate that tries a change wrong; the later ones published by its own push, and checked at the forge since 2026-12-23. A loop in which boros asks work of a project by itself: facts that a program reads from the log, a model that proposes requests from them, counts that bound how many, and such work always read before the trunk and never let in by itself when it touches what judges it                                                                                                                                                                                                                                                                             | A measure of that loop at work on its own repository. A number that each such change is meant to move, and a revert when the number does not move                                                                                                                                                                                                         |

The measurements are in `docs/measurements.md`, and what is left open for security in
`docs/threat-model.md`.

## How this repository is built

- `pnpm verify` is the definition of ready. It takes less than three minutes.
- `pnpm mutation` holds a change to its tests: a wrong change to any line it touched has to make a
  test of its package fail. It takes minutes, so it runs as a gate, at the forge, and not in `verify`.
- Nothing is always loaded for agents beyond `AGENTS.md`. Third-party skills are used on demand, in the
  phase where they pay, and never with hooks.
- Changes to the kernel are reviewed by a clean session.
- After each phase and each new model, the harness is audited for structure that stopped paying.

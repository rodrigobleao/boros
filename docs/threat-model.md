# Threat model

What boros protects, from whom, by which control, and what is left open. Every control names the test
or the check that proves it. A line that has no proof says so.

## What is protected

| Asset                       | What would be the harm                                              |
| --------------------------- | ------------------------------------------------------------------- |
| The trunk of a project      | Code enters it that no gate and no review judged                    |
| The work of an organization | Another organization reads it, or changes it                        |
| The secrets of the machine  | Keys, tokens and the credential of the model leave it               |
| The log of events           | The record of who asked what, and what happened, is changed or lost |
| The money of the owner      | Work that goes on spending with nobody deciding so                  |

## Who could do harm

1. **An agent that errs, or that follows a text it should not.** A file of the repository, a message of
   an error or a page of documentation can carry instructions. This is the adversary that boros meets
   every day, and most of the controls are for it.
2. **Code that an agent wrote**, when the gates run it.
3. **A caller of the API**, of another organization, or with a token that was stolen.
4. **A package that boros is built from.**

Someone who already has the user account that boros runs under is not kept out by anything here.

## Threats and controls

| #   | Threat                                                                                                                        | Control                                                                                                                                                                                                                                                                                         | Proof                                                                                                                                   |
| --- | ----------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | An agent writes outside its workspace, or reads a secret                                                                      | Its shell runs in a sandbox with no way out, and reads outside the workspace only the system and what the isolation opens; nothing that is opened may hold a denied path or lie in one; its file tools are refused outside the workspace and on denied paths; it gets a short list of variables | `runtime-claude/src/smoke.ts` and `smoke-tools.ts`, against the real service; `isolation.test.ts`, `settings.test.ts`                   |
| 2   | An agent moves the trunk, or rewrites the history of its branch                                                               | The repository is a protected path of every run; boros alone commits; a commit of a run is folded into the commit of the step                                                                                                                                                                   | The same check, in a real workspace of git; `seal.test.ts`                                                                              |
| 3   | An agent plants a program that boros then runs                                                                                | Git is told where its data is and runs no hook and no watcher; no settings, hooks or servers are loaded from a workspace                                                                                                                                                                        | `git-workspaces.test.ts`, the workspace whose link was replaced                                                                         |
| 4   | Code written by an agent does harm when the gates run it                                                                      | The gates run in the same sandbox: the workspace and a temporary folder to write, no network but the hosts of the policy; when the project names a container, each gate runs in one of its own, on a copy of what would be committed, with no network and nothing else of the machine           | `sandbox.test.ts`; skipped where the system offers no sandbox; `container.test.ts` and `container-scenario.test.ts`, with a real Docker |
| 5   | A change enters the trunk that was not verified                                                                               | Only the commit that passed the gates is integrated; a branch that moved goes back to the gates                                                                                                                                                                                                 | Death at every call, `application.test.ts` and `death.test.ts`                                                                          |
| 6   | An agent declares its change harmless                                                                                         | The tier is computed from the paths and the size, by rules of the policy; a file that could not be named is the highest tier                                                                                                                                                                    | `risk.test.ts`, `review-scenario.test.ts`                                                                                               |
| 7   | A risky change enters with nobody reading it                                                                                  | From a tier of the policy another model reads it, and may change nothing; above the tier of autonomy it waits, read, for someone who may let it in                                                                                                                                              | Properties in `review-properties.test.ts`                                                                                               |
| 8   | A report is taken twice, or for work that is over                                                                             | A report counts only for the ask that the stream waits on                                                                                                                                                                                                                                       | Properties in `stream.test.ts`                                                                                                          |
| 9   | A caller reads or changes the work of another organization                                                                    | A token stands for a principal of one organization; the store reads one organization; what belongs elsewhere is not found                                                                                                                                                                       | `tenancy.test.ts`, and wrong changes that those tests catch                                                                             |
| 10  | A caller does more than its role allows                                                                                       | Three roles as a pure rule; the trail needs a grant over the whole organization                                                                                                                                                                                                                 | Properties in `access.test.ts`                                                                                                          |
| 11  | A token is read from the disk                                                                                                 | Only its digest is kept, in a file that its owner alone reads                                                                                                                                                                                                                                   | `serve.test.ts`                                                                                                                         |
| 11a | A token that leaked is good for ever                                                                                          | A token may be made with a date (`boros token --days <n>`) and stops working at it; a token that has expired is answered exactly like one that is not known, and the date is checked after the digests are compared                                                                             | `expiry.test.ts`, and `serve.test.ts` for the date the command writes and for the real server                                           |
| 12  | Work goes on spending                                                                                                         | A limit for each run, a budget for each stream, a bound on attempts and on rounds of review, a cap for each project in seven days                                                                                                                                                               | Properties in `runs.test.ts` and `cap.test.ts`                                                                                          |
| 13  | A package of boros is replaced, or runs a script when it is installed                                                         | Exact versions in a lockfile; a package younger than the policy allows is refused; no install script runs unless it was read and allowed; actions of CI are pinned by commit                                                                                                                    | `pnpm-workspace.yaml`; the workflow `dependencies`                                                                                      |
| 14  | A package of boros has a known flaw                                                                                           | A check on every push and every week fails on a flaw of high severity, and the list of what a build holds is kept with it                                                                                                                                                                       | The workflow `dependencies`                                                                                                             |
| 15  | The work is lost                                                                                                              | A backup of the database and the repositories, and a rehearsal that restores it and checks it                                                                                                                                                                                                   | `backup.test.ts`                                                                                                                        |
| 16  | Someone forges a notice of boros, or boros is made to call an address                                                         | A notice, in either form, is signed with a secret that the receiver knows; it goes to the address of the project file and follows no redirection                                                                                                                                                | `webhook-notifier.test.ts`                                                                                                              |
| 17  | Code of a run calls a service of the machine, or is called from outside                                                       | The ports of the machine are closed to what a run starts, unless the policy opens them                                                                                                                                                                                                          | `sandbox.test.ts`; `runtime-claude/src/smoke-ports.ts`, for real                                                                        |
| 18  | A risky change is let in by someone who may not, or as another commit than the one they saw                                   | Only an admin of the project lets a change in; the order may name the commit, and then counts for that one alone; taking a stream up again is not an authorization                                                                                                                              | Properties in `review-properties.test.ts`; `steering.test.ts` of the API                                                                |
| 19  | Work goes on for a stream that was stopped, starts after it, or is paid for and left on no record                             | What the stream waited for is given up with the cancel, or its last word is what parks the stream; a stopped job keeps a mark that the job and its starter both look for; a run that is stopped says what it consumed first; a boros that starts ends what nothing waits for                    | `stop.test.ts`; `steer-scenario.test.ts`, with real processes; a real run, in the measurements                                          |
| 20  | A change makes itself pass: it weakens a test, the configuration of a check or the guide for agents                           | Such a change is at least the tier that the policy sets for it, one for the checks and one for the tests, whatever else it holds; which files lost lines is read from git; the reviewer is told which they are, and takes no guide from the change it reads                                     | `risk.test.ts`, `judges.test.ts`, `changes.test.ts`, `claude-runtime.test.ts`                                                           |
| 21  | What the gates checked is not what was committed: a file that git ignores made a check pass, or a check wrote into the commit | In a container the gates get the files that sealing would commit, written out by git, and can write none of them                                                                                                                                                                                | `export.test.ts`, `container-scenario.test.ts`                                                                                          |
| 22  | A container outlives the gate it ran for, or runs an image that nobody chose                                                  | A container ends when the job that started it is gone, however it went; boros pulls no image, and a missing one stops the round before any gate starts                                                                                                                                          | `lifecycle.test.ts`, `check.test.ts`, with a real Docker                                                                                |
| 23  | A change that makes a check fail now and then gets in, because the check passed the second time it was asked                  | A refusal that did not repeat is an event of the stream, with what the check printed; the reviewer of the change is shown it and asked whether the change is behind it; the report counts such refusals; the policy can make a refusal count at once                                            | `gates.test.ts`, `gates-properties.test.ts`, `flaky-gates.test.ts`, `flaky-gate-scenario.test.ts`                                       |

## What is left open

Each of these is a decision to take before boros works for people who do not trust each other.

- **One user account, for everything but the gates of a project that names a container.** The sandbox
  of the vendor is not a boundary by its own account. The agent still runs in it, on the machine, and
  so do the gates of a project that names no container. A container for the session of an agent is not
  built: it needs a credential that can be handed to it, and a way out to its model alone.
- **A container reaches no host at all.** The list of hosts of the policy does not apply to it, so a
  check that needs the network cannot run in one. On Linux a container shares the kernel of the
  machine: how far that is a boundary is a choice of how Docker is installed there.
- **A credential of the model that is given through the environment is in the environment of the agent**,
  and so in reach of the commands it runs. The sandbox keeps it from most of the network, not from a
  file of the workspace. The files where the agents keep their own sign-in are denied to what an agent
  runs. A vault that hands a short-lived credential to each run is not built.
- **Only one runtime was checked against the real service.** The Codex adapter was never run for real,
  and its sandbox cannot be told which paths to deny for reading.
- **Opening the ports opens all of them, where the machine is not Linux.** A project whose tests start
  a server of their own needs `isolation.localPorts`. On macOS the sandbox cannot open one port alone:
  the code of a run may then listen on any port, where whoever reaches the machine can call it, and
  call every service that listens on the machine, also a proxy that would carry its traffic out. The
  tests of the sandbox show both. On Linux a sandbox has a network of its own and none of this holds.
- **Whoever may ask for work in a project may stop any stream of it, and take any up again.** Letting a
  held change in takes an admin, and that is the only order with a role of its own.
- **A change that weakens its own checks is caught by a reader, not by a proof.** Such a change is
  reviewed, and the reviewer is told which tests lost lines and which files that decide the checks
  changed. Nothing runs the tests of the trunk against the code of the stream, and a check that lives in
  a file the policy does not name is not seen. The Codex runtime reads the guide of its folder by
  itself, so a reviewer on it reads the guide of the change.
- **A check that fails now and then may let in what it would have refused on another day.** Gates
  that refuse the work are asked again on the same work before the refusal counts, once unless the
  policy says otherwise: a check that fails by chance should not cost a stream its attempts. The price
  is that work which fails by chance passes more often. The refusal stays in the log and in the report,
  and a reviewer is shown it. A change of a tier that nobody reads gets in with it, and nothing runs
  the check on the trunk to see whether it failed there before. `gates.rerunsOnFailure: 0` in the
  policy makes every refusal count.
- **An agent that was led astray writes what it was led to write.** The gates and the review are what
  stands between that and the trunk. A change of the lowest tiers is not reviewed.
- **The model sees the code.** That is what it is for. Which vendor sees which project is a choice of
  routes in the policy.
- **The trail can be rewritten by whoever can write the database.** It has no chain of digests and no
  signature. Exporting it to a store that only appends is the control until it has.
- **A token made without `--days` still works for ever**, and a token is taken away only by removing its
  line from the file. There is no rotation and no sign-in through an identity provider. A change to the
  file takes effect only when boros is started again, because `serve` reads it once. The API has no limit of
  calls, speaks plain HTTP and expects a proxy in front of it. The name of a stream is unique in the
  whole store, so a name reveals that a stream exists in another organization.
- **Releases are not signed**, there is no statement of where a build came from, and the repository has
  no licence yet. Thirteen packages of the list name no licence in a form a program reads.
- **A database on another machine** is reached by the address that the owner gives. Whether that
  connection is encrypted is in that address, and boros does not insist on it.

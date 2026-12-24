# Threat model

What boros protects, from whom, by which control, and what is left open.
Every control names the test or the check that proves it.
A line that has no proof says so.

Many changes correct this file at once, so it holds one sentence a line and an empty line between two items of a list.
A change adds its threat at the end of the table of its own surface, under "Threats and controls", and a surface that has no table yet gets a heading and a table of its own.

## What is protected

| Asset                      | What would be the harm                                              |
| -------------------------- | ------------------------------------------------------------------- |
| The trunk of a project     | Code enters it that no gate and no review judged                    |
| The secrets of the machine | Keys, tokens and the credential of the model leave it               |
| The log of events          | The record of who asked what, and what happened, is changed or lost |
| The money of the owner     | Work that goes on spending with nobody deciding so                  |

## Who could do harm

1. **An agent that errs, or that follows a text it should not.**
   A file of the repository, a message of an error or a page of documentation can carry instructions.
   This is the adversary that boros meets every day, and most of the controls are for it.

2. **Code that an agent wrote**, when the gates run it.

3. **A caller of the API** that holds no token, or one that was stolen.

4. **A package that boros is built from.**

Someone who already has the user account that boros runs under is not kept out by anything here.

## Threats and controls

### A run and its sandbox

| #   | Threat                                                                                                                | Control                                                                                                                                                                                                                                                                                         | Proof                                                                                                                       |
| --- | --------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------- |
| 1   | An agent writes outside its workspace, or reads a secret                                                              | Its shell runs in a sandbox with no way out, and reads outside the workspace only the system and what the isolation opens; nothing that is opened may hold a denied path or lie in one; its file tools are refused outside the workspace and on denied paths; it gets a short list of variables | `runtime-claude/src/smoke/smoke.ts` and `smoke-tools.ts`, against the real service; `isolation.test.ts`, `settings.test.ts` |
| 2   | An agent moves the trunk, or rewrites the history of its branch                                                       | The repository is a protected path of every run; boros alone commits; a commit of a run is folded into the commit of the step                                                                                                                                                                   | The same check, in a real workspace of git; `seal.test.ts`                                                                  |
| 3   | An agent plants a program that boros then runs                                                                        | Git is told where its data is and runs no hook and no watcher; a repository made inside a workspace is never committed, and no git is started in one; git is found by its whole path, in no folder of a workspace; no settings, hooks or servers are loaded from a workspace                    | `git-workspaces.test.ts`, the workspace whose link was replaced; `nested.test.ts`; `git-found.test.ts`                      |
| 17  | Code of a run calls a service of the machine, or is called from outside                                               | The ports of the machine are closed to what a run starts, unless the policy opens them                                                                                                                                                                                                          | `sandbox.test.ts`; `runtime-claude/src/smoke/smoke-ports.ts`, for real                                                      |
| 19  | Work goes on for a stream that was stopped, starts after it, or is paid for and left on no record                     | What the stream waited for is given up with the cancel, or its last word is what parks the stream; a stopped job keeps a mark that the job and its starter both look for; a run that is stopped says what it consumed first; a boros that starts ends what nothing waits for                    | `stop.test.ts`; `steer-scenario.test.ts`, with real processes; a real run, in the measurements                              |
| 28  | A file of the project makes boros read outside the workspace, or passes for a line of what a planner is told          | The map of a project is made from the files that git lists, in the repository that boros knows; a path that leads out of the workspace or goes through a link is not read; a name is written without the characters that end a line or command a terminal; the map never passes its size        | `tracked.test.ts`, `builtin-code-map.test.ts`, `render.test.ts`                                                             |
| 40  | An agent turns the guide of its workspace into a link, and the next session is handed a file its sandbox may not read | boros reads the guide outside the sandbox only when it is a regular file that lies inside the workspace: not a link, not under a folder that is one, not a device or a pipe; a guide that is refused counts as none, and the next name is tried; a reviewer is handed no guide                  | `guide.test.ts`                                                                                                             |
| 43  | Code that an agent runs reads the credential of the model that was given through the environment                      | The session gets the credential, which it needs to call the model; the sandbox unsets each variable that boros passes one on in, for the shell and everything the shell starts, in every run, also when the variables of the project bring it                                                   | `options.test.ts` shows what Claude Code is told; the unsetting is the vendor's, not tried here against the real service    |

### The gates

| #   | Threat                                                                                                                        | Control                                                                                                                                                                                                                                                                                                                       | Proof                                                                                                                                              |
| --- | ----------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------- |
| 4   | Code written by an agent does harm when the gates run it                                                                      | The gates run in the same sandbox: the workspace and a temporary folder to write, no network but the hosts of the policy; when the project names a container, each gate runs in one of its own, on a copy of what would be committed, with no network and nothing else of the machine                                         | `sandbox.test.ts`; skipped where the system offers no sandbox; `container.test.ts` and `container-scenario.test.ts`, with a real Docker            |
| 21  | What the gates checked is not what was committed: a file that git ignores made a check pass, or a check wrote into the commit | A round of gates judges one candidate and sealing commits that candidate, and what a check wrote in the workspace is thrown away. In a container the gates get the files of the candidate, written out by git, and can write none of them                                                                                     | `candidate.test.ts`, `export.test.ts`, `container-scenario.test.ts`                                                                                |
| 22  | A container outlives the gate it ran for, or runs an image that nobody chose                                                  | A container ends when the job that started it is gone, however it went; boros pulls no image, and a missing one stops the round before any gate starts                                                                                                                                                                        | `lifecycle.test.ts`, `check.test.ts`, with a real Docker                                                                                           |
| 23  | A change that makes a check fail now and then gets in, because the check passed the second time it was asked                  | A refusal that did not repeat is an event of the stream, with what the check printed; the reviewer of the change is shown it and asked whether the change is behind it; the report counts such refusals; the policy can make a refusal count at once                                                                          | `gates.test.ts`, `gates-properties.test.ts`, `flaky-gates.test.ts`, `flaky-gate-scenario.test.ts`                                                  |
| 24  | A change enters with tests that would still pass if its code were wrong                                                       | In this repository a gate makes a wrong change to each line that the stream changed, one at a time, and refuses the work unless a test of the package fails for every one; a line may be excused only by a comment that says why, which the result names and a reviewer is told to check; a change may excuse one line in ten | `tools/mutation`, with a real test runner in `round.test.ts` and `cli.test.ts`; the four changes that boros made, tried again, in the measurements |
| 25  | A stream hides its lines from that gate, by rewriting the file that says what it changes                                      | boros writes the file before every round, outside the workspace; a gate reads it and cannot write it, in the sandbox and in a container, and no variable of the project can name another                                                                                                                                      | `patch.test.ts`, `patch-scenario.test.ts`, `container.test.ts`, with a real Docker                                                                 |

### The tier, the review and the way into the trunk

| #   | Threat                                                                                              | Control                                                                                                                                                                                                                                                                                                                    | Proof                                                                                                                               |
| --- | --------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| 5   | A change enters the trunk that was not verified                                                     | Only the commit that passed the gates is integrated; a branch that moved goes back to the gates                                                                                                                                                                                                                            | Death at every call, `application.test.ts` and `death.test.ts`                                                                      |
| 6   | An agent declares its change harmless                                                               | The tier is computed from the paths and the size, by rules of the policy; a file that could not be named is the highest tier                                                                                                                                                                                               | `risk.test.ts`, `review-scenario.test.ts`                                                                                           |
| 7   | A risky change enters with nobody reading it                                                        | From a tier of the policy another model reads it, and may change nothing, whatever tier the request names; above what its request lets in a change does not enter: its stream ends parked, read, and only the owner lets it in afterwards                                                                                  | Properties in `review-properties.test.ts`                                                                                           |
| 18  | A risky change is let in by someone who may not, or as another commit than the one they saw         | A request says up to which tier its change enters by itself: the owner in a file or with a token, whoever may label an issue, and boros for itself never; afterwards only the owner lets a change in, by an order that may name the commit and then counts for that one alone; taking a stream up again lets nothing in    | `review-properties.test.ts`, `request.test.ts`; `steering.test.ts` of the API; `autonomy.test.ts`; `autonomy-label.test.ts`         |
| 20  | A change makes itself pass: it weakens a test, the configuration of a check or the guide for agents | Such a change is at least the tier that the policy sets for it, one for the checks and one for the tests, whatever else it holds; which files lost lines is read from git; the reviewer is told which they are, and takes no guide from the change it reads                                                                | `risk.test.ts`, `judges.test.ts`, `changes.test.ts`, `claude-runtime.test.ts`                                                       |
| 34  | boros proposes work that weakens what judges it                                                     | Such a stream is known by its first event, which no entry point writes; each change of it is read by the reviewer whatever its tier, and one that touches what decides the checks or guides an agent enters only by its owner; a proposal that quotes no fact that was measured is dropped; how many are opened is counted | `own-work.test.ts` in the kernel and in the application; `propose.test.ts`, `propose-proposals.test.ts`; `improve-scenario.test.ts` |

### The log, the budget and the backup

| #   | Threat                                            | Control                                                                                                                                                                                                                                                                                                                       | Proof                                                                                              |
| --- | ------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------- |
| 8   | A report is taken twice, or for work that is over | A report counts only for the ask that the stream waits on                                                                                                                                                                                                                                                                     | Properties in `stream.test.ts`                                                                     |
| 12  | Work goes on spending                             | A limit for each run, a budget for each stream, a bound on attempts and on rounds of review                                                                                                                                                                                                                                   | Properties in `runs.test.ts`                                                                       |
| 15  | The work is lost                                  | `boros serve` backs up the database each day into `backups` in the data folder, which no run and no gate may read; the repositories stay with the remote, and `boros backup` copies both; a rehearsal restores a backup and checks it; `boros doctor` says whether the database is whole and when the newest backup was taken | `backup.test.ts`, `daily-backups.test.ts`, `settings.test.ts`, `checkup.test.ts` of `store-sqlite` |

### The API and the service

| #   | Threat                                                                              | Control                                                                                                                                                                                                                                                                                    | Proof                                                                                                                                     |
| --- | ----------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------- |
| 9   | A caller with no token of this boros reads or changes its work                      | Every path but the two that anyone may read takes a token; the file keeps a digest of each token and never the token; every entry is compared, in constant time; a stream of another project is not found                                                                                  | `api.test.ts` and `steering.test.ts`, against a real server                                                                               |
| 10  | A token that leaked goes on working                                                 | A token may be made to stop working at a date, and after it is answered like one that nobody knows; it is taken away by removing its line from the file                                                                                                                                    | `expiry.test.ts`, and `serve.test.ts` with the real command                                                                               |
| 11  | A token is read from the disk                                                       | Only its digest is kept, in a file that its owner alone reads                                                                                                                                                                                                                              | `serve.test.ts`                                                                                                                           |
| 11a | A token that leaked is good for ever                                                | A token may be made with a date (`boros token --days <n>`) and stops working at it; a token that has expired is answered exactly like one that is not known, and the date is checked after the digests are compared                                                                        | `expiry.test.ts`, and `serve.test.ts` for the date the command writes and for the real server                                             |
| 36  | A page of another origin reads the live feed                                        | The API, the feed included, sends no header that lets another origin call it, sets no cookie and keeps no session; a front is served from the same origin, or through a proxy of its own that adds the token                                                                               | `problems.test.ts`, on other routes than the feed; `feed.test.ts` checks the headers of the feed, but not this one: see what is left open |
| 37  | A token is written in the address of the feed, where a proxy or a log would keep it | The token is taken only from the `Authorization` header; an address that carries `token`, `access_token` or `authorization` is refused: alone like a caller with no token, and beside a good header as a request that cannot be read                                                       | `feed-ends.test.ts`                                                                                                                       |
| 38  | A feed goes on after its token stopped working                                      | The token is checked again at every turn of the line, before and after each reading of the store, and the line ends when the token stops working, as at its date                                                                                                                           | `feed-ends.test.ts`, for a date that passes between two readings; one that passes during a reading is not tested: see what is left open   |
| 39  | More clients follow than the service can carry                                      | At most sixteen lines at once over all the projects; the next is answered that too many follow and takes no place, and every other route still answers; a client that goes away frees its own place at once, and only its own, and one that leaves before its line opens takes none        | `feed-ends.test.ts`, the client that goes away before its feed opens                                                                      |
| 41  | Someone on the network calls the API                                                | boros listens only on this machine, whatever the installation asks: `boros serve` refuses at start, before it opens the installation, an address whose host is not `localhost`, in 127.0.0.0/8 or ::1, and `boros service install` installs no service with one; a name is never looked up | `this-machine.test.ts` in the kernel, `serve-address.test.ts`, `service.test.ts`, `data-folder-scenario.test.ts`                          |
| 42  | A page of another site reaches the API through a name that points at this machine   | A request whose `Host` header is not this machine, or that has none, is refused with a problem, before its path, its token or its body is looked at, on every path, the two that anyone may read and the feed included; the port is not compared                                           | `host.test.ts`, against a real server                                                                                                     |

### The forge and its workflows

| #   | Threat                                                                                                                      | Control                                                                                                                                                                                                                                                                                                                      | Proof                                                                                                                             |
| --- | --------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------- |
| 13  | A package of boros is replaced, or runs a script when it is installed                                                       | Exact versions in a lockfile; a package younger than the policy allows is refused; no install script runs unless it was read and allowed; actions of CI are pinned by commit                                                                                                                                                 | `pnpm-workspace.yaml`; the workflow `dependencies`                                                                                |
| 14  | A package of boros has a known flaw                                                                                         | A check on every push and every week fails on a flaw of high severity, and the list of what a build holds is kept with it                                                                                                                                                                                                    | The workflow `dependencies`                                                                                                       |
| 29  | Someone who may not ask makes boros work through an issue, or changes what was asked                                        | An issue is a request only with the label of the project and opened by someone the project names, and both are checked on what GitHub answers; its title and text are read once, when it is taken, and nothing written later is read; the project file holds each name to what GitHub gives a name                           | `github-issues.test.ts`, `inbox.test.ts`, `project.test.ts`                                                                       |
| 30  | The secret that opens GitHub is written, shown, or sent to another address                                                  | It is asked of the credential program of the project each time, which gets two variables of the machine, and is kept nowhere; nothing the program printed is repeated; an error has the secret taken out of it; calls follow no redirection, and the variable that names another address takes this machine only             | `token.test.ts`, `rest.test.ts`; `issues.test.ts` of the command line                                                             |
| 31  | boros writes in an issue that asked for nothing, closes it, or shows there what an agent wrote as more than text            | The end of a stream is told in an issue only when the command that opened the stream is the command of that issue, in the repository the project names; what a parked stream says of itself is shown letter by letter                                                                                                        | `announce.test.ts`, `comments.test.ts`                                                                                            |
| 32  | A check at the remote is taken for passed when nothing judged the work, or its log leads boros to send the secret somewhere | A commit that no check was started for never passes: the judgement fails, as for a check that the forge ended and runs no more; a check that did not end in the time of the project is refused; the last run of each check counts; the address of a log is read without the secret, and only when reached the way the API is | `checks.test.ts` and `checks-unjudged.test.ts`, against a server that plays the forge, and `offer.test.ts` with real repositories |
| 33  | A pull request of boros says what should stay on the machine, or its words call a person or close another issue             | Its text is made by code from the log: what was asked, cut, the titles of the steps, the names of gates, the tier and counts; never what a gate printed, what a reviewer wrote, who asked or a folder of the machine; words that boros did not choose show letter by letter; an issue is closed only by the stream it opened | `change-text.test.ts`, `change-judged.test.ts`; `closing.test.ts` of the adapter                                                  |

### What leaves the machine

| #   | Threat                                                                | Control                                                                                                                                                                                                                                                | Proof                      |
| --- | --------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | -------------------------- |
| 16  | Someone forges a notice of boros, or boros is made to call an address | A notice, in either form, is signed with a secret that the receiver knows, over its date and its body, so a receiver can refuse a notice whose date differs from the signed one; it goes to the address of the project file and follows no redirection | `webhook-notifier.test.ts` |

### The git adapter and the remote

| #   | Threat                                                                                                                     | Control                                                                                                                                                                                                                                                                                                                   | Proof                                                                                                                                         |
| --- | -------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------- |
| 26  | The secret of a remote reaches a file of boros, the trail or an agent                                                      | It is written nowhere: the project names a program that hands it to git, for the calls that reach the remote only; the address of a remote holds no name and no secret, and no form that makes git run a program; no run is told the program, and the folders where such programs keep secrets are denied to every run    | `remote.test.ts`, with a server that asks for the secret, and `project.test.ts`                                                               |
| 27  | Work that someone else put in the remote is lost, or the trunk there gets a commit that no gate passed                     | boros never forces: the remote takes a commit only when it grew from what its branch holds, and a stream that the remote left behind goes on top of it and back to the gates; the copy of the trunk moves only when the remote is read or took the commit; when each holds what the other does not, nothing moves         | `remote-streams.test.ts` and `remote.test.ts`, against real repositories                                                                      |
| 35  | A boros that dies on the way into the trunk leaves a git at work, and a stream is said to be in the trunk without its work | boros runs no `git rebase`: the commits of a stream are made again beside its branch, which goes there in one move that git refuses when the branch is elsewhere; what a stream holds is read from its branch; every git is on record while it runs, and a boros ends what an earlier one left before it works in a place | `orphan.test.ts` and `at-work.test.ts`, with real gits left at work, `replay.test.ts`, `rebase.test.ts`; death at every call, `death.test.ts` |

## What is left open

Each of these is a decision to take before boros works for people who do not trust each other.

- **One user account, for everything but the gates of a project that names a container.**
  The sandbox of the vendor is not a boundary by its own account.
  The agent still runs in it, on the machine, and so do the gates of a project that names no container.
  A container for the session of an agent is not built: it needs a credential that can be handed to it, and a way out to its model alone.

- **A container reaches no host at all.**
  The list of hosts of the policy does not apply to it, so a check that needs the network cannot run in one.
  On Linux a container shares the kernel of the machine: how far that is a boundary is a choice of how Docker is installed there.

- **The process of the session holds the credential of the model that is given through the environment.**
  It needs the credential to call the model.
  That no command of the agent gets it, from its own environment or from that process, rests on the sandbox of the vendor.
  The files where the agents keep their own sign-in are denied to what an agent runs.
  A vault that hands a short-lived credential to each run is not built.

- **Opening the ports opens all of them, where the machine is not Linux.**
  A project whose tests start a server of their own needs `isolation.localPorts`.
  On macOS the sandbox cannot open one port alone: the code of a run may then listen on any port, where whoever reaches the machine can call it, and call every service that listens on the machine, also a proxy that would carry its traffic out.
  The tests of the sandbox show both.
  On Linux a sandbox has a network of its own and none of this holds.

- **Whoever holds a token may do everything the API does,** also let in a change that boros holds back.
  boros has one owner, and a token is that owner's key.

- **A change that weakens its own checks is caught by a reader, not by a proof.**
  Such a change is reviewed, and the reviewer is told which tests lost lines and which files that decide the checks changed.
  Nothing runs the tests of the trunk against the code of the stream, and a check that lives in a file the policy does not name is not seen.

- **boros looks for a mark of a conflict only where it left one itself.**
  A stream that clashed with the trunk is settled by an agent, and a step is refused while a file that the replanting left marked still holds a mark.
  A mark anywhere else is judged like any other work: by the gates of the project and, from the tier that is read, by the reviewer.

- **A check that fails now and then may let in what it would have refused on another day.**
  Gates that refuse the work are asked again on the same work before the refusal counts, once unless the policy says otherwise: a check that fails by chance should not cost a stream its attempts.
  The price is that work which fails by chance passes more often.
  The refusal stays in the log and in the report, and a reviewer is shown it.
  A change of a tier that nobody reads gets in with it, and nothing runs the check on the trunk to see whether it failed there before.
  `gates.rerunsOnFailure: 0` in the policy makes every refusal count.

- **The gate that tries a change wrong belongs to this repository, and is as good as its own files.**
  A project in another language has none until it brings its own.
  The tool is what judges a change, so a stream should not rewrite it: here the policy of the installation holds `tools/**` for a person, and a project that brings its own names its files in `risk.judges.paths`.
  A line that says no test can see it go wrong is read by a reviewer only where the tier of the change is reviewed, and the kernel does not raise the tier for it.
  A wrong change is tried against the tests of its own package: what only a test of another package would notice counts as unnoticed, and a change of more than six hundred wrong changes is tried at six hundred places spread over it.

- **An issue is trusted as far as its repository is.**
  Whoever may edit issues there can change the text of an issue of the owner before boros takes it, and can put the label on one.
  The text is taken as its page shows it: a comment of the markup, a character that cannot be seen, an image, a hidden element, an attribute or an entity never reaches the agents, even inside a block of code, where the page would have shown it.
  The address of a link and the lines that define a label for links, which the page does not show, are still taken.
  Whoever may label issues there can also put `autonomy:T3` on an issue of the owner before boros takes it, and so raise what that request lets into the trunk by itself, up to the highest tier.
  Such a change is still read by the reviewer, from the tier of the policy.
  A mark of boros that someone else wrote in an issue keeps boros from writing its own comment there, and takes nothing in.
  The comment that says how a stream ended is tried three times, with a longer pause before each try, as any notice is, and then given up: an issue may stay open and silent about work that is over, and the trouble that says so names it.
  boros asks GitHub again a minute after GitHub refused it, also when GitHub said to wait longer.
  Two projects of one boros cannot both take the issue of the same number.

- **A pull request says what was asked to whoever reads the repository.**
  A project that names `pullRequests` has the first lines of each request, and the titles of its steps, written there.
  In a public repository that is everyone, also for a request that was asked on the command line or through the API and not in an issue.
  Nothing looks into those words for what should not be said.
  A stream that is parked has its pull request closed, with a sentence that boros chose.
  When the forge refuses that closing, or is away, the pull request stays open: it is told once as a trouble, and boros does not try again until the stream ends once more.

- **An agent that was led astray writes what it was led to write.**
  The gates and the review are what stands between that and the trunk.
  A change of the lowest tiers is not reviewed, unless it changes no file: an agent that says the request already holds is read before its stream ends as done.

- **The model sees the code.**
  That is what it is for.
  Which vendor sees which project is a choice of routes in the policy.

- **The trail can be rewritten by whoever can write the database.**
  It has no chain of digests and no signature.
  Exporting it to a store that only appends is the control until it has.

- **A token made without `--days` still works for ever**, and a token is taken away only by removing its line from the file.
  There is no rotation and no sign-in through an identity provider.
  A change to the file takes effect only when boros is started again, because `serve` reads it once.
  The API has no limit of calls, speaks plain HTTP and expects a proxy in front of it.

- **That the live feed gives another origin no leave to read it is not proved by a test.**
  The test of a page of another origin calls the list of streams and asks leave of the requests, not the feed, and the test of the feed checks the headers it sends but not that none of them is an `access-control-*` header.
  It is left so on purpose: this change touches no code and no test.

- **That a feed ends when its token stops working during a reading is not proved by a test.**
  The token is checked before each reading of the store and again after it.
  The test of the date moves the clock while the line waits between two readings, so the check before the next reading ends it, and no test ends a line by the check after a reading.
  It is left so on purpose, with no code or test changed here.

- **Releases are not signed**, and there is no statement of where a build came from.
  Thirteen packages of the list name no licence in a form a program reads.

- **A database on another machine** is reached by the address that the owner gives.
  Whether that connection is encrypted is in that address, and boros does not insist on it.

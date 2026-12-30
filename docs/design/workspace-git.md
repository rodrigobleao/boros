# The git adapter in files that fit, with names that cannot be swapped and every reason held by a test

This group works on `packages/adapters/workspace-git`, the adapter that keeps one workspace for each stream and takes its work to the trunk.
First come the fixes of what holds only by luck; then the main file is cut in two, a repository, a branch and a reference get types of their own, and each constant is declared once.
When all of it is in, every reason that a comment gave is held by a test, so the sweep can take the comments out and lose nothing.

## The work

In the order a release by readiness reaches them.

- `#1903` this note. T0, by hand.
- Already in the trunk: a repository made inside a workspace is never committed or entered, no file is left out of the patch the gates read, git is found by its whole path, workspaces parked for long are shelved, a stream that a clean rebase breaks climbs the ladder, and a file that a program makes is taken from the trunk when a replanting clashes on it (`#1862`, at `bcdd7a12`).
- `#1866` an authorization holds for the commit that only settles a clash. T3. Already asked of boros; it changes the kernel.
- `#1841` a check refused on a trunk that moved puts the work on that trunk. T2.
- `#1836` four small guards of the adapter. T3.
- `#1814` a folder the repository no longer knows is moved aside. T3.
- `#1813` a remote that hangs does not hold every stream of its project. T3.
- `#1832` a commit forced out of the remote does not come back. T3.
- `#2020` the rest of the published settings, and four `catch` blocks that say what happened, in two steps. T3. After `#1836`. **Pivot of `git.ts`.**
- `#2022` the main file is two modules. T2. After the net of the adapter (`#2021`) and the five fixes of the adapter above, which are all but `#1866`. **Pivot of `git-workspaces.ts` and `rebase.ts`.**
- `#2023` a repository, a branch and a reference cannot be swapped. T3. After `#2022`.
- `#2024` a constant is declared in one file. T3. After `#2022`.
- `#2028` the look says when a project has no gate and when its repository has submodules, the second in `checkup.ts` of this adapter. T2. After `#2007`.
- `#2027` each reason a comment gives is held by a test. T3. After every unit above, and after every unit of another note that names a file of the adapter.
- Then the sweep of the adapter (`#1829`), which belongs to the note `sweep`.

`#2023` and `#2024` both edit the files `#2022` leaves, so they are open one at a time, in either order.

## The shape when it is done

The files of `src/`, each in the folder of its subject but for the loose ones:

- `git-workspaces.ts` keeps `GitWorkspaces`, the class behind the port `Workspaces`: one method for each order, which finds the checkout and calls the module that does the work.
- `stream-checkouts.ts`, new, holds what `git-workspaces.ts:87-182` holds today: where the folder of a stream is, the turns of a repository, making a repository and a workspace ready once, and `create`, `found`, `existing`, `opened`.
- Both fit 300 lines by the linter's count and by a plain count.
- Where a step began is `baseOfStepCommit` of `seal.ts`, which `seal` uses. `pathsChangedBySeal` reads the same list of commits, finds the one whose mark names the ask of that seal, and answers what it changed over the commit under it: a step that is sealed again folds its commit into the new one, and a step that changed nothing leaves none.
- `tracked.ts` folds into `changes.ts`.
- The turns are one `Turns` of the application for each repository (`packages/application/src/log/turns.ts:7`): they are so already, in `repository-turns.ts`, which `stream-checkouts.ts` then uses.
- "Hold a commit and nothing else" is one function of `checkout.ts`, which takes the checkout and the commit: a hard reset, then a clean forced twice.
- It answers what git answered and throws nothing: `backOnBranch` (`rebase.ts:67-73`) trusts none of its steps, and the three other callers fail when it failed, as they do today (`git-workspaces.ts:186-188`, `replant.ts:80-82`, `seal.ts:83-85`).

Names, in `names.ts`, new:

- Three brands, each made by parsing with a schema: `Repository`, the folder of the bare repository of a project; `Branch`, a short name; `Ref`, a whole name that starts with `refs/`.
- A `Repository` is made from the project, once, where an order of the port enters the adapter.
- A `Branch` is made from a stream, from the trunk and the remote branch of a project, and from a stream for its offered branch (`offer.ts:8`).
- A `Ref` is made from a `Branch` (`branchRef`, which moves here from `git.ts:140`) and by the functions that name what boros keeps beside the branches (`candidate.ts:28`, `replant.ts:18`, `seal.ts:21`, `shelf.ts:71`).
- A commit is the kernel's `CommitId`.
- A function that takes the branch of a stream and the trunk takes the trunk as its `Ref`, as `git-workspaces.ts:203` and `integrate.ts:128` already pass it: the two then have two types.
- The port and the project file keep plain text: the brands do not leave the adapter.

Constants, in `constants.ts`, new:

- `ENTRY_END`, declared in six files today, and `PATH_END` of `tracked.ts:4`, the same byte under another name.
- `PATH_START` (three files), `GIT` (`at-work.ts:16`, `git.ts:53`), `BRANCH_PREFIX` (`git-workspaces.ts:33`).
- The mode of a link to another repository: one value under two names, `LINK_MODE` (`nested.ts:17`) and `REPOSITORY_INSIDE` (`shelf.ts:41`).
- `KEPT_PREFIX` is two things: where a candidate is kept (`candidate.ts:13`) and where replanted commits are kept (`replant.ts:12`); each gets a name of its own and stays in its file.

Git and its settings:

- Every call gets, besides what `git.ts:33-50` and `:118-125` give today: no external diff program (`diff.external` empty), a submodule shown in a diff by its commits alone (`diff.submodule=short`), and no protocol (`protocol.allow=never`).
- A call that reaches a remote (`runGitReachingRemote`, `remote.ts:113`, and the listing of the look, `checkup.ts:182`) is allowed the protocol of the address of that remote again, and no other: `https`, `ssh` or `file`, by the forms an address may have (`packages/application/src/project/project.ts:49`).
- A `catch` answers a value that a test can see, and answers "it is not there" only for absence: `git.ts:176`, `at-work.ts:65`, `marks.ts:67`, `checkout.ts:17`.

A repository with submodules:

- boros does not support it, and says so: it fills no submodule in a workspace, reads nothing behind a link, leaves each link as the trunk has it, and refuses a workspace that holds a new one.
- The look says it as one more finding of the repository in `GitCheckup` (`checkup.ts:106`), read from the tree of the trunk, with no git started inside anything.
- The finding is `warn`: `The trunk of this project holds links to other repositories (submodules), and boros does not support them: it fills none in a workspace, reads nothing behind one and leaves each as the trunk has it.`
- Its advice: `Keep in the repository itself, as plain files, what the work needs of them.`
- The charter, under what is not built: `Work inside a submodule: boros leaves a link to another repository as the trunk has it, never enters one, and refuses a workspace that holds a new one.`
- A project with no gate is a finding of the command line, which reads the project file; it is `warn` too.

## Decided

| The point                 | What is taken                                                       | Why                                                                                                                 | It rests on                                 | To change later                                                                                        |
| ------------------------- | ------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------- | ------------------------------------------- | ------------------------------------------------------------------------------------------------------ |
| Submodules                | Not supported, and said by the look and the charter                 | The owner decided it on 2026-12-23; the code already leaves a link alone and enters none                            | `nested.ts:41-64`; `git.ts:43-50`           | Costly: boros would have to start git inside a repository that a run can write, which it refuses today |
| What a brand covers       | Three brands inside the adapter; the port keeps plain text          | A brand in the port would change every adapter, fake and suite of `Workspaces` for a swap that can only happen here | `packages/application/src/ports.ts:197`     | Costly once other packages import them                                                                 |
| The trunk beside a branch | Passed as its `Ref`                                                 | Two values of one brand in a row could still be swapped                                                             | `replant.ts:66-71`; `rebase.ts:165-170`     | Cheap                                                                                                  |
| The two modules           | The orders of the port, and the checkout of a stream made ready     | They are the two things the file does; the second is 96 lines with a state of its own                               | `git-workspaces.ts:60-182`                  | Cheap                                                                                                  |
| The queue of turns        | The application's `Turns`, one for each repository                  | The adapter wrote the same queue a second time                                                                      | `turns.ts:7-15`; `repository-turns.ts:3-10` | Cheap                                                                                                  |
| The protocols             | None, but the one of the address, on a call that reaches the remote | boros fetches and pushes, so not all can be refused; a call that reaches no remote needs none                       | Record 0021; `project.ts:49`                | Cheap                                                                                                  |
| A setting left out        | No empty command for each filter and driver                         | The repository is out of reach of every run, and the look calls a repository `wrong` when its settings name one     | `checkup.ts:102-134`; record 0013           | Cheap                                                                                                  |
| `ps` in `at-work.ts`      | Stays `/bin/ps`                                                     | It is a whole path already                                                                                          | `at-work.ts:13`                             | Cheap                                                                                                  |

## What each unit leaves alone

- The fixes before `#2022` do what their issues say and move no code between files.
- `#2022` changes no behaviour: no signature of the port, no argument given to git, and its tests pass unchanged but for what they import.
- `#2023` changes types and the places that make a name, and no text that reaches git.
- `#2024` changes no value.
- `#2020` leaves the list of the look alone (`checkup.ts:102`), and names in the threat model the setting that is left out, with its reason.
- `#2028` changes nothing in `nested.ts`: what boros does with a link stays.
- `#2027` writes tests and reason lines, and takes the `unobservable` mark from the two dashes of `remote.ts:104`, `:119`, `:130`.
- `#2027` changes no behaviour, and leaves every comment that gives no reason to the program of the sweep.
- Units of other notes add to this adapter and enter before `#2027`: `#1984`, `#1985`, `#1992`, `#1993`, `#2026`, `#1974`, `#1917`, `#1843`, `#1842`.

## Out

- Work inside a submodule, and a command that fills one.
- `git rebase`: the map says why, under "Dying at any moment".
- A brand for the address of a remote.
- Tags, more than one remote, and a workspace for each contender: records 0021 and 0024.

## Not settled

- **Where the finding of `#2028` lives.**
  Its issue names files of the command line and the charter, and whether a repository has submodules is asked of git, which a look runs only through `GitLook`, leaving no record where it is started (`checkup.ts:20-38`).
  So the finding is in `checkup.ts` of this adapter, which is T2 since the line of 2026-12-24, and the unit is T2 as its issue expects.
- **Whether `protocol.allow=never` breaks a call that reaches no remote.**
  It breaks one: the clone of a bundle, by which the command line restores a backup.
  So the git that this adapter hands to other packages is allowed `file`, and no setting is taken out.
- **How many reasons `#2027` holds.**
  The adapter has 276 comments in its source and 197 in its tests, and by the sample of the plan one in five gives a reason; the issue names four files.
  The unit reads every file, and is cut again by file if one request cannot hold it.
- **Line numbers.**
  This note was read against the trunk at `2e09f680`, before those fixes, and its lines were checked again at `1601ecd2`; a line named here may have moved since.

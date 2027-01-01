# The use cases ask an agent, record a command and read a log in one way each

This group works on the use cases of the application and on its ports.
When all of it is in, every place reads the log of a stream through one reader, one function asks an agent on behalf of an effect, the store records a command with its events, its mark and its effects in one call, and the projects of an installation are a list.
Nothing that boros does changes, but for three defects that their own issues name.

## The work

In the order they are asked; a path with no folder is in `packages/application/src` or one of its folders.

- `#1898` this note; T0, by hand.
- `#1983` a notice is told once after a lost commit; T2; waits for nothing, and not for this note.
- `#1978` every reader of a log takes an unreadable row the same way; T2; waits for nothing but `#1997`, first in `run.ts` (`docs/design/work-loop-and-trunk.md`), and not for this note.
- `#1835` a run whose runner died goes on from what was in the folder; T2; as its issue says, and not for this note.
- `#1982` the projects of an installation are a list and one function; T2; after `#1965` and this note.
- `#1981` the store records a command, its events and its effects in one call; T2; after `#1965`, `#1980`, `#2010` and this note; **pivot of `ports.ts`**.
- `#1979` one function asks an agent and reads its answer; T2; after `#1978`, `#1965`, `#1923` and this note; **pivot of the `carry-out-*.ts` files, and their last restructuring**.
- `#1984` a constant that several packages need is declared in one of them, and a test holds the three graces of a stop; T3; by hand, in the fourth publication; after `#1941`; not for this note.

The `carry-out-*.ts` files are locked as one thing: `#1978`, `#1923`, `#2104` and `#1967` go before `#1979` on purpose, and `#1810` and `#1998` after it; `#1945`, `#1941`, `#1835` and `#2036` hold the same lock in no order with it.
`#1981` and `#1982` share `ports.ts` in no order: `#1982` enters by itself and does not wait behind a word of the owner.
`#1981` is also the second pivot of `sqlite-store.ts`, as `docs/design/store.md` says.

## The shape when it is done

Reading a log (`#1978`):

- Outside the adapters and the testing support, `eventsOf` is called by `logOf` alone (`log.ts:77-90`).
- The nine other callers at the trunk read through it: `carry-out-diagnosis.ts:57`, `carry-out-replanning.ts:23`, `carry-out-review.ts:92`, `carry-out-run.ts:81`, `change-record.ts:99`, `dispatch.ts:102`, `carry-out-seal.ts:26`, `run.ts:62`, `steer.ts:34`.
- A place that meets a stream whose log does not read does nothing more for that stream, and goes on with every other.

Asking an agent (`#1979`), in `ask-runtime.ts`:

```ts
askAgent<Outcome>(app: Asking, project: ProjectConfig, pending: PendingEffect, ask: {
  purpose; access; route; step; attempt; instructions; answer; session?; // what differs, named as `RunRequest` names it
  opened: () => Promise<{ workspace: WorkspaceRef; brief: Brief }>; // not called when the run is found again
  read: (answer: unknown) => Outcome; // what the answer of the agent means
}): Promise<{ outcome: Outcome; usage: RunUsage; session?: string }>
```

- It holds the one switch over how a session ended, which four files write today (`carry-out-run.ts:20-35`, `carry-out-planning.ts:62-74`, `carry-out-review.ts:72-85`, `carry-out-diagnosis.ts:33-42`): `failed` and `postponed` are the same for all, and `read` is what differs.
- `Outcome` is the outcome of the kernel that the caller reports, of a run, a review, a planning or a diagnosis (`packages/kernel/src/state/commands.ts:27`, `:62`, `:74`, `:85`); each has `failed` and `postponed`.
- `reportOf` (`ask-runtime.ts:116-127`) is private to it; `limitsOf`, `isolationFor` and `waitUntil` stay as they are.
- Its callers are the five use cases of a session: a run, a planning, a new plan, a diagnosis, a review; each still makes its own `Answer`, and does afterwards to the workspace what it does today.
- The session of a daily reading (`rounds-of-asking.ts`) is not a caller: it answers no effect, names its runs by round and tries a round again by itself; it shares the one function that makes a `RunRequest` from what differs.
- `Asking` and every use case that `#1979` rewrites name their ports with `Pick<Application, ...>`, as `Proposer` does (`propose.ts:68`).

Recording (`#1981`), in `WorkTransaction` (`ports.ts:85-155`):

```ts
record(entry:
  | { readonly command: RecordedCommand } // refused or rejected: nothing else is written
  | {
      readonly command: RecordedCommand; // accepted
      readonly events: readonly StoredEvent[]; // of the stream of the command
      readonly open: boolean; // whether the stream is open once they are in
      readonly effects: readonly PendingEffect[];
    }
): Awaitable<void>;
```

- It takes the place of `recordCommand`, `append` and `enqueue` (`ports.ts:87`, `:99`, `:113`), and of the four writes of `handleCommand` (`handle-command.ts:186-194`).
- `setOpen` (`ports.ts:107`) stays, for the one use that says a mark again with no event (`#2009`).
- `handleCommand` checks that every event and effect can be read again, and gives up the notices that wait (`handle-command.ts:193`), before it calls `record`, so that call never meets an effect of its own command.
- `describeWorkStore` gains the case that replaces the comment at `ports.ts:100-106`: a stream that gets events is in `openStreams` or not as the same call says, and a transaction that fails after the call leaves no command, event, mark or effect of it.
- The adapter, the fake (`testing/memory-store.ts`), the four suites of the store and `testing/unreadable.ts` change in the same unit.

The projects (`#1982`):

- `Application.projects` is `readonly ProjectConfig[]`, and one function of the application finds a project by its id.
- `ProjectDirectory` (`project.ts:292-295`), its wiring (`packages/cli/src/commands/compose.ts:97`) and its double (`testing/projects.ts:24`) go.
- `projects` stays among the parts that answer from memory (`testing/deaths.ts:55`), so the death tests count the same calls.

Constants that several packages need (`#1984`):

- One that the kernel needs too is declared in the kernel, beside its units (`packages/kernel/src/shared/units.ts`): the digits of a cent.
- Any other is declared in the application and exported by its index: the prefix of the offered branch (`change-record.ts:67`) and the link of a workspace.
- The graces of a stop are three, each with its own name and its value of today: 10 s for the agent, 15 s for its process, 25 s for the job; a test of the command line holds their order.

## Decided

| The point                      | What is taken                                                                                     | Why                                                                                                               | It rests on                                                                                    | To change later                                                        |
| ------------------------------ | ------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------- |
| What `record` replaces         | Three methods, and `setOpen` stays                                                                | `#2009` says a mark again with `setOpen` and changes no adapter; the two units may enter in either order          | `ports.ts:107`; `docs/design/store.md`                                                         | Costly: the port, the adapter, the fake and the suites change together |
| Whether a stream is open       | A parameter of `record`, not a second call                                                        | A stream cannot get events without the mark being said, and a suite can now hold it                               | `ports.ts:100-106`; `handle-command.ts:187-190`                                                | Costly, as above                                                       |
| When the workspace is opened   | Inside `opened`, which runs only when the run is not found again                                  | A run that is found again after a death must not have its workspace touched or be paid twice                      | `ask-runtime.ts:110-115`                                                                       | Costly: it is what the death tests hold                                |
| The grace of a stop            | The two values are two graces, and both are right; the one of the process takes a name of its own | The job waits longer than the run is given to say what it consumed, by design                                     | `packages/jobs/src/constants.ts:26-30`; `packages/adapters/runtime-process/src/constants.ts:7` | Cheap                                                                  |
| Where a shared constant lives  | The kernel when the kernel needs it, else the application                                         | The kernel imports only its own files, and every adapter already depends on the application                       | `AGENTS.md`, "The kernel is pure"; the owner's decision on shared helpers                      | Cheap                                                                  |
| The session of a daily reading | Apart from `askAgent`                                                                             | It answers no effect and tries a round again by itself                                                            | `rounds-of-asking.ts`                                                                          | Cheap                                                                  |
| `#1979`                        | Kept, last on its files, and it may be dropped with no loss to the others                         | Less is left to fold than its issue counts: the asking, the limits, the isolation and the wait are already shared | `ask-runtime.ts:64-127`                                                                        | Cheap                                                                  |

## What each unit leaves alone

- `#1979` changes nothing that boros does: the death tests (`mortal`, `testing/deaths.ts`) pass unchanged, with the same count of calls.
- `#1979` leaves the texts of the briefs (`docs/design/agent-texts.md`) and what each use case does to the workspace after the session.
- `#1978` changes which reader the nine places use and what an unreadable row does there, and nothing else.
- `#1981` changes no table and no statement beyond joining the writes; the changes of the tables are `docs/design/store.md`'s.
- `#1981` leaves the making of the ids of effects (`handle-command.ts:48-76`), which `#1983` changes.
- `#1982` changes no behaviour, and adds no way to add a project while boros runs.
- `#1835` decides in the kernel how a run starts, from the losses that the application reads; which workspace a run that lost none gets is the kernel's word too (`docs/design/stream-state.md`).
- `#1984` moves constants and changes no value.
- The text helpers and `text.ts` are `docs/design/readings.md`'s.

## Out

- A lint rule that makes a use case name its ports.
- A new port, and a store on another machine.
- Any change to what an agent is told.

## Not settled

- **Whether one unreadable row stops other streams today.**
  Seven of the nine places run inside `attempt` (`dispatch.ts:159-165`), which makes what they throw a failed try of one effect, and the other two read a stream that the same transaction just read.
  `#1978` starts with the test that its issue asks for: at a place where it passes on the trunk, the unit changes the reader and nothing else.
- **How many lines `#1979` removes.**
  Its issue says about 120, counted before the shared functions of `ask-runtime.ts` were read.
  The unit is done when the four switches and the five literals of a request are one each, and it says the count it reached.

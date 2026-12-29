# A history is read in one way, and a text helper is written once

This group tidies how the application reads the events of a stream, before other groups add to the same files.
When all of it is in, a history has a first event by its type, one function answers how a stream was opened, one place says which events are a session, and each small text helper has one copy.
Nothing that boros does or says changes.

## The work

In the order a release by readiness reaches them.

- `#1941` a text helper that several packages need is written once. T2. After nothing: the stream `facts-said-right` (`#1855`) is in the trunk at `61dbf987`. It does not wait for the net of its package, on purpose.
- `#1957` a history cannot be empty. T2. After `#1956`, and after `#1997`, first in `run.ts` (`docs/design/work-loop-and-trunk.md`). **Pivot of `packages/application/src/log/history.ts` and of every reader of a first event.**
- `#1959` how a stream was opened is read in one place. T2. After `#1957`.
- `#1958` which events are a session is said in one place. T2. After `#1957` and `#1943`.
- `#1995` the evidence is gathered by the families of events, and no switch has a `default`. T2. After `#1922`, `#1940` and `#1957`.
- `#1993` three adapters quote a word for a shell with the one function. T3, by hand. After `#1941`.
- `#1996` "under way" and the routes of a policy are asked of the kernel. T2. After `#1962`.
- `#1994` a notice, a summary and the evidence say by their types what is built. T2. After `#1986`, `#1956` and `#1959`.

Two files are met by many units, in this order:

- `evidence.ts`: `#1941`, `#1940`, `#1957`, `#1994`, `#1995`, and then the numbers of the note `operation`.
- `report.ts`: `#1941`, `#1957`, `#1958`, `#1996`, and then the numbers of the note `operation`, one at a time.

## The shape when it is done

A file named without a folder is in `packages/application/src/` or one of its folders.

`text.ts`, exported by `index.ts` beside the ports:

- `quoted(word)`: a word as a shell reads it back unchanged, held by a property test that hands each word to a real shell.
- `verbatim(text)`: a stranger's text shown letter by letter, from `change-text.ts:37`.
- `oneLine(text)`: every run of white space made one space, from `carry-out-planning.ts:34`, `propose.ts:154`, `ask-runtime.ts:89` and the places that write it inline.
- `counted(count, thing)`: a count with its noun, one or several; `some` (`evidence-room.ts:33`) goes, and the private `counted` of `evidence.ts:65`, which groups what was seen, takes another name.
- `clipTo(text, length)`: a text cut to a length with its mark, moved from `ask-runtime.ts:23` under the name it has.
- `sum(values)`, from `report.ts:187` and `report-ladder.ts:143`.
- `CountSchema`, the whole number that is not negative, from `report.ts:16`, `report-ladder.ts:4`, `summary.ts:28` and `service.ts:7`.
- The one function that makes text plain is added to this file by `#1942`, not by this group.

A history:

- `History` is `readonly [StoredEvent, ...StoredEvent[]]`, declared in `history.ts`; the two private types of that name, in `evidence.ts:45` and `evidence-ladder.ts:8`, go.
- One function of `log.ts` makes it: from the events a store answered, a `History` or nothing.
- The name `historyOf` is taken by the test support, so that function takes another.
- `logOf` keeps answering a plain list, since a log may hold no event.
- `StreamReading.history` (`front.ts:162`) and the open streams of a pass (`run.ts:51`) are a `History`, made once where they are read.
- A function that reads the first event takes a `History` and checks nothing.
- A function that only folds or searches keeps taking `readonly StoredEvent[]`: `stateOf`, `usageOf`, `sessionsOf`, `failedAttempts`, `madeBy`, `lastFindings`, `changedNothing`.
- A caller that hands the events of a store straight to a reader of the first event narrows them first, on its one line: `dispatch.ts:102`, `change-record.ts:99`, `inbox.ts:133`, `handle-command.ts:170`.

The opening of a stream:

- `openedAs(history)` answers the whole opening: `own`, `autonomy`, `intent`, `by`, `command`, `askedIn` and `restsOn`.
- Its answer still fits the kernel's `Opening`, which keeps its two fields, so `policyOfStream(policy, openedAs(history))` reads as today.
- `ownOpening`, `restingOn`, `autonomyNamed` and `openingOf` go; `originOf` stays.
- `intent` is absent only when the first event is neither `StreamOpened` nor `StreamPlanned`, which the rules of the kernel never write; a reader then names the stream by its id, as `titleOf` does.
- For a log with no event, `handleCommand` holds the stream to the policy as it is, as today.

Sessions, and the types of three readings:

- `history.ts` of the application owns the sessions: `sessionsOf` and `usageOf` keep their names, and one more function says what the session behind one event consumed.
- `sessionsIn` (`report.ts:149`), the loop of `consumedIn` (`summary.ts:119`) and the list of seventeen names in `packages/cli/src/history/history.ts:248` go.
- A `Notice` is a union by `ending`; the JSON that a notice is sent as does not change by one key.
- The `status` and the `gate` of a summary are the kernel's types, and an outcome is named, never told by a key that is missing.
- `evidenceOf` (`evidence.ts:202`) fits forty lines, cut by the five families of events of `#1922`.

## Decided

| The point                             | What is taken                                                                   | Why                                                                                                         | It rests on, under `packages/application/src/`              | To change later                                  |
| ------------------------------------- | ------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------- | ------------------------------------------------ |
| Where a `History` is made             | One narrowing function of `log.ts`; `logOf` and the store port stay as they are | A log may hold no event: a command to a stream that does not exist yet, and a first row that cannot be read | `handle-command.ts:170`; `log.ts:88`; `ports.ts:93`         | Cheap                                            |
| The home of the helpers               | `text.ts` of the application                                                    | Every adapter and the command line already depend on the application: no new edge between packages          | The owner's decision; `index.ts:1`                          | Costly: every importer moves                     |
| The names of the helpers              | The names the trunk has; `counted` and `clipTo` where two names meet            | Fewer lines change in the files that most units edit                                                        | `packages/cli/src/shared/format.ts:26`; `ask-runtime.ts:23` | Cheap until the sweep of names, which may rename |
| The type of an opening                | The application's, wider than the kernel's `Opening`                            | A change of the kernel's type waits for the owner and buys nothing                                          | `packages/kernel/src/policy/request.ts:6`                   | Cheap                                            |
| `#1941` before the net of the package | Taken                                                                           | Units that protect a shell wait for `quoted`, and its property test holds the copy that stays               | Judgment                                                    | Cheap                                            |
| A first event that opens nothing      | `intent` may be absent; no reader throws                                        | A reading never fails for one stream                                                                        | `label.ts:17`                                               | Cheap                                            |

## What each unit leaves alone

- No unit changes a sentence of a fact that boros gathers about its own work: the words are compared until `#1940` is in, and `#1995` comes after it.
- `#1941` removes the copies of the application only; `some` and `counted` give the same text.
- The copies of the command line and of the forge adapter are `#1942`'s; the three of the fenced adapters, and `oneLine` in `packages/adapters/workspace-git/src/seal/seal-message.ts:23`, are `#1993`'s.
- `#1957` changes no behaviour and no port: its tests pass unchanged.
- `#1959` also rewrites the reader of `packages/api/src/views.ts:132`, before `#1960` moves that file.
- `#1958` comes after `#1943` has moved the sentences of the command line, and leaves them as they are.
- `#1994` changes the types and one branch of `packages/adapters/issues-github/src/issues/comments.ts`; the reference file of the summary records the two closed lists.
- `#1995` removes the `default` arms of `evidence.ts:127` and `work.ts:42`; those of `evidence-ladder.ts:53` and `report-ladder.ts:116` are `#1953`'s.
- `#1996` changes callers only; the two exports of the kernel are `#1962`'s.
- A probe of a state by the name of a field is `#1961`'s, and the type `StateIn` of the kernel is `#1949`'s.

## Out

- A store that answers a `History`: the port and its adapter stay.
- A text helper that only the kernel needs.
- New numbers in the report and new facts in the evidence.

## Not settled

- **How many checks of a first event go.**
  The issue counts eighteen and one marker; they were not counted again against the trunk.
  `#1957` removes what the type makes dead, and says the count it found.
- **The copy of `oneLine` in the git adapter.**
  No issue names it; this note gives it to `#1993`, which is by hand in the same package.
- **The lint rule for a line built for a shell.**
  It waits for `#1993` and is written by hand with it.

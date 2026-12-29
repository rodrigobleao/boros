# The API promises a view of the work, and the events of the log stay free to change

This group makes the HTTP API something a screen can be built against.
When all of it is in, the application owns what a stream and an event look like to a person, the API answers that view and every refusal as data, and each route is held by a reference file.
The raw event leaves boros only on request, and no unit here changes an event.

## The work

In the order a release by readiness reaches them.

- `#1828`, first part: a listing reads the streams once. T2. After nothing.
- `#2053` boros listens only on this machine. T2. After nothing; no fixed order with the pivot of `server.ts`.
- `#2012` one reference file for each route, and every kind of problem is listed. T1. After this note. **Pivot of the reference files.**
- `#2016` a handler is handed the front, a parsed query and a route from a table. T2. After `#2015` and `#2012`. **Pivot of `packages/api/src/server.ts` and `handlers.ts`.**
- `#1943` the application says each event in one line. T2. After `#1942` and `#1922`. **Pivot of `packages/cli/src/history/history.ts`.**
- `#2046` the words for a refusal and for a parked stream live in the application. T2. After `#1943`.
- `#1960` the application owns the view of a stream. T2. After `#1943` and `#1959`. **Pivot of `packages/api/src/views.ts`.**
- `#2050` a refused order and a wrong field are data. T2. After `#2016` and `#2046`.
- `#2051` a key guards the body it was sent with. T2. After `#2050`.
- `#2017` an event answered is a view, and the raw event only on request. T2. After `#1960`, `#2012`, `#2016`.
- `#2055` a card says its phase and the orders its stream takes now. T2. After `#1960`, `#2046`, `#2016`.
- `#2052` every request leaves one line. T2. After `#2016`.
- `#2054` a token may be one that only reads. T2. After `#2016`.
- `#1828`, second part: the API can be asked for less. T2. After `#2017` and the first part.
- `#2018` the feed carries the card, says when it has caught up, and serves every project. T2. After `#2017`.
- `#2049` the command line says a refusal with the application's words. T2. After `#2046` and `#2048`.
- `#1828`, third part: what a card needs is kept with the stream. T3, later, and only if the use of the screen asks for it.

## The shape when it is done

In the folders of `packages/application/src/`, exported by its `index.ts`:

- `said.ts` holds the line of each event: `said` and `outputOf` as `packages/cli/src/history/history.ts` has them, cut by the five families of events of `#1922`, with no `default` arm.
- A line is plain text when it leaves the application: it goes through the one function of `#1942`.
- `words.ts` holds `REFUSALS`, moved from `packages/api/src/steering.ts`, and the words for each `ParkReason`; each is a record over the kernel's union, so a new reason does not compile without its words.
- `view.ts` holds `StreamViewSchema`, `StreamView` and `viewOf`, moved from `packages/api/src/views.ts`: the one view of a stream.
- The view holds everything the card and the status line of the command line show, so neither entry reads a `StreamState`.

What the API answers:

- A card is the view, whole: the API adds nothing to it and takes nothing from it.
- An event view is `{ stream, sequence, type, at, said }`, where `sequence` is the place of the event in its stream.
- The events of a stream answer `{ cursor, events }`, each event a view; `?after=<sequence>` gives the later ones; `?raw=true` gives each event in the log's own shape.
- A message of the feed has `id: <cursor>` and `data: { cursor, stream, sequence, type, at, said, card }`, the card as it is after that event.
- After the first reading that comes back not full, the feed sends once `event: caught-up` with `data: { cursor }`.
- `GET /v1/feed` follows every project and takes `?project=`; `GET /v1/projects/{project}/feed` stays and carries the same message.
- The board answers `{ cursor, at, streams }` and takes `?open=true` and `?endedSince=<instant>`.
- The board and a card carry `ETag: "<cursor>"` and answer 304 to `If-None-Match`, decided before any stream is read.
- A card gains `phase`, `orders` and `reasonSaid`, the words for its `reason`; its `status` is a closed list of twenty: the statuses of the kernel but `absent`.
- `orders` has `cancel`, `resume` and `authorize`, each `{ taken: true }` or `{ taken: false, reason, said }`.
- A problem of the kind `order-refused` carries `reason` and `streamStatus`; `unreadable-request` carries `errors`, one `{ field, message }` for each wrong field, beside `detail`.
- The kinds `order-refused`, `name-taken`, `cursor-after-end` and `key-reused` take the place of `conflict`, all with status 409; `read-only-token` and `wrong-host` are new.
- A token of the access file may say `readOnly: true`; a file written before reads as today.

The phase of a card, from its status:

- `waiting`: queued, ready.
- `working`: planning, running, diagnosing, replanning, analyzing, sealing.
- `judging`: verifying, checking, assessing, reviewing.
- `entering`: integrating, reverifying, proving.
- `yours`: parked, and `orders.authorize` is taken.
- `stopped`: stopping, every other parked stream, inconsistent.
- `done`: merged, divided.

In `packages/api/src`:

- `reference/` holds one JSON file for each route, named by the `id` of the route, with the operation as the document describes it.
- A shape that several routes answer is a named schema of the document with a reference file of its own, and a route file points at it: `Card` and `Problem`.
- The log's own event is the named schema `StoredEvent`, which is in no reference file.
- A handler is handed `front`, the functions of the application it may call, declared in `route.ts` and bound once in `createApi`; no handler is handed a port.
- `reads.ts` and `checkup.ts` are folded into `handlers.ts`.

## Decided

| The point                        | What is taken                                                                                                           | Why                                                                                                                    | It rests on, under `packages/`                                                                                   | To change later                         |
| -------------------------------- | ----------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------- | --------------------------------------- |
| What an event is on the wire     | A view; the log's shape only with `?raw=true`, documented as one that may gain fields                                   | Every change of an event would be a change of the API                                                                  | The owner's decision that the API publishes a view; `api/src/routes.ts:31`                                       | Costly once a screen reads it           |
| The place of an event in a view  | `sequence` in every view; `cursor` on a feed message and once on the answer of a stream's events                        | The store answers a cursor only for a reading of a project                                                             | `application/src/ports.ts:93` and `:141`; `kernel/src/envelope/event.ts:17`                                      | Cheap to add a cursor; costly to rename |
| Who owns the schema of a card    | The application; the card is the view whole                                                                             | One view for the API, the command line and a screen; the application already owns what `/service` and `/report` answer | `api/src/routes.ts:45` and `:159`                                                                                | Costly                                  |
| The kinds of a conflict          | Four kinds replace `conflict` in one unit                                                                               | A client tells refusals apart by `type`; the API has no caller but its tests                                           | `api/src/problem.ts:74`, `steering.ts:43`, `handlers.ts:54`, `feed.ts:49`                                        | Cheap now, costly with a screen         |
| Which orders a stream takes      | The application calls `decide` with the state, the bare order and the policy the stream is held to, and records nothing | The rule stays in the kernel; `handleCommand` is not called                                                            | `kernel/src/decide/decide.ts:58`; `kernel/src/policy/request.ts:28`; `application/src/log/handle-command.ts:178` | Cheap                                   |
| `yours`                          | Parked and `authorize` is taken, from the same call                                                                     | The phase and the orders cannot disagree                                                                               | `kernel/src/decide/decide-steering.ts:87`                                                                        | Cheap                                   |
| The layout of the reference      | One file a route, one a shared shape                                                                                    | A unit meets only the units of its route; a card changed once rewrites one file                                        | Judgment; nobody measured it                                                                                     | Cheap                                   |
| Writing a reference file again   | The test writes it under `-u`: `pnpm exec vitest run <the test file> -u`, and its failure names that command            | A script in a package file would make this unit touch a judge                                                          | `kernel/src/plan/risk.ts:114`                                                                                    | Cheap                                   |
| The reference files and the tier | They are not among the paths that judge a change                                                                        | A meant change of an answer rewrites its file in the same change and is read there                                     | Judgment                                                                                                         | Cheap: a line of the policy             |
| One feed for every project       | It reads each project with `eventsAfter` and never moves past the last event of a reading that came back full           | No change of the store port                                                                                            | `application/src/service/follow.ts:35`; `application/src/ports.ts:141`                                           | Cheap                                   |

## What each unit leaves alone

- No unit changes an event, a command or a file of the kernel.
- `#2012` pins what the trunk answers that day; it changes no answer.
- `#2016` changes no answer: its tests pass unchanged and no reference file moves.
- `#1943` changes no sentence: the command line prints what it printed, and the cleaning of text is `#1942`'s.
- `#1960` moves the card as it is: it may add what the status line reads and the card lacked, and nothing the card says today changes.
- `#1960` leaves the probes of a state where they are: `#1961` clears them.
- `#2046` leaves the command line alone: `#2049` switches it.
- `#2053` and `#2054` change what boros refuses, and no shape but `readOnly` and their two kinds of problem.
- The status answer, `GET /v1/status`, and the trouble on a card belong to the note `operation`.
- The store adapter belongs to the third part of `#1828` and to `#2019`.

## Out

- A page served by boros, and where it keeps its token.
- Roles, and a limit on how often a caller may call.
- A raw form of the feed.

## Not settled

- **What a gate printed.**
  The owner's list for a view has no place for it, and the command line prints it under the event (`outputOf`).
  Meanwhile a view carries none, and a client reads it with `?raw=true`.
  Adding it later is one more field.
- **Where the digest of a body is kept** (`#2051`).
  The id of a command is made from the key alone (`packages/application/src/service/front.ts:84`).
  The unit first looks for a way that leaves the store port as it is.
  If the tables of the store must change, it stops and says so, since that change waits for the owner.
- **Whether one file a route clashes less than one file.**
  It follows from how the files are made, and nobody measured it.
  The first units that change an answer show it.
- **One name, `said`, for two fields.**
  An event view says its line as `said`, and the answer of an interview names `said[]` what the command itself settled (`docs/design/interview.md`); both are answers of the API.
  Meanwhile both stay as written; which one is renamed is the owner's, and it is cheap until either is built.

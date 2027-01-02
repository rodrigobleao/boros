# One answer says whether boros is well, and the report gives the numbers the log holds

This group lets the owner, a script and a screen ask one thing: is boros working, and does anything wait for me.
When all of it is in, one answer of the API and one flag of `boros status` say pass, warn or fail from at most seven named checks, the look at an installation can warn, and the report counts streams, cost and refusals from the log.
A number that cannot be read says so, and never says zero.

## The work

In the order a release by readiness reaches them.

- Six streams already asked of boros, each as its request says, since a seventh, `facts-said-right` (`#1855`), is in the trunk at `61dbf987`: `look-cost` (`#1856`, T3), `backup-by-itself` (`#1852`, T3), `troubles-shown` (`#1851`, T3), `disk-floor` (`#1853`, T3), `old-evidence-pruned` (`#1854`, T3), `improve-park-says-gate-output` (T2).
- `#1818` the report of the soak test is written down. T0, by hand.
- `#2067` the report gives what the log holds about streams. T2. After `#1941`, `#1958`, `#1996`, `#1923` and `look-cost`. **Pivot of `packages/application/src/reports/report.ts`: it opens the layout of one file for each group of numbers.**
- `#2007` a finding of the look can warn. T2. After `backup-by-itself` and `disk-floor`. **Pivot of `packages/cli/src/doctor/doctor-parts.ts`: the parts of other notes come after it.**
- `#2068` the report gives what the log holds about cost and reading. T2. After nothing.
- `#2069` refusals are counted by the rule that refused. T2. After nothing.
- `#2070` the report counts the rounds of the mutation gate and a run that was lost. T2. After `look-cost` and `#2038`.
- `#2071` one answer says whether boros is well. T2. After `troubles-shown`, `#2067`, `#2007`, `#1960` and `#2016`.
- `#2072` `boros status --check`, and a status of its own for a refused order. T2. After `#2071` and `#2048`.

`#2068`, `#2069` and `#2070` add to the layout that `#2067` makes, so they come after it.

## The shape when it is done

The report, in `packages/application/src/reports/`:

- `report.ts` keeps `WorkReportSchema` and `reportOf`; each group of numbers is a file beside it, as `report-ladder.ts` is: its schema, its function over the histories, and one key of the report.
- The groups and their keys: `report-attention.ts` and `attention` (`#2067`), `report-cost.ts` and `cost` (`#2068`), `report-refusals.ts` and `refusals` (`#2069`), `report-unrecorded.ts` and `unrecorded` (`#2070`), `report-rework.ts` and `rework` (`#2332`).
- A unit that adds a group edits `report.ts` in two places: the key in the schema and the call in `reportOf`.
- `#2067` also lets a request say `corrects` (`WorkRequestSchema`), which it counts, as `docs/design/log-and-formats.md` gives it.
- The lines of a group in `boros report` are one function of the command line, as `ladderLines` is.
- `#2067` moves `reportLines` and `ladderLines` out of `packages/cli/src/commands/commands.ts` into `packages/cli/src/reports/report-lines.ts`, which holds the lines of `rework`, and the later groups add there.
- A number that may fail to be read is `{ status: "known", value }` or `{ status: "unavailable", why }`.
- A list that was cut carries `cut`, how many entries were left out.
- A function of a group reads no clock: it is handed the instant, and sorts what it lists, so the same log and the same instant give the same bytes.

A refusal and its rule:

- A refusal is one `GatesFailed` event; its `gate` is always known, and its `detail` holds the end of what the gate printed.
- The rule is the name that a table of forms finds in `detail`; the table is in `report-refusals.ts` and starts with the form of `tools/verify/src/finding.ts:9`.
- A refusal in which no form finds a name is counted under its gate as one that named no rule, and is never dropped.
- "Refused again" is the next `GatesFailed` of the same stream and step with the same rule.

The look:

- A finding is `ok`, `warn`, `wrong` or `absent`; `warn` carries `advice`, as `wrong` does.
- `canWork` stays "nothing is wrong", so `boros doctor` ends with 1 only for `wrong`.
- A new part is one more line of `partsOf`, in the order its findings are told.

The answer, `GET /v1/status`, made by one function of the application that `boros status --check` also calls:

- It answers `{ status, at, checks }`; a check is `{ name, status, seen }`, with `advice` when it is not `pass` and `since` when there is an instant to say.
- `status` is `pass`, `warn` or `fail`; the whole is the worst of its checks.
- `fail` is "boros does not work or cannot start work"; `warn` is "something waits for its owner".
- The function is `readHealthOfBoros`, in `packages/application/src/health/health-of-boros.ts`; its five checks and their limits are in `docs/architecture.md`, under "Dying at any moment".
- It reads the store and this machine, and never a remote or a forge.
- `/healthz` stays, and means only that the process answers.

| Check             | It reads                                                               | Not `pass` when                                                                                                 |
| ----------------- | ---------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------- |
| `the work`        | Whether a boros holds the data folder, and when a pass last ended well | `fail`: no boros is at work, no such pass is known, it is older than `health.passMinutes`, or it cannot be read |
| `the last backup` | The newest backup dated until now                                      | `warn`: none is there, it is past `backup.everyHours` and the look that takes a due one, or it cannot be read   |
| `the disk`        | The free space, against `disk.floorGigabytes`                          | `fail`: it is under the floor; `warn`: it cannot be read                                                        |
| `the queue`       | The standing stops of the queues of the projects                       | `warn`: the queue of a project is stopped; `fail`: the store cannot be read                                     |
| `the version`     | How the commit that runs stands                                        | `warn`: it is on trial, it did not prove itself and stays, or it cannot be told                                 |

The command line and the card:

- `boros status --check` prints the word and the checks that are not `pass`.
- It ends with 0 for `pass`, 4 for `warn` and 1 for `fail`; an order that the rules of a stream refused ends with 3.
- The two new statuses are `EXIT_REFUSED` and `EXIT_WARN`, beside the three of `packages/cli/src/constants.ts:24`.
- The view of a stream whose log cannot be read gains `trouble`, the words of the open trouble about its log.

## Decided

| The point                          | What is taken                                                                                                                                              | Why                                                                                                                                                  | It rests on                                                                | To change later                                           |
| ---------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------- | --------------------------------------------------------- |
| The words of the answer            | `pass`, `warn`, `fail`; the look keeps `ok`, `wrong`, `absent` and gains `warn`                                                                            | The look says whether a part is as boros needs it, the answer says whether boros is well; the look's words are already answered by `GET /v1/checkup` | `packages/application/src/installation/checkup.ts:54`                      | Costly once a screen reads them                           |
| How `--check` ends                 | 0, 4, 1; a refused order 3                                                                                                                                 | 2 already means a usage error, and 1 already means boros failed, which is what `fail` says                                                           | `packages/cli/src/constants.ts:24`                                         | Costly once scripts read them                             |
| The limits of the checks           | Values of the policy: `health.passMinutes`, which `#2071` needed, `backup.everyHours` and `disk.floorGigabytes`; the pace of the looks is a named constant | Each of them is something that the owner may want to tune                                                                                            | `packages/kernel/src/policy/policy.ts:192`; `AGENTS.md`, Values have names | Cheap: a constant moves into the policy in one small unit |
| The time a state allows            | `budgets.runMinutes` for a stream at work; no other state has a limit                                                                                      | It is the one limit of time the policy holds                                                                                                         | `packages/kernel/src/state/state.ts:202`                                   | Cheap                                                     |
| The rule of a refusal              | By gate always, by rule where a form finds a name, the rest counted as unnamed                                                                             | The guards of the trunk do not print their name in one form                                                                                          | `tools/verify/src/finding.ts:9`; judgment                                  | Cheap                                                     |
| Where a group of numbers lives     | A file of its own, and its printer out of `commands.ts`                                                                                                    | Thirteen units edit `report.ts` and eight edit `commands.ts`                                                                                         | `packages/application/src/reports/report-ladder.ts`                        | Cheap                                                     |
| A number that cannot be read       | A variant that says why                                                                                                                                    | Zero is a count that was read                                                                                                                        | Judgment                                                                   | Costly once the screen reads the report                   |
| What `warn` does to `boros doctor` | Nothing: it ends with 1 only for `wrong`                                                                                                                   | The service and scripts read that status today                                                                                                       | `packages/cli/src/commands/doctor.ts:65`                                   | Cheap                                                     |

## What each unit leaves alone

- A stream already asked of boros is as its request says; this note changes none of them.
- No unit changes a field that `WorkReportSchema` has today, or what `/healthz`, `/v1/service` and `/v1/checkup` answer, but for `warn`.
- No unit changes a sentence of a fact that boros gathers about its own work: `#2069` reads `evidence.ts` and leaves its words as they are.
- No number is a bound in a test: a test plants a case and reads the number.
- `#2068` adds the readings by the writer's own model; it changes no rule of the review.
- `#2007` cuts no log: the look warns of a service log that has grown, and the owner acts.
- `#2071` adds no part to the look; the one value it needed in the policy is `health.passMinutes`.
- `#2072` edits the entry of `status` and the constants; the entry itself is `#2048`'s, in the note `command-line`.
- The card, its phase and the kinds of problem are in the note `api`.

## Out

- Telling the owner by itself when the answer turns to `warn` or `fail`.
- A trouble that ended: `troubles-shown` was asked to keep the open ones, with when each was first and last told.
- Troubles among what a daily reading is told.
- Cutting or rotating the service log.

## Not settled

- **What the streams already asked left.**
  The troubles, the backup, the floor of the disk and the session of a look are not in the trunk as this note is written.
  `#2070` reads that code first; a number whose source is not there is left out.
- **How many refusals name no rule.**
  `#2069` counts it on the kept log and writes the share in its report.
  A form is added to the table only for a guard that the count shows.
- **The request of `improve-park-says-gate-output`.**
  It was not read; only its name is known.

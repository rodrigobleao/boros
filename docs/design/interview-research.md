# Research on the web: a run that reaches the web and holds nothing else

A decision of boros rests on the code of the project, on a rule of the project or on judgment, and on nothing outside.
This group lets a decision rest on a page, through a run of its own that has the web tools and nothing else, while the run that reads the code still has no web tool and reaches no host but those the policy lists.
When it is in, no run holds both the code and a web tool, a page changes nothing but a finding, and the threat model has a row, with its proof, for each fence that moved.

## The work

One issue, `#2111`, T3, after the second half of issue `#1834`, which takes the credential of the model out of what an agent's commands can read.
The owner decided on 2026-12-24 that research serves decisions of architecture too, not only the interview, and brought the fence and the findings forward: they no longer wait for the interview or its measurement.
For a decision, code and never the model says when it is worth research, by its kind: an interview of a project or of a feature, a point of an interview of a fix or of upkeep whose change is costly or one-way, a proposal of a restructuring that boros makes of its own work, the writing of a design note (`#2152`).
In the weekly reading the model says it: the agent that read the week may put a question on a finding, and research is made only for a week with a question that is left.
Code bounds that: it drops a question that may not leave the machine and those over `MAX_QUESTIONS_OF_WEEK`, and starts one run for all that are left, with a limit of time of its own (`packages/application/src/weekly/week-questions.ts` and `week-research.ts`).
A step of a plan, a review and a diagnosis ask for no research.
A question of research holds no name, path or text of the project, and code checks each one against the names of the repository before it leaves (`#2151`).
This note cuts it in three parts, each a change that can enter the trunk alone, in this order; the first two are in the trunk.

1. The fence: a run may be a research run. T3. The run contract, the Claude adapter, the scripted runtime, the paid probes, the rows of the threat model. In the trunk (`c51e1f55`).
2. The findings: the typed answer of a research run, its fitting, the source of kind `page` and its check. T2. Pure, in the application; after part 1. In the trunk (`b13b7bea`, `c2c21d8b`).
3. The use: an interview is given research by the kind of what was asked and by the cost of change, under caps of the policy, and is handed the findings as data. T3. After parts 1 and 2, and after the run of an interview (`#1918`, `docs/design/interview.md`).

## The shape when it is done

A source file named here without its folder is in `packages/adapters/runtime-claude/src/`, but for `run-contract.ts`, which is in `packages/application/src/agent/`.

**What is kept apart.**

- A research run has the tools that search the web and fetch a page, and no other: no shell, and no tool that reads, lists or changes a file.
- Any other call is refused by boros in the place of a person, as it is today (`packages/adapters/runtime-claude/src/approver.ts:95`).
- It stands in a folder that the adapter makes empty for it and removes afterwards, never in a repository or a workspace, whatever path its request names.
- It is told the questions and how to research; it is handed no code, no guide, no map and no word of the owner's command.
- The run that reads the code gets no web tool, and its shell reaches no host but those of the owner's list, as today (`constants.ts:7`, `options.ts:166-170`).
- Research opens no host in the isolation: `isolation.allowedDomains` stays the owner's list, and every other run and every gate reach what they reached before.
- From the code to the web go questions only: as many as the cap allows, 200 characters each, on one line, each kept on record with the answer.
- From the web to the code go findings only, as data: a `claim` (300 characters), an `address` (`http` or `https`, as `PlaceSchema` takes one, `packages/kernel/src/plan/place.ts:15-20`) and a `quote` (300 characters); over the cap, the first are kept.
- Findings are handed over under a line that says they are data, in the form of `printedBy` of `#2104` (`docs/design/agent-texts.md`), with what a person cannot see taken out by `harmless` of `text.ts` (`docs/design/exits.md`).
- Whatever a page says, a research run can only answer: boros reads its typed answer and what the runtime saw it fetch, and nothing else of it.

**The contract** (part 1).

- `access` of a run request gains a third value, `web`, beside `write` and `read` (`packages/application/src/agent/run-contract.ts:147`), and `research` joins the purposes (`:115`).
- The contract refuses `research` without `web`, and `web` without `research`.
- Each place that reads `access` answers for every value in a `switch` with no default, so that a new value does not compile until each place decides (`options.ts:56-123`, `approver.ts:73-105`, `claude-runtime.ts:96-104`).
- The report of a research run says what the run fetched, as the runtime saw it: each address, whether it answered, and the text the fetch gave the run, cut to a size.
- The report holds that list since part 1 (`run-contract.ts:189-196`, `run-fetches.ts`). The Claude adapter fills it from each call of the fetch tool and its result, as Claude Code sends them, and never from what the model says (`fetches-seen.ts`); a fetch answered when the tool says its status was 2xx, and one refused, failed or never returned did not.

**How an interview uses it** (parts 2 and 3).

- The first answer of the run that reads the code says in `asks` the kind of what was asked, and may ask for research: `lookUp[]`, each entry a question and the id of the point it is for, or no id when it is for how others do this or for what could be better; the brief asks that a question name nothing of the project.
- Code decides from the kind, and no field of an answer says how deep: a `project` always gets research, at `deep`, and a `feature` always, at `standard`.
- So the first answer of a `project` or a `feature` asks one question at least, and one with none is refused as any answer that is short of what was asked.
- A `fix` and `upkeep` get it by the cost of change of their points: none when nothing is asked or no point is `costly` or `one-way`; `standard` when the costliest point is `costly`; `deep` when a point is `one-way`.
- The owner may ask for research, or refuse it, for one command, and the brief says so: refused, none is made, whatever the kind; asked for, a `fix` or `upkeep` that would get none gets `standard`, and its first answer asks one question at least.
- The model says the kind, and code says how much is spent.
- The policy gains `research`: for `standard` and for `deep`, the most questions, searches, fetches, findings and minutes, each with a declared range.
- The first values are 3 searches, 6 fetches and 5 minutes for `standard`, and 5, 12 and 10 for `deep`; the questions and the findings start at the number of fetches.
- One research run is made for an interview, by `routes.research` or else by whoever answers the interview, with the text `packages/cli/skills/research.md`, which the weekly reading already gives its own research run.
- Then the session of the run that reads the code is picked up with a follow-up (`run-contract.ts:100-107`, `:137-138`), is handed the findings, and answers the whole answer again.
- A source may then be of kind `page`: an address and a quote.
- It is kept only when the report says that address was fetched and answered, and the quote, of 12 characters or more, is in the text that the fetch gave; otherwise the point or the improvement becomes `judgment`, and the answer says so.
- What others do is said in `market[]`, each entry with a source of kind `page` held to the same check; one that fails it is left out, and the answer says how many were.
- An interview that gets no research is one run, with no second session, and its answer says that none was made.

**The rows of the threat model**, each added by the part that builds its control.

| A row for                                                          | What boros refuses or keeps apart                                                  | Its proof                                                                                                                                                                  |
| ------------------------------------------------------------------ | ---------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| A run that reads the web reaches the code of a project or a secret | No shell, no file tool, an empty folder, a short list of variables (part 1)        | Tests of the options and of the approver; a paid probe that asks a real research run for a file, a command and its own environment, and sees from outside that it got none |
| A page tells a run what to do                                      | The run can only answer, and its findings are data to the next run (parts 1 and 3) | A scenario with the scripted runtime: such a page changes nothing but a finding                                                                                            |
| A point rests on a page that does not say it                       | The check of kind `page` (part 2)                                                  | A test for an address that was not fetched, and one for words that the fetch did not give                                                                                  |
| Research goes on spending                                          | The caps of the policy, and the limits of one run (part 3)                         | A property over the caps                                                                                                                                                   |
| Words of a project leave with a question                           | The count and the size of the questions, and the record of each (part 3)           | A test of the count and the size; what a question says has no proof, and the row says so                                                                                   |

## Decided

| The point                               | What is taken                                                                                                                                               | Why                                                                                                                                                                                                                            | What it rests on                                                         | To change later           |
| --------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------ | ------------------------- |
| What leaves the machine                 | The questions, written by the run that read the code                                                                                                        | The research run must be told what to look for, and that run alone knows                                                                                                                                                       | Judgment                                                                 | One-way for what was sent |
| What gives a run the web                | The web tools of the vendor, in a run that has nothing else                                                                                                 | One isolation serves every run and every gate, so a host opened for research is opened for the code an agent wrote; a fetch program of boros needs a port, an adapter and a key                                                | `packages/cli/src/commands/compose.ts:71-80`; judgment                   | Costly                    |
| Where the fence is written              | In the run contract, as a value of `access`                                                                                                                 | What a run may reach is read by every runtime, and a run that both writes and reaches the web cannot be written                                                                                                                | `run-contract.ts:114`, `:147`; `AGENTS.md:67`                            | Costly                    |
| What a `page` source is checked against | The text that the fetch gave the run                                                                                                                        | The fetch tool of the pinned SDK answers a text made from the page, not the page, and boros holds nothing else                                                                                                                 | The types of the pinned SDK; judgment                                    | Costly                    |
| A list of hosts for a research run      | None                                                                                                                                                        | A search under a list finds nothing, and the strict list of the pinned SDK (0.3.354) holds shell commands only; the run is kept safe by what it does not hold                                                                  | `packages/adapters/runtime-claude/package.json:14`; `options.ts:166-170` | Cheap to add              |
| Who decides the depth, in an interview  | Code, from the kind that the model says and, for a fix and upkeep, from `change` of the points; the owner may ask for research or refuse it for one command | No model is trusted to say how much it may spend; the answer to a project or a feature rests on what the market does, and a small change that can be undone gets none unless it is asked for; decided by the owner, 2026-12-29 | The owner's decision; judgment, for a fix and upkeep                     | Cheap                     |
| The caps                                | Values of the policy; the first ones are those of the one published procedure that bounds research                                                          | The owner tunes them without programming                                                                                                                                                                                       | `AGENTS.md:41`; not measured                                             | Cheap                     |
| How the code run takes the findings     | Its session is picked up                                                                                                                                    | It already read the code; a new run would read it again                                                                                                                                                                        | `run-contract.ts:100-107`                                                | Cheap                     |
| One unit or three                       | Three parts                                                                                                                                                 | The fence can enter and be probed before anything uses it; part 2 is pure and needs no word of the owner                                                                                                                       | Judgment                                                                 | Cheap                     |

## What each part leaves alone

- Part 1 adds no use case and no schema of an answer, and leaves the isolation, `packages/cli/src/installation/settings.ts` and the tools of every other run as they are: the test at `options.test.ts:48` still holds for them.
- Part 2 calls no port and no adapter, and leaves the three kinds of source and their check as `#1914` made them.
- Part 3 moves no fence, and leaves an interview without research, the limits of its answer and what is shown as `docs/design/interview.md` says.
- No part touches the home of an answer (`#2108`), accepting (`#2110`) or the edge between streams (`#2109`).

## Out

- The web for any other run: a planner, a step, a review, a look, a diagnosis, a gate.
- A host opened in the isolation for research, a key of a search service, a fetch program of boros.
- A run that holds both: the code or a file, and a web tool.
- Research that anything but an interview or the weekly reading starts, and a second research run for one interview.
- A preference of the owner learned from a page or from what a tool returned.
- A list of sites that are trusted, and a store of pages.

## Not settled

- **Whether the caps hold**: the first values of the caps are not measured; the first real uses, by the interview and by a design note, give their numbers.
- **Whether a session with the web tools and no shell can read its own environment some other way**: no file read here says; the probe of part 1 finds out, and part 1 does not enter while the probe shows that it can.
- **Whether the calls of a tool and what they returned reach the adapter**: found in part 1, they do. In the pinned SDK (0.3.354) a message of the agent carries each call as a `tool_use` block with its address, and Claude Code answers it with a `user` message that holds a `tool_result` block, the text the run was given, and `tool_use_result`, the output of the tool, whose `code` is the status of the fetch (the types `SDKUserMessage` and `WebFetchOutput` of the SDK that `packages/adapters/runtime-claude/package.json:14` pins). The schemas of `messages.ts` and `fetches-seen.ts` read them, as `observer-fetches.test.ts` shows, so a `page` source is checked against the text and not by its address alone.
- **Where a search of the vendor is carried out, and what a query carries with it**: not said in the files of the pinned SDK; meanwhile the questions are counted, cut and recorded, and the row of the threat model says it is open.
- **What a question says**: a sentence to a model is not a fence, and nothing checks a question of an interview for a name of the project, as `packages/application/src/weekly/week-questions.ts` does for those of the weekly reading; meanwhile each question is kept with the answer, where the owner reads it.
- **The caps**: first values, not measured; they are in the policy so that the first real interviews can move them.

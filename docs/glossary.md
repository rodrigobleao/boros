# Glossary

boros is named after the ouroboros, the snake that eats its own tail: it builds software and builds itself. Its
words come from the snake.

| Word | Meaning |
| --- | --- |
| **boros** | The system, and the chat you talk to in each project |
| **heart** | The daemon on your Mac that runs everything |
| **head** | The agent behind a project's boros chat; one per project. The **global head** is the home chat |
| **lick** | The interview: anything you type is treated as a request and boros asks until nothing important is open |
| **flick** | Internal: a quick look at the project to answer or plan without changing anything |
| **fang** | An agent executing one card in its own worktree |
| **chew** | The agent that reviews a card's pull request |
| **swallow** | Internal: merging a reviewed card |
| **digest** | Internal: after a merge, the card report goes to the issue and general lessons to the prey |
| **bite** | Run the next ready card (or a named one) |
| **eat** | Run as many ready cards as allowed |
| **bask** | Pause a project after the running cards |
| **rattle** | Ask for status |
| **shed** | Release a version (tag `vX.Y.Z`) |
| **evolve** | Update the prey items a project adopted, and offer new ones |
| **strike** | Port an implementation from another repository or a recipe, adapted to the project |
| **milk** | Extract an implementation from a project into a prey recipe |
| **hatch** | Create a new project |
| **coil** | Adopt an existing repository |
| **prey** | The `boros-prey` repository: validated skills, guidelines, processes and recipes recommended to projects |
| **evidence** | Why an item is trusted: CI green at a recipe's commit, and the projects and first-pass cards that used it |
| **recipe** | A reference implementation pinned to a commit, with what must not change when ported |
| **brain** | boros's own rules and control skills (`brain/`), never copied into projects |
| **Fangs** | The sidebar list of agents working now |
| **Trail** | The history of agents whose card ended |
| **Board** | The project's cards (GitHub Projects) |
| **Feast** | The screen that shares the usage window between projects |
| **Always Feasting** | Using quota that would be lost before each reset, while you are away |
| **Today we are feasting** | Lets Always Feasting run even while you are active |
| **spec** | A request written in the Spec Kit format in its repository (`specs/<NNN>-<name>/`): `spec.md`, `plan.md` and `tasks.md` |
| **phase** | A group of tasks in a spec's `tasks.md` (Setup, Foundational, one user story, or Polish); each becomes one card |
| **card** | One unit of work: one repository, a write scope, dependencies, acceptance criteria, risk and budget |
| **write scope** | The files a card may change (`repo:glob`); two cards with overlapping scopes never run together |
| **lease** | The lock a running card holds on its write scope |
| **sweep ledger** | Small findings of fangs (documentation drift, cleanups) recorded per project instead of becoming FIX cards; a bug, or a finding that blocks anything, is always a card |
| **supervision** | The heartbeat boros keeps on every agent attempt: it reads what the agent does, and nudges, restarts or gives up an agent that stops making progress |
| **attempt** | One run of an agent session under supervision, from its first supervised turn until it ends or is given up; a wrap-up resumes the same attempt |
| **attempt state** | What an attempt does now, shown on the board and in the card modal: working, running a tool, waiting for the model, for quota, for the network or for the user, or stalled |
| **stalled** | An attempt with no progress for `supervision.stallMinutes` (a tool: no CPU and no output for `supervision.toolStallMinutes`); waits never count |
| **waiting state** | Board only: a card in progress or review with no progress for 10 minutes shows why (quota, network, an answer, or its CI failing on a test that fails on other cards), since when, and the card fixing it; a moving card shows none |
| **ladder** | What the supervision does with a stalled attempt, step by step: nudge, kill and resume, escalate; at the attempt cap, resume with a wrap-up, then escalate |
| **attempt cap** | The most active time one attempt may take (`supervision.attemptCapMinutes`) before it must wrap up |
| **handoff** | The pack that lets another model or a later session continue a card |
| **frozen contract** | An interface (API, schema, event) in code whose producing card is done; consumers may then run in parallel |
| **risk** | low, medium or high; high needs your approval to merge |
| **tier** | A runtime's reasoning, standard or fast model; an action uses its tier's model unless it picks one of its own |
| **routing matrix** | Who plays each role at each card risk: an ordered chain of AIs per cell, the row default when a cell is empty |
| **chain** | A cell's AIs in order: the first usable one plays the role, the next ones take over when it is unavailable |
| **effort** | How hard the model thinks (low, medium, high, xhigh, max), chosen per action; runtimes without it ignore it |

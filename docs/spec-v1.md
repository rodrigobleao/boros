# boros v1 — Specification

Status: **approved** · 2026-12-03 · Owner: Rodrigo · Revision 1: poison replaced by the project's standard files and the prey (§5) · Revision 2: decoupling (§6) · Revision 3: project lessons in their own pull request (§7)

boros is a personal, local-first system that plans, builds and evolves software projects with AI agents. Projects stay standard: their knowledge lives in their own repositories, in the files every AI coding tool already reads (`AGENTS.md`, `CLAUDE.md`, `.claude/`, ADRs). boros brings a **prey** of recommended skills, guidelines, processes and recipes that each project may adopt, and the machinery to plan, run, review and merge the work.

---

## 1. Decisions

### Scope and model

| # | Decision |
| --- | --- |
| 1 | v1 scope: full loop (lick, bite, eat, shed, evolve, rattle, bask), `strike` (port an implementation), `milk` (extract a recipe), `hatch` (new project), `coil` (adopt existing repo), parallel execution with worktrees, second model, web UI on localhost and phone. **No evals** in v1 (gap accepted). |
| 2 | Personal use only. One set of AI accounts. No profiles. |
| 3 | A **project** has one or more code repositories. One **head** (boros chat) per project, plus a light **global head** on the home screen for cross-project questions and `hatch`/`coil`. |
| 4 | Cross-repo context: each repository is self-sufficient. The repository that owns a contract (e.g. OpenAPI) keeps it and its ADRs; each `AGENTS.md` has a "Related repositories" section; agents get the project's other repositories read-only. A cross-repo change becomes one card per repo, the contract card first. |
| 5 | Each card targets exactly one repository; `write_scope` includes the repo (`api:src/modules/orders/**`). |

### Naming (everything in the repositories is English)

| Kind | Names |
| --- | --- |
| Commands | *(free text)* = **lick**, **hatch**, **coil**, **bite**, **eat**, **shed**, **evolve**, **strike**, **milk**, **rattle**, **bask** |
| Internal stages | flick (triage), chew (review), swallow (merge), digest (lessons) |
| Roles | head (orchestrator), fang (executor), chew (reviewer), heart (daemon) |
| UI | **boros** tab, **Fangs**, **Trail** (history), **Board**, **Feast** with the **self-consumption** switch |
| Repositories | `boros` (tool and brain), `boros-prey` (validated solutions), `boros-settings` (global settings and project registry), project repos (unchanged by adoption) |

### Brain and versions

| # | Decision |
| --- | --- |
| 6 | The **brain** = boros's own rules: a small Constitution (universal safety rules only), head and global head rules, fang and chew protocols, control skills, default settings. Versioned with boros (semver + `CHANGELOG.md`). It is never copied into projects. |
| 7 | Projects do **not** pin a brain version. What a project adopts is prey items, whose files carry no boros metadata. boros recognises them by content: a project file counts only when it is byte-identical to one the prey shipped, now or in its git history, which also gives its version. |
| 8 | `evolve` updates a project's adopted prey items to their latest versions and offers new items that fit its stack; each accepted change is a card and a pull request. |
| 9 | `boros upgrade` updates the installation (heart, UI, brain, prey) and migrates `state.db` and settings formats. |
| 10 | boros and its prey evolve as registered projects. Every card in `boros-prey`, and cards in `boros` touching the Constitution, defaults, sandbox policy, scheduler, merge rules or settings schema, are **automatically high risk**, even if marked otherwise. Risk alone never makes a merge wait for you: only an irreversible step does (row 23). |

### Project files (no poison)

| # | Decision |
| --- | --- |
| 11 | There is **no boros-specific repository or file** in a project. A project is used as it is; adopting it (`coil`) changes nothing. |
| 12 | Agents run with the project's own settings loaded natively (Claude Agent SDK `settingSources: ["project"]`; Codex reads `AGENTS.md`), exactly like a person running Claude Code in the repository. boros adds only its own rules and the card brief. |
| 13 | Where knowledge lives: `AGENTS.md` (+ `CLAUDE.md` importing it), `.claude/rules/`, `.claude/skills/`, `docs/adr/` (or the project's existing decision log), contracts in code; card reports and handoffs as comments on the card's issue; project lessons in `.claude/rules/lessons/` by area (ADR 0085). Every change to these files goes through a card and a pull request. |

### Prey and skills

| # | Decision |
| --- | --- |
| 14 | One general agent + skills (open Agent Skills format). boros's control skills live in `brain/skills` and are mounted only into its heads. |
| 15 | The **prey** (its own repository, `boros-prey`) holds recommended **skills**, **guidelines**, **processes** and **recipes**, each with the stack tags it applies to and the question the interview asks. Nothing is imposed: items are offered during `hatch`, `coil`, interviews and `evolve`, and adopted only if you accept, by copying them into the project's standard files through a PR. |
| 16 | Opinions about how to build (clean architecture, API conventions, UI screens, TypeScript, testing…) are prey guidelines, not Constitution. The project's own rules always win on style and architecture. |
| 17 | Third-party skills are prey items pinned by commit SHA; review before adopting and on every update. |
| 17b | **Recipes** are reference implementations pinned by `repo@sha` with a `RECIPE.md` (purpose, invariants, adaptation points, dependencies, tests). `strike` ports a recipe or any repository you name: study the reference, interview only on divergences, plan cards whose fangs read the reference and adapt it to the project. `milk` extracts a recipe from a project into the prey. |
| 18 | Single `interview` skill (= lick) with architecture / feature / bug checklists loaded by depth. The interview lives in the head conversation, which survives restarts (the new head is seeded with the previous one). |
| 18b | **Lessons in two levels**: project lessons are kept by the heart and added to the lesson file of their area under `.claude/rules/lessons/` by a periodic lessons PR (`LESSONS-N`, Revision 3, ADR 0085); general lessons become a high-risk card in `boros-prey` that adds or updates a prey guideline, so they reach other projects through adoption. |

### Execution

| # | Decision |
| --- | --- |
| 19 | Heart in **TypeScript** with the **Claude Agent SDK** (streaming input mode: multi-turn, interrupt). |
| 20 | Each fang runs in its own **git worktree**. Merges are always one at a time (merge queue). |
| 21 | **Adaptive parallelism**: safe parallelism = independent ready cards (no dependency, disjoint write scopes, frozen contracts); reduced automatically on CPU/memory pressure, rate-limit errors or a long merge queue; **safety ceiling 6**. |
| 22 | Cards are ordered by priority (critical → high → normal → low), then rank (ranked before unranked, lowest rank first), then fixes first among critical cards, then critical path, lowest version, and oldest card ([ADR 0070](adr/0070-priority-levels.md)). Critical priority applies to every card type. The express slot is reserved for critical fixes. |
| 23 | **Merge without waiting, except an irreversible step**: every card merges automatically when gates, acceptance verification and review pass, whatever its risk; only a card whose step is irreversible (a change to `brain/constitution.md`, a data deletion, spending money, publishing outside) waits for your approval, which says which step it is ([ADR 0113](adr/0113-irreversible-merge-approval.md)). |
| 24 | **Escalation**: a fang stops (`needs-decision`) when it would change a contract or ADR, add a major dependency, run a destructive migration, touch auth/permissions/sensitive data, leave scope, resolve ambiguous acceptance criteria, or exceed its budget. Other cards keep running. |
| 25 | Web search only for head and planning. A fang that needs it asks in the project chat; you approve the search, answer, or refuse. |

### Feast (token economy)

| # | Decision |
| --- | --- |
| 26 | **Feast** window: all running eats across projects, with linked sliders (sum = 100%) setting each project's share. |
| 27 | Shares are measured in **cost-equivalent** (tokens weighted by price) over the **current usage window**. When an agent slot frees, it goes to the project furthest below its share. Idle shares are lent to others. Manual `bite` counts. |
| 28 | Eat uses the whole window: it pauses only when the provider refuses for quota and **resumes automatically** after reset, with a notification (ADR 0090). |
| 29 | **Self-consumption** (ADR 0090, which supersedes ADR 0033): while on, boros starts every dispatchable card whose risk is eligible (default low, medium and high) by itself, with no planned start, no reserve and no stop threshold; unknown usage does not stop it. Respects Feast shares; `eat` and `bask` override it per project. |
| 30 | Self-consumption is one switch, on or off (default on), set from the Feast screen, Settings, the head or the CLI. |

### Models

| # | Decision |
| --- | --- |
| 31 | Runtimes: Claude Code (subscription) and Codex (ChatGPT Free; boros reads its login state from `codex login status` and its models from `codex app-server`, and passes the model and reasoning effort of each AI entry to `codex exec`). **Role matrix** in settings: each model × each role (head, interview, planning, fang, chew, handoff fallback, mechanical), with model tier and filters (e.g. "high-risk only"). |
| 32 | Default roles: Claude everywhere; Codex reviews high-risk cards and is the handoff fallback. |
| 33 | **Handoff pack** (card, diff, commits, decisions, summary, what is left) is used to resume, continue after running out of quota, or switch models. Near the limit the heart asks the fang to checkpoint. Raw transcripts are never the handoff. |
| 34 | Switching model: head tab → next message, seeded with the conversation so far; fang tab → checkpoint → handoff → new session. |

### Security

| # | Decision |
| --- | --- |
| 35 | Every agent process, of any vendor, runs inside a **boros-generated macOS sandbox profile**: write only in its worktree, allowlisted commands and domains, no access to `~/.ssh`, Keychain, other repos or personal folders, no secrets in the environment. Vendor sandboxes stay on as a second layer. |
| 36 | A runtime must pass the **isolation test** (`doctor`) to be used as fang or handoff fallback; otherwise it is limited to read-only roles. |
| 37 | UI reachable only through the Tailscale network (`tailscale serve`, HTTPS) + **passkey** per device + biometric re-confirmation for sensitive actions (high-risk merge, shed, new project, security settings). |

### UI

| # | Decision |
| --- | --- |
| 38 | Routes: `/` (all projects, global head, usage), `/p/<project>` (boros chat), `/p/<project>/fang/<card>`, `/p/<project>/trail`, `/p/<project>/board`, `/feast`, `/settings`. Project selector at the top. |
| 39 | Sidebar: **boros** (first), **Fangs** (running / waiting / basked), **Trail** (ended). You can talk to a fang mid-work; scope changes are redirected to the boros tab. A fang moves to Trail only when its card ends. |
| 40 | Model selector per chat with usage % (5-hour and weekly) and reset time. |
| 41 | Command buttons above the input; eat and shed ask for confirmation. |
| 42 | Phone: same app as an installable PWA; drawer instead of sidebar; bottom bar Chat · Board · All projects. |
| 43 | **Settings page**: every tunable value, with default, your value, reset-to-default and change log. Safety rules are not configurable (merge one at a time, Constitution, write scope). |

### Notifications

| # | Decision |
| --- | --- |
| 44 | Three periods with configurable hours per weekday: **Work** (high, medium, low push), **Awake** (high, medium), **Sleep** (high). |
| 45 | Event list with a priority dropdown per event (card finished, needs decision, high-risk approval, blocked, heart problem, eat/feast events, usage thresholds, shed ready, new brain version…). Non-pushed events go to the in-app notification center and a summary push when Sleep ends. |

### Data

| # | Decision |
| --- | --- |
| 46 | `state.db` (SQLite): runtime state and measurements; not backed up. |
| 47 | Transcripts in `~/.boros/transcripts/`, secrets masked, kept **30 days**; card reports and handoffs live on the GitHub issues. |
| 48 | Memory = the project's own files (rules, skills, ADRs, lessons) loaded natively by the runtime, plus a short card brief from the heart. No search index in v1. |
| 49 | No LiteLLM, no Langfuse in v1. Costs, tokens and duration per run in `state.db`; logs with pino. |
| 50 | `boros-settings` repo (private): global settings + project registry, auto-committed by the heart (batched). |

### New projects and adoption

| # | Decision |
| --- | --- |
| 51 | `hatch`: interview, stack choice with ADRs, repo strategy decided in the interview (monorepo recommended), repositories created **private** in your GitHub account with `AGENTS.md` and `CLAUDE.md`, local root `~/Dev`; accepted prey items become the first cards. |
| 52 | `coil`: register an existing repo without changing it; offer, as optional cards, an `AGENTS.md` if missing, the prey items that fit its stack, and debt found. |

### Stack

Node.js 26 · pnpm workspaces · TypeScript strict · Claude Agent SDK · Hono · WebSocket · SQLite (`node:sqlite`) · Zod · React 19 + Vite + TanStack Router/Query · Tailwind v4 · vite-plugin-pwa + Web Push · Octokit · git CLI · launchd · pino · Vitest + Playwright + fake agent adapter · Biome · GitHub Actions.

---

## 2. Gaps (resolved)

| # | Gap | Proposed default |
| --- | --- | --- |
| G1 | boros's own knowledge | **Decided:** boros is a registered project with the same standard files as any other (`AGENTS.md`, `CLAUDE.md`, `docs/adr/`) |
| G2 | Where cards (GitHub issues) live | **Decided:** in the repo of the task (frontend card → frontend repo; monorepo → the monorepo); one board per project |
| G3 | Branch and merge strategy | **Decided:** branches `<type>/<card-id>-<slug>` with Conventional types (`feat`, `fix`, `refactor`, `chore`, `docs`, `test`, `perf`); releases tagged `vX.Y.Z` by `shed`; squash merge; protected `main` requiring CI |
| G4 | Default card token budget | **Decided:** 300k (configurable) |
| G5 | Where card reports and handoffs go | **Decided:** comments on the card's issue, written by the heart |
| G6 | Global head scope | **Decided:** cross-project questions, `hatch`, `coil`; never plans or runs cards |
| G7 | First run experience | **Decided:** `boros install` creates `~/.boros`, the launchd service, `boros-settings`, runs `doctor`, then opens the UI with a setup checklist |

## 3. Technical spikes (first build step, before the features that depend on them)

| Spike | Validates | Fallback if it fails |
| --- | --- | --- |
| S1 | Usage % (5-hour/weekly + reset) readable from an Agent SDK session | Light Claude Code CLI session only for reading usage |
| S2 | Sandbox profile applied to Agent SDK and Codex processes | Dedicated macOS user for agents |
| S3 | The SDK loads the worktree's own `CLAUDE.md`, rules and skills (`settingSources: ["project"]`); boros's control skills mount as a plugin into heads | Inject the project's instruction files into the system prompt |
| S4 | Codex CLI driven programmatically (headless, ChatGPT login) | Codex limited to manual review |
| S5 | Web Push to an iPhone PWA through `tailscale serve` | In-app notifications only + ntfy |

## 4. Build plan (single first commit)

The first commit contains everything below. Built and tested here with a **fake agent adapter**; real Claude/Codex/GitHub integration is validated on your Mac on first run.

1. Monorepo, tooling, CI, `packages/shared` (schemas, types).
2. Settings system (defaults, `boros-settings`, validation, change log) and project registry.
3. Heart core: state.db, event bus, WebSocket, runtime adapters (Claude Agent SDK, Codex, fake), sandbox profile generator.
4. Project files and prey: native loading of project settings, card brief, prey loader, stack detection, reference checkouts, lessons file.
5. Scheduler: dependency graph, write-scope leases, adaptive parallelism, merge queue, risk rules, escalation.
6. Feast and self-consumption: usage reader, cost accounting, share allocation.
7. GitHub: board sync, issues, PRs, labels.
8. Brain and prey: Constitution, head rules, control skills (interview, plan-cards, shed, evolve, hatch, coil, strike, milk), fang and chew protocols, seed prey. `bite` and `eat` are heart commands, not skills.
9. UI: routes, sidebar, chats with streaming, model selector + usage, Board, Feast, Settings, notifications center, PWA, passkey.
10. CLI: `boros install | upgrade | doctor | start | stop`.
11. Docs: README, architecture, operations, glossary.

**Honest limits:** the parts that depend on your accounts and your Mac (S1–S5, real agent runs, push on your iPhone) cannot be proven here. Expect a short stabilization round on first run, driven by `boros doctor`.

## 5. Revision 1 — no poison (2026-12-03)

The per-project poison repository made projects depend on boros and kept their knowledge where no other tool could
see it. It was replaced before the first release:

- Projects keep their knowledge in their own standard files (§ Project files). Existing projects are used as they are.
- boros's role is a **prey** of recommended skills, guidelines, processes and recipes, adopted per project
  through the interview, `evolve`, or `strike` for implementations.
- Lessons in two levels (decision 18b); cross-repo context per decision 4.
- The Constitution shrank to universal safety rules; architecture and style opinions became prey guidelines.
- Contracts live in code and are "frozen" when the card producing them is done.

## 6. Revision 2 — decoupling (2026-12-03)

boros's purpose is orchestration plus validated solutions. Four couplings worked against it and were removed:

| # | Before | After |
| --- | --- | --- |
| R2.1 | The prey lived inside `boros`, released with the engine | `boros-prey` is its own repository and release cycle; it is also a Claude Code plugin marketplace, usable without boros. Proposals (`milk`, general lessons) are cards in the `boros-prey` project |
| R2.2 | "Validated" meant only that a file existed | Three layers: the prey's CI validates structure; a recipe's commit must have green CI; boros records every merged card with the items its repository had adopted and shows projects, cards and first-pass rate per item (Prey screen, interview) |
| R2.3 | The heart mixed orchestration, economy and provisioning | Economy (`feast/economy.ts`) is pure policy; provisioning (`provisioning/`) creates and fetches; the heart loop only orchestrates |
| R2.4 | Stack tags were hardcoded in the heart | `stacks.yaml` in the prey defines tags and detection rules |
| R2.5 | Feast assumed Claude's 5-hour window | Runtimes report quota in a vendor-neutral shape (`session` and `weekly` windows with their length); Feast plans on the runtime playing the fang role; Codex limits are read from its events |

## 7. Revision 3 — lessons leave the card branch (2026-12-08)

| # | Before | After |
| --- | --- | --- |
| R3.1 | Project lessons went into `.claude/rules/lessons.md` in the card's own PR | Card branches carry no lessons: the heart keeps them and proposes them together in a `LESSONS-N` pull request that merges like any card (decision 18b; [architecture](architecture.md)) |

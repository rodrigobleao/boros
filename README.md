<p align="center"><img src="assets/logo.svg" alt="boros" width="140" /></p>

<h1 align="center">boros</h1>

<p align="center">Plan, build and evolve your software projects with AI agents, from one chat, on your Mac or your phone.</p>

---

boros is a personal, local-first system that turns a conversation into shipped code. You describe what you want;
boros interviews you until nothing important is open, plans the work as cards on GitHub, runs AI agents on those
cards in isolated worktrees, reviews their work with a second agent, merges it, and learns from every card. It runs
on your Mac as a small daemon (the **heart**) and you use it from a web app installed on your phone and your Mac.

It is built for one person with a Claude subscription (and, optionally, ChatGPT through Codex), many projects, and
no time to babysit agents.

## How it works

```
 you ──chat──▶ boros (head)  ──interview──▶ decisions ──plan──▶ cards (GitHub issues)
                                                                    │
                          ┌───────────── bite / eat / Feast ◀───────┘
                          ▼
                  fang (executor, own worktree) ──▶ PR ──▶ chew (reviewer) ──▶ merge queue ──▶ main
                          │                                                       │
                          └── lessons in the PR (.claude/rules) · card report on the issue ──┘
```

- **One entry point.** Each project has one boros chat (the *head*). Anything you type is treated as a request:
  boros asks focused questions (the *lick* interview) and only plans when nothing important is open. You never have
  to type a command, but command buttons exist for the common actions.
- **One general agent, many skills.** boros does not keep a zoo of specialized agents. A single general agent
  loads the skills each moment needs (interview, planning, implementing, reviewing). Skills use the open Agent
  Skills format.
- **Cards are the unit of work.** Each card targets one repository, has a write scope, dependencies, acceptance
  criteria, a risk level and a token budget. Cards live as GitHub issues in the repository they change, on one
  GitHub Projects board per project.
- **Agents never touch your accounts.** A fang works in its own git worktree inside an OS sandbox, with no GitHub
  credentials. The heart does every GitHub operation (push, PR, merge, release).
- **Review before merge.** Every PR is reviewed by a *chew* session. High-risk cards also wait for your approval
  with Face ID / Touch ID. Merges happen one at a time.
- **Projects stay standard.** A project's knowledge lives in its own repository, in the files every AI coding tool
  reads: `AGENTS.md`, `CLAUDE.md`, `.claude/rules/`, `.claude/skills/`, ADRs. Agents load them natively, exactly as
  when you run Claude Code yourself. Existing projects are used as they are; nothing boros-specific is added.
- **A prey of validated solutions, not a framework.** Recommended skills, guidelines, processes and recipes live in
  their own repository, [`boros-prey`](https://github.com/<you>/boros-prey), which also works without
  boros (its skills are a Claude Code plugin marketplace). The interview offers the items that fit the project's
  stack, with their evidence (CI at a recipe's commit; projects and first-pass cards that used them); what you
  accept is copied into the project through a normal PR, and `evolve` offers updates later.
- **Lessons travel.** Lessons about one project go into its `.claude/rules/lessons.md` in the card's PR; general
  lessons become prey proposals, so what you learn in one project reaches the others.
- **Bring implementations across projects.** `strike` ports an implementation (state management, an auth flow…)
  from any repository or prey recipe, pinned to a commit and adapted to the target project; `milk` turns a good
  implementation into a recipe.
- **Usage is managed, not guessed.** **Feast** shares the current usage window (5 hours on Claude) across projects with mixer
  sliders, stops at 90% and resumes after the reset. **Always Feasting** spends quota that would otherwise be lost
  in the last hours before each reset, only while you are away.

The full set of decisions behind this design is in [docs/spec-v1.md](docs/spec-v1.md).

## Commands

Type freely in the boros chat, or use the buttons.

| Command | What it does |
| --- | --- |
| *(any text)* | **lick** — boros interviews you about the request, then plans cards |
| `bite` | Run the next ready card (or a specific one: `bite APP-12`) |
| `eat` | Run as many ready cards as Feast allows, in parallel where it is safe |
| `bask` | Pause the project after the cards that are running |
| `rattle` | Status of the project: running, waiting on you, blocked, usage |
| `shed` | Release a version: changelog, tag `vX.Y.Z`, GitHub release (asks for Face ID) |
| `evolve` | Update the prey items the project adopted, and offer new ones that fit |
| `strike` | Port an implementation from another repository or a prey recipe |
| `milk` | Turn an implementation of this project into a prey recipe |
| `hatch` | Start a new project: repositories with `AGENTS.md`, prey items, board (home chat) |
| `coil` | Adopt an existing repository into boros (home chat) |

The words boros uses are explained in [docs/glossary.md](docs/glossary.md).

## Set up on your Mac

You need macOS, Node 22 or newer (26 recommended), pnpm, git, the GitHub CLI, Claude Code (logged in with your
subscription) and Tailscale.

1. **Install the tools**

   ```sh
   brew install node pnpm git gh tailscale
   npm install -g @anthropic-ai/claude-code   # then run `claude` once and log in
   ```

2. **Log in to GitHub with the board scope**

   ```sh
   gh auth login
   gh auth refresh -s project
   ```

3. **Get boros and its prey, and build**

   ```sh
   cd ~/Dev
   git clone https://github.com/<you>/boros.git
   git clone https://github.com/<you>/boros-prey.git
   cd boros
   pnpm install
   pnpm build
   ```

   The prey is expected at `boros-prey` in your projects folder (`~/Dev` unless you choose another one at install).

4. **Make the `boros` command available**

   ```sh
   cd apps/heart && pnpm link --global && cd ../..
   ```

5. **Install**

   ```sh
   boros install
   ```

   It asks once where to keep boros's data (default `~/.boros`) and your projects (default `~/Dev`); Enter keeps
   the default. The answers go to `~/.config/boros/config.yaml`, which the heart and every `boros` command read, so
   a reinstall or an upgrade keeps them. To ask nothing, pass the folders or `--yes`:

   ```sh
   boros install --data-dir /Volumes/Env/boros-home --dev-root /Volumes/Env/Dev
   ```

   Install then creates the data folder, creates your private `boros-settings` repository in the projects folder,
   registers boros and its prey as projects (cloning `boros-prey` if it is missing), installs the background service (launchd, starts at login and restarts if it stops),
   prints a pairing code and runs `boros doctor`.

6. **Prove the sandbox** (spends a few tokens once)

   ```sh
   boros doctor --isolation
   ```

   A runtime that fails this test is never used to execute cards.

7. **Open boros on the Mac**

   ```sh
   tailscale serve --bg 7414
   ```

   Open the `https://<your-mac>.<tailnet>.ts.net` address Tailscale prints, type the pairing code and save a
   passkey (Touch ID). In Safari or Chrome, add it to the Dock / install it as an app.

## Set up on your phone

1. Install Tailscale on the phone and log in to the same tailnet.
2. On the Mac, run `boros pair` to get a new pairing code (valid 10 minutes).
3. On the phone, open the same `https://<your-mac>.<tailnet>.ts.net` address in Safari.
4. Type the pairing code and save a passkey (Face ID).
5. Share → **Add to Home Screen**. Open boros from the Home Screen icon.
6. In boros, open **Inbox** → **Enable push on this device**.

The Mac must stay on (and awake while agents work); the phone is only a remote control. Agents keep running if the
phone disconnects.

## Daily use

- **Start a project:** in the home chat, describe it and say `hatch`; or point boros at an existing repository with
  `coil`.
- **Ask for work:** open the project, describe the feature or bug. Answer the questions. boros plans the cards.
- **Run it:** `bite` for one card, `eat` for as many as possible. Follow the agents in **Fangs**; talk to any of them
  mid-card. Finished agents move to the **Trail**.
- **Decide when asked:** questions, research requests and high-risk merges arrive in the Inbox and as push
  notifications, according to your work, awake and sleep hours.
- **Spend your quota well:** set each project's share in **Feast**; turn on **Today we are feasting** to let
  Always Feasting run even while you are around.
- **Change anything:** every value is in **Settings**, with its default, a reset button and a change log.

## Maintenance

| Task | How |
| --- | --- |
| Update boros | `boros upgrade` — pulls, installs, builds, restarts; the database migrates on start |
| Update a project's prey items | `evolve` in the project chat |
| Check health | `boros doctor` (add `--isolation` after changing runtimes or sandbox settings) |
| Pair another device | `boros pair` |
| Stop / start the heart | `boros stop` / `boros start` |
| Logs | `~/Library/Logs/boros/heart.log` and `heart.err.log`, wherever the data folder is |
| Move the data or projects folder | `boros move --data-dir <dir>` and/or `--dev-root <dir>` — stops the heart, copies and verifies, points boros to the new folders, starts it; rolls back on failure and keeps the old folders ([details](docs/operations.md#moving-the-data-or-projects-folder)) |
| Where things are | `~/.config/boros/config.yaml` (`dataDir`, `devRoot`); a `BOROS_HOME` or `BOROS_DEV_ROOT` variable overrides its key |
| Back up | Nothing extra: code, project knowledge, settings and the project registry all live in GitHub repositories. The data folder (`~/.boros` by default) holds only machine state (database, transcripts for 30 days, worktrees). |

More in [docs/operations.md](docs/operations.md).

## Repository layout

```
apps/heart        the daemon: scheduler, runner, Feast, sessions, runtimes, sandbox, GitHub, server, CLI
apps/ui           the web app (PWA): chats, Board, Trail, Feast, Settings, Inbox, approvals
packages/shared   schemas and types shared by heart and UI
brain/            boros's own rules: Constitution, head rules, protocols, control skills, defaults
docs/             specification, architecture, operations, glossary, token economy, research
```

## Developing boros

```sh
pnpm check        # lint, typecheck, tests (fake agents and in-memory GitHub: no tokens, no network)
pnpm dev          # heart with reload + UI dev server (http://localhost:5173, proxied to the heart)
```

boros can work on itself: the `boros` project is registered by `boros install`. Rules for those cards are in
[AGENTS.md](AGENTS.md); decisions are in [docs/adr](docs/adr).

## Status

Release numbers are MAJOR.STABLE.DAILY and come from the release tags; see
[releases and rollback](docs/operations.md#releases-and-rollback). Everything is built and tested with fake agents and
an in-memory GitHub. The parts that depend on your accounts and your Mac are verified on first run; see "First run
verification" in [docs/operations.md](docs/operations.md).

Private project. No license yet.

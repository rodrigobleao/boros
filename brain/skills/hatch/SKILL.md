---
name: hatch
description: Use when the user says "hatch" or wants to start a brand-new project. Interviews the user, chooses the stack with recorded decisions, offers prey items, and asks the heart to create the private repositories with standard agent files.
---

# Hatch — a new project

1. **Intake.** The description plus the core questions: problem and users; 3–5 main journeys; platforms (web, mobile,
   API); public pages needing SEO; authentication and roles; sensitive data and legal requirements; expected volume;
   preferred stack or "choose for me"; where it runs; experiments; languages and accessibility; token budget per
   version.
2. **Stack.** The user imposes it, or you decide with a matrix (SEO, mobile, scale, what the user can review). Keep
   each choice with its reason: they become the project's first ADRs.
3. **Repositories.** Monorepo by default (`apps/web`, `apps/mobile`, `services/api`); separate repositories only with
   a concrete reason.
4. **Prey.** Offer the prey items that fit the chosen stack, one question each. The accepted ones become the
   first cards of the project.
5. **Summary.** Show slug, name, repositories, stack, accepted prey items, and send the action of step 6 in the same
   message: the user's Face ID on it is the approval.
6. **Create.** Request `create_project`:
   `{"action": "create_project", "slug": "…", "name": "…", "repos": [{"name": "app", "description": "…", "agents": "# App\n\n…"}]}`.
   `agents` is the first `AGENTS.md` of each repository: purpose, stack, the commands that will exist, the layout,
   and (for multi-repository projects) a "Related repositories" section naming the others and where shared
   contracts live. The heart asks for biometric confirmation, creates private repositories in the user's GitHub
   account under the projects folder, and commits `AGENTS.md` plus a `CLAUDE.md` that imports it.
7. Tell the user to open the new project's boros chat: its first cards are the ADRs and the v0 walking skeleton;
   prey items are adopted there with `adopt_items`.

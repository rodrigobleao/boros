# Research behind the design (November–December 2026)

What the field was doing when boros was designed, and what boros took from it. Check current details before
depending on any of them.

| Topic | What the field does | What boros takes |
| --- | --- | --- |
| Agent orchestrators (Agent Orchestrator, Orca, Emdash, Claude Squad) | One git worktree and branch per agent; a dashboard; CI and review handling; mobile companions | Worktree per card, phone control, notifications |
| Spec-driven development (GitHub Spec Kit, BMAD, OpenSpec) | specify → plan → tasks → implement; a constitution | Interview → decisions → cards; the Constitution |
| Open standards (Agentic AI Foundation) | `AGENTS.md` for project instructions; MCP for tools | `AGENTS.md` in every repository boros works on |
| Skills over agents (Anthropic, "Don't build agents, build skills") | One general agent and skills loaded on demand; Agent Skills is an open format | One general agent; control skills in the brain, project skills in each project's `.claude/skills` |
| Multi-agent economics (Anthropic engineering) | Agents ≈ 4× chat tokens, multi-agent ≈ 15×; worth it only for parallel work | Sequential by default; parallel only with independent scopes and frozen contracts |
| Agent memory (Mem0, Graphiti, Letta, Cognee) | Memory services exposed through MCP | Files only in v1: the project's own rules, skills, ADRs and lessons are the memory |
| Observability gateways (LiteLLM, Langfuse) | Proxy with budgets; traces with tokens and cost | Not used in v1: subscriptions cannot go through a gateway; boros records cost per run itself |
| Remote work on agents (Tailscale) | The session lives on the machine, not on the connection | Heart on the Mac, PWA over `tailscale serve` |
| Plugin marketplaces (Claude Code) | Skills distributed from git, pinned by ref or SHA | Recommended skills pinned by commit SHA |

## Sources

- https://www.anthropic.com/engineering/multi-agent-research-system
- https://www.anthropic.com/engineering/equipping-agents-for-the-real-world-with-agent-skills
- https://agentskills.io
- https://www.linuxfoundation.org/press/linux-foundation-announces-the-formation-of-the-agentic-ai-foundation
- https://github.github.com/spec-kit/
- https://www.augmentcode.com/tools/open-source-agent-orchestrators
- https://www.cognee.ai/blog/guides/best-open-source-ai-memory-tools-for-llm-agents-and-developers
- https://langfuse.com/pricing-self-host
- https://docs.litellm.ai/docs/proxy/provider_budget_routing
- https://blog.openreplay.com/remote-box-agentic-coding-setup/

# Architecture analysis

## Question

Does the code still follow the project's architecture and decisions, and where does it drift?

## Sources

- Code and docs at the default branch: `AGENTS.md`, `docs/architecture.md`, `docs/module-map.md`, ADRs, lessons
- `inspect_card_history` (what changed lately) and CI history

## Checklist

- Modules that grew past their subject or break the module map.
- Code that contradicts an accepted ADR, or a decision with no ADR that should have one.
- Docs that describe what the code no longer does.
- Repeated review findings or lessons that point to one structural cause.
- Dependencies and contracts between packages that are crossed the wrong way.

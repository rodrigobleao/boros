---
metadata:
  boros-catalog: adr@1.0.0
---

# Architecture decisions

- Record a decision in `docs/adr/NNNN-short-title.md` when it is hard to reverse or affects more than one module:
  a dependency, a data model, an API contract, a pattern everyone must follow.
- Copy `docs/adr/0000-template.md`, take the next number, keep it under one page.
- Never edit an accepted ADR's decision: write a new one that supersedes it and link both ways.
- Before changing something an ADR covers, read it; if the change contradicts it, say so instead of working around it.

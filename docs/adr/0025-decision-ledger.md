# 0025. Decision ledger: researched autonomous decisions, linked to their card, cheap to swap

- Status: accepted
- Date: 2026-12-05

## Context

Every `needs_decision` and `research_request` paused its card, notified the user and waited. Most of these questions
(a library, a pattern, a naming) can be answered from the project's own rules and current documentation, and are
cheap to reverse; waiting on them stalls Feast for hours. The decisions a fang reports were only text on the pull
request, with no way to revisit one.

## Decision

A fang's question is answered by a **research session** and stored as a **provisional decision** in a ledger; the
fang continues at once. The user reviews decisions afterwards and accepts or swaps them.

- **Research session** (kind `research`, role `planning`): investigator level in the card's worktree, so the checkout
  is read-only and shell commands reach only the runtime's own domains; its only other network is the runtime's web
  search and fetch tools. It answers in a `boros-decision` block (question, at least two options, choice, rationale,
  sources, confidence, reversal cost, door type, kind). It has its own token cap (150k): over it, or without a valid
  answer, the best answer so far (else the fang's recommendation) is stored with **low** confidence. It never waits.
- **Still waits for the user:** a request to widen the write scope, an exhausted token budget, and the irreversible
  final step of a one-way door, which the fang marks with `"irreversible": true`. A failed research also falls back
  to asking.
- **Ledger:** table `decisions` in the heart's database (migration 3), ids `D-<n>`. Each decision is posted as a
  comment on its card's issue; nothing about it is written into the project's repository. The decisions of a fang's
  final report (`"choice — why"`) become provisional decisions too, once per card.
- **Accept** (PWA board, `boros decisions accept <id>`): status `accepted`.
- **Swap** (PWA, `boros decisions swap <id> [option]`): a new, accepted decision supersedes the old one; both link to
  each other, and the old record is otherwise unchanged. A near-term backlog card (`DEC-<n>`) is created to implement
  the other option.
- **Learned preferences:** a later research session gets the user's swaps of the same `kind` (or the latest swaps
  when the question has no kind) as preferences.
- API: `GET /api/projects/:slug/decisions[?card=]`, `POST /api/decisions/:id/accept|swap`, and the CLI endpoints
  under `/api/cli/decisions` (ADR 0022).

## Consequences

- Cards no longer stall on reversible questions; the user's attention moves to reviewing decisions, which is batched
  and optional.
- A provisional decision may be wrong; it is visible on the issue and the board, and a swap costs one backlog card.
- The token cap is checked after each turn of the research session: one long turn can overshoot it before the
  heart sees the count. The session gets at most two turns.
- The ledger lives in the heart's database: losing it loses the links, but every decision is also on its issue.

# 0106. Analysis sessions: a read-only report, and a type is one file

- Status: accepted
- Date: 2026-12-19
- Extends: [0087](0087-boros-own-agents.md) (the analysis sessions row of its table)

## Context

An analysis session (HEART-83) answers one question about boros's own data with a report of findings, each with its
evidence and proposals. The backlog review is its first type and is shared with nightly grooming. We needed to settle
how the report is shown and how a new type is added.

## Decision

**A type is one file.** A new analysis type is added by one file in `brain/analyses/` (its question, sources and
checklist); the file name is the type. No code changes: the heart lists the types from that folder
(`GET /api/analyses/types`) and the **Analyze** control offers exactly those.

**The report is read-only in the UI.** The chat shows the report (findings, evidence, recommendation and each proposal
as text) from `ChatMessage.review`, with no Apply or Skip control, and the heart has no route to apply or skip a proposal
from it. Before an analysis starts, the user sees the measured cost of the last analysis of its type, never an
estimate. What happens to proposals when a report is accepted follows the chat's mode and is unchanged: an
autonomous chat attempts them at once, and an action gated by a tap is queued for it (ADR 0026); a manual chat runs
nothing.

## Consequences

A new analysis type needs no code. Applying or skipping a proposal from the report is not offered; a later decision
may add it with its own state and tests. The report's text is masked like transcripts when `transcripts.maskSecrets`
is on, and a failed read of that setting fails the request instead of sending the text unmasked.

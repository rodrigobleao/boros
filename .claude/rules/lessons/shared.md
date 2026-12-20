---
paths:
  - "packages/shared/**"
---

# Lessons learned: shared

Short rules learned while working on this area of the project. Keep each one specific and actionable; remove it
when it is no longer true.

- Card statuses are backlog, ready, in_progress, review, needs_decision, blocked, awaiting_approval, done, cancelled (packages/shared CARD_STATUSES): there is no 'running' status (HEART-46)
- A new audited head action needs AUDITED_ACTIONS in packages/shared/src/domain.ts (not protocol.ts) in the card's write scope (FIX-47)
- NOTIFICATION_KIND_OF in packages/shared/src/domain.ts is keyed by every EventName: adding an event needs its kind there (UI-27)
- packages/shared has no DOM or Node lib in its tsconfig: `URL` does not typecheck there, so validate URLs with a regex (or z.url) instead (HEART-57)
- Card.parse fills priorityCritical: false when it is absent, and normalizeCardPriority lets that flag win, so a stale priorityCritical: true is kept over a new priority: set a card's priority with withCardPriority(card, level) (packages/shared), never priority alone, build test cards with it, and apply priority changes with withPriorityChange from @boros/shared (HEART-82, HEART-120, HEART-121)
- Adding an event kind means changing packages/shared/src/events.ts (EVENT_DATA), and a new settings section means changing packages/shared/src/settings.ts: ask for both up front when a card records events or reads new settings (HEART-98)
- review_findings.state is read by the card story (packages/shared/src/card-story.ts StoryFinding enum) and by older releases: never store a new state value there; keep extra per-finding data in kv (boros#1279)
- A notification id must be a UUID (notification.created's `notification` is z.uuid() in packages/shared/src/events.ts): derive a deterministic one (notifications/notifier.ts notificationId) for idempotent emits (boros#1069)
- Never run `tsc -b` in packages/shared: it emits .js files into src and a tsbuildinfo; typecheck it with `tsc --noEmit -p .` (boros#1523)
- packages/shared tests cannot import node:fs/node:path (no Node types in its tsconfig); a test that reads an ADR or doc belongs in apps/heart (boros#1519)

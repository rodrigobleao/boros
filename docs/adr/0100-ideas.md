# 0100 · Ideas are a heart entity with client-generated ids

- Status: accepted
- Date: 2026-12-18

## Context

The user wants to capture a thought in seconds, also with no connection, without starting a head session or creating a
card. A card is a commitment with acceptance criteria; a thought is not.

## Decision

- An **idea** is an entity of the heart, in its own table (`ideas`), separate from cards and chats. Saving one starts
  no session and creates no card. Its status is `open` or `interviewed`.
- The **device makes the id**. `POST /api/projects/:slug/ideas` with an id already stored returns the stored idea and
  changes nothing, so a capture can be sent again until it is acknowledged and is still created exactly once.
- **Offline replay.** The UI keeps unsent ideas in a device outbox (local storage), shows them in the Ideas column as
  "Pending sync", and sends them at app start, on the `online` event and through Background Sync where supported. The
  service worker caches the app shell so the PWA opens and captures with the heart unreachable.
- **Interview** opens a new free chat whose first message is the idea's text, and marks the idea `interviewed`, which
  takes it off the column. **Delete** removes it.

## Consequences

- Ideas never reach GitHub or the card board; promoting one is a conversation with a head.
- The table is additive (ADR 0061).

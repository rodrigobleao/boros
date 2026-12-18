# 0100 · Ideas are a heart entity with client-generated ids

- Status: accepted
- Date: 2026-12-18

## Context

The user wants to capture a thought in seconds, also with no connection, without starting a head session or creating a
card. A card is a commitment with acceptance criteria; a thought is not.

## Decision

- An **idea** is an entity of the heart, in its own table (`ideas`), separate from cards and chats. Saving one starts
  no session and creates no card. Its status is `open`, `interviewed` or `deleted`.
- The **device makes the id**. `POST /api/projects/:slug/ideas` with an id already stored returns the stored idea and
  changes nothing, so a capture can be sent again until it is acknowledged and is still created exactly once.
- **Offline replay.** The UI keeps unsent ideas in a device outbox (local storage, read again before every change,
  so several windows share it), shows them in the Ideas column as "Pending sync", and sends them at app start, on the
  `online` event and on Background Sync where supported. A service worker cannot read local storage, so on a sync it
  asks an open window to send and waits for that window to say that nothing is left; with no window open, or with
  ideas left, the sync fails and the browser repeats it, and the next app start sends them anyway. Nothing is sent
  while the app is closed: that would need the outbox in IndexedDB, which this decision leaves out.
- **What the heart answers decides what the device does.** A refusal (400, 404, 409, 413) keeps the idea on the
  device, marked with the reason and never sent again, until the user discards it. Any other failure, including a 500
  when the heart could not store it, leaves it pending to be sent again.
- The service worker caches the app shell, so the PWA opens with the heart unreachable (no answer, or a gateway's 502
  to 504): the app then shows the capture page alone, for the projects it remembered.
- **Interview** opens a new free chat whose first message is the idea's text, sent to the head as a message and never
  run as a typed command, and marks the idea `interviewed`, which takes it off the column. If the chat fails before
  recording that message, the idea is `open` again and the empty chat is archived.
- **Delete** keeps the row as a tombstone (`deleted`, without its text), so a capture the device sends again after the
  delete is not stored a second time.

## Consequences

- Ideas never reach GitHub or the card board; promoting one is a conversation with a head.
- The table is additive (ADR 0061).

# 0027. Several head chats per project

- Status: accepted
- Date: 2026-12-06

## Context

A project had one head chat. Shaping several cards at once, or talking about one card while another interview was
open, mixed everything in one history, and a head action's result could not tell which conversation asked.

## Decision

A project has any number of open head chats, each its own session with its own history, chat mode and model. The
global head stays a single chat. Chats come in three kinds, kept in the `head_chats` table (migration 5):

- **boros**: the project's Boros Head. Exactly one is current; project-wide events (follow-up cards, failures,
  handoffs, the digest) go to it. Its menu starts a fresh one and moves the old one to History.
- **card**: opened by "Lick this", titled `<ID> · <card title>` and linked to the card. A card has at most one open
  chat; licking again opens it. It leaves the sidebar when the card is done or cancelled.
- **free**: opened with "+", titled "New chat", then from its first message unless the user renamed it. Only the user
  archives it.

Archived chats stay readable in History. After a restart every open chat keeps its messages and, on its next
message, its head is reseeded from that chat's own messages.

Head action results, rejections, invalid-question blocks and undo entries are routed to the session that sent the
action; pending actions record that session. Card ids are locked while a chat creates them: a second chat creating
the same new id is refused, in the chat that sent it. A Face ID action shows in its head's chat, a fang's write or
widening request in the fang's chat, and the header counts every pending item. The project's `chats.md` status file
lists each open chat with its title and subject.

API: `GET/POST /api/projects/:slug/chats`, `POST …/chats/boros`, `POST …/cards/:id/chat`, `POST /api/chats/:id/rename`
and `/archive`.

## Consequences

Parallel conversations no longer interfere, and a card has a stable place to discuss it. There is more state to keep
consistent (chat rows, locks, per-session routing) and open chats are unbounded: archiving is the user's job.

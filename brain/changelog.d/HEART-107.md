### Added
- Defaults: `supervision.stallMinutes` (20), `supervision.toolStallMinutes` (15) and `supervision.attemptCapMinutes`
  (240). An agent attempt with no event for stallMinutes, or whose running tool shows no CPU and no new output for
  toolStallMinutes, is stalled: it is nudged, then killed and resumed, then escalated. After attemptCapMinutes of
  active work it resumes with a wrap-up; a second cap escalates. Waiting for quota, the network or the user never
  counts (HEART-107).

### Changed
- Fangs, chews and judges run under the supervision ladder (HEART-122), which replaces the fang stall watchdog
  (HEART-66): a stalled agent is nudged in its same session, a tool with no CPU and no output for
  `supervision.toolStallMinutes` is killed with its process tree, an agent stalled again (or whose process exited) is
  killed and resumed in place, and an attempt at `supervision.attemptCapMinutes` is checkpointed and resumes with a
  wrap-up brief. A second cap stops the card blocked as `attempt_cap`, with no automatic retry, for the autopilot's
  ladder (FIX-61).
- Rescues and interviews (a card's head chat) run under the same supervision ladder and attempt cap (HEART-123). Time
  waiting for the user, or for an interview's quota pause, never counts toward a stall or the cap; an interview the
  supervision gives up leaves its lick all slot, says why in its chat and is listed in the digest.
- The board and the card modal show each card's attempt state (working, running a tool, thinking, waiting for quota,
  the network or the user, stalled), from `GET /api/projects/:slug/attempts`; architecture, operations and the
  glossary describe the supervision layer and its settings (HEART-124).

### Removed
- `cards.stallMinutes`: it is `supervision.stallMinutes` now; an older settings file's value moves there on load
  (HEART-122).

### Added
- Defaults: `supervision.stallMinutes` (20), `supervision.toolStallMinutes` (15) and `supervision.attemptCapMinutes`
  (240). An agent attempt with no event for stallMinutes, or whose running tool shows no CPU and no new output for
  toolStallMinutes, is stalled: it is nudged, then killed and resumed, then escalated. After attemptCapMinutes of
  active work it resumes with a wrap-up; a second cap escalates. Waiting for quota, the network or the user never
  counts (HEART-107).

### Changed
- Defaults: the AI list (`ais`) replaces the `roles` matrix (HEART-17, ADR 0031). Each entry names its runtime,
  model, family, auth kind, capabilities, roles and risk ceiling; a role goes to the first eligible entry in order.
  An entry that fails for availability (rate limit, login, unreachable runtime, context overflow) rests until its
  reset time, or `routing.cooldownMinutes` (30) when none is known, and the work continues on the next eligible
  entry; reviews prefer another family than the author's. Old `roles` settings are converted on load and resolve
  the same models.

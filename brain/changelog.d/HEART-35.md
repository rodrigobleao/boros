### Changed
- Defaults: the `usage.reset` notification is `active` (was `passive`). Its title is now a random dark phrase (80 for
  the 5-hour window, 20 for the weekly one, never one of the last 10 used) and its body names the runtime and the
  window, e.g. "Claude's 5-hour window reset." It is sent once per reset, on the first tick after the stored reset
  time or on the first reading that confirms it (HEART-35).

### Added
- Defaults: `feast.quotaRetryMinutes` (15): work paused for quota tries again this often in case the provider reset
  the window early; the `usage.reset` event (passive) when a reading shows a window reset (HEART-43).

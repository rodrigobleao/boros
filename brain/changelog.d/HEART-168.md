### Added

- `spend.alarm` in `defaults.yaml` (HEART-168): when sessions that are not fangs raise the session window more than
  `windowPct` points within `minutes`, or one of their roles spends more than `roleUsdPerHour` in an hour, boros sends
  one time-sensitive heart.problem, pauses new sessions that are not fangs or chats for `coolMinutes` (unless `keep`)
  and wakes the head. `head.md` tells the head what to do with the `## Spend alarm` message.

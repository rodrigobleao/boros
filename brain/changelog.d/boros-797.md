### Added

- Watches and goals (boros#797): a head registers a watch (`boros_watch`) and is woken once when its condition holds,
  or pins a goal (`boros_goal`), a checklist of cards in run order that updates itself. One event-log consumer
  evaluates both; nothing calls a model while they wait. A watch's wake-up is one turn also
  across a restart and a quota refusal: the chat owns the turn once it holds its message. A watch or goal that is
  already true when registered says so in the tool's answer instead of claiming to wait or to be pinned.

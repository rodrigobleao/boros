### Added

- `create_cards`, `promote_card`, `update_card` and the user's card edit take `priority` (`critical`, `high`,
  `normal`, `low`) and `rank`; the card details form has a priority select and a rank field. `priorityCritical`
  stays accepted as a deprecated field.
- The head action `set_priority` sets the priority and rank of several backlog or Ready cards at once, rewriting each
  issue, with one undo entry that restores them all; an unknown, done, cancelled or running card refuses the whole
  action (HEART-136).

### Changed

- The head instructions, the plan-cards skill and the interview's bug reference describe `priority` and `rank`
  instead of `priorityCritical` (critical bugs get `priority: "critical"`).

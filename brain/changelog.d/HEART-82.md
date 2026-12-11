### Added

- `create_cards`, `promote_card`, `update_card` and the user's card edit take `priority` (`critical`, `high`,
  `normal`, `low`) and `rank`; the card details form has a priority select and a rank field. `priorityCritical`
  stays accepted as a deprecated field.

### Changed

- The head instructions, the plan-cards skill and the interview's bug reference describe `priority` and `rank`
  instead of `priorityCritical` (critical bugs get `priority: "critical"`).

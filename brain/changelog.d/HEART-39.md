### Added
- Head rules: `lick all [long-term]` and `lick stop` are commands the heart handles: a queue of backlog interviews,
  a few card chats at a time, autonomous by default; a card chat opened by it ends with `promote_card` or
  `cancel_card` (ADR 0030, HEART-39).
- Defaults: `interview.maxParallel` (`autonomous: 5`, `manual: 3`): how many interview chats `lick all` keeps open at
  once (HEART-39).

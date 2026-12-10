### Changed
- Head rules: heads, the judge and rescue have read-only inspector tools (`inspect_cards`, `inspect_card`,
  `inspect_card_sessions`, `inspect_session_messages`, `inspect_notifications`) over boros's card cache, sessions,
  notifications and digest, masked and paged at 20000 characters; the head uses them before guessing or asking the
  user. Fangs and reviewers get none (HEART-76, ADR 0049).

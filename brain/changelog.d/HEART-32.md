### Changed
- Chew protocol: verdict findings are objects with `severity` (`blocking`, `nit`, `pre_existing`), `file`, `line`,
  `summary`, `evidence` and `rule`. Only blocking findings with evidence or a rule, confirmed by the new verifier
  (`protocols/verify.md`), send a card back to its fang; nits are posted as one comment on the pull request,
  pre-existing problems become follow-up cards, and plain string findings are read as nits (HEART-32, ADR 0048).

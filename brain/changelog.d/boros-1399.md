### Changed

- A burned error budget no longer stops features: they yield their slot to startable fix, perf and chore cards, and
  with none left at most `slo.burnFeatureSlots` (default 1, new in `defaults.d/slo.yaml`) run at once, so boros never
  idles on a burned budget (ADR 0099).

### Changed

- The board SLO (`slo.board`) is measured over its whole window: each listing of a project's cards is recorded in the
  event log (`board.listed`), and every minute of the window is a sample, skipping basked projects and offline
  minutes, instead of one sample at compute time.

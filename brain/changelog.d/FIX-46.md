### Added
- Defaults: `scheduler.updateDrainMinutes` (30): with a self-update due, no new card or interview starts; running
  cards get this long to end, then their work is checkpointed and they continue on their branch after the restart
  (FIX-46).

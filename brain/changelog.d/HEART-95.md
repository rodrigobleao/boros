### Added
- Defaults: `github.writeSpacingMs` (1000), `github.rateLimitRetries` (3) and `github.readReserve` (100) tune the
  heart's one GitHub client: a serial queue with spaced writes, a whole-queue pause on retry-after, and reads held
  back while the rate budget is down to the reserve kept for writes (ADR 0067, HEART-95).

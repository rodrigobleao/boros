---
metadata:
  boros-catalog: testing@1.0.0
---

# Tests

- Test behaviour through the public interface, not implementation details.
- A bug fix starts with a test that fails for the reason of the bug.
- Unit tests never touch the network or real services; use fakes at the boundary.
- One reason to fail per test; name it after the behaviour (`rejects an expired token`).
- Never delete or weaken a failing test to finish a task: explain why it fails instead.

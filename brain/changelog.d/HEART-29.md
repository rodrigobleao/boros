### Added
- CI fix protocol (`protocols/ci-fix.md`): a red pull request goes back to its fang with the failed jobs, their failed
  tests and logs. The fix runs outside the merge lock, may not modify or delete a test file of the default branch, and
  the card merges only once the failed jobs pass on it; 3 failed attempts send the card to the digest. A fang may
  report the failure `"unrelated": true`: the failed jobs run once more, and a pass marks them flaky. Every check run
  is recorded with its commit, conclusion and failed tests; jobs that fail and then pass on the same commit are flaky,
  and a failure of only known flaky jobs runs once more instead of starting a fix.

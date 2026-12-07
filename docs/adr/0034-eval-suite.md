# 0034. An eval suite of golden tasks gates brain, prompt, model and runtime changes

- Status: accepted
- Date: 2026-12-07
- Supersedes: "No evals" in decision 1 of the specification ([0001](0001-specification-v1.md))

## Context

Principle 10 says changes to boros's brain, skills, prompts or models pass an eval suite, and none exists: tests with
the fake agent say nothing about how well a real one works. boros's own merged cards are real tasks with known results.

## Decision

**A suite of golden tasks gates changes to the brain, prompts, models and runtimes.**

- **Where:** a separate private repository (default `~/Dev/boros-evals`, setting `evals.dir`) that no agent session can
  read or write.
- **A case** is a merged boros card frozen at its base commit, with hidden tests taken from the real merge and its
  expected file set.
- **Grading is by result only:** checks pass, hidden tests pass, changed files stay within the expected set. Cost is
  recorded, and not graded until HEART-16.
- **Repetition:** each case runs k=3 times; report pass@1 (the first attempt passes) and pass^k (all k pass).
- **Hold-out:** about 30% of the cases are never used in tuning runs.
- **Order:** a 5-case smoke subset runs before the full suite.
- **Gate:** report-only until there are 10 baseline full runs; then a change is blocked when the suite's pass^k is more
  than 2 standard deviations below the baseline mean.
- **When:** a nightly run on quota that would otherwise expire, and on-demand runs for gated changes.

## Rejected alternatives

- **`evals/` inside the boros repository:** every session that works on boros could read the hidden tests or edit them.
- **An unversioned `~/.boros` folder:** no history or backup, so a changed case silently changes what results mean.
- **Public benchmarks:** they measure a model on other code, not boros's brain and prompts on boros's own work.
- **A guessed threshold:** the normal variation between runs is unknown, so it would block good changes or pass bad ones.

## Consequences

- Changes to how boros thinks are judged by what they produce, without asking the user.
- The sandbox allows reads by default, so `evals.dir` must be denied explicitly. A case's real merge is also in boros's
  history: the checkout a case runs in must not contain commits after its base.
- Nothing is blocked until the baseline exists. A change of cases or of k makes the baseline incomparable.
- Full runs cost quota (every case, three times), and a nightly run happens only when some is about to expire.
- Cards come only from boros, so the suite says little about quality on other stacks.
- The sandbox and the settings schema change with the implementation (HEART-30): high risk, needs the user's approval.

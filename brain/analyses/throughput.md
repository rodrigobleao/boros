# Throughput analysis

## Question

Why do cards finish at the pace they do, and what would make them finish faster without lowering review or CI?

## Sources

- `inspect_scheduler`, `inspect_merge_queue`, `inspect_eat`, `inspect_economy`, `inspect_ci`
- The event log: card starts, stops, retries and merges
- CI history

## Checklist

- Time cards spend in each step: waiting to start, running, review, CI, merge queue.
- Cards that block, retry or run review rounds again, and the stop reasons they share.
- Limits that hold cards back (parallelism, quota, merge queue size) against the load they see.
- CI steps that fail or take longest.
- What changed in the pace since the last analysis.

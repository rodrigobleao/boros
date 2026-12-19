# Incidents analysis

## Question

What went wrong in boros recently, and which causes repeat?

## Sources

- `inspect_logs`, `inspect_heart`, `inspect_machine`, `inspect_notifications`
- The event log: incidents, their openings, actions and closings
- CI history

## Checklist

- Incidents by type, how long each stayed open and how it closed.
- Causes shared by several incidents and the runbook that should have caught them.
- Incidents the operator could not close, or closed by repeating the same act.
- Failures that left no event or log line to explain them.
- Fixes that merged and whether the incident came back.

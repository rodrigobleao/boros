---
name: systematic-debugging
description: Find the root cause of a bug or failing test before changing code. Use when something fails, behaves unexpectedly or a fix did not work.
metadata:
  boros-catalog: systematic-debugging@1.0.0
---

# Systematic debugging

1. **Reproduce.** Get a command or test that shows the failure every time. If you cannot reproduce it, stop and say
   what you tried.
2. **Read the evidence.** The full error, the stack trace, the logs around it. Note the first thing that is wrong,
   not the last.
3. **Narrow down.** Find the last known good state (git log, bisect, a smaller input). Change one thing at a time.
4. **Form one hypothesis** and test it with the smallest check (a log line, an assertion, a REPL call).
5. **Fix the cause, not the symptom.** Write a test that fails for the cause, then make it pass.
6. **Check the neighbours.** Search for the same pattern elsewhere and report it.

Never retry the same fix twice. After three hypotheses that failed, stop and summarise what you learned.

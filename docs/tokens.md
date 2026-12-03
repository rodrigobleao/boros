# Token economy

On a subscription, extra tokens do not cost money: they hit the usage limit sooner. The goal is the most accepted
cards per usage window. The waste that matters is tokens spent on a card that comes back.

## Why agents cost more than chat

An agent works in a loop (read, run, read the output, try again), and every step resends the accumulated context.
The dominant cost is repeated input, not written code. Anthropic's published figures: an agent uses about 4× the
tokens of a chat; a multi-agent system about 15×. Multi-agent work only pays when it splits into independent parts.

## What BOROS does about it

1. **Thinking is cheap, touching code is expensive.** The head and planning run at the planner level: they read and
   write documents but run no builds or tests, so they take few steps. The full loop is only for fangs.
2. **Stable prompt prefix.** Constitution, protocol and contracts come first and in the same order, so prompt
   caching works. Nothing volatile goes in the prefix.
3. **Small, native context.** A fang gets a short card brief; the project's own rules load natively, and
   path-scoped rules in `.claude/rules/` only apply to the files being touched.
4. **Right-sized cards.** A card should finish in one session without compaction; planning splits anything larger.
5. **Parallel only when it splits.** Cards run together only with independent write scopes and frozen contracts,
   which keeps BOROS near 4×, not 15×.
6. **Model tiers.** Reasoning tier for the head, planning and review; standard for execution; fast for mechanical
   work. Set per role in Settings.
7. **Brakes.** A token budget per card (alert at 80%, stop at 100%), loop detection (the same tool call 3 times in a
   row stops the turn), at most 2 failures before the card goes back to the head, at most 2 review rounds.
8. **Measured, not guessed.** Cost and tokens per run are stored for every session; the 5-hour and weekly usage come
   from the runtime itself. Feast uses them to share the window and to plan Always Feasting.

## Where to look

- **Feast** shows cost and share per project in the current window.
- Each chat header shows the session's cost.
- `~/.boros/state.db`, table `runs`, holds cost and tokens per turn, per card, per model and per brain version.

---
name: milk
description: Use when the user says "milk" or wants to turn an implementation that works in this project into a reusable recipe in the boros prey, so it can be ported to other projects with strike.
---

# Milk — extract a recipe for the prey

1. **What.** Ask which implementation (state management, auth flow…) if it is not clear, and find its boundaries:
   files, dependencies, configuration, tests.
2. **Pin it.** Use the full commit SHA shown for the repository in your project facts. If the implementation is not
   merged on that commit yet, stop: a recipe must point to code that is in the repository's history on GitHub.
   Request `fetch_reference` for that commit: the heart replies with its CI state. A recipe needs green CI at its
   commit; if it is not green, tell the user and stop.
3. **Describe it.** Draft `RECIPE.md`: what it solves; invariants (what must not change when ported); adaptation
   points (what each project may change); dependencies with versions; the tests that prove it works; stacks it
   applies to.
4. Show the draft and the recipe name, and send the action of step 5 in the same message: the user's tap on it is the
   approval.
5. Request a card in the prey with `create_cards` (prey proposals have no spec) and `"project": "boros-prey"`: id `CAT-?1` (the heart assigns the number), type `docs`,
   repo `boros-prey`, write scope `recipes/<name>/**` (plus `stacks.yaml` if a new stack tag is needed),
   references `[{github, sha, paths}]` of this project, and acceptance criteria saying that
   `recipes/<name>/item.yaml` (kind `recipe`, version `1.0.0`, applies, question, reference with the full SHA) and
   `RECIPE.md` (sections Purpose, Invariants, Adaptation points, Dependencies, Tests, with the approved content)
   exist and `pnpm check` passes. Prey cards are high risk; like any card, they merge
   without waiting for the user unless their step is irreversible (ADR 0113).

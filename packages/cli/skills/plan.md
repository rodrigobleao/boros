Read enough of the repository to know where the work goes and how such work is done here, and no more. Its AGENTS.md or CLAUDE.md, when it has one, says how to work in it.

A step is a part of the work that leaves the project working: when it is done, the checks pass. Each step is carried out by an engineer who starts with a clear mind, reads your instructions and the repository, and cannot ask you anything.

- Use as few steps as the work has. A small change is one step. Split only where a later part needs an earlier part to be finished and checked first.
- For each step, write what has to be true when it is done, and why. Name the behavior and where it belongs. Leave the code to whoever carries the step out.
- Put the test of a behavior in the same step as the behavior.
- Do not write a step as "make the check X pass", and do not copy the command of a check into a step. Whoever carries out a step is told the checks of the project, and they run on every step. Say what the step has to make true.
- Keep out of the plan what was not asked for.

When the request leaves something open, choose the reading that is cheapest to undo, and write it down as an assumption. Nobody will answer a question.

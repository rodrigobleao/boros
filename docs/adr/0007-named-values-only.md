# 0007. Named values only

Status: accepted, phase 0.

## Context

The core of version 0.4 held 1,057 numbers written straight into the logic, in 206 files, against 485 in
named constants. The value `60000` was typed 93 times. A reader could not tell a deliberate limit from an
accident, and changing a value meant finding every copy.

## Decision

No number sits loose in the logic. Who changes a value decides where it lives:

- **Policy** holds what the owner may tune without programming.
- **Module constants** hold engineering decisions: an `UPPER_SNAKE_CASE` constant at the top of the file
  or in the module's `constants.ts`, with the unit in the name. Its reason, when it has one, is a `// why:`
  line right above it, held by a test or measured in `docs/measurements.md`.
- **Shared constants** hold units and names used by several modules.

The rule `boros/no-loose-number` enforces it. It accepts `0`, `1` and `2`, and any number inside the
declaration of an `UPPER_SNAKE_CASE` constant. Test files and `testing/` folders may use plain numbers.

Biome's own `noMagicNumbers` is not used. It also lets pass `10`, `24` and `60`, default values of
parameters, values of object properties and local variables. One definition of a loose number, in one
place, is easier to reason about than two that disagree.

Text with meaning, such as the name of an event or a state, is a type. A typing mistake does not compile.

## Consequences

- A reader finds every limit of a module at the top of the file.
- A constant forces the writer to say the unit, and its reason, when it has one, is held by a test or a
  measurement.
- Writing `timeoutMs = 5000` is refused. The fix takes one more line.
- The rule matches on the shape of the code, not on meaning. A number that is trivial in context still
  needs a name.

Corrected on 2026-12-24: a constant no longer has a comment saying why this value, since code carries no comment but the kinds a program reads; its reason is a `// why:` line held by a test or by a measurement, and a trivial number gets a name, not a suppression.

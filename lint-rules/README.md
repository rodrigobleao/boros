# Lint rules of this repository

Rules that a program can check are not written as instructions. They are lint rules, and each message says
how to fix the problem.

| Rule                          | Where it applies                        | What it refuses                                                   |
| ----------------------------- | --------------------------------------- | ----------------------------------------------------------------- |
| `boros/no-loose-number`       | Everywhere, except tests and `testing/` | A number in the logic that is not `0`, `1` or `2` and has no name |
| `boros/no-type-assertion`     | Everywhere                              | `value as Type`. `as const` is allowed                            |
| `boros/no-ambient-randomness` | Everywhere                              | `Math.random()`                                                   |
| `boros/no-clock-bound`        | Everywhere                              | An `expect` that work took less than some time of the real clock  |
| `boros/kernel-purity`         | `packages/kernel`                       | The clock, the environment, timers, logging, I/O                  |
| `boros/kernel-boundary`       | `packages/kernel`                       | Any import other than `zod` and the kernel's own files            |
| `boros/package-boundary`      | Everywhere                              | A relative import that climbs out of its package                  |
| `noFloatingPromises`          | Everywhere                              | A promise that nobody waits for, such as `fc.assert` not awaited  |

The first four are GritQL plugins in this folder. The others are Biome rules configured in
`biome.json`: `noRestrictedGlobals`, `noRestrictedImports` and `noFloatingPromises`. The last one needs
the types of the whole project, so it is tested by itself in `lint-rules.test.ts` and not by a fixture.

`boros/no-clock-bound` reads `Date.now()` and `performance.now()` inside the `expect`, or in a `const` of
the same function that holds their difference. A reading of the clock that reaches the `expect` any other
way is not seen: there the rule of `AGENTS.md` stands alone.

## Testing a rule

`fixtures/` holds small files that break or respect each rule. A line that must be reported carries a
marker:

```ts
return attempt * 250; // expect: boros/no-loose-number
```

`tools/verify/src/lint-rules.test.ts` runs Biome over the fixtures with the real configuration and checks
that it reports exactly the marked lines. `fixtures/kernel` is linted as if it were kernel code.

The fixtures are excluded from the normal lint run. `fixture-config/biome.json` extends the main
configuration only to include them again.

## Adding a rule

1. Write the rule, with a message that starts with its name and says the fix.
2. Add a fixture with at least one marked line, and a good example next to it.
3. Add the rule name to the list in `lint-rules.test.ts`.

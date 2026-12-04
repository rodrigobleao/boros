---
paths:
  - "**/*.ts"
  - "**/*.tsx"
metadata:
  boros-catalog: typescript@1.0.0
---

# TypeScript

- No `any`, no `@ts-ignore`, no non-null assertions (`!`). Use `unknown` and narrow it.
- Validate data at the boundaries (HTTP, storage, environment, third-party responses) with a schema; trust types inside.
- Prefer union types and discriminated unions over enums and boolean flags.
- Exported functions declare their return types. Keep modules small and named after what they export.
- Do not silence a type error to make a test pass: fix the type or the code.

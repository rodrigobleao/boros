# 0004. Where each kind of rule lives

Status: accepted, phase 0.

## Context

Version 0.4 kept its rules in six places: a constitution, principles, an agent guide, lessons of 40,000
tokens, protocols, 119 decision records and 254 settings, plus regular expressions in the code.
Contradiction was unavoidable. Every session of an agent started by reading about 12,000 tokens of
instruction, and 41% of changes passed their first review. A reader checked, on every change, whether
each document was still true.

## Decision

There are five layers, and a rule goes in the first one that can hold it.

1. **Kernel.** States, transitions and invariants, as pure code with property tests.
2. **Executable rules.** Whatever a program can check: boundaries, file size, named values. A lint rule
   or a check whose message says the fix.
3. **Policy.** Values the owner may tune without programming, in validated files with declared ranges.
4. **Skills.** How to plan, implement, review and diagnose. Short, loaded on demand, with typed output.
5. **Decision records.** Why a choice that is hard to reverse was made. At most 25.

The contract between code and a model is a schema. The core never interprets prose from a model.

A setting exists only when the owner has a reason to change it without touching code, and the system
stays correct for any value inside the declared range.

## Consequences

- An instruction written a second time becomes a check.
- A decision record is not behavior, is not loaded into an agent's context and does not block a merge.
- Reference documentation is generated from the code where possible.
- The limits on the glossary, on the decision records and on the agent guide are themselves checked by
  `pnpm rules`.

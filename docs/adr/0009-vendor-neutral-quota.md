# 0009. Vendor-neutral quota

- Status: accepted
- Date: 2026-12-03
- Extended by: [0031](0031-ai-list-and-routing.md)

## Context

Feast and Always Feasting assumed Claude's 5-hour window; Codex usage was invisible.

## Decision

Runtimes report quota as `session` and `weekly` windows with usage, reset time and length. Feast plans on the runtime that plays the fang role. The Codex adapter maps its `rate_limits` (primary, secondary).

## Consequences

A runtime that reports nothing stays "unknown" and Feast does not plan ahead for it.

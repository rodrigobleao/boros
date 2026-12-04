# 0013. Copies identical to the catalog need no approval

- Status: accepted
- Date: 2026-12-04

## Context

Fangs cannot write protected paths (`.claude/skills`, `agents`, `commands`, `hooks`). They ask the heart with a
`write_request`, which waited for the user's Face ID in every case (ADR 0011). Adopting a catalog item unchanged is the most
common request and the least risky one, yet it stopped the card until the user was at hand.

## Decision

A `write_request` of the form `{"catalog": "<item>@<version>"}` is applied at once, without asking, when the version
is the catalog's current one. The heart reads the files from the catalog itself, never from the fang, and every
other check still applies: protected paths only, inside the card's write scope, no settings files, no links.

Files authored by the fang still need Face ID / Touch ID. A catalog copy that would overwrite files the project
changed since adopting them still becomes a question to the user, with the diff.

This changes ADR 0011's rule that every protected write waits for the user; the rest of ADR 0011 stands.

## Consequences

Catalog items are trusted as reviewed: every change to the catalog is a high-risk card. The copy is committed on the
card's branch and reaches the project only through the card's reviewed pull request and the usual merge rules.

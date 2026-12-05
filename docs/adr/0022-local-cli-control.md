# 0022. Local CLI control of the heart

- Status: accepted
- Date: 2026-12-05

## Context

The heart is controlled from the UI, behind a passkey session; sensitive actions also need Face ID. Tools the user
runs on the same Mac, such as a coding assistant asked to investigate and fix boros, could read its state but not
act on it: they could not run `eat`, answer a fang or write to a head. The user had to copy messages by hand.

## Decision

The heart creates a random token in `~/.boros/cli-token` (mode 0600) and accepts it, as a bearer token, on
`/api/cli/*` only. The `boros` CLI uses it: `status`, `eat`, `bite`, `bask`, `say`, `reply` and `retry`.

- **Commands and messages only.** Nothing that needs a tap (promote, cancel, widen a scope, approve a merge) or Face
  ID (`shed`, rescue, release, protected writes) is reachable with the token; those stay with the user.
- **This Mac only.** A request that came through a proxy (`X-Forwarded-For` or `X-Forwarded-Host`, as
  `tailscale serve` adds) is refused, even with the token. The heart listens on 127.0.0.1.
- **Never an agent's.** The token is one of the sensitive paths no agent sandbox may read.
- The token opens nothing else, and a passkey session does not open `/api/cli/*`.

## Consequences

- A local assistant can run cards, answer fangs and talk to the heads; the user still approves every card action
  and everything that needs Face ID.
- Anyone with a shell as the user on this Mac can do the same: the token protects against remote and agent
  access, not against the user's own account.
- Deleting the file and restarting the heart rotates the token.

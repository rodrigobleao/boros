# 0044. Each card runs in its own disposable dev container

- Status: accepted
- Supersedes in part: [0003](0003-sandbox-per-runtime.md) (the runtime's own OS sandbox as the isolation of sessions in
  a card's worktree) and [0011](0011-protected-writes-and-package-caches.md) (how those sessions reach the project's
  package caches)
- Date: 2026-12-08

## Context

Sessions working on cards run on the Mac, inside each vendor's OS sandbox. They share its kernel, tools, ports,
`/tmp`, CPU, memory and disk, so one card can disturb the others or the user, and isolation is only as good as each
vendor's sandbox. Cards need an environment of their own, the same for every runtime.

## Decision

Every session that works in a card's worktree (fang, reviewer, chew, judge) runs inside a per-card Linux container.
Heads stay on the Mac.

- **Engine:** any Docker-compatible one (Colima recommended, OrbStack, Docker Desktop), detected automatically and
  driven through `@devcontainers/cli`.
- **Files:** the worktree and the main repository's `.git` are mounted at the same paths as on the Mac. The project's
  caches under `~/.boros/stores` are mounted as volumes.
- **Lifetime:** the container is removed when the session ends; the janitor removes orphans.
- **Image:** the project's `devcontainer.json`. A project without one gets one generated from its stack under
  `~/.boros/devcontainers/`, passed with `--config`, with the agent CLI added as a feature. Nothing is written into
  the project.
- **Network:** no direct access. Traffic goes out only through the heart's filter proxy, which applies the policy's
  `allowedDomains`.
- **Login:** agents log in through the heart's loopback key proxy (HEART-57) with a per-session token.
- **Limits:** 4 CPUs, 8 GB of memory and 20 GB of written disk (enforced by measuring the writable layer) by default,
  all set in settings.
- **Fallback:** when no engine works, sessions use today's host sandbox and a machine warning is raised, so work never
  stops for the user (principle 1).

### Rejected alternatives

- Apple `container`: not a Docker-compatible engine, so `@devcontainers/cli` cannot drive it.
- Host sandbox only: cards keep sharing the Mac's tools, ports and resources, with isolation that differs per vendor.
- A long-lived token inside the container: anything running there could copy it and use it after the session.
- No limits: one runaway card could take the memory or disk of the Mac and every other session.

## Consequences

- Cards get the same Linux environment with every runtime, and what a session installs or leaves behind goes with its
  container. The shared `/tmp` lock folders of ADR 0015 matter only to sessions on the Mac.
- The host sandbox stays, for heads and for the fallback, so both paths must be kept and tested. Under the fallback a
  card has the weaker isolation and no resource limits.
- `.git` is shared with the Mac: hooks or configuration a session writes there could later run outside the container.
  The implementation must prevent that.
- Written disk counts only the writable layer, not the mounted worktree, `.git` or caches.
- The engine's VM must share every mounted folder (Colima shares only the home folder by default), and the container
  must reach the two heart proxies and nothing else.
- Linux and macOS dependencies differ: native packages installed in a worktree by one may not run on the other.
- A container engine and `@devcontainers/cli` become dependencies. Implementing this changes the sandbox and the
  settings schema: high-risk work.

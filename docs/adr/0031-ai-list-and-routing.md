# 0031. One AI list, routing by role and capability, keys through a loopback proxy

- Status: accepted, extended by [0045](0045-per-role-learned-ranking.md); superseded by [0051](0051-routing-matrix.md) for routing
- Date: 2026-12-07
- Extends: [0009](0009-vendor-neutral-quota.md)

## Context

Models are configured twice (`settings.runtimes` tiers and the `settings.roles` matrix), for a fixed set of runtimes.
Principle 12 asks that any capable model can play any role, including models paid by API key or run locally.

## Decision

**One ordered AI list** replaces both settings. An entry has `id`, `runtime`, `model`, `family`, `authKind`
(`subscription` | `apiKey` | `local`), `capabilities` (`toolUse`, `contextWindow`, `reasoning`, `sandbox`, `web`,
`resume`), `roles` and `riskCeiling`. Existing settings are converted automatically.

- **Resolution:** keep the entries that have the capabilities the work needs, then take the first in list order that
  is enabled, isolated (executor roles only, [ADR 0003](0003-sandbox-per-runtime.md)) and not on cooldown.
- **Fallback** happens only on availability failures; the failed entry cools down until `resetsAt`. A task that fails
  on its merits never switches model.
- **Review** goes to a different family than the author's when such an entry is eligible; otherwise the same family
  reviews and the card is flagged.
- **The unit is the harness runtime** (the agent loop with its tools and sandbox). A model gateway is only an endpoint
  behind a runtime. **ACP** (Agent Client Protocol) is the protocol of the generic runtime.
- **API keys** are stored in the macOS Keychain and never reach a runtime: it calls a loopback proxy in the heart with
  a per-session token, and the proxy adds the key.

## Rejected alternatives

- **A per-role matrix** (today's): every new model is edited into each role, and nothing says what a model can do.
- **Gateways as runtimes:** a gateway serves completions; it has no agent loop, tools or sandbox.
- **Keys in the runtime environment:** the agent and every command it runs could read and leak them.

## Consequences

- Adding a model is one entry; a new ACP agent should need no new adapter. It still passes the isolation test before
  it executes cards.
- One order and a ceiling cannot say "this model first for one role only" or "only for high risk", which the matrix
  can. The conversion has to approximate such settings and should tell the user what changed.
- The heart now handles secrets and carries API-key traffic: tokens end with their session, keys and tokens are never
  logged, and the sandbox must let a session reach the proxy.
- Quota stays as in ADR 0009; `resetsAt` comes from what the runtime adapter reports.

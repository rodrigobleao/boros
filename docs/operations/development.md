# Development

```sh
pnpm install
pnpm check                      # lint, typecheck, tests
pnpm test:crash                 # only the crash-only suite (see crash and restart)
pnpm dev                        # heart (reload) + UI dev server on http://localhost:5173
```

For a local demo without GitHub and without passkeys:

```sh
BOROS_HOME=/tmp/boros-demo BOROS_SETTINGS_DIR=/tmp/boros-demo-settings BOROS_AUTH=off \
  pnpm --filter @boros/heart exec tsx src/main.ts --demo
```

`--demo` uses the in-memory card store. `BOROS_AUTH=off` must never be used outside your own machine.

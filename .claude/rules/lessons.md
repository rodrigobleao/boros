# Lessons learned

Short rules learned while working on this project. Keep each one specific and actionable; remove it when it is no
longer true.

- If sandboxed `pnpm` fails with ERR_PNPM_STORE_DIR_OPEN_OPERATION_LOCK, run `npx -y pnpm@10.28.0 install --frozen-lockfile` and then `npx -y pnpm@10.28.0 check` (CAT-3)
- The apps/heart tests `answers a waiting fang only after the user's tap` and `rolls back when the new version keeps failing at boot` can exceed the 5 s timeout, likely under heavy machine load; rerun `pnpm check` before treating it as a regression (CAT-3)
- In the sandbox, if `pnpm` fails with ERR_PNPM_STORE_DIR_OPEN_OPERATION_LOCK, run the pinned version instead: `npx -y pnpm@10.28.0 install --frozen-lockfile` and `npx -y pnpm@10.28.0 check` (CAT-5)
- Write check logs to a unique file (`mktemp "$TMPDIR/check.XXXXXX"`): $TMPDIR is shared with concurrent card sessions and a fixed name gets mixed with their output (CAT-5)
- apps/heart tests can hit the 5 s vitest timeout when the machine is heavily loaded (load average around 20); rerun `pnpm check` before treating a single timeout as a regression (CAT-5)
- In the sandbox, if pnpm fails with ERR_PNPM_STORE_DIR_OPEN_OPERATION_LOCK, run the version pinned in package.json with `npx --yes pnpm@10.28.0 <command>` (CAT-2)
- apps/heart tests that use real git can exceed Vitest's 5s default on a loaded machine; confirm with `pnpm exec vitest run --testTimeout=30000` in apps/heart before treating timeouts as regressions (CAT-2)

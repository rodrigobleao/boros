# Lessons learned

Short rules learned while working on this project. Keep each one specific and actionable; remove it when it is no
longer true.

- If sandboxed `pnpm` fails with ERR_PNPM_STORE_DIR_OPEN_OPERATION_LOCK, run `npx -y pnpm@10.28.0 install --frozen-lockfile` and then `npx -y pnpm@10.28.0 check` (CAT-3)
- The apps/heart tests `answers a waiting fang only after the user's tap` and `rolls back when the new version keeps failing at boot` can exceed the 5 s timeout, likely under heavy machine load; rerun `pnpm check` before treating it as a regression (CAT-3)

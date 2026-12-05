# Lessons learned

Short rules learned while working on this project. Keep each one specific and actionable; remove it when it is no
longer true.

- If sandboxed `pnpm` fails with ERR_PNPM_STORE_DIR_OPEN_OPERATION_LOCK, run `npx -y pnpm@10.28.0 install --frozen-lockfile` and then `npx -y pnpm@10.28.0 check` (CAT-3)
- In the sandbox, if `pnpm` fails with ERR_PNPM_STORE_DIR_OPEN_OPERATION_LOCK, run the pinned version instead: `npx -y pnpm@10.28.0 install --frozen-lockfile` and `npx -y pnpm@10.28.0 check` (CAT-5)
- Write check logs to a unique file (`mktemp "$TMPDIR/check.XXXXXX"`): $TMPDIR is shared with concurrent card sessions and a fixed name gets mixed with their output (CAT-5)
- In the sandbox, if pnpm fails with ERR_PNPM_STORE_DIR_OPEN_OPERATION_LOCK, run the version pinned in package.json with `npx --yes pnpm@10.28.0 <command>` (CAT-2)
- If pnpm 12 fails in the sandbox with ERR_PNPM_STORE_DIR_OPEN_OPERATION_LOCK, run the pinned version: `npm exec --yes --package=pnpm@10.28.0 -- pnpm install --frozen-lockfile` (and the same prefix for `pnpm check`) (CAT-4)
- $TMPDIR is shared between concurrent sessions: write logs into a `mktemp -d` directory, never a fixed name such as $TMPDIR/check.log (CAT-4)
- In the sandbox, if the global pnpm fails with ERR_PNPM_STORE_DIR_OPEN_OPERATION_LOCK, run `npx -y pnpm@10.28.0 install --frozen-lockfile` and `npx -y pnpm@10.28.0 check` (CAT-1)
- apps/ui tests run without a DOM: put interaction logic in src/lib and test it with fakes, keeping components as thin wiring (UI-5)
- In the sandbox, `npx biome` fails trying to create ~/.biome; use `npx -y pnpm@10.28.0 exec biome check --write <path>` after installing (HEART-10)
- In heart.test.ts a fake head's input is prefixed with `[boros facts…]` after any head action result; match the end of the text, never use the whole input as a value (HEART-11)
- The pinned pnpm (npx -y pnpm@10.28.0) runs `exec` from the package directory: use paths relative to that package (e.g. `vitest run src/scheduler` inside apps/heart) (HEART-12)
- The shell is zsh, which does not word-split variables: wrap the pinned pnpm in a function (`b() { npx -y pnpm@10.28.0 "$@"; }`) rather than storing it in a variable (UI-11)
- On macOS a bare `mktemp -d` fails in the sandbox; pass a template under $TMPDIR: `mktemp -d "$TMPDIR/x.XXXXXX"` (UI-21)
- A card's branch name derives from its title (branchName), so any feature that changes titles must account for retried cards that continue on their existing branch (HEART-18)
- GitHub issue bodies are parsed by splitting on '## Description' and '## Acceptance criteria' (github/cards.ts): reject those headings in user-supplied descriptions (HEART-18)
- A card's branch name is recorded per run by the runner (kv `branch:<project>/<card>`); for an existing run or retry read it from there instead of calling branchName(card) (FIX-2)
- In the sandbox the tsx CLI fails with listen EPERM on its IPC pipe; run one-off TypeScript scripts from apps/heart with `node --import tsx <script>` (BRAIN-1)
- In apps/ui the page scroll container is <main> in Shell.tsx, not the window: scroll-related code must target it (UI-6)
- In heart tests a head's create_cards with ready cards only pends: approve it (confirmCards in heart.test.ts) before expecting the cards, also in sessions/manager.test.ts (ADR 0023) (HEART-19)
- apps/ui/src/tokens.test.ts rejects any .tsx class name ending in -line, -ink, -ground, -teal, -amber or -gold as an old colour name (e.g. `tool-line`) (UI-7)
- SessionManager.send(…, "heart") stores text as a system message; a user's message that is passed to an agent indirectly must be stored with SessionManager.recordReply (FIX-8)
- POST /api/chat only returns errors that h.chat raises before its first I/O await; later failures are reported through console.error and a heart.problem notification (FIX-7)
- The apps/heart timeouts and worker cap are flags in its `test` script: run `pnpm --filter @boros/heart test <filter>` rather than `exec vitest run`, which falls back to the 5 s default (FIX-12)

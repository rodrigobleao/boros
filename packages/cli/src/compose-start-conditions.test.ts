import { CommitIdSchema } from "@boros/kernel";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { commitOf } from "./commit.ts";
import { compose } from "./compose.ts";
import { policyHashOf } from "./policy-hash.ts";
import { installTestProject, type TestInstallation } from "./testing/installation.ts";

vi.mock("./commit.ts", async (original) => ({
  ...(await original<typeof import("./commit.ts")>()),
  commitOf: vi.fn(),
}));
const COMMIT = CommitIdSchema.parse("0123456789abcdef0123456789abcdef01234567");

let installed: TestInstallation;
beforeEach(async () => {
  installed = await installTestProject();
});
afterEach(() => {
  vi.mocked(commitOf).mockReset();
  installed.remove();
});

async function composedStartConditions() {
  const app = compose(installed);
  await app.store.close();
  return app.startConditions;
}

describe("the conditions that work starts under, once the adapters are put together", () => {
  it("are the hash of the policy in force and the commit of boros, asked of git once", async () => {
    vi.mocked(commitOf).mockReturnValue(COMMIT);

    expect(await composedStartConditions()).toStrictEqual({
      policyHash: policyHashOf(installed.settings.policy),
      borosCommit: COMMIT,
    });
    expect(commitOf).toHaveBeenCalledTimes(1);
  });

  it("leave the commit out when git gives none", async () => {
    vi.mocked(commitOf).mockReturnValue(undefined);

    expect(await composedStartConditions()).toStrictEqual({
      policyHash: policyHashOf(installed.settings.policy),
    });
  });
});
